// Fails when a tracked file looks like a secret, a key, an environment file or a build artifact.
// Zero dependencies: it reuses the same secret rules the app applies to agent output.
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { scanSecrets } from '../src/guards.mjs';

const FORBIDDEN_NAME = /(^|\/)\.env(\..*)?$|\.(exe|dll|zip|pfx|p12|pem|key)$/i;
const ALLOWED_NAME = /(^|\/)\.env\.example$/i;
// Tests hold deliberately fake keys to exercise redaction; vendored files are not ours.
// GitHub's native secret scanning covers real provider keys everywhere, tests included.
const SKIP_SCAN = /^(public\/vendor\/|\.git\/|test\/)/;
// `secret-assignment` is a heuristic that matches ordinary code such as `token = value`.
const IGNORED_KINDS = new Set(['secret-assignment']);
const MAX_SCAN_BYTES = 1024 * 1024;

export function forbiddenFiles(paths) {
  return paths.filter((path) => FORBIDDEN_NAME.test(path) && !ALLOWED_NAME.test(path));
}

export function looksBinary(buffer) {
  return buffer.subarray(0, 8000).includes(0);
}

export function scanTrackedFile(path, buffer) {
  if (SKIP_SCAN.test(path) || buffer.length > MAX_SCAN_BYTES || looksBinary(buffer)) return [];
  return scanSecrets(buffer.toString('utf8')).filter((finding) => !IGNORED_KINDS.has(finding.kind)).map((finding) => ({ path, ...finding }));
}

export function trackedFiles(cwd = process.cwd()) {
  const out = execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.split('\0').filter(Boolean);
}

export function checkHygiene(paths, read = (path) => readFileSync(path)) {
  const problems = forbiddenFiles(paths).map((path) => `${path}: files of this type must not be committed`);
  for (const path of paths) {
    let buffer;
    try {
      if (!statSync(path).isFile()) continue;
      buffer = read(path);
    } catch { continue; }
    for (const finding of scanTrackedFile(path, buffer)) {
      problems.push(`${finding.path}: looks like a secret (${finding.kind}, starts ${finding.preview})`);
    }
  }
  return problems;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const problems = checkHygiene(trackedFiles());
  if (problems.length) {
    console.error(`Repository hygiene check failed (${problems.length}):\n${problems.map((line) => `  ${line}`).join('\n')}`);
    process.exit(1);
  }
  console.log('Repository hygiene check passed.');
}
