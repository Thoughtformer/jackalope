import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { findProviderBinary, resolveProviderCommand } from '../src/providers.mjs';

test('findProviderBinary and resolveProviderCommand find claude in knownPaths when absent from PATH', async () => {
  const fakeHome = await mkdtemp(join(tmpdir(), 'jackalope-knownpaths-'));
  const prevPath = process.env.PATH;
  const prevUserProfile = process.env.USERPROFILE;
  const prevHome = process.env.HOME;
  const prevMuxHome = process.env.MUX_HOME;
  try {
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(localBin, { recursive: true });
    const binName = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const binPath = join(localBin, binName);
    await writeFile(binPath, 'placeholder');
    if (process.platform !== 'win32') await chmod(binPath, 0o755);

    process.env.PATH = join(fakeHome, 'empty-path');
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    process.env.MUX_HOME = join(fakeHome, '.mux');

    const registry = { binaryFor: (id) => (id === 'claude-code' ? 'claude' : id) };
    const found = findProviderBinary('claude-code', registry);
    assert.equal(found, binPath);

    const resolved = resolveProviderCommand('claude-code', registry);
    assert.equal(resolved.installed, true);
    assert.equal(resolved.command, binPath);
    assert.deepEqual(resolved.prefixArgs, []);
    assert.equal(resolved.error, null);

    // PATH must remain untouched
    assert.equal(process.env.PATH, join(fakeHome, 'empty-path'));
  } finally {
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevMuxHome === undefined) delete process.env.MUX_HOME;
    else process.env.MUX_HOME = prevMuxHome;
    await rm(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});

test('knownPaths does not override a binary already found on PATH', async () => {
  const fakeHome = await mkdtemp(join(tmpdir(), 'jackalope-pathpref-'));
  const prevPath = process.env.PATH;
  const prevUserProfile = process.env.USERPROFILE;
  const prevHome = process.env.HOME;
  const prevMuxHome = process.env.MUX_HOME;
  try {
    const pathBin = join(fakeHome, 'path-bin');
    const localBin = join(fakeHome, '.local', 'bin');
    await mkdir(pathBin, { recursive: true });
    await mkdir(localBin, { recursive: true });
    const binName = process.platform === 'win32' ? 'claude.exe' : 'claude';
    const onPath = join(pathBin, binName);
    const inKnown = join(localBin, binName);
    await writeFile(onPath, 'on-path');
    await writeFile(inKnown, 'in-known');
    if (process.platform !== 'win32') {
      await chmod(onPath, 0o755);
      await chmod(inKnown, 0o755);
    }

    process.env.PATH = pathBin;
    process.env.USERPROFILE = fakeHome;
    process.env.HOME = fakeHome;
    process.env.MUX_HOME = join(fakeHome, '.mux');

    const registry = { binaryFor: (id) => (id === 'claude-code' ? 'claude' : id) };
    assert.equal(findProviderBinary('claude-code', registry), onPath);
  } finally {
    if (prevPath === undefined) delete process.env.PATH;
    else process.env.PATH = prevPath;
    if (prevUserProfile === undefined) delete process.env.USERPROFILE;
    else process.env.USERPROFILE = prevUserProfile;
    if (prevHome === undefined) delete process.env.HOME;
    else process.env.HOME = prevHome;
    if (prevMuxHome === undefined) delete process.env.MUX_HOME;
    else process.env.MUX_HOME = prevMuxHome;
    await rm(fakeHome, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  }
});
