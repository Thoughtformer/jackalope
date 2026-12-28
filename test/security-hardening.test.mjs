import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { appendFileSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { commitWorkspaceFiles, git, initVersionHistory, snapshotWorktree } from '../src/git-workspace.mjs';
import { redactSecrets, scanSecrets } from '../src/guards.mjs';

// This variable makes Windows skip the current folder, which would hide the planted-program bug.
delete process.env.NoDefaultCurrentDirectoryInExePath;

function temp(t) {
  const dir = mkdtempSync(join(tmpdir(), 'jackalope-hardening-'));
  t.after(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  return dir;
}

const run = (cwd, ...args) => execFileSync('git', args, { cwd, windowsHide: true, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

function repo(t) {
  const dir = temp(t);
  run(dir, 'init', '-q');
  run(dir, 'config', 'user.name', 'Test');
  run(dir, 'config', 'user.email', 'test@example.com');
  run(dir, 'config', 'core.autocrlf', 'false');
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  run(dir, 'add', 'a.txt');
  run(dir, 'commit', '-q', '-m', 'init');
  return dir;
}

// Run by git through its shell: leaves a marker next to the repository files, then passes input on.
const marker = (name) => `echo ran > ${name}; cat`;

function touchAll(dir) {
  writeFileSync(join(dir, 'a.txt'), 'two\n');
}

test('a git.exe planted in the project folder is never run', { skip: process.platform !== 'win32' }, (t) => {
  const dir = repo(t);
  copyFileSync(process.execPath, join(dir, 'git.exe'));
  const result = git(dir, ['rev-parse', '--show-toplevel']);
  assert.equal(result.status, 0, result.stderr || result.error?.message);

  const moduleUrl = pathToFileURL(join(import.meta.dirname, '..', 'src', 'git-workspace.mjs')).href;
  const env = { ...process.env };
  delete env.NoDefaultCurrentDirectoryInExePath;
  const probe = spawnSync(process.execPath, ['--input-type=module', '-e',
    `import { getGitCapability } from ${JSON.stringify(moduleUrl)}; console.log(getGitCapability().version);`,
  ], { cwd: dir, env, encoding: 'utf8', windowsHide: true });
  assert.equal(probe.status, 0, probe.stderr);
  assert.match(probe.stdout, /windows/);
});

test('the API token is not passed to git or its helpers', (t) => {
  const dir = repo(t);
  const globalConfig = join(temp(t), 'gitconfig');
  writeFileSync(globalConfig, '');
  // A filter the user set up globally is trusted and still runs, so it shows what git can see.
  run(dir, 'config', '--file', globalConfig, 'filter.mine.clean', 'echo "[$JACKALOPE_API_TOKEN]" > seen; cat');
  writeFileSync(join(dir, '.git', 'info', 'attributes'), 'a.txt filter=mine\n');
  const saved = { token: process.env.JACKALOPE_API_TOKEN, global: process.env.GIT_CONFIG_GLOBAL };
  t.after(() => {
    for (const [key, value] of [['JACKALOPE_API_TOKEN', saved.token], ['GIT_CONFIG_GLOBAL', saved.global]]) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });
  process.env.JACKALOPE_API_TOKEN = 'token-for-test';
  process.env.GIT_CONFIG_GLOBAL = globalConfig;
  touchAll(dir);
  git(dir, ['status', '--porcelain=v1']);
  assert.equal(readFileSync(join(dir, 'seen'), 'utf8').trim(), '[]');
});

test('repository-configured filters do not run for status or diff, including included and odd names', (t) => {
  const dir = repo(t);
  run(dir, 'config', 'filter.x.clean', marker('ran-clean'));
  run(dir, 'config', 'filter.x.required', 'true');
  run(dir, 'config', 'filter.a=b c.process', marker('ran-process'));
  writeFileSync(join(dir, '.git', 'extra'), `[filter "inc"]\n\tclean = "${marker('ran-include')}"\n`);
  run(dir, 'config', 'include.path', 'extra');
  writeFileSync(join(dir, '.gitattributes'), 'a.txt filter=x\nb.txt filter=inc\nc.txt filter=a=b\n');
  writeFileSync(join(dir, 'b.txt'), 'b\n');
  touchAll(dir);

  const status = git(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  assert.equal(status.status, 0, status.stderr);
  assert.match(status.stdout, /a\.txt/);
  const diff = git(dir, ['diff', '--', 'a.txt']);
  assert.equal(diff.status, 0, diff.stderr);
  assert.match(diff.stdout, /\+two/);
  snapshotWorktree(dir);
  for (const name of ['ran-clean', 'ran-process', 'ran-include']) assert.equal(existsSync(join(dir, name)), false, name);

  // Writing through a blocked filter fails instead of running it or silently storing unfiltered content.
  assert.throws(() => commitWorkspaceFiles(dir, ['a.txt'], 'change'), /filter/i);
  assert.equal(existsSync(join(dir, 'ran-clean')), false);
});

test('repository-configured diff programs, signing programs and config hooks do not run', (t) => {
  const dir = repo(t);
  run(dir, 'config', 'diff.external', marker('ran-external'));
  run(dir, 'config', 'diff.d.textconv', marker('ran-textconv'));
  run(dir, 'config', 'diff.d.command', marker('ran-command'));
  run(dir, 'config', 'hook.h.command', 'echo ran > ran-hook');
  run(dir, 'config', 'hook.h.event', 'pre-commit');
  run(dir, 'config', '--add', 'hook.h.event', 'post-index-change');
  run(dir, 'config', 'commit.gpgsign', 'true');
  run(dir, 'config', 'gpg.program', './no-such-signer');
  writeFileSync(join(dir, '.git', 'info', 'attributes'), 'a.txt diff=d\n');
  touchAll(dir);

  assert.match(git(dir, ['diff']).stdout, /\+two/);
  assert.match(git(dir, ['log', '-p']).stdout, /\+one/);
  assert.deepEqual(commitWorkspaceFiles(dir, ['a.txt'], 'change'), { committed: true });
  for (const name of ['ran-external', 'ran-textconv', 'ran-command', 'ran-hook']) assert.equal(existsSync(join(dir, name)), false, name);
});

// A repository holding a submodule, which holds a submodule of its own.
function withSubmodules(t) {
  const dir = repo(t);
  const sub = join(dir, 'sub');
  const deep = join(sub, 'deep');
  const commit = (cwd, message) => run(cwd, '-c', 'user.name=T', '-c', 'user.email=t@example.com', '-c', 'advice.addEmbeddedRepo=false', 'commit', '-q', '-m', message);
  mkdirSync(deep, { recursive: true });
  for (const cwd of [sub, deep]) {
    run(cwd, 'init', '-q');
    run(cwd, 'config', 'core.autocrlf', 'false');
    writeFileSync(join(cwd, 's.txt'), 'one\n');
  }
  run(deep, 'add', 's.txt');
  commit(deep, 'deep');
  run(sub, '-c', 'advice.addEmbeddedRepo=false', 'add', 's.txt', 'deep');
  commit(sub, 'sub');
  run(dir, '-c', 'advice.addEmbeddedRepo=false', 'add', 'sub');
  commit(dir, 'add sub');
  return { dir, sub, deep };
}

test('a dirty submodule still shows in status and diff', (t) => {
  const { dir, sub } = withSubmodules(t);
  writeFileSync(join(sub, 's.txt'), 'two\n');
  assert.match(git(dir, ['status', '--porcelain=v1']).stdout, /sub/);
  assert.match(git(dir, ['diff']).stdout, /-dirty/);
});

test('filters configured inside submodules do not run, and their changes still show', (t) => {
  const { dir, sub, deep } = withSubmodules(t);
  for (const cwd of [sub, deep]) {
    run(cwd, 'config', 'filter.a=b.clean', marker('ran-sub'));
    run(cwd, 'config', 'diff.external', marker('ran-diff'));
    writeFileSync(join(cwd, '.git', 'info', 'attributes'), 's.txt filter=a=b\n');
    writeFileSync(join(cwd, 's.txt'), 'two\n');
  }
  run(dir, 'config', 'diff.submodule', 'diff');

  assert.match(git(dir, ['status', '--porcelain=v1']).stdout, /sub/);
  assert.match(git(dir, ['diff']).stdout, /-dirty/);
  for (const cwd of [sub, deep]) {
    for (const name of ['ran-sub', 'ran-diff']) assert.equal(existsSync(join(cwd, name)), false, `${cwd} ${name}`);
  }
});

test('normal repositories keep status, diff, first commit and log', (t) => {
  const dir = temp(t);
  writeFileSync(join(dir, 'a.txt'), 'one\n');
  assert.equal(initVersionHistory(dir).initialized, true);
  appendFileSync(join(dir, 'a.txt'), 'two\n');
  assert.match(git(dir, ['status', '--porcelain=v1']).stdout, / M a\.txt/);
  assert.match(git(dir, ['diff']).stdout, /\+two/);
  assert.match(git(dir, ['log', '--format=%s']).stdout, /Initial commit/);
});

// Built from pieces so this file does not itself look like it holds secrets.
const value = 'Zq7' + 'kP2mX9vL4nR8tB3wY6cJ1hD5';
const secrets = [
  `GITHUB_TOKEN=${value}`,
  `DB_PASSWORD=${value}`,
  `DB_PASSWORD=abcdefgh${'ijklmnopqrstuvwx'}`,
  `export OPENAI_API_KEY="${value}"`,
  `AWS_SECRET_ACCESS_KEY=wJalrXUtnFEMI/K7MDENG/bPxRfiCY${'EXAMPLEKEY'}`,
  `aws_secret_access_key = ${value}`,
  `"SecretAccessKey": "${value}"`,
  `client_secret=${value}`,
  `{"password": "${value}"}`,
  `password: ${value}`,
  `"password":"p@ss!w0rd#2024"`,
  `npm_${value}0123456789ab`,
  `glpat-${value}`,
  `hf_${value}0123456789`,
  `postgres://admin:${value}@db.internal:5432/app`,
  `redis://:hunter2x@10.0.0.1:6379`,
];
const harmless = [
  'const password = input.value',
  'const password = passwordInputElement.value;',
  'const token = response.data.access_token;',
  'const apiToken = process.env.JACKALOPE_API_TOKEN || randomUUID();',
  'const token = crypto.randomBytes(32).toString("hex")',
  'this.password = hashPassword(rawPassword)',
  'const secret = generateRandomSecretValue();',
  'token: CancellationTokenSource,',
  'password: z.string().min(8),',
  'const token = req.headers["x-jackalope-token"];',
  'apiKey: "OPENAI_API_KEY",',
  'API_KEY=your_api_key_here',
  'DB_PASSWORD=<your-password>',
  'DB_PASSWORD=${DB_PASSWORD}',
  'password: "${PASSWORD}"',
  'GITHUB_TOKEN=xxxxxxxxxxxxxxxxxxxxxxxx',
  'token: ${{ secrets.GITHUB_TOKEN }}',
  'password = "changeme"',
  '<input type="password" autocomplete="current-password">',
  'postgres://user:password@localhost:5432/db',
  'postgres://${DB_USER}:${DB_PASS}@host/db',
  'https://example.com:8080/path@version',
  'maxTokens: 4096',
  'Empty password: refused. The secret: handled.',
  'npm_config_registry',
  'hf_hub_download(repo_id)',
];

test('common secret shapes are found and redacted', () => {
  for (const line of secrets) {
    assert.ok(scanSecrets(line).length > 0, `missed: ${line}`);
    const scrubbed = redactSecrets(line);
    assert.match(scrubbed, /removed\]/, line);
    for (const part of [value, 'ijklmnopqrstuvwx', 'K7MDENG', 'p@ss!w0rd', 'hunter2x']) {
      assert.ok(!scrubbed.includes(part), `left behind in: ${scrubbed}`);
    }
    assert.equal(redactSecrets(scrubbed), scrubbed);
  }
});

test('redacting a JSON value keeps the JSON readable', () => {
  assert.deepEqual(JSON.parse(redactSecrets(JSON.stringify({ password: value, keep: 1 }))), { password: '[credential removed]', keep: 1 });
});

test('ordinary code and placeholders are not flagged', () => {
  for (const line of harmless) {
    assert.deepEqual(scanSecrets(line), [], line);
    assert.equal(redactSecrets(line), line);
  }
});
