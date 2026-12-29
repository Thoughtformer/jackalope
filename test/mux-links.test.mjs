import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { writeEnvelope } from '../src/mux/envelope.mjs';
import { storePacket } from '../src/mux/handoff.mjs';
import { readFailureReport } from '../src/mux/ledger.mjs';
import { removeTemp } from './remove-temp.mjs';

const task = { type: 'Fix', goal: 'Fix a thing', acceptance: ['checks pass'], stop_when: 'done' };

test('junctions inside the project cannot redirect envelope, packet, or failure-report paths outside it', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(path.join(tmpdir(), 'mux-links-'));
  t.after(() => removeTemp(root));
  const project = path.join(root, 'project');
  const outside = path.join(root, 'outside');
  await mkdir(project);
  await mkdir(outside);
  await writeFile(path.join(outside, 'failure.md'), 'secret');

  await mkdir(path.join(project, '.agent'), { recursive: true });
  await symlink(outside, path.join(project, '.agent', 'tasks'), 'junction');
  await assert.rejects(writeEnvelope(project, { ...task, id: 'safe-task' }), /outside|escape|project/i);
  await assert.rejects(readFile(path.join(outside, 'safe-task', 'envelope.md')), { code: 'ENOENT' });
  await assert.rejects(readFailureReport(project, 'safe-task'), /outside|escape|project/i);

  await symlink(outside, path.join(project, '.agent', 'handoffs'), 'junction');
  await assert.rejects(storePacket(project, 'safe-task', 'reviewer', 'packet'), /outside|escape|project/i);
  await assert.rejects(readFile(path.join(outside, 'safe-task', '1-reviewer.packet.md')), { code: 'ENOENT' });
});
