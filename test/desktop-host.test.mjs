import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { test } from 'node:test';

function desktopExePath() {
  const pointer = resolve('output/desktop/current.txt');
  if (!existsSync(pointer)) return null;
  const folder = readFileSync(pointer, 'utf8').trim();
  const exe = resolve('output/desktop', folder, 'Jackalope.Desktop.exe');
  return existsSync(exe) ? exe : null;
}

test('desktop host IsApiUri and IsAllowedExplorerPath enforce navigation and Range scoping', (t) => {
  if (process.platform !== 'win32') return t.skip('Desktop host is Windows-only.');
  const exe = desktopExePath();
  if (!exe) return t.skip('Jackalope.Desktop.exe not built yet.');

  const dir = mkdtempSync(join(tmpdir(), 'jackalope-host-test-'));
  const ws = join(dir, 'ws');
  const rangeB = join(dir, 'range-b');
  const outside = join(dir, 'outside');
  mkdirSync(join(ws, '.jackalope'), { recursive: true });
  mkdirSync(rangeB, { recursive: true });
  mkdirSync(outside, { recursive: true });
  writeFileSync(
    join(ws, '.jackalope', 'layout.json'),
    JSON.stringify({ schemaVersion: 1, ranges: [{ id: 'r1', root: rangeB }] }),
    'utf8',
  );

  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 4 }));

  const script = `
    $asm = [System.Reflection.Assembly]::LoadFrom($env:HOST_EXE)
    $t = $asm.GetType('WorkbenchHost')
    $flags = [System.Reflection.BindingFlags]'NonPublic,Static'
    $isApi = $t.GetMethod('IsApiUri', $flags)
    $isAllowed = $t.GetMethod('IsAllowedExplorerPath', $flags)
    $quote = $t.GetMethod('Quote', $flags)
    $res = @{
      apiBlocked = [bool]$isApi.Invoke($null, [object[]]@('http://127.0.0.1:4177/api/terminal-image?path=x'))
      apiCaseBlocked = [bool]$isApi.Invoke($null, [object[]]@('http://127.0.0.1:4177/API/control'))
      rootAllowed = [bool]$isApi.Invoke($null, [object[]]@('http://127.0.0.1:4177/'))
      wsAllowed = [bool]$isAllowed.Invoke($null, [object[]]@([string]$env:WS, [string](Join-Path $env:WS 'sub\\file.txt')))
      rangeAllowed = [bool]$isAllowed.Invoke($null, [object[]]@([string]$env:WS, [string](Join-Path $env:RANGE_B 'nested.txt')))
      outsideBlocked = [bool]$isAllowed.Invoke($null, [object[]]@([string]$env:WS, [string](Join-Path $env:OUTSIDE 'secret.txt')))
      traversalBlocked = [bool]$isAllowed.Invoke($null, [object[]]@([string]$env:WS, [string](Join-Path $env:WS '..\\outside\\secret.txt')))
      quoteRoot = [string]$quote.Invoke($null, [object[]]@('C:\\'))
    }
    $res | ConvertTo-Json -Compress
  `;

  const out = execFileSync('powershell.exe', ['-NoProfile', '-Command', script], {
    encoding: 'utf8',
    env: { ...process.env, HOST_EXE: exe, WS: ws, RANGE_B: rangeB, OUTSIDE: outside },
  }).trim();
  const result = JSON.parse(out);
  assert.equal(result.apiBlocked, true);
  assert.equal(result.apiCaseBlocked, true);
  assert.equal(result.rootAllowed, false);
  assert.equal(result.wsAllowed, true);
  assert.equal(result.rangeAllowed, true);
  assert.equal(result.outsideBlocked, false);
  assert.equal(result.traversalBlocked, false);
  assert.equal(result.quoteRoot, '"C:\\\\"');
});
