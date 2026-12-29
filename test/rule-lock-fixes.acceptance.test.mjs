import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, parse, relative } from 'node:path';
import { deflateSync } from 'node:zlib';
import { test } from 'node:test';
import * as gate from '../src/gate.mjs';
import { removeTempSync } from './remove-temp.mjs';

const ID = 'fixes';
const baseConfig = 'verify_command = ["node", "-e", "process.exit(1)"]\nagents = ["claude", "codex", "agy"]\n[team]\nenabled = true\norchestrator = "claude"\nbuilder = "codex"\nreviewer = "agy"\n[team.routes]\nfrontend = ["claude"]\n';
const plan = '# Task fixes\nPath: small\nBuilder: codex\nRisk: low\nOwned paths: src/**\nacceptance_paths: test/notes.md\nexercise_command: ["node", "-e", "process.exit(1)"]\nStage: scope | done | scoped\nStage: build | done | built\nStage: verify | done | verified\nStage: review | done | reviewed\n';
const pass = async () => ({ ran: true, passed: true, exitCode: 0, command: 'verify', output: 'ok' });

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'jk-lock-fixes-'));
  for (const directory of ['.agent/tasks', 'src', 'test']) mkdirSync(join(root, directory), { recursive: true });
  writeFileSync(join(root, 'jackalope.toml'), baseConfig);
  writeFileSync(join(root, '.agent/tasks', `${ID}.md`), plan);
  writeFileSync(join(root, 'src/app.mjs'), 'export const value = 1;\n');
  writeFileSync(join(root, 'test/notes.md'), 'Manual acceptance notes.\n');
  t.after(() => removeTempSync(root));
  return root;
}

function replace(path, before, after) {
  const text = readFileSync(path, 'utf8');
  assert.ok(text.includes(before));
  writeFileSync(path, text.replace(before, after));
}

// Create a tiny tracked fixture without executing any Git write commands.
function trackedFixture(root) {
  const git = join(root, '.git');
  mkdirSync(join(git, 'objects'), { recursive: true });
  mkdirSync(join(git, 'refs/heads'), { recursive: true });
  mkdirSync(join(root, 'docs'), { recursive: true });
  const original = Buffer.from('original\n');
  function object(type, data) {
    const raw = Buffer.concat([Buffer.from(`${type} ${data.length}\0`), data]);
    const hash = createHash('sha1').update(raw).digest('hex');
    mkdirSync(join(git, 'objects', hash.slice(0, 2)), { recursive: true });
    writeFileSync(join(git, 'objects', hash.slice(0, 2), hash.slice(2)), deflateSync(raw));
    return hash;
  }
  const blob = object('blob', original);
  const subtree = object('tree', Buffer.concat([Buffer.from('100644 shared.md\0'), Buffer.from(blob, 'hex')]));
  const tree = object('tree', Buffer.concat([Buffer.from('40000 docs\0'), Buffer.from(subtree, 'hex')]));
  const commit = object('commit', Buffer.from(`tree ${tree}\nauthor Test <test@example.com> 1700000000 +0000\ncommitter Test <test@example.com> 1700000000 +0000\n\nfixture\n`));
  writeFileSync(join(git, 'HEAD'), `${commit}\n`);
  writeFileSync(join(git, 'config'), '[core]\nrepositoryformatversion = 0\nbare = false\n');
  const name = Buffer.from('docs/shared.md');
  const entry = Buffer.alloc(Math.ceil((62 + name.length + 1) / 8) * 8);
  entry.writeUInt32BE(0o100644, 24); entry.writeUInt32BE(original.length, 36);
  Buffer.from(blob, 'hex').copy(entry, 40); entry.writeUInt16BE(name.length, 60); name.copy(entry, 62);
  const header = Buffer.alloc(12); header.write('DIRC'); header.writeUInt32BE(2, 4); header.writeUInt32BE(1, 8);
  const index = Buffer.concat([header, entry]);
  writeFileSync(join(git, 'index'), Buffer.concat([index, createHash('sha1').update(index).digest()]));
  writeFileSync(join(root, 'docs/shared.md'), 'changed by another task\n');
  const status = spawnSync('git', ['diff', '--name-only', 'HEAD'], { cwd: root, encoding: 'utf8', windowsHide: true });
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /docs\/shared\.md/);
}

