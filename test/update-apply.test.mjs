import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const csc = join(process.env.WINDIR ?? 'C:/Windows', 'Microsoft.NET/Framework64/v4.0.30319/csc.exe');
const available = process.platform === 'win32' && existsSync(csc);
const root = available ? mkdtempSync(join(tmpdir(), 'jackalope test é ')) : '';
const helper = join(root, 'helper.exe');
const locker = join(root, 'locker.exe');
const source = resolve('desktop/UpdateApply.cs');

function compile(out, input, extra = []) {
  execFileSync(csc, ['/nologo', '/target:exe', `/out:${out}`, ...extra, input], { stdio: 'pipe' });
}
if (available) {
  const harness = join(root, 'Harness.cs');
  writeFileSync(harness, `using System; static class ThemedIcon { public static string GetUserDataDir(string value, string other) { return value; } } static class Harness { static void Main(string[] a) { UpdateApply.Run(a[0], 0, false); } }`);
  execFileSync(csc, ['/nologo', '/target:exe', '/main:Harness', `/out:${helper}`, '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Web.Extensions.dll', '/reference:System.IO.Compression.dll', '/reference:System.IO.Compression.FileSystem.dll', source, harness]);
  const lockSource = join(root, 'Locker.cs');
  writeFileSync(lockSource, 'using System.IO; using System.Threading; class Locker { static void Main(string[] a) { using (var x = new FileStream(a[0], FileMode.Open, FileAccess.Read, FileShare.Read)) using (var y = new FileStream(a[1], FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { File.WriteAllText(a[2], "ready"); Thread.Sleep(30000); } } }');
  compile(locker, lockSource);
}

function appExe(dir, name, mode) {
  const code = join(dir, `${name}.cs`), exe = join(dir, `${name}.exe`);
  writeFileSync(code, `using System; using System.IO; using System.Threading; class App { static void Main(string[] a) { ${mode === 'slow' ? 'Thread.Sleep(20000);' : mode === 'waiting' ? 'Thread.Sleep(3000);' : ''} if(a.Length == 2 && a[0] == "--update-marker" ${mode === 'fail' ? '&& false' : ''}) File.WriteAllText(a[1], "ready"); } }`);
  compile(exe, code);
  return readFileSync(exe);
}
function setup(mode = 'ok', count = 0, escape = false) {
  const area = mkdtempSync(join(root, 'case é '));
  const user = join(area, 'user data'), updates = join(user, 'updates'), app = join(area, 'old app'), stage = join(area, 'package');
  for (const d of [updates, app, stage, join(app, '.jackalope', 'desktop-workbench'), join(app, '.jackalope', 'chat-profiles')]) mkdirSync(d, { recursive: true });
  const old = appExe(area, 'old', 'ok');
  const updated = appExe(area, 'new', mode);
  writeFileSync(join(app, 'Jackalope.Desktop.exe'), old);
  writeFileSync(join(app, 'old.txt'), 'old release');
  writeFileSync(join(app, 'shared.bin'), 'unchanged runtime');
  writeFileSync(join(app, 'release-manifest.json'), JSON.stringify({ version: '1.0.0', files: ['Jackalope.Desktop.exe', 'old.txt', 'shared.bin'] }));
  writeFileSync(join(app, '.jackalope', 'project.txt'), 'keep this project');
  writeFileSync(join(app, '.jackalope', 'desktop-workbench', 'locked.db'), 'browser profile');
  writeFileSync(join(app, '.jackalope', 'chat-profiles', 'profile.db'), 'chat profile');
  writeFileSync(join(stage, 'Jackalope.Desktop.exe'), updated);
  writeFileSync(join(stage, 'new.txt'), 'new release');
  writeFileSync(join(stage, 'shared.bin'), 'unchanged runtime');
  const files = ['Jackalope.Desktop.exe', 'new.txt', 'shared.bin'];
  for (let i = 0; i < count; i++) { const name = `large-${String(i).padStart(3, '0')}.bin`; writeFileSync(join(stage, name), Buffer.alloc(1024 * 1024, i)); files.push(name); }
  writeFileSync(join(stage, 'release-manifest.json'), JSON.stringify({ version: '2.0.0', files }));
  const zip = join(updates, 'release.zip');
  const createZip = 'Add-Type -AssemblyName System.IO.Compression.FileSystem; [IO.Compression.ZipFile]::CreateFromDirectory($env:TEST_STAGE, $env:TEST_ZIP); if ($env:TEST_ESCAPE -eq "1") { $z=[IO.Compression.ZipFile]::Open($env:TEST_ZIP, [IO.Compression.ZipArchiveMode]::Update); $e=$z.CreateEntry("../escape.txt"); $s=$e.Open(); $s.WriteByte(65); $s.Dispose(); $z.Dispose() }';
  execFileSync('pwsh', ['-NoProfile', '-Command', createZip], { env: { ...process.env, TEST_STAGE: stage, TEST_ZIP: zip, TEST_ESCAPE: escape ? '1' : '0' } });
  const pending = join(updates, 'pending.json');
  writeFileSync(pending, JSON.stringify({ version: '2.0.0', zip, sha256: createHash('sha256').update(readFileSync(zip)).digest('hex'), appDir: app }));
  return { area, user, updates, app, pending, zip, old, updated };
}
function run(f) { return execFileSync(helper, [f.pending], { env: { ...process.env, JACKALOPE_USER_DATA_DIR: f.user }, timeout: 30000 }); }
async function withLocks(f, action) {
  const ready = join(f.area, 'locks-ready');
  const child = spawn(locker, [join(f.app, 'shared.bin'), join(f.app, '.jackalope', 'desktop-workbench', 'locked.db'), ready]);
  try {
    const start = Date.now();
    while (!existsSync(ready) && child.exitCode === null && Date.now() - start < 5000) await new Promise((r) => setTimeout(r, 10));
    assert.ok(existsSync(ready), 'file locks acquired');
    await action();
  } finally { child.kill(); }
}
function oldIntact(f) {
  assert.deepEqual(readFileSync(join(f.app, 'Jackalope.Desktop.exe')), f.old);
  assert.equal(readFileSync(join(f.app, 'old.txt'), 'utf8'), 'old release');
  assert.equal(readFileSync(join(f.app, '.jackalope', 'project.txt'), 'utf8'), 'keep this project');
}

