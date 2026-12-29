import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { runCli } from '../src/mux/cli.mjs';
import {
  KIT_FILES,
  applyManagedAction,
  defaultRepoKitDir,
  extractManagedBlock,
  initProject,
  inspectManagedFile,
  inspectProject,
  installKit,
  readLock,
} from '../src/mux/kit.mjs';
import { removeTemp } from './remove-temp.mjs';

async function withTempDirs(fn) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-kit-test-'));
  const kitDir = path.join(root, 'kit-store');
  const projectDir = path.join(root, 'project');
  await fs.mkdir(projectDir, { recursive: true });
  try {
    await fn({ root, kitDir, projectDir });
  } finally {
    await removeTemp(root);
  }
}

test('installKit copies all kit files including VERSION to kit store', async () => {
  await withTempDirs(async ({ kitDir }) => {
    const result = await installKit({ sourceDir: defaultRepoKitDir(), kitDir });
    assert.equal(result.version, '1');
    assert.deepEqual(result.files, KIT_FILES);
    for (const name of KIT_FILES) {
      const stat = await fs.stat(path.join(kitDir, name));
      assert.ok(stat.isFile(), `${name} should exist in kit store`);
    }
  });
});

test('initProject creates missing files, .agent scaffold, kit.lock, and asks before git exclude', async () => {
  await withTempDirs(async ({ kitDir, projectDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });
    await fs.mkdir(path.join(projectDir, '.git', 'info'), { recursive: true });

    const prompts = [];
    const declined = await initProject(projectDir, {
      kitDir,
      ask: async (q) => {
        prompts.push(q);
        return false;
      },
    });
    assert.equal(prompts.length, 1);
    assert.equal(declined.gitExclude.updated, false);
    assert.equal(declined.gitExclude.reason, 'declined');
    assert.deepEqual(
      declined.files.map((f) => [f.file, f.action, f.state]),
      [
        ['AGENTS.md', 'written', 'clean'],
        ['GEMINI.md', 'written', 'clean'],
      ],
    );
    assert.deepEqual(
      declined.scaffold.map((s) => [s.file, s.action]),
      [
        ['.agent/plan.md', 'written'],
        ['.agent/checkpoint.md', 'written'],
        ['.agent/findings.md', 'written'],
      ],
    );

    const lock = await readLock(projectDir);
    assert.equal(lock.kit_version, '1');
    const agentsBlock = extractManagedBlock(
      await fs.readFile(path.join(projectDir, 'AGENTS.md'), 'utf8'),
    );
    assert.equal(lock.files['AGENTS.md'].block_sha256, agentsBlock.sha256);

    // Approving git exclude adds root-anchored patterns
    const approved = await initProject(projectDir, {
      kitDir,
      ask: async () => true,
    });
    assert.equal(approved.gitExclude.updated, true);
    const excludeText = await fs.readFile(
      path.join(projectDir, '.git', 'info', 'exclude'),
      'utf8',
    );
    assert.ok(excludeText.includes('/AGENTS.md'));
    assert.ok(excludeText.includes('/GEMINI.md'));
    assert.ok(excludeText.includes('/.agent/'));
  });
});

