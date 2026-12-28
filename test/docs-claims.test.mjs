import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { presets } from '../public/theme-editor.mjs';

const root = join(import.meta.dirname, '..');
const guide = readFileSync(join(root, 'docs/GUIDE.md'), 'utf8');
const readme = readFileSync(join(root, 'README.md'), 'utf8');
const pkg = JSON.parse(readFileSync(join(root, 'package.json'), 'utf8'));
const workbench = readFileSync(join(root, 'src/pane-layout.mjs'), 'utf8');
const skillNames = readdirSync(join(root, 'kit/skill-suite/skills'), { withFileTypes: true })
  .filter((entry) => entry.isDirectory())
  .map((entry) => entry.name)
  .sort();
const paneKinds = [...(/const paneKinds = new Set\(\[([^\]]+)\]\)/.exec(workbench)?.[1] ?? '').matchAll(/'([^']+)'/g)].map((m) => m[1]);
const themeNames = Object.values(presets).map((entry) => entry.name);
const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen', 'fifteen', 'sixteen', 'seventeen'];

function section(source, heading) {
  const start = source.indexOf(heading);
  assert.notEqual(start, -1, `missing heading ${heading}`);
  const rest = source.slice(start + heading.length);
  const next = rest.search(/\n## /);
  return next === -1 ? rest : rest.slice(0, next);
}

test('GUIDE and README counts match themes, skills, pane kinds, and package version from code', () => {
  assert.equal(themeNames.length, Object.keys(presets).length);
  assert.ok(themeNames.length > 0);
  assert.ok(skillNames.length > 0);
  assert.ok(paneKinds.length > 0);

  const themes = section(guide, '## 12. Themes and appearance');
  assert.match(themes, new RegExp(`\\b${themeNames.length}\\b`));
  for (const name of themeNames) assert.ok(themes.includes(name), `GUIDE §12 missing theme ${name}`);
  assert.equal(themes.includes('**10 built-in presets**'), false);

  const skillWord = NUMBER_WORDS[skillNames.length];
  assert.ok(guide.includes(`the ${skillWord} Jackalope skills`));
  assert.ok(guide.includes(`### New project, next-step recommendations, and the ${skillWord} Jackalope skills`));
  assert.ok(guide.includes(`**The ${skillWord} Jackalope skills`));
  assert.equal(guide.includes('eight Jackalope skills'), false);
  assert.equal(guide.includes('twelve Jackalope skills'), false);
  const skillSection = section(guide, `### New project, next-step recommendations, and the ${skillWord} Jackalope skills`);
  const listed = [...skillSection.matchAll(/^\s+- `([a-z0-9-]+)`:/gm)].map((m) => m[1]).sort();
  assert.deepEqual(listed, skillNames);
  assert.ok(readme.includes(`${skillWord}-skill Jackalope suite`) || readme.includes(`${skillNames.length}-skill Jackalope suite`));

  const panes = section(guide, '### Available panes and starter layouts');
  assert.match(panes, new RegExp(`\\b${NUMBER_WORDS[paneKinds.length]} pane kinds\\b`, 'i'));
  const paneLabels = {
    empty: 'Empty', terminal: 'Terminal', files: 'Files', editor: 'Editor', chat: 'Chat',
    changes: 'Changes', 'log-editor': 'Log Editor', preview: 'Live preview', compare: 'Compare',
    ledger: 'Ledger', tasks: 'Tasks',
  };
  for (const kind of paneKinds) {
    assert.ok(panes.includes(paneLabels[kind] ?? kind), `GUIDE pane list missing ${kind}`);
  }

  assert.ok(guide.includes(`jackalope-v${pkg.version}-win-x64.zip`));
  const downloadNote = section(guide, '## 2. What is in the download');
  assert.ok(downloadNote.includes('jackalope-v<package.json version>-win-x64.zip'));
  assert.equal(downloadNote.includes('jackalope-v0.4.0-win-x64.zip'), false);
  assert.ok(readme.includes(`jackalope-v${pkg.version}-win-x64.zip`));
});

test('GUIDE section 4 matches Git install on the Git step and skip after 5bab756', () => {
  const setup = section(guide, '## 4. Guided first-run setup');
  assert.equal(setup.includes('Nothing is installed or written to disk until you click **Set it up**'), false);
  assert.match(setup, /Install Git/);
  assert.match(setup, /Git step/);
  assert.match(setup, /skip/i);
  assert.match(setup, /Set it up/);
  assert.equal(/and \*\*Git\*\* when Git is missing/.test(setup), false);
  assert.match(setup, /Git[^\n]*skip/i);
});

test('GUIDE privacy sentence names GitHub skill catalog fetches', () => {
  const start = guide.slice(0, guide.indexOf('## I want to'));
  assert.match(start, /GitHub/);
  assert.match(start, /skill catalog/i);
});
