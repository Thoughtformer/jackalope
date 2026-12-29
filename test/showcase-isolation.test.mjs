import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve, sep } from 'node:path';
import { test } from 'node:test';
import { prepareShowcaseEnvironment, resolveShowcasePaths } from '../src/showcase.mjs';
import { removeTempSync } from './remove-temp.mjs';

function isWithin(parent, child) {
  const p = resolve(parent).toLowerCase();
  const c = resolve(child).toLowerCase();
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep);
}

test('showcase mode resolves every path under its own data dir and never under the real profile or ~/.mux', () => {
  const scratch = mkdtempSync(join(tmpdir(), 'jackalope-showcase-test-'));
  const dataDir = join(scratch, 'showcase-data');
  const projectDir = join(scratch, 'jackalope-demo');
  const realMux = resolve(homedir(), '.mux');
  const realRepoState = resolve('.jackalope');

  try {
    const paths = resolveShowcasePaths({ dataDir, showcaseProject: projectDir });
    const ownedPaths = [
      paths.stateDirectory,
      paths.muxDirectory,
      paths.muxAccountsFile,
      paths.allocationFile,
      paths.layoutFile,
      paths.savedLayoutsFile,
      paths.chatProfilesDir,
      paths.updateCacheFile,
      paths.webViewUserDataDir,
      paths.logsDir,
    ];
    for (const p of ownedPaths) {
      assert.equal(isWithin(dataDir, p), true, `Expected ${p} inside ${dataDir}`);
      assert.equal(isWithin(realMux, p), false, `Path ${p} must not touch ~/.mux`);
      assert.equal(isWithin(realRepoState, p), false, `Path ${p} must not touch real .jackalope`);
    }

    const prepared = prepareShowcaseEnvironment({ dataDir, showcaseProject: projectDir, reset: false });
    assert.equal(existsSync(prepared.muxAccountsFile), true);
    assert.equal(existsSync(prepared.layoutFile), true);
    const layout = JSON.parse(readFileSync(prepared.layoutFile, 'utf8'));
    assert.equal(layout.ranges.length, 1);
    assert.equal(layout.ranges[0].name, 'jackalope-demo');
    assert.equal(resolve(layout.ranges[0].root), resolve(projectDir));

    // Reset wipes only the showcase data dir and recreates clean state
    const afterReset = prepareShowcaseEnvironment({ dataDir, showcaseProject: projectDir, reset: true });
    assert.equal(existsSync(afterReset.layoutFile), true);
    assert.equal(existsSync(afterReset.muxAccountsFile), true);
  } finally {
    removeTempSync(scratch);
  }
});
