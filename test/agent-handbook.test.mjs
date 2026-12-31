import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { loadAllocation } from '../src/allocation-config.mjs';
import { parseProjectProfile } from '../src/project-profile.mjs';
import { resolveAgentHandbookPath } from '../src/version.mjs';
import { normalizeTheme } from '../public/theme-editor.mjs';
import { validatePaneLayout } from '../src/workbench.mjs';
import { removeTemp } from './remove-temp.mjs';

const REPO_ROOT = path.resolve('.');
const HANDBOOK_PATH = path.join(REPO_ROOT, 'docs', 'AGENT-HANDBOOK.md');

async function withTempDir(prefix, fn) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  try {
    return await fn(dir);
  } finally {
    await removeTemp(dir);
  }
}

/** Extract fenced code blocks from markdown. */
function extractCodeBlocks(md) {
  const blocks = [];
  const rx = /```([a-z0-9_-]*)\r?\n([\s\S]*?)```/gi;
  for (const m of md.matchAll(rx)) {
    blocks.push({ lang: m[1].toLowerCase(), body: m[2] });
  }
  return blocks;
}

test('docs/AGENT-HANDBOOK.md version matches package.json, stays under 40 KB, and has no machine-specific paths', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const raw = await fs.readFile(HANDBOOK_PATH, 'utf8');
  const bytes = Buffer.byteLength(raw, 'utf8');

  assert.ok(raw.includes(`\`${pkg.version}\``), `Handbook must cite package.json version ${pkg.version}`);
  assert.ok(bytes < 40 * 1024, `Handbook must be under 40 KB (got ${bytes} bytes)`);
  assert.equal(/C:\\Projects\\|C:\\Users\\[^%]/i.test(raw), false, 'Handbook must not contain absolute machine paths');
});

test('every config example in docs/AGENT-HANDBOOK.md parses cleanly with real parsers and validators', async () => {
  const md = await fs.readFile(HANDBOOK_PATH, 'utf8');
  const blocks = extractCodeBlocks(md);

  const allocBlock = blocks.find((b) => b.lang === 'toml' && b.body.includes('handbook-example:allocation.toml'));
  assert.ok(allocBlock, 'Must include allocation.toml example');
  await withTempDir('jk-handbook-alloc-', async (dir) => {
    const file = path.join(dir, 'allocation.toml');
    await fs.writeFile(file, allocBlock.body, 'utf8');
    const loaded = loadAllocation({ file });
    assert.ok(loaded.subscriptions.length >= 2);
    assert.ok(loaded.surfaces.length >= 2);
    assert.deepEqual(loaded.explicitRoutes.architecture, ['claude-code', 'codex']);
  });

  const profileBlock = blocks.find((b) => b.lang === 'toml' && b.body.includes('handbook-example:jackalope.toml'));
  assert.ok(profileBlock, 'Must include jackalope.toml example');
  const profile = parseProjectProfile(profileBlock.body);
  assert.deepEqual(profile.verifyCommand, ['npm', 'test']);
  assert.ok(profile.protectedPaths.includes('.env*'));
  assert.ok(profile.ownedPaths.includes('src/**'));

  const themeBlock = blocks.find((b) => b.lang === 'json' && b.body.includes('"theme.json"'));
  assert.ok(themeBlock, 'Must include theme.json example');
  const normalizedTheme = normalizeTheme(JSON.parse(themeBlock.body));
  assert.equal(normalizedTheme.logo, '#68b8ff');

  const layoutBlock = blocks.find((b) => b.lang === 'json' && b.body.includes('"layout.json"'));
  assert.ok(layoutBlock, 'Must include layout.json example');
  const parsedLayout = JSON.parse(layoutBlock.body);
  assert.equal(parsedLayout.version, 1);
  assert.ok(validatePaneLayout(parsedLayout.layout), 'Layout example must pass validatePaneLayout');

  const wfBlock = blocks.find((b) => b.lang === 'json' && b.body.includes('"workflow-v2"'));
  assert.ok(wfBlock, 'Must include workflow-v2 example');
  const wf = JSON.parse(wfBlock.body);
  assert.equal(wf.version, 'jackalope-steps-v2');
  assert.ok(Array.isArray(wf.steps) && wf.steps.length >= 4);

  const prefsBlock = blocks.find((b) => b.lang === 'json' && b.body.includes('"preferences.json"'));
  assert.ok(prefsBlock, 'Must include preferences.json example');
  const prefs = JSON.parse(prefsBlock.body);
  assert.ok(prefs.preferences && typeof prefs.preferences === 'object');
});

