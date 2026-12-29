import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checkGate, listGateTasks, receiptView, startGate, askGate, confirmMoved, gateRecordPath } from '../src/gate.mjs';
import { appSigner } from '../src/app-seal.mjs';
import { removeTempSync } from './remove-temp.mjs';

const DAMAGE = ['{not json', '', 'null', '[]', '{"approvals":null}', '{"review":{},"reviews":[null]}', '{"reviews":"x"}', '{"ask":5}'];

test('a damaged task record is reported, not a crash, and is left as it was', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'jk-damaged-'));
  t.after(() => removeTempSync(root));
  mkdirSync(join(root, '.agent', 'tasks'), { recursive: true });
  writeFileSync(join(root, '.agent', 'tasks', 'a.md'), 'Path: small\nBuilder: codex\nStage: build done x\n');
  startGate(root, 'a');
  const file = gateRecordPath(root, 'a');
  for (const text of DAMAGE) {
    writeFileSync(file, text);
    const gate = checkGate(root, 'a');
    assert.equal(gate.ok, false, text);
    assert.match(gate.reasons.join('\n'), /task record is damaged/, text);
    assert.equal(listGateTasks(root)[0].gate.ok, false);
    assert.match(receiptView(root, 'a').text, /task record is damaged/);
    assert.throws(() => askGate(root, 'b', { by: 'grok' }), /--asked/);
    assert.equal(confirmMoved(root, { confirmed: true, signer: appSigner(root) }).ok, false);
    assert.equal(readFileSync(file, 'utf8'), text);
  }
});
