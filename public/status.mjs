// @ts-check

/** @param {string} id */
const $ = (id) => document.getElementById(id);

/**
 * @param {string} tag
 * @param {string} [text]
 * @param {string} [className]
 */
function el(tag, text = '', className = '') {
  const node = document.createElement(tag);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

async function refresh() {
  const errEl = $('status-error');
  try {
    const res = await fetch('/api/status', { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) throw new Error(data?.error || `HTTP ${res.status}`);
    if (errEl) { errEl.hidden = true; errEl.textContent = ''; }

    const updated = $('status-updated');
    if (updated) updated.textContent = `${data.project || 'Workspace'} · ${new Date(data.updatedAt).toLocaleTimeString()}`;

    const summary = $('status-summary');
    if (summary) {
      summary.replaceChildren();
      const agents = data.ledger?.summary?.agents ?? [];
      if (!agents.length) {
        summary.append(el('span', 'No recorded runs in last 7 days.', 'status-meta'));
      } else {
        for (const a of agents) {
          summary.append(el('span', `${a.agent}: ${a.verified}/${a.runs} verified (${a.passRate}%)`, 'badge'));
        }
      }
    }

    const runs = $('status-runs');
    if (runs) {
      runs.replaceChildren();
      for (const entry of (data.ledger?.entries ?? []).slice(0, 12)) {
        const li = el('li', '', 'status-row');
        const badge = el('span', entry.status, 'badge');
        badge.dataset.status = entry.verified ? 'verified' : entry.status;
        li.append(badge, el('strong', entry.agent), el('span', entry.title));
        runs.append(li);
      }
    }

    const changes = $('status-changes');
    if (changes) {
      changes.replaceChildren();
      const items = data.changes ?? [];
      if (!items.length) {
        changes.append(el('li', 'No uncommitted changes.', 'status-meta'));
      } else {
        for (const c of items.slice(0, 40)) {
          const li = el('li', '', 'status-row');
          li.append(el('span', c.status, 'badge'), el('span', c.path));
          changes.append(li);
        }
      }
    }

    const agentList = $('status-agents');
    if (agentList) {
      agentList.replaceChildren();
      for (const a of data.agents ?? []) {
        agentList.append(el('span', `${a.label} (${a.protocol})`, 'badge'));
      }
    }
  } catch (error) {
    if (errEl) {
      errEl.hidden = false;
      errEl.textContent = `Status unavailable: ${error instanceof Error ? error.message : String(error)}`;
    }
  }
}

refresh();
setInterval(refresh, 5000);
