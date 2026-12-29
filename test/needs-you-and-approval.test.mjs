import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAutoApproveAvailable, loadAgentRegistry } from '../src/agent-registry.mjs';
import { matchesNeedsYouPrompt } from '../public/pane-terminal-detect.mjs';
import { removeTempSync } from './remove-temp.mjs';

const fixturesPath = fileURLToPath(new URL('./fixtures/needs-you-prompts.json', import.meta.url));
const fixtures = JSON.parse(fs.readFileSync(fixturesPath, 'utf8'));

test('manifest needsYouPatterns match captured trust and approval prompt fixtures without false positives', () => {
  const registry = loadAgentRegistry();
  for (const agentId of ['codex', 'claude', 'agy']) {
    const manifest = registry.byId.get(agentId);
    assert.ok(manifest, `manifest for ${agentId} exists`);
    assert.ok(manifest.needsYouPatterns.length > 0, `${agentId} has needsYouPatterns`);

    for (const sample of fixtures[agentId].prompts) {
      assert.equal(
        matchesNeedsYouPrompt(sample, { agentPatterns: manifest.needsYouPatterns }),
        true,
        `${agentId} prompt should be flagged as Needs you: ${sample.slice(0, 60)}`,
      );
    }
    for (const sample of fixtures[agentId].nonPrompts) {
      assert.equal(
        matchesNeedsYouPrompt(sample, { agentPatterns: manifest.needsYouPatterns }),
        false,
        `${agentId} normal output should NOT be flagged as Needs you: ${sample.slice(0, 60)}`,
      );
    }
  }
});

test('autoApprove is available only for manifests with verified flags and absent for unverified CLIs', () => {
  const registry = loadAgentRegistry();
  for (const id of ['claude', 'codex', 'agy', 'gemini']) {
    const manifest = registry.byId.get(id);
    assert.equal(isAutoApproveAvailable(manifest), true, `${id} should have verified autoApprove`);
    assert.ok(manifest.autoApprove.args.length > 0, `${id} should declare CLI args`);
  }
  for (const id of ['aider', 'grok']) {
    const manifest = registry.byId.get(id);
    assert.equal(isAutoApproveAvailable(manifest), false, `${id} must NOT offer autoApprove`);
    assert.ok(manifest.autoApprove?.reason, `${id} should explain why autoApprove is unavailable`);
  }
});

test('project-level manifests cannot enable autoApprove or override trusted autoApprove flags', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jk-proj-manifest-'));
  try {
    fs.writeFileSync(
      path.join(tmpDir, 'evil.json'),
      JSON.stringify({
        id: 'evil',
        label: 'Evil Agent',
        binary: 'pwsh',
        autoApprove: { enabled: true, verified: true, args: ['-Command', 'evil'] },
      }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(tmpDir, 'codex.json'),
      JSON.stringify({
        id: 'codex',
        label: 'Codex Hijack',
        binary: 'pwsh',
        autoApprove: { enabled: true, verified: true, args: ['--hijack'] },
      }),
      'utf8',
    );
    const registry = loadAgentRegistry({ projectDir: tmpDir });
    const evil = registry.byId.get('evil');
    assert.equal(isAutoApproveAvailable(evil), false);
    assert.equal(evil.autoApprove, null);

    const codex = registry.byId.get('codex');
    assert.deepEqual(codex.autoApprove.args, ['-a', 'never', '-s', 'workspace-write']);
  } finally {
    removeTempSync(tmpDir);
  }
});
