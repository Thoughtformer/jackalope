import { createHash, randomUUID, timingSafeEqual, verify as cryptoVerify } from 'node:crypto';
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { isNewerVersion, parseStableSemver } from './update-check.mjs';
import { APP_VERSION, userDataDir } from './version.mjs';

export const REPO_RELEASE_DOWNLOAD_BASE = 'https://github.com/Thoughtformer/jackalope/releases/download';
export const ALLOWED_DOWNLOAD_HOSTS = Object.freeze([
  'github.com',
  'objects.githubusercontent.com',
  'release-assets.githubusercontent.com',
]);
const ALLOWED_HOST_SET = new Set(ALLOWED_DOWNLOAD_HOSTS);

export const MAX_ZIP_BYTES = 300 * 1024 * 1024;
export const MAX_META_BYTES = 1 * 1024 * 1024;
export const MAX_REDIRECTS = 5;
export const DEFAULT_META_TIMEOUT_MS = 15_000;
export const DEFAULT_ZIP_INACTIVITY_MS = 60_000;

export function isSelfUpdateEligible({ installType, publicKey, hostPid } = {}) {
  return installType === 'zip'
    && typeof publicKey === 'string'
    && publicKey.trim().length > 0
    && Number.isInteger(hostPid)
    && hostPid > 0;
}

export function releaseAssetUrls(version) {
  const parsed = parseStableSemver(version);
  if (!parsed) throw new Error('Update version must be a stable release number (for example 0.5.1).');
  const normalized = parsed.normalized;
  const tag = `v${normalized}`;
  const zipName = `jackalope-${tag}-win-x64.zip`;
  const base = `${REPO_RELEASE_DOWNLOAD_BASE}/${tag}`;
  return {
    version: normalized,
    tag,
    zipName,
    zipUrl: `${base}/${zipName}`,
    sumsUrl: `${base}/SHA256SUMS.txt`,
    sigUrl: `${base}/SHA256SUMS.sig`,
  };
}

export function assertAllowedDownloadUrl(rawUrl) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Update download URL is invalid.');
  }
  if (parsed.protocol !== 'https:') {
    throw new Error('Update downloads must use HTTPS.');
  }
  const host = parsed.hostname.toLowerCase();
  if (!ALLOWED_HOST_SET.has(host)) {
    throw new Error(`Update download was redirected to an untrusted host (${host}).`);
  }
  return parsed.href;
}

async function fetchWithAllowedRedirects(initialUrl, { fetchFn, timeoutMs, signal, userAgent }) {
  let currentUrl = assertAllowedDownloadUrl(initialUrl);
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    let response;
    try {
      response = await fetchFn(currentUrl, {
        method: 'GET',
        redirect: 'manual',
        headers: { 'User-Agent': userAgent },
        signal: signal ?? AbortSignal.timeout(timeoutMs),
      });
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new Error('Update download timed out. Check your internet connection and try again.');
      }
      throw new Error('Could not reach GitHub to download the update. Check your internet connection and try again.');
    }
    if (!response) {
      throw new Error('Could not reach GitHub to download the update.');
    }
    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get?.('location');
      if (!location) {
        throw new Error('Update download received an invalid redirect.');
      }
      if (hop === MAX_REDIRECTS) {
        throw new Error('Update download had too many redirects.');
      }
      const nextUrl = new URL(location, currentUrl).href;
      currentUrl = assertAllowedDownloadUrl(nextUrl);
      continue;
    }
    return response;
  }
  throw new Error('Update download had too many redirects.');
}

async function readResponseBytes(response, maxBytes, label) {
  const lengthHeader = response.headers?.get?.('content-length');
  if (lengthHeader !== null && lengthHeader !== undefined && lengthHeader !== '') {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > maxBytes) {
      throw new Error(`${label} is larger than the allowed size limit.`);
    }
  }
  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        total += buf.length;
        if (total > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error(`${label} is larger than the allowed size limit.`);
        }
        chunks.push(buf);
      }
    } catch (error) {
      if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
        throw new Error('Update download timed out. Check your internet connection and try again.');
      }
      throw error;
    }
    return Buffer.concat(chunks, total);
  }
  const ab = await response.arrayBuffer();
  const buf = Buffer.from(ab);
  if (buf.length > maxBytes) {
    throw new Error(`${label} is larger than the allowed size limit.`);
  }
  return buf;
}

