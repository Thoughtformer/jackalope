import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { APP_VERSION, userDataDir } from './version.mjs';

export const RELEASES_API_URL = 'https://api.github.com/repos/Thoughtformer/jackalope/releases/latest';
export const RELEASES_PAGE_URL = 'https://github.com/Thoughtformer/jackalope/releases/latest';
export const RELEASES_URL_PREFIX = 'https://github.com/Thoughtformer/jackalope/releases/';
export const CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_TIMEOUT_MS = 5000;
export const RELEASE_NOTES_MAX_LINES = 15;
export const RELEASE_NOTES_MAX_CHARS = 2000;

export function parseStableSemver(raw) {
  if (typeof raw !== 'string') return null;
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(raw.trim());
  if (!match) return null;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (!Number.isSafeInteger(major) || !Number.isSafeInteger(minor) || !Number.isSafeInteger(patch)) return null;
  return { major, minor, patch, normalized: `${major}.${minor}.${patch}` };
}

export function compareSemver(a, b) {
  const pa = typeof a === 'string' ? parseStableSemver(a) : a;
  const pb = typeof b === 'string' ? parseStableSemver(b) : b;
  if (!pa || !pb) return null;
  if (pa.major !== pb.major) return pa.major > pb.major ? 1 : -1;
  if (pa.minor !== pb.minor) return pa.minor > pb.minor ? 1 : -1;
  if (pa.patch !== pb.patch) return pa.patch > pb.patch ? 1 : -1;
  return 0;
}

export function isNewerVersion(candidate, current) {
  const cmp = compareSemver(candidate, current);
  return cmp !== null && cmp > 0;
}

export function excerptReleaseNotes(body, maxLines = RELEASE_NOTES_MAX_LINES, maxChars = RELEASE_NOTES_MAX_CHARS) {
  if (typeof body !== 'string') return '';
  const lines = body.replace(/\r\n?/g, '\n').split('\n');
  while (lines.length && !lines[0].trim()) lines.shift();
  while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
  if (!lines.length) return '';
  const clipped = lines.slice(0, maxLines);
  let text = clipped.join('\n').trim();
  if (text.length > maxChars) {
    text = `${text.slice(0, maxChars - 1).trimEnd()}…`;
  }
  return text;
}

export function sanitizeReleaseUrl(raw) {
  if (typeof raw !== 'string') return RELEASES_PAGE_URL;
  const trimmed = raw.trim();
  if (!trimmed.startsWith(RELEASES_URL_PREFIX)) return RELEASES_PAGE_URL;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' || parsed.hostname !== 'github.com') return RELEASES_PAGE_URL;
    if (!parsed.pathname.startsWith('/Thoughtformer/jackalope/releases/')) return RELEASES_PAGE_URL;
    return parsed.href;
  } catch {
    return RELEASES_PAGE_URL;
  }
}

export function defaultUpdateCachePath(env = process.env) {
  return join(userDataDir(env), 'update-check.json');
}

function emptyCache() {
  return {
    lastCheckAt: null,
    latestTag: null,
    releaseUrl: null,
    releaseNotes: '',
    dismissedVersion: null,
  };
}

