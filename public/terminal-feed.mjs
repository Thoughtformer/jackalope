// @ts-check

/**
 * Shared long-poll terminal output feed for all mounted terminal panes.
 * Keeps at most one outstanding `tool.terminalWait` request across all panes,
 * aborts and restarts when panes are added, removed, or reset, ignores stale
 * results for disposed or restarted panes, and backs off on error.
 *
 * @param {{
 *   post?: (action: string, fields?: any, options?: { signal?: AbortSignal }) => Promise<any>,
 *   fetchFn?: typeof fetch,
 *   waitMs?: number,
 *   minBackoffMs?: number,
 *   maxBackoffMs?: number,
 * }} [options]
 */
export function createTerminalFeed({
  post,
  fetchFn = globalThis.fetch,
  waitMs = 500,
  minBackoffMs = 200,
  maxBackoffMs = 2000,
} = {}) {
  const callWait = post ?? (async (action, fields, { signal } = {}) => {
    const res = await fetchFn('/api/control', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...fields }),
      signal,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw Object.assign(new Error(data?.error || `Request failed (${res.status})`), { status: res.status });
    }
    return data?.result;
  });
  /** @type {Map<object, { id: string, offset: number, epoch: number, onResult: (result: any) => void, onContact?: (ok: boolean, error?: any) => void }>} */
  const entries = new Map();
  let epochCounter = 0;
  /** @type {AbortController | null} */
  let controller = null;
  let running = false;
  let dirty = false;
  /** @type {ReturnType<typeof setTimeout> | null} */
  let backoffTimer = null;
  let backoffMs = 0;

  /** @param {() => void} notify */
  function notifyPane(notify) {
    try { notify(); }
    catch (error) { console.error('Terminal pane update failed', error); }
  }

  function clearBackoff() {
    if (backoffTimer !== null) {
      clearTimeout(backoffTimer);
      backoffTimer = null;
    }
  }

  function pump() {
    if (running || backoffTimer !== null || !entries.size) return;
    running = true;
    void loop();
  }

  function restart() {
    backoffMs = 0;
    clearBackoff();
    if (!entries.size) {
      if (controller) {
        controller.abort();
        controller = null;
      }
      return;
    }
    if (running) {
      dirty = true;
      controller?.abort();
      return;
    }
    pump();
  }

  async function loop() {
    while (entries.size && backoffTimer === null) {
      dirty = false;
      const snapshot = [];
      for (const [token, entry] of entries) {
        snapshot.push({ token, id: entry.id, offset: entry.offset, epoch: entry.epoch });
      }
      const ac = new AbortController();
      controller = ac;
      let payload;
      try {
        payload = await callWait('tool.terminalWait', {
          reads: snapshot.map(({ id, offset }) => ({ id, offset })),
          waitMs,
        }, { signal: ac.signal });
      } catch (error) {
        if (controller === ac) controller = null;
        if (ac.signal.aborted) {
          continue;
        }
        for (const entry of [...entries.values()]) {
          notifyPane(() => entry.onContact?.(false, error));
        }
        backoffMs = backoffMs ? Math.min(maxBackoffMs, backoffMs * 2) : minBackoffMs;
        running = false;
        if (entries.size) {
          backoffTimer = setTimeout(() => {
            backoffTimer = null;
            pump();
          }, backoffMs);
        }
        return;
      }
      if (controller === ac) controller = null;
      backoffMs = 0;
      for (const entry of [...entries.values()]) {
        notifyPane(() => entry.onContact?.(true));
      }
      const results = Array.isArray(payload?.results) ? payload.results : [];
      const byId = new Map();
      for (const item of results) {
        if (item && typeof item.id === 'string' && !byId.has(item.id)) byId.set(item.id, item);
      }
      for (const snap of snapshot) {
        const current = entries.get(snap.token);
        if (!current || current.epoch !== snap.epoch || current.id !== snap.id) continue;
        const result = byId.get(snap.id);
        if (!result || result.error) continue;
        if (typeof result.nextOffset === 'number') {
          current.offset = result.nextOffset;
        }
        notifyPane(() => current.onResult(result));
      }
    }
    running = false;
    if (dirty && entries.size && backoffTimer === null) {
      pump();
    }
  }

  return {
    /**
     * Register or replace a pane's active session subscription.
     * @param {object} token
     * @param {{ id: string, offset?: number, onResult: (result: any) => void, onContact?: (ok: boolean, error?: any) => void }} spec
     */
    register(token, { id, offset = 0, onResult, onContact }) {
      if (!token || typeof id !== 'string' || !id) return;
      const existing = entries.get(token);
      if (existing && existing.id === id && existing.offset === offset && existing.onResult === onResult) {
        return;
      }
      entries.set(token, {
        id,
        offset,
        epoch: ++epochCounter,
        onResult,
        onContact,
      });
      restart();
    },
    /**
     * Remove a pane's subscription (when stopped or disposed).
     * @param {object} token
     */
    unregister(token) {
      if (!entries.delete(token)) return;
      if (!entries.size) {
        backoffMs = 0;
        clearBackoff();
        if (controller) {
          controller.abort();
          controller = null;
        }
        return;
      }
      restart();
    },
    /**
     * Wake the feed early (e.g. if currently backing off after an error).
     */
    nudge() {
      if (backoffTimer !== null) {
        backoffMs = 0;
        clearBackoff();
        pump();
      }
    },
    get size() {
      return entries.size;
    },
  };
}

export const defaultTerminalFeed = createTerminalFeed();