test('every repo path, CLI command, control action, workbench tool, and error code in AGENT-HANDBOOK.md exists', async () => {
  const md = await fs.readFile(HANDBOOK_PATH, 'utf8');
  const controlFiles = (await fs.readdir(path.join(REPO_ROOT, 'src'))).filter((name) => /^control.*\.mjs$/.test(name));
  const controlSrc = (await Promise.all(controlFiles.map((name) => fs.readFile(path.join(REPO_ROOT, 'src', name), 'utf8')))).join('\n');
  const workbenchFiles = (await fs.readdir(path.join(REPO_ROOT, 'src'))).filter((name) => /^workbench.*\.mjs$/.test(name));
  const workbenchSrc = (await Promise.all(workbenchFiles.map((name) => fs.readFile(path.join(REPO_ROOT, 'src', name), 'utf8')))).join('\n');
  const gitWsSrc = await fs.readFile(path.join(REPO_ROOT, 'src/git-workspace.mjs'), 'utf8');
  const cliSrc = await fs.readFile(path.join(REPO_ROOT, 'bin/jackalope.mjs'), 'utf8');
  const muxCliSrc = await fs.readFile(path.join(REPO_ROOT, 'src/mux/cli.mjs'), 'utf8');

  // 1. Backticked repo file paths (ignore globs and placeholders like <id>)
  const repoPathRx = /`((?:src|public|desktop|kit|docs|bin|scripts|agents)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+)`/g;
  for (const m of md.matchAll(repoPathRx)) {
    const target = m[1];
    if (target.includes('*') || target.includes('<')) continue;
    const exists = await fs.access(path.join(REPO_ROOT, target)).then(() => true, () => false);
    assert.equal(exists, true, `AGENT-HANDBOOK.md references missing file: ${target}`);
  }

  // 2. Control actions in Section 3.4
  const controlActions = new Set([...controlSrc.matchAll(/case\s+'([^']+)':/g)].map((m) => m[1]));
  const workbenchTools = new Set([...workbenchSrc.matchAll(/'(tool\.[A-Za-z0-9._-]+)'\s*:/g)].map((m) => m[1]));
  const sec34 = md.slice(md.indexOf('### 3.4'), md.indexOf('## 4.'));
  for (const m of sec34.matchAll(/`([a-z][a-z0-9.-]+)`/g)) {
    const token = m[1];
    if (token.startsWith('src/') || token === 'post' || token.includes('/')) continue;
    if (token.startsWith('tool.')) {
      assert.ok(workbenchTools.has(token), `Handbook lists missing workbench tool: ${token}`);
    } else if (token.includes('.') || ['baseline', 'syntax', 'git-diff'].includes(token)) {
      assert.ok(controlActions.has(token), `Handbook lists missing control action: ${token}`);
    }
  }

  // 3. Error codes mentioned
  assert.ok(gitWsSrc.includes('git-missing') || controlSrc.includes('git-missing'));
  assert.ok(controlSrc.includes('onboarding-busy'));

  // 4. CLI commands mentioned
  for (const cmd of ['status', 'agents', 'routes', 'verify', 'handoff', 'guide', 'claude-statusline', 'serve']) {
    assert.ok(cliSrc.includes(cmd), `bin/jackalope.mjs must support ${cmd}`);
  }
  for (const sub of ['install', 'init', 'doctor', 'route', 'ledger', 'import-reply', 'accounts', 'task']) {
    assert.ok(muxCliSrc.includes(`command === '${sub}'`), `src/mux/cli.mjs must support ${sub}`);
  }
});

test('resolveAgentHandbookPath resolves ZIP root first and git clone docs/ path otherwise', async () => {
  await withTempDir('jk-handbook-resolve-', async (dir) => {
    const zipLayout = path.join(dir, 'zip-install');
    await fs.mkdir(path.join(zipLayout, 'docs'), { recursive: true });
    await fs.writeFile(path.join(zipLayout, 'JACKALOPE-AGENT-HANDBOOK.md'), '# zip', 'utf8');
    await fs.writeFile(path.join(zipLayout, 'docs', 'AGENT-HANDBOOK.md'), '# docs', 'utf8');
    assert.equal(resolveAgentHandbookPath(zipLayout), path.join(zipLayout, 'JACKALOPE-AGENT-HANDBOOK.md'));

    const cloneLayout = path.join(dir, 'git-clone');
    await fs.mkdir(path.join(cloneLayout, 'docs'), { recursive: true });
    await fs.writeFile(path.join(cloneLayout, 'docs', 'AGENT-HANDBOOK.md'), '# clone', 'utf8');
    assert.equal(resolveAgentHandbookPath(cloneLayout), path.join(cloneLayout, 'docs', 'AGENT-HANDBOOK.md'));
  });
});

test('package-release.ps1 ships JACKALOPE-AGENT-HANDBOOK.md at ZIP root matching docs/AGENT-HANDBOOK.md byte for byte', { skip: process.platform !== 'win32' }, async () => {
  await withTempDir('jk-handbook-zip-', async (dir) => {
    const fakeNodeStage = path.join(dir, 'node-v24.13.0-win-x64');
    await fs.mkdir(fakeNodeStage, { recursive: true });
    await fs.writeFile(path.join(fakeNodeStage, 'node.exe'), 'fake-node', 'utf8');
    await fs.writeFile(path.join(fakeNodeStage, 'npm.cmd'), '@echo off\n', 'utf8');
    await fs.writeFile(path.join(fakeNodeStage, 'LICENSE'), 'MIT\n', 'utf8');
    const fakeNodeZip = path.join(dir, 'node-fake.zip');
    execFileSync('pwsh', [
      '-NoProfile', '-Command',
      `Compress-Archive -Path '${fakeNodeStage.replace(/'/g, "''")}' -DestinationPath '${fakeNodeZip.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'pipe', windowsHide: true });
    const sha256 = crypto.createHash('sha256').update(await fs.readFile(fakeNodeZip)).digest('hex');
    const cfgPath = path.join(dir, 'node-runtime.json');
    await fs.writeFile(cfgPath, JSON.stringify({
      version: '24.13.0',
      archiveName: 'node-fake.zip',
      topDir: 'node-v24.13.0-win-x64',
      url: 'https://example.invalid/node-fake.zip',
      sha256,
    }), 'utf8');

    const outDir = path.join(dir, 'release-out');
    execFileSync('pwsh', [
      '-NoProfile', '-File', path.resolve('desktop/package-release.ps1'),
      '-OutputDir', outDir,
      '-NodeRuntimeConfig', cfgPath,
      '-NodeArchivePath', fakeNodeZip,
    ], { stdio: 'pipe', windowsHide: true });

    const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const zipPath = path.join(outDir, `jackalope-v${pkg.version}-win-x64.zip`);
    const extractDir = path.join(dir, 'extracted');
    execFileSync('pwsh', [
      '-NoProfile', '-Command',
      `Expand-Archive -Path '${zipPath.replace(/'/g, "''")}' -DestinationPath '${extractDir.replace(/'/g, "''")}' -Force`,
    ], { stdio: 'pipe', windowsHide: true });

    const sourceBytes = await fs.readFile(HANDBOOK_PATH);
    const rootBytes = await fs.readFile(path.join(extractDir, 'JACKALOPE-AGENT-HANDBOOK.md'));
    const docsBytes = await fs.readFile(path.join(extractDir, 'docs', 'AGENT-HANDBOOK.md'));
    assert.equal(Buffer.compare(sourceBytes, rootBytes), 0, 'ZIP root JACKALOPE-AGENT-HANDBOOK.md must match docs/AGENT-HANDBOOK.md byte-for-byte');
    assert.equal(Buffer.compare(sourceBytes, docsBytes), 0, 'ZIP docs/AGENT-HANDBOOK.md must match source byte-for-byte');
  });
});

test('Settings Help offers the agent handbook and the user guide', async () => {
  // Check Settings Help entries in public/index.html
  const indexHtml = await fs.readFile(path.join(REPO_ROOT, 'public/index.html'), 'utf8');
  assert.ok(indexHtml.includes('Agent handbook:'));
  assert.ok(indexHtml.includes('id="handbook-copy-path-btn"'));
  assert.ok(indexHtml.includes('id="handbook-open-folder-btn"'));
  assert.ok(indexHtml.includes('id="handbook-info-slot"'));
  assert.ok(indexHtml.includes('User guide:'));
  assert.ok(indexHtml.includes('id="open-guide-btn"'));

});
