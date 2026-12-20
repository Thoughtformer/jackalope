import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { addAccount, listAccounts, withProcessLock } from '../src/mux/accounts.mjs';

const account = (id) => ({ id, provider: 'codex', label: id, tier: 'paid', surface: 'agent' });

test('two processes adding accounts at once lose nothing', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-accounts-'));
  const file = join(dir, 'accounts.toml');
  try {
    const script = join(dir, 'add.mjs');
    writeFileSync(script, `import { addAccount } from ${JSON.stringify(new URL('../src/mux/accounts.mjs', import.meta.url).href)};
const [file, prefix] = process.argv.slice(2);
for (let i = 0; i < 8; i += 1) await addAccount(file, { id: prefix + i, provider: 'codex', label: prefix + i, tier: 'paid', surface: 'agent' });`);
    const run = (prefix) => new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [script, file, prefix], { stdio: ['ignore', 'ignore', 'pipe'] });
      let stderr = '';
      child.stderr.on('data', (chunk) => { stderr += chunk; });
      child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(stderr || `exit ${code}`))));
    });
    await Promise.all([run('a'), run('b'), run('c')]);
    const ids = (await listAccounts(file)).map((entry) => entry.id).sort();
    assert.equal(ids.length, 24);
    assert.equal(existsSync(`${file}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a lock left by a dead process is cleared, a live one is respected, and the lock is always released', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'jk-accounts-lock-'));
  const file = join(dir, 'accounts.toml');
  try {
    writeFileSync(`${file}.lock`, JSON.stringify({ pid: 2 ** 22 + 12345, at: Date.now() }));
    await addAccount(file, account('after-crash'));
    assert.equal((await listAccounts(file)).length, 1);

    writeFileSync(`${file}.lock`, JSON.stringify({ pid: process.ppid, at: Date.now() }));
    await assert.rejects(withProcessLock(file, async () => 'never', { waitMs: 150 }), /Another Jackalope window/);
    assert.equal(existsSync(`${file}.lock`), true);
    rmSync(`${file}.lock`);

    await assert.rejects(withProcessLock(file, async () => { throw new Error('boom'); }), /boom/);
    assert.equal(existsSync(`${file}.lock`), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