export function readUpdateCache(cacheFile) {
  try {
    if (!cacheFile || !existsSync(cacheFile)) return emptyCache();
    const parsed = JSON.parse(readFileSync(cacheFile, 'utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return emptyCache();
    return {
      lastCheckAt: typeof parsed.lastCheckAt === 'string' && parsed.lastCheckAt ? parsed.lastCheckAt : null,
      latestTag: typeof parsed.latestTag === 'string' && parsed.latestTag ? parsed.latestTag : null,
      releaseUrl: typeof parsed.releaseUrl === 'string' && parsed.releaseUrl ? sanitizeReleaseUrl(parsed.releaseUrl) : null,
      releaseNotes: typeof parsed.releaseNotes === 'string' ? excerptReleaseNotes(parsed.releaseNotes) : '',
      dismissedVersion: typeof parsed.dismissedVersion === 'string' && parseStableSemver(parsed.dismissedVersion)
        ? parseStableSemver(parsed.dismissedVersion).normalized
        : null,
    };
  } catch {
    return emptyCache();
  }
}

function writeUpdateCache(cacheFile, data) {
  if (!cacheFile) return;
  try {
    const dir = dirname(cacheFile);
    mkdirSync(dir, { recursive: true });
    const tmp = join(dir, `.update-check.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
    writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
    try {
      renameSync(tmp, cacheFile);
    } catch {
      rmSync(tmp, { force: true });
    }
  } catch {
    // Silent failure: cache write must never break the app
  }
}

function parseTimestampMs(iso) {
  if (!iso || typeof iso !== 'string') return null;
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : null;
}

export function createUpdateChecker({
  currentVersion = APP_VERSION,
  cacheFile = defaultUpdateCachePath(),
  fetchFn = globalThis.fetch,
  now = () => Date.now(),
  timeoutMs = DEFAULT_TIMEOUT_MS,
  intervalMs = CHECK_INTERVAL_MS,
  apiUrl = RELEASES_API_URL,
} = {}) {
  let inflight = null;

  function buildStatus(cache, extra = {}) {
    const parsedLatest = cache.latestTag ? parseStableSemver(cache.latestTag) : null;
    const latestVersion = parsedLatest?.normalized ?? null;
    const updateAvailable = Boolean(latestVersion && isNewerVersion(latestVersion, currentVersion));
    const dismissed = Boolean(
      updateAvailable &&
      cache.dismissedVersion &&
      compareSemver(latestVersion, cache.dismissedVersion) <= 0,
    );
    return {
      currentVersion,
      latestTag: cache.latestTag,
      latestVersion,
      releaseUrl: cache.releaseUrl || RELEASES_PAGE_URL,
      releaseNotes: cache.releaseNotes || '',
      lastCheckAt: cache.lastCheckAt,
      dismissedVersion: cache.dismissedVersion,
      updateAvailable,
      showNotice: updateAvailable && !dismissed,
      ...extra,
    };
  }

  async function runFetch(cache) {
    if (typeof fetchFn !== 'function') {
      return buildStatus(cache, { checked: false, failed: true, throttled: false });
    }
    try {
      const response = await fetchFn(apiUrl, {
        method: 'GET',
        headers: {
          'User-Agent': `Jackalope/${currentVersion}`,
          Accept: 'application/vnd.github+json',
        },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response || !response.ok) {
        return buildStatus(cache, { checked: false, failed: true, throttled: false });
      }
      const data = await response.json();
      if (!data || typeof data !== 'object' || Array.isArray(data)) {
        return buildStatus(cache, { checked: false, failed: true, throttled: false });
      }
      const nowIso = new Date(now()).toISOString();
      if (data.draft === true || data.prerelease === true) {
        const next = { ...cache, lastCheckAt: nowIso };
        writeUpdateCache(cacheFile, next);
        return buildStatus(next, { checked: true, failed: false, throttled: false, ignoredPreRelease: true });
      }
      const tag = typeof data.tag_name === 'string' ? data.tag_name.trim() : '';
      const parsed = parseStableSemver(tag);
      if (!parsed) {
        const next = { ...cache, lastCheckAt: nowIso };
        writeUpdateCache(cacheFile, next);
        return buildStatus(next, { checked: true, failed: false, throttled: false, ignoredPreRelease: true });
      }
      const next = {
        ...cache,
        lastCheckAt: nowIso,
        latestTag: tag.startsWith('v') ? tag : `v${parsed.normalized}`,
        releaseUrl: sanitizeReleaseUrl(data.html_url),
        releaseNotes: excerptReleaseNotes(data.body),
      };
      writeUpdateCache(cacheFile, next);
      return buildStatus(next, { checked: true, failed: false, throttled: false });
    } catch {
      return buildStatus(cache, { checked: false, failed: true, throttled: false });
    }
  }

  return {
    status() {
      return buildStatus(readUpdateCache(cacheFile), { checked: false, failed: false, throttled: false });
    },

    async check({ enabled = true, force = false } = {}) {
      const cache = readUpdateCache(cacheFile);
      if (!enabled) {
        return buildStatus(cache, { checked: false, failed: false, throttled: false, disabled: true });
      }
      const lastMs = parseTimestampMs(cache.lastCheckAt);
      const currentMs = now();
      if (!force && lastMs !== null && currentMs - lastMs < intervalMs) {
        return buildStatus(cache, { checked: false, failed: false, throttled: true });
      }
      if (!inflight) {
        inflight = runFetch(cache).finally(() => { inflight = null; });
      }
      return inflight;
    },

    dismiss(version) {
      const parsed = parseStableSemver(version);
      const cache = readUpdateCache(cacheFile);
      if (!parsed) return buildStatus(cache, { checked: false, failed: false, throttled: false });
      const next = { ...cache, dismissedVersion: parsed.normalized };
      writeUpdateCache(cacheFile, next);
      return buildStatus(next, { checked: false, failed: false, throttled: false });
    },
  };
}
