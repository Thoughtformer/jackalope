import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';

const windows = { skip: process.platform !== 'win32' };

/** Runs a PowerShell stand-in for the desktop app that takes ownership of `pid`, then does `then`. */
function owner(pid, then) {
  const script = `$ErrorActionPreference = 'Stop'; Add-Type -Path $env:SOURCE; $c = New-Object ChatProcess ${pid}; Write-Output "running=$($c.Running)"; ${then}`;
  return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], {
    windowsHide: true, stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, SOURCE: resolve('desktop/ChatProcess.cs') },
  });
}

async function browserStandIn(t) {
  const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });
  t.after(() => child.kill());
  await once(child, 'spawn');
  return { child, ended: once(child, 'exit').then(() => true) };
}

const within = (promise, ms) => Promise.race([promise, new Promise((done) => setTimeout(done, ms, false).unref())]);

test('a chat browser ends with the chat', windows, async (t) => {
  const { child, ended } = await browserStandIn(t);
  const app = owner(child.pid, '$c.Kill(); if (-not $c.WaitForExit(5000)) { exit 3 }');
  const [line] = await once(app.stdout, 'data');
  assert.match(String(line), /running=True/);
  assert.equal(await within(ended, 10_000), true);
  assert.equal((app.exitCode ?? (await once(app, 'exit'))[0]), 0);
});

test('a chat browser ends when Jackalope is stopped without warning', windows, async (t) => {
  const { child, ended } = await browserStandIn(t);
  const app = owner(child.pid, 'Start-Sleep 60');
  t.after(() => app.kill());
  await once(app.stdout, 'data');
  assert.equal(child.exitCode, null);
  app.kill('SIGKILL');
  assert.equal(await within(ended, 10_000), true);
});

test('the glow angle is not passed down to every terminal cell in the pane', () => {
  assert.match(readFileSync('public/style.css', 'utf8'), /@property --flow-turn \{[^}]*inherits: false/);
});