test('real helper applies a release, preserves state and removes obsolete files', { skip: !available }, () => {
  const f = setup(); mkdirSync(join(f.updates, 'backup-obsolete', 'old'), { recursive: true }); mkdirSync(join(f.updates, 'stage-interrupted')); run(f);
  assert.deepEqual(readFileSync(join(f.app, 'Jackalope.Desktop.exe')), f.updated);
  assert.equal(readFileSync(join(f.app, 'new.txt'), 'utf8'), 'new release');
  assert.equal(existsSync(join(f.app, 'old.txt')), false);
  assert.equal(readFileSync(join(f.app, '.jackalope', 'project.txt'), 'utf8'), 'keep this project');
  assert.equal(existsSync(f.zip), false);
  assert.equal(existsSync(f.pending), false);
  assert.equal(readdirSync(f.updates).some((name) => name.startsWith('stage-')), false);
  assert.equal(existsSync(join(f.updates, 'backup-obsolete')), false);
  const backupRoot = join(f.updates, 'backup-1.0.0');
  assert.equal(readdirSync(backupRoot).length, 1);
  const state = join(backupRoot, readdirSync(backupRoot)[0], 'state');
  assert.equal(existsSync(join(state, 'desktop-workbench')), false);
  assert.equal(existsSync(join(state, 'chat-profiles')), false);
  assert.equal(readFileSync(join(state, 'project.txt'), 'utf8'), 'keep this project');
});
test('corrupt ZIP is rejected without touching the old release', { skip: !available }, () => {
  const f = setup(); writeFileSync(f.zip, 'corrupt'); run(f); oldIntact(f);
});
test('escaping ZIP entries are rejected', { skip: !available }, () => {
  const f = setup('ok', 0, true); run(f); oldIntact(f);
  assert.equal(existsSync(join(f.area, 'escape.txt')), false);
  assert.equal(readdirSync(f.updates).some((name) => name.startsWith('stage-')), false);
});
test('unchanged locked runtime and locked browser profile do not block apply or rollback', { skip: !available }, async () => {
  for (const mode of ['ok', 'fail']) {
    const f = setup(mode);
    await withLocks(f, () => {
      run(f);
      assert.equal(readFileSync(join(f.app, 'shared.bin'), 'utf8'), 'unchanged runtime');
      assert.equal(existsSync(join(f.updates, 'journal.json')), false);
      if (mode === 'ok') assert.deepEqual(readFileSync(join(f.app, 'Jackalope.Desktop.exe')), f.updated);
      else oldIntact(f);
    });
  }
});
test('a second helper exits without restoring an active update', { skip: !available }, async () => {
  const f = setup('waiting');
  const child = spawn(helper, [f.pending], { env: { ...process.env, JACKALOPE_USER_DATA_DIR: f.user } });
  try {
    const start = Date.now();
    while (!existsSync(join(f.updates, 'journal.json')) && child.exitCode === null && Date.now() - start < 10000) await new Promise((r) => setTimeout(r, 10));
    assert.ok(existsSync(join(f.updates, 'journal.json')));
    const before = Date.now();
    run(f);
    assert.ok(Date.now() - before < 2000, 'second helper should exit immediately');
    assert.ok(existsSync(join(f.updates, 'journal.json')), 'active update must not be restored');
    await new Promise((resolve) => child.once('exit', resolve));
    assert.deepEqual(readFileSync(join(f.app, 'Jackalope.Desktop.exe')), f.updated);
    assert.equal(existsSync(join(f.updates, 'journal.json')), false);
  } finally { if (child.exitCode === null) child.kill(); }
});
test('failed new version restores the old release', { skip: !available }, () => {
  const f = setup('fail'); run(f); oldIntact(f);
  assert.equal(existsSync(join(f.app, 'new.txt')), false);
  assert.equal(existsSync(join(f.updates, 'journal.json')), false);
});
test('interrupted replacement is recovered by the next helper', { skip: !available }, async () => {
  const f = setup('slow', 100);
  const child = spawn(helper, [f.pending], { env: { ...process.env, JACKALOPE_USER_DATA_DIR: f.user } });
  const start = Date.now();
  while (!existsSync(join(f.app, 'large-000.bin')) && child.exitCode === null && Date.now() - start < 25000) await new Promise((r) => setTimeout(r, 2));
  assert.ok(existsSync(join(f.updates, 'journal.json')), 'journal must exist during replacement');
  assert.equal(existsSync(join(f.app, 'large-099.bin')), false, 'helper must be stopped before replacement finishes');
  child.kill();
  await new Promise((resolve) => child.once('exit', resolve));
  run(f); oldIntact(f);
  assert.equal(existsSync(join(f.app, 'large-000.bin')), false);
});