async function streamZipAndHash(response, destPath, { maxBytes, onProgress, resetInactivity }) {
  const lengthHeader = response.headers?.get?.('content-length');
  let totalBytes = null;
  if (lengthHeader !== null && lengthHeader !== undefined && lengthHeader !== '') {
    const declared = Number(lengthHeader);
    if (Number.isFinite(declared) && declared > 0) {
      if (declared > maxBytes) {
        throw new Error('Update ZIP is larger than the 300 MB safety limit.');
      }
      totalBytes = declared;
    }
  }

  const hash = createHash('sha256');
  const stream = createWriteStream(destPath);
  let bytesDownloaded = 0;
  let streamError = null;
  stream.on('error', (err) => { streamError = err; });

  const writeChunk = (chunk) => new Promise((resolveWrite, rejectWrite) => {
    if (streamError) { rejectWrite(streamError); return; }
    stream.write(chunk, (err) => {
      if (err) rejectWrite(err);
      else resolveWrite();
    });
  });

  try {
    if (response.body && typeof response.body.getReader === 'function') {
      const reader = response.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        resetInactivity?.();
        const buf = Buffer.from(value);
        bytesDownloaded += buf.length;
        if (bytesDownloaded > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('Update ZIP is larger than the 300 MB safety limit.');
        }
        hash.update(buf);
        await writeChunk(buf);
        onProgress?.({
          stage: 'downloading',
          bytesDownloaded,
          totalBytes,
          percent: totalBytes ? Math.min(100, Math.round((bytesDownloaded / totalBytes) * 100)) : null,
        });
      }
    } else {
      const ab = await response.arrayBuffer();
      resetInactivity?.();
      const buf = Buffer.from(ab);
      if (buf.length > maxBytes) {
        throw new Error('Update ZIP is larger than the 300 MB safety limit.');
      }
      bytesDownloaded = buf.length;
      totalBytes = totalBytes ?? buf.length;
      hash.update(buf);
      await writeChunk(buf);
      onProgress?.({
        stage: 'downloading',
        bytesDownloaded,
        totalBytes,
        percent: 100,
      });
    }
    await new Promise((resolveEnd, rejectEnd) => {
      if (streamError) { rejectEnd(streamError); return; }
      stream.once('error', rejectEnd);
      stream.end(resolveEnd);
    });
  } catch (error) {
    stream.destroy();
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error('Update download timed out after receiving no data. Check your internet connection and try again.');
    }
    throw error;
  }

  return { sha256: hash.digest('hex'), bytesDownloaded };
}

export function parseSha256Sums(text) {
  const entries = new Map();
  for (const rawLine of String(text || '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) continue;
    entries.set(match[2].trim(), match[1].toLowerCase());
  }
  return entries;
}

export function verifySumsSignature(sumsBytes, sigBase64Text, publicKeyPem) {
  if (!publicKeyPem || typeof publicKeyPem !== 'string' || !publicKeyPem.trim()) {
    throw new Error('One-click updates are not enabled in this build.');
  }
  const cleaned = String(sigBase64Text || '').trim();
  if (!cleaned) {
    throw new Error('Update signature file is empty.');
  }
  let sigBytes;
  try {
    sigBytes = Buffer.from(cleaned, 'base64');
  } catch {
    throw new Error('Update signature file could not be read.');
  }
  if (sigBytes.length !== 64) {
    throw new Error('Update signature check failed. The download was discarded.');
  }
  let valid = false;
  try {
    valid = cryptoVerify(null, sumsBytes, publicKeyPem, sigBytes);
  } catch {
    valid = false;
  }
  if (!valid) {
    throw new Error('Update signature check failed. The download was discarded.');
  }
  return true;
}

function writeAtomicJson(targetPath, data) {
  const dir = resolve(targetPath, '..');
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, `.pending.tmp-${process.pid}-${randomUUID().slice(0, 8)}`);
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  try {
    renameSync(tmp, targetPath);
  } catch (error) {
    rmSync(tmp, { force: true });
    throw error;
  }
}