test('a root on another Windows drive keeps its lock outside the project', { skip: process.platform !== 'win32' }, () => {
  assert.equal(typeof gate.lockPath, 'function', 'export lockPath for a pure cross-drive check');
  const tempDrive = parse(tmpdir()).root[0].toUpperCase();
  const otherDrive = tempDrive === 'Z' ? 'Y' : 'Z';
  const otherRoot = `${otherDrive}:\\jackalope-unmounted-project`;
  const lock = gate.lockPath(otherRoot, ID);
  const homeLocks = join(homedir(), '.jackalope', 'locks');
  assert.ok(!relative(homeLocks, lock).startsWith('..'), 'cross-drive lock belongs under home');
  assert.ok(!lock.toLowerCase().startsWith(otherRoot.toLowerCase()), 'lock is not inside the other-drive project');
});

test('approving removal locks the rule as removed until another approval', async (t) => {
  const root = fixture(t), task = join(root, '.agent/tasks', `${ID}.md`);
  gate.startGate(root, ID);
  replace(task, 'acceptance_paths: test/notes.md\n', '');
  const { appSigner } = await import('../src/app-seal.mjs');
  assert.equal(gate.approveRules(root, ID, { confirmed: true, signer: appSigner(root) }).ok, true);
  gate.startGate(root, ID);
  replace(task, 'Owned paths: src/**', 'Owned paths: src/**\nacceptance_paths: test/weaker.md');
  const changes = gate.listGateTasks(root).find((item) => item.id === ID).ruleChanges;
  const acceptance = changes.find((change) => /acceptance_paths/i.test(change.label));
  assert.ok(acceptance, 'restating an approved removal requires a new approval');
  assert.match(acceptance.was, /removed/i);
  assert.match(acceptance.now, /weaker\.md/i);
});

test('receipt marks frozen files that were not executed as not run', async (t) => {
  const root = fixture(t);
  gate.startGate(root, ID);
  assert.equal(gate.freezeGate(root, ID).ok, true);
  await gate.verifyGate(root, ID, { runVerify: pass, runCommand: pass });
  const receipt = gate.receiptView(root, ID).text;
  assert.match(receipt, /(?:frozen checks|notes\.md)[^\n]*not run/i);
  assert.doesNotMatch(receipt, /frozen checks:\s*PASS/i);
});

test('receipt names tracked changes outside this task even when another task owns them', (t) => {
  const root = fixture(t);
  trackedFixture(root);
  writeFileSync(join(root, '.agent/tasks/other-task.md'), '# Other task\nOwned paths: docs/**\nStage: scope | done | scoped\n');
  const receipt = gate.receiptView(root, ID).text;
  assert.match(receipt, /docs\/shared\.md/);
  assert.match(receipt, /other-task/);
});

test('team route changes show different old and new settings', (t) => {
  const root = fixture(t), config = join(root, 'jackalope.toml');
  gate.startGate(root, ID);
  replace(config, 'frontend = ["claude"]', 'frontend = ["codex"]');
  const change = gate.listGateTasks(root).find((item) => item.id === ID).ruleChanges.find(({ label }) => /team/i.test(label));
  assert.ok(change, 'route change is blocked');
  assert.notEqual(change.was, change.now);
  assert.match(change.was, /routes.*frontend.*claude/i);
  assert.match(change.now, /routes.*frontend.*codex/i);
});

test('changed test and exercise commands run but their receipt marks both unapproved', async (t) => {
  const root = fixture(t), config = join(root, 'jackalope.toml'), task = join(root, '.agent/tasks', `${ID}.md`);
  gate.startGate(root, ID);
  replace(config, 'process.exit(1)', "console.log('VERIFY_CHANGED')");
  replace(task, 'process.exit(1)', "console.log('EXERCISE_CHANGED')");
  const result = await gate.verifyGate(root, ID);
  assert.match(result.output, /VERIFY_CHANGED/);
  assert.match(result.output, /EXERCISE_CHANGED/);
  const tests = gate.receiptView(root, ID).text.split('## Tests')[1].split('## Rules')[0];
  assert.match(tests, /Test command:[^\n]*unapproved command/i);
  assert.match(tests, /Exercise command:[^\n]*unapproved command/i);
});
