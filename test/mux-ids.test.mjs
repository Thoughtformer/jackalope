import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/mux/cli.mjs';
import { envelopePath, failureReportPath, validateEnvelope, writeEnvelope } from '../src/mux/envelope.mjs';
import { storePacket } from '../src/mux/handoff.mjs';
import { readFailureReport } from '../src/mux/ledger.mjs';

const task = { type: 'Fix', goal: 'Fix a thing', acceptance: ['checks pass'], stop_when: 'done' };

test('task and parent IDs cannot escape the project through CLI or direct APIs', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'mux-ids-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  await mkdir(project);
  const bad = path.join('..', '..', '..', 'outside');
  for (const id of [bad, '../outside', '..\\outside', '/absolute', 'C:\\outside', '.', '..', '', 42]) {
    assert.equal(validateEnvelope({ ...task, id }).valid, false, `task id ${id}`);
    assert.equal(validateEnvelope({ ...task, id: 'safe', parent: id }).valid, false, `parent id ${id}`);
  }
  assert.throws(() => envelopePath(project, bad), /invalid.*id/i);
  assert.throws(() => failureReportPath(project, bad), /invalid.*id/i);
  await assert.rejects(writeEnvelope(project, { ...task, id: bad }), /invalid.*id/i);
  await assert.rejects(writeEnvelope(project, { ...task, id: 'safe', parent: bad }), /invalid.*id/i);
  await assert.rejects(storePacket(project, bad, 'reviewer', 'packet'), /invalid.*id/i);
  await assert.rejects(storePacket(project, 'safe', bad, 'packet'), /invalid.*id/i);
  await mkdir(path.join(root, 'outside'), { recursive: true });
  await writeFile(path.join(root, 'outside', 'failure.md'), 'private');
  await assert.rejects(readFailureReport(project, bad), /invalid.*id/i);
  const errors = [];
  const code = await runCli(['task', '--id', bad, '--type', 'Fix', '--goal', 'test', '--acceptance', 'ok', '--stop-when', 'done', '--dry-run'], { cwd: project, stdout: () => {}, stderr: (line) => errors.push(line) });
  assert.equal(code, 1);
  assert.match(errors.join('\n'), /invalid.*id/i);
  await assert.rejects(readFile(path.join(root, 'outside', 'envelope.md')), { code: 'ENOENT' });
});

test('existing ID formats remain accepted and stored in the project', async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'mux-valid-id-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const id of ['20261130-1412-fix-overflow', 'fix_alpha-2']) {
    const written = await writeEnvelope(root, { ...task, id, parent: '20261130-1300-prior-attempt' });
    assert.equal(written.path, path.join(root, '.agent', 'tasks', id, 'envelope.md'));
    assert.match(await readFile(written.path, 'utf8'), new RegExp(`id: ${id}`));
    assert.ok((await storePacket(root, id, 'claude-reviewer', 'packet')).startsWith(path.join(root, '.agent', 'handoffs', id)));
  }
});
