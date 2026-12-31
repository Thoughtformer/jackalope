import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoRoot = fileURLToPath(new URL('..', import.meta.url));

function listMjsFiles(dir, out = []) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) listMjsFiles(full, out);
    else if (entry.isFile() && entry.name.endsWith('.mjs')) out.push(full);
  }
  return out;
}

test('every child_process spawn/execFile call in src/ and bin/ passes windowsHide: true', () => {
  const files = [
    ...listMjsFiles(join(repoRoot, 'src')),
    ...listMjsFiles(join(repoRoot, 'bin')),
  ];
  const violations = [];

  for (const file of files) {
    const content = readFileSync(file, 'utf8');
    if (!content.includes('node:child_process')) continue;
    const lines = content.split(/\r?\n/);

    // Check every spawn / spawnSync / execFile / execFileSync / execFileAsync / execute( command call
    const callRe = /\b(spawn|spawnSync|execFile|execFileSync|execFileAsync|execute)\s*\(/g;
    let match;
    while ((match = callRe.exec(content)) !== null) {
      const fnName = match[1];
      const lineIdx = content.slice(0, match.index).split(/\r?\n/).length - 1;
      const lineText = lines[lineIdx] || '';
      // Skip imports, declarations, and promisify(execFile)
      if (/^\s*import\b/.test(lineText) || /\bpromisify\s*\(/.test(lineText)) continue;
      // Skip onboard.mjs local helper `const execute = ...` (not child_process)
      if (fnName === 'execute' && !/\bpromisify\s*\(\s*execFile\s*\)/.test(content)) continue;

      // Allow the GUI chat browser launch in src/server.mjs (windowsHide: true passes SW_HIDE to Edge/Chrome)
      if (file.replace(/\\/g, '/').endsWith('/src/server.mjs') && /spawn\(executable,\s*fullArgs,/.test(lineText)) continue;
      // Firefox must open a visible window for the muse.ai sign-in (a GUI program, so no console flashes)
      if (file.replace(/\\/g, '/').endsWith('/src/onboard.mjs') && /spawn\(binary, \[url\],/.test(lineText)) continue;
      // So must the muse.ai sign-in window in a Chromium browser
      if (file.replace(/\\/g, '/').endsWith('/src/browser-signin.mjs') && /spawn\(executable, \[/.test(lineText)) continue;
      // File Explorer must open a visible window
      if (file.replace(/\\/g, '/').endsWith('/src/workbench-files.mjs') && /windowsHide: !windows/.test(lineText)) continue;
      // Inspect a window of up to 12 lines around the call for `windowsHide: true` or `options` carrying it
      const snippet = lines.slice(Math.max(0, lineIdx - 8), Math.min(lines.length, lineIdx + 12)).join('\n');
      if (!/windowsHide\s*:\s*true/.test(snippet)) {
        violations.push(`${file}:${lineIdx + 1}: ${lineText.trim()}`);
      }
    }
  }

  assert.deepEqual(violations, [], `Child process calls missing windowsHide: true:\n${violations.join('\n')}`);
});

test('desktop host and build shortcut launch hidden with no console flash', () => {
  const hostCs = readFileSync(join(repoRoot, 'desktop', 'WorkbenchHost.cs'), 'utf8');
  assert.match(hostCs, /CreateNoWindow\s*=\s*true/);
  assert.match(hostCs, /WindowStyle\s*=\s*ProcessWindowStyle\.Hidden/);

  const buildPs1 = readFileSync(join(repoRoot, 'desktop', 'build.ps1'), 'utf8');
  assert.match(buildPs1, /\/target:winexe/);
  assert.match(buildPs1, /\$shortcut\.TargetPath\s*=\s*\$program/);
  assert.match(buildPs1, /\$shortcut\.Arguments\s*=\s*''/);
});