test('initProject never overwrites existing managed, drifted, unmanaged, or scaffold files', async () => {
  await withTempDirs(async ({ kitDir, projectDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });

    const unmanagedAgents = '# Custom AGENTS\nDo not overwrite me.\n';
    await fs.writeFile(path.join(projectDir, 'AGENTS.md'), unmanagedAgents, 'utf8');

    const driftedGemini = [
      '# GEMINI.md',
      '<!-- mux:managed v1 -->',
      'User edited this managed block.',
      '<!-- /mux:managed -->',
      '## Project',
      'Keep my notes.',
    ].join('\n');
    await fs.writeFile(path.join(projectDir, 'GEMINI.md'), driftedGemini, 'utf8');

    await fs.mkdir(path.join(projectDir, '.agent'), { recursive: true });
    await fs.writeFile(path.join(projectDir, '.agent', 'plan.md'), 'Existing plan\n', 'utf8');

    const result = await initProject(projectDir, { kitDir, excludeFromGit: false });
    assert.deepEqual(
      result.files.map((f) => [f.file, f.action, f.state]),
      [
        ['AGENTS.md', 'skipped', 'unmanaged'],
        ['GEMINI.md', 'skipped', 'drifted'],
      ],
    );
    assert.equal(
      await fs.readFile(path.join(projectDir, 'AGENTS.md'), 'utf8'),
      unmanagedAgents,
    );
    assert.equal(
      await fs.readFile(path.join(projectDir, 'GEMINI.md'), 'utf8'),
      driftedGemini,
    );
    assert.equal(
      await fs.readFile(path.join(projectDir, '.agent', 'plan.md'), 'utf8'),
      'Existing plan\n',
    );
  });
});

test('inspectManagedFile detects missing, clean, drifted, unmanaged, and outdated template states', async () => {
  await withTempDirs(async ({ kitDir, projectDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });

    // 1. missing
    const missing = await inspectManagedFile(projectDir, 'AGENTS.md', { kitDir });
    assert.equal(missing.state, 'missing');
    assert.equal(missing.outdated, false);

    // 2. clean (after init)
    await initProject(projectDir, { kitDir, excludeFromGit: false });
    const clean = await inspectManagedFile(projectDir, 'AGENTS.md', { kitDir });
    assert.equal(clean.state, 'clean');
    assert.equal(clean.outdated, false);

    // Editing outside the managed block stays clean (CRLF normalized too)
    const agentsPath = path.join(projectDir, 'AGENTS.md');
    const agentsWithNotes = `${(await fs.readFile(agentsPath, 'utf8')).replace(/\n/g, '\r\n')}\r\nCustom project line\r\n`;
    await fs.writeFile(agentsPath, agentsWithNotes, 'utf8');
    const cleanAfterUserEdit = await inspectManagedFile(projectDir, 'AGENTS.md', { kitDir });
    assert.equal(cleanAfterUserEdit.state, 'clean');
    assert.equal(cleanAfterUserEdit.outdated, false);

    // 3. drifted (edit inside managed block)
    const geminiPath = path.join(projectDir, 'GEMINI.md');
    const geminiOriginal = await fs.readFile(geminiPath, 'utf8');
    await fs.writeFile(
      geminiPath,
      geminiOriginal.replace('Effort: Medium', 'Effort: High'),
      'utf8',
    );
    const drifted = await inspectManagedFile(projectDir, 'GEMINI.md', { kitDir });
    assert.equal(drifted.state, 'drifted');
    assert.ok(drifted.diff.includes('- - Effort: Medium'));
    assert.ok(drifted.diff.includes('+ - Effort: High'));

    // 4. unmanaged (no markers)
    await fs.writeFile(geminiPath, '# My hand-written GEMINI.md\n', 'utf8');
    const unmanaged = await inspectManagedFile(projectDir, 'GEMINI.md', { kitDir });
    assert.equal(unmanaged.state, 'unmanaged');

    // 5. outdated template (kit updated to v2 while project AGENTS.md is still clean v1)
    const kitAgentsPath = path.join(kitDir, 'AGENTS.md');
    const kitAgentsV1 = await fs.readFile(kitAgentsPath, 'utf8');
    await fs.writeFile(
      kitAgentsPath,
      kitAgentsV1.replace('<!-- mux:managed v1 -->', '<!-- mux:managed v2 -->\n- New v2 rule.'),
      'utf8',
    );
    await fs.writeFile(path.join(kitDir, 'VERSION'), '2\n', 'utf8');

    const outdated = await inspectManagedFile(projectDir, 'AGENTS.md', { kitDir });
    assert.equal(outdated.state, 'clean');
    assert.equal(outdated.outdated, true);
    assert.equal(outdated.currentVersion, 1);
    assert.equal(outdated.templateVersion, 2);

    // Applying update replaces only the managed block and preserves user's custom project line
    const updated = await applyManagedAction(projectDir, 'AGENTS.md', 'update', { kitDir });
    assert.equal(updated.changed, true);
    const updatedContent = await fs.readFile(agentsPath, 'utf8');
    assert.ok(updatedContent.includes('<!-- mux:managed v2 -->'));
    assert.ok(updatedContent.includes('Custom project line'));
    const afterUpdate = await inspectProject(projectDir, { kitDir });
    assert.equal(afterUpdate.files[0].state, 'clean');
    assert.equal(afterUpdate.files[0].outdated, false);

    // Applying append to unmanaged file preserves existing content and adds managed block
    const appended = await applyManagedAction(projectDir, 'GEMINI.md', 'append', { kitDir });
    assert.equal(appended.changed, true);
    const geminiAppended = await fs.readFile(geminiPath, 'utf8');
    assert.ok(geminiAppended.startsWith('# My hand-written GEMINI.md'));
    assert.ok(geminiAppended.includes('<!-- mux:managed v1 -->'));
  });
});

