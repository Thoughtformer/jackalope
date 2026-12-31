// The app keeps its terminals alive after it closes, so a test run has to shut down the ones it opened.
import { spawnSync } from 'node:child_process';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { herdrExecutable } from '../src/terminal-backends.mjs';

const hc = (...args) => spawnSync(herdrExecutable(), args, { encoding: 'utf8', windowsHide: true, maxBuffer: 8e6 });

// The run gets its own temporary folder, so only terminals its tests opened are ever closed.
let run;
export function globalSetup() {
  run = realpathSync.native(mkdtempSync(join(tmpdir(), 'jk-test-run-')));
  process.env.TEMP = process.env.TMP = process.env.TMPDIR = run;
}

export function globalTeardown() {
  try {
    const inside = `${run}${sep}`.toLowerCase();
    for (const t of JSON.parse(hc('ls', '--json').stdout).terminals) {
      if (!`${t.cwd}${sep}`.toLowerCase().startsWith(inside)) continue;
      hc('kill', t.address);
      hc('rm', t.address);
    }
  } catch {}
  try { rmSync(run, { recursive: true, force: true, maxRetries: 3 }); } catch {}
}