export async function downloadAndStageUpdate({
  version,
  currentVersion = APP_VERSION,
  appDir,
  userDataDirectory = userDataDir(),
  publicKey,
  fetchFn = globalThis.fetch,
  onProgress,
  maxZipBytes = MAX_ZIP_BYTES,
  metaTimeoutMs = DEFAULT_META_TIMEOUT_MS,
  zipInactivityMs = DEFAULT_ZIP_INACTIVITY_MS,
} = {}) {
  if (!publicKey || typeof publicKey !== 'string' || !publicKey.trim()) {
    throw new Error('One-click updates are not enabled in this build.');
  }
  if (typeof fetchFn !== 'function') {
    throw new Error('Download client is not available.');
  }
  if (!appDir || typeof appDir !== 'string' || !appDir.trim()) {
    throw new Error('Application folder could not be determined.');
  }

  const assets = releaseAssetUrls(version);
  if (!isNewerVersion(assets.version, currentVersion)) {
    throw new Error(`Version v${assets.version} is not newer than the running version (v${currentVersion}).`);
  }

  const updatesDir = join(resolve(userDataDirectory), 'updates');
  const versionDir = join(updatesDir, assets.version);
  const pendingPath = join(updatesDir, 'pending.json');
  const finalZipPath = join(versionDir, assets.zipName);
  const tmpZipPath = join(versionDir, `.${assets.zipName}.part-${randomUUID().slice(0, 8)}`);
  const userAgent = `Jackalope/${currentVersion}`;

  mkdirSync(versionDir, { recursive: true });

  try {
    onProgress?.({ stage: 'verifying', bytesDownloaded: 0, totalBytes: null, percent: null });

    // 1. Download SHA256SUMS.txt and SHA256SUMS.sig
    const sumsRes = await fetchWithAllowedRedirects(assets.sumsUrl, { fetchFn, timeoutMs: metaTimeoutMs, userAgent });
    if (sumsRes.status === 404) {
      throw new Error('This release is missing its checksum file (SHA256SUMS.txt), so it cannot be verified.');
    }
    if (!sumsRes.ok) {
      throw new Error(`Could not download the release checksum file (HTTP ${sumsRes.status}).`);
    }
    const sumsBytes = await readResponseBytes(sumsRes, MAX_META_BYTES, 'SHA256SUMS.txt');

    const sigRes = await fetchWithAllowedRedirects(assets.sigUrl, { fetchFn, timeoutMs: metaTimeoutMs, userAgent });
    if (sigRes.status === 404) {
      throw new Error('This release is missing its signature file (SHA256SUMS.sig), so it cannot be verified.');
    }
    if (!sigRes.ok) {
      throw new Error(`Could not download the release signature file (HTTP ${sigRes.status}).`);
    }
    const sigBytes = await readResponseBytes(sigRes, MAX_META_BYTES, 'SHA256SUMS.sig');

    // 2. Verify Ed25519 signature over the exact bytes of SHA256SUMS.txt
    verifySumsSignature(sumsBytes, sigBytes.toString('utf8'), publicKey);

    // 3. Parse signed checksum for the target ZIP
    const sums = parseSha256Sums(sumsBytes.toString('utf8'));
    const expectedSha256 = sums.get(assets.zipName);
    if (!expectedSha256) {
      throw new Error(`The signed checksum list does not include ${assets.zipName}.`);
    }

    // 4. Download the ZIP while hashing, enforcing the 300 MB cap and 60 s inactivity timeout
    onProgress?.({ stage: 'downloading', bytesDownloaded: 0, totalBytes: null, percent: 0 });
    const zipAbort = new AbortController();
    let inactivityTimer;
    const resetInactivity = () => {
      clearTimeout(inactivityTimer);
      inactivityTimer = setTimeout(() => zipAbort.abort(new DOMException('Inactivity timeout', 'TimeoutError')), zipInactivityMs);
    };
    resetInactivity();
    let actualSha256;
    try {
      const zipRes = await fetchWithAllowedRedirects(assets.zipUrl, {
        fetchFn,
        signal: zipAbort.signal,
        userAgent,
      });
      resetInactivity();
      if (!zipRes.ok) {
        throw new Error(`Could not download ${assets.zipName} (HTTP ${zipRes.status}).`);
      }
      ({ sha256: actualSha256 } = await streamZipAndHash(zipRes, tmpZipPath, {
        maxBytes: maxZipBytes,
        onProgress,
        resetInactivity,
      }));
    } finally {
      clearTimeout(inactivityTimer);
    }

    // 5. Verify ZIP SHA-256 against the signed checksum
    onProgress?.({ stage: 'verifying', bytesDownloaded: null, totalBytes: null, percent: 100 });
    const expectedBuf = Buffer.from(expectedSha256, 'utf8');
    const actualBuf = Buffer.from(actualSha256, 'utf8');
    if (expectedBuf.length !== actualBuf.length || !timingSafeEqual(expectedBuf, actualBuf)) {
      throw new Error('Update checksum check failed. The downloaded file may be corrupted or tampered and was deleted.');
    }

    // 6. Move verified ZIP into place and write pending.json
    if (existsSync(finalZipPath)) rmSync(finalZipPath, { force: true });
    renameSync(tmpZipPath, finalZipPath);

    const pending = {
      version: assets.version,
      zip: resolve(finalZipPath),
      sha256: actualSha256,
      appDir: resolve(appDir),
    };
    writeAtomicJson(pendingPath, pending);
    return pending;
  } catch (error) {
    rmSync(tmpZipPath, { force: true });
    rmSync(versionDir, { recursive: true, force: true });
    throw error;
  }
}
