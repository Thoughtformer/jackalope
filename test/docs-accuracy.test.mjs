import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const REPO_ROOT = path.resolve('.');
const DOC_FILES = ['docs/GUIDE.md', 'docs/WELCOME.md', 'README.md'];

/** Convert a Markdown heading into a GitHub-style anchor slug. */
function slugifyHeading(text) {
  return text
    .toLowerCase()
    .replace(/[`*_~]/g, '')
    .replace(/[^a-z0-9\s-]/g, '')
    .trim()
    .replace(/\s/g, '-');
}

async function readAllPublicText() {
  const chunks = [];
  const walk = async (dir) => {
    for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === 'vendor') continue;
        await walk(full);
      } else if (/\.(mjs|html|css)$/i.test(entry.name)) {
        chunks.push(await fs.readFile(full, 'utf8'));
      }
    }
  };
  await walk(path.join(REPO_ROOT, 'public'));
  return chunks.join('\n').replace(/&amp;/g, '&');
}

test('docs/GUIDE.md version matches package.json and docs/WELCOME.md does not hardcode a version', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const guide = await fs.readFile(path.join(REPO_ROOT, 'docs/GUIDE.md'), 'utf8');
  const welcome = await fs.readFile(path.join(REPO_ROOT, 'docs/WELCOME.md'), 'utf8');

  assert.ok(guide.includes(`\`${pkg.version}\``), `docs/GUIDE.md must cite current package.json version ${pkg.version}`);
  assert.ok(guide.includes(`v${pkg.version}`), `docs/GUIDE.md must reference v${pkg.version}`);
  assert.equal(/\bVersion\s+\d+\.\d+/i.test(welcome), false, 'docs/WELCOME.md must not hardcode a release version');
});

test('all repo file paths and markdown link targets in GUIDE.md, WELCOME.md, and README.md exist', async () => {
  const repoPathRx = /`((?:src|public|desktop|kit|docs|bin|scripts|agents)\/[A-Za-z0-9._/-]+\.[A-Za-z0-9]+)`/g;
  const linkRx = /(?<!!)\[[^\]]+\]\(([^)]+)\)/g;

  for (const relDoc of DOC_FILES) {
    const absDoc = path.join(REPO_ROOT, relDoc);
    const content = await fs.readFile(absDoc, 'utf8');

    // Collect heading anchors for internal #anchor checks
    const anchors = new Set();
    for (const line of content.split(/\r?\n/)) {
      const m = /^#{1,6}\s+(.+)$/.exec(line);
      if (m) anchors.add(slugifyHeading(m[1]));
    }

    // 1. Check backticked repo file paths (skip wildcard patterns like *.mjs)
    for (const m of content.matchAll(repoPathRx)) {
      const target = m[1];
      if (target.includes('*')) continue;
      const full = path.join(REPO_ROOT, target);
      const exists = await fs.access(full).then(() => true, () => false);
      assert.equal(exists, true, `${relDoc} references missing repo file: ${target}`);
    }

    // 2. Check markdown links (relative files and #anchors)
    for (const m of content.matchAll(linkRx)) {
      const rawTarget = m[1].trim();
      if (/^https?:\/\//i.test(rawTarget) || rawTarget.startsWith('mailto:')) continue;
      if (rawTarget.startsWith('#')) {
        const anchor = rawTarget.slice(1);
        assert.ok(anchors.has(anchor), `${relDoc} has broken internal anchor link: #${anchor}`);
        continue;
      }
      const [filePart] = rawTarget.split('#');
      if (!filePart) continue;
      const resolved = path.resolve(path.dirname(absDoc), filePart);
      const exists = await fs.access(resolved).then(() => true, () => false);
      assert.equal(exists, true, `${relDoc} has broken relative link target: ${rawTarget}`);
    }
  }
});

test('all npm scripts documented in GUIDE.md and README.md exist in package.json', async () => {
  const pkg = JSON.parse(await fs.readFile(path.join(REPO_ROOT, 'package.json'), 'utf8'));
  const scripts = pkg.scripts || {};
  const npmRunRx = /\bnpm\s+run\s+([A-Za-z0-9:_-]+)/g;

  for (const relDoc of ['docs/GUIDE.md', 'README.md']) {
    const content = await fs.readFile(path.join(REPO_ROOT, relDoc), 'utf8');
    for (const m of content.matchAll(npmRunRx)) {
      const name = m[1];
      assert.ok(Object.hasOwn(scripts, name), `${relDoc} references npm script "${name}" not in package.json`);
    }
    if (/\bnpm\s+start\b/.test(content)) assert.ok(Object.hasOwn(scripts, 'start'));
    if (/\bnpm\s+test\b/.test(content)) assert.ok(Object.hasOwn(scripts, 'test'));
  }
});

test('UI labels cited in docs/GUIDE.md appear in public/ source', async () => {
  const guide = await fs.readFile(path.join(REPO_ROOT, 'docs/GUIDE.md'), 'utf8');
  const publicSource = await readAllPublicText();

  const citedUiLabels = [
    "I'm new - help me set up",
    'I know my way around - skip setup',
    'Run setup again',
    'Install Git',
    'Set it up',
    'Setting everything up for you...',
    'Sign in to your agents',
    "I'll do this later",
    'Sign in',
    'Try again',
    'Copy details',
    'Open log folder',
    'Open a project',
    'Continue without these',
    "You're all set!",
    'Your agents',
    'Add an agent',
    'More agents',
    'Restore previous',
    'Show usage under agent',
    'Check for updates (once a day)',
    'Check now',
    'Save Layout',
    'Load Layout',
    'Reset to flow-state',
    'Clear all panes',
    'Restore Defaults',
    'Default Dark',
    'Green CRT Theme',
    'Logo Chroma',
    'About & Updates',
    'Keybindings',
  ];

  for (const label of citedUiLabels) {
    assert.ok(guide.includes(label), `docs/GUIDE.md should document UI label "${label}"`);
    assert.ok(publicSource.includes(label), `UI label "${label}" in docs/GUIDE.md was not found in public/ source`);
  }
});
