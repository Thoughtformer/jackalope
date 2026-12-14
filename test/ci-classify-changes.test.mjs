import assert from 'node:assert/strict';
import test from 'node:test';
import { isDocsOnlyPath, needsFullCi } from '../scripts/ci-classify-changes.mjs';

test('isDocsOnlyPath matches docs/ and markdown files only', () => {
  assert.equal(isDocsOnlyPath('docs/GUIDE.md'), true);
  assert.equal(isDocsOnlyPath('docs/TEAM.md'), true);
  assert.equal(isDocsOnlyPath('README.md'), true);
  assert.equal(isDocsOnlyPath('CHANGELOG.md'), true);
  assert.equal(isDocsOnlyPath('src/server.mjs'), false);
  assert.equal(isDocsOnlyPath('bin/jackalope.mjs'), false);
  assert.equal(isDocsOnlyPath('public/app.mjs'), false);
  assert.equal(isDocsOnlyPath('desktop/WorkbenchHost.cs'), false);
  assert.equal(isDocsOnlyPath('kit/layouts/index.json'), false);
  assert.equal(isDocsOnlyPath('test/server.test.mjs'), false);
  assert.equal(isDocsOnlyPath('package.json'), false);
  assert.equal(isDocsOnlyPath('.github/workflows/ci.yml'), false);
});

test('needsFullCi skips heavy jobs only for non-empty docs-only changes and fails open on empty input', () => {
  assert.equal(needsFullCi(['docs/GUIDE.md', 'CHANGELOG.md', 'README.md']), false);
  assert.equal(needsFullCi(['docs/GUIDE.md', 'src/server.mjs']), true);
  assert.equal(needsFullCi(['.github/workflows/ci.yml']), true);
  assert.equal(needsFullCi(['package.json']), true);
  assert.equal(needsFullCi([]), true);
});