test('applyManagedAction supports keep, merge, and overwrite on drifted files', async () => {
  await withTempDirs(async ({ kitDir, projectDir }) => {
    await installKit({ sourceDir: defaultRepoKitDir(), kitDir });
    await initProject(projectDir, { kitDir, excludeFromGit: false });

    const geminiPath = path.join(projectDir, 'GEMINI.md');
    const original = await fs.readFile(geminiPath, 'utf8');
    const driftedText = original
      .replace('Effort: Medium', 'Effort: Custom')
      .replace('[Gemini-specific notes for this repo]', 'My custom footer');
    await fs.writeFile(geminiPath, driftedText, 'utf8');

    const kept = await applyManagedAction(projectDir, 'GEMINI.md', 'keep', { kitDir });
    assert.equal(kept.changed, false);
    assert.equal(await fs.readFile(geminiPath, 'utf8'), driftedText);

    const merged = await applyManagedAction(projectDir, 'GEMINI.md', 'merge', { kitDir });
    assert.equal(merged.changed, true);
    const mergedText = await fs.readFile(geminiPath, 'utf8');
    assert.ok(mergedText.includes('<<<<<<< current'));
    assert.ok(mergedText.includes('>>>>>>> template'));
    assert.ok(mergedText.includes('My custom footer'));

    // Reset to drifted and test overwrite
    await fs.writeFile(geminiPath, driftedText, 'utf8');
    const overwritten = await applyManagedAction(projectDir, 'GEMINI.md', 'overwrite', { kitDir });
    assert.equal(overwritten.changed, true);
    const overwrittenText = await fs.readFile(geminiPath, 'utf8');
    assert.ok(overwrittenText.includes('Effort: Medium'));
    assert.ok(overwrittenText.includes('My custom footer'));
  });
});

test('mux CLI runs install and init commands end to end', async () => {
  await withTempDirs(async ({ kitDir, projectDir }) => {
    const out = [];
    const err = [];
    const io = {
      stdout: (line) => out.push(line),
      stderr: (line) => err.push(line),
      ask: async () => false,
      cwd: projectDir,
    };

    const installCode = await runCli(
      ['install', '--source', defaultRepoKitDir(), '--kit-dir', kitDir],
      io,
    );
    assert.equal(installCode, 0);
    assert.equal(err.length, 0);
    assert.ok(out[0].includes('Installed mux kit v1'));

    const initCode = await runCli(
      ['init', '--project', projectDir, '--kit-dir', kitDir, '--no-exclude'],
      io,
    );
    assert.equal(initCode, 0);
    assert.ok(out.some((line) => line.includes('AGENTS.md: written [clean]')));
    assert.ok(out.some((line) => line.includes('GEMINI.md: written [clean]')));
  });
});
