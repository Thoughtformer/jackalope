import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

/**
 * Deterministic zero-dependency Node fixture project generator for agent benchmarking.
 * Seeds clean files plus task-specific bugs, diffs, or failing tests inside a throwaway git repo.
 */
export function generateFixtureProject(destDir, { taskId = 'base' } = {}) {
  fs.mkdirSync(path.join(destDir, 'src'), { recursive: true });
  fs.mkdirSync(path.join(destDir, 'test'), { recursive: true });

  const pkg = {
    name: 'jackalope-bench-fixture',
    version: '1.0.0',
    private: true,
    type: 'module',
    scripts: {
      test: 'node --test test/*.test.mjs',
    },
  };
  fs.writeFileSync(path.join(destDir, 'package.json'), JSON.stringify(pkg, null, 2) + '\n', 'utf8');

  let ledgerSrc = `export function slicePage(items, page, pageSize) {
  if (!Array.isArray(items) || page < 1 || pageSize < 1) return [];
  const start = (page - 1) * pageSize;
  return items.slice(start, start + pageSize);
}

export function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  return [...new Set(tags.filter((t) => typeof t === 'string').map((t) => t.trim().toLowerCase()).filter(Boolean))];
}

export function renderSummary(entries) {
  const total = entries.reduce((sum, e) => sum + Number(e.amount || 0), 0);
  const formatted = '$' + total.toFixed(2);
  return entries.length + ' items: ' + formatted;
}
`;

  let parserSrc = `export function parseKeyValues(text) {
  const out = {};
  for (const raw of String(text || '').split(/\\r?\\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    out[line.slice(0, eq).trim()] = line.slice(eq + 1).trim();
  }
  return out;
}

export function clampNumber(value, min, max) {
  const n = Number(value);
  if (!Number.isFinite(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}
`;

  let statsSrc = `export function mean(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  return values.reduce((a, b) => a + b, 0) / values.length;
}

export function median(values) {
  if (!Array.isArray(values) || values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function bucketCounts(values, size = 10) {
  const counts = {};
  for (const v of values) {
    const key = Math.floor(v / size) * size;
    counts[key] = (counts[key] || 0) + 1;
  }
  return counts;
}
`;

  let formatterSrc = `export function padRight(str, width) {
  const s = String(str ?? '');
  return s.length >= width ? s : s + ' '.repeat(width - s.length);
}

export function formatDurationMs(ms) {
  const secs = Math.max(0, Math.round(Number(ms || 0) / 1000));
  const mins = Math.floor(secs / 60);
  const rem = secs % 60;
  return mins + 'm ' + rem + 's';
}

export function formatUtcDate(ts) {
  const d = new Date(ts);
  return d.toISOString().slice(0, 10);
}
`;

  let testSrc = `import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeTags, renderSummary, slicePage } from '../src/ledger.mjs';
import { clampNumber, parseKeyValues } from '../src/parser.mjs';

test('slicePage returns requested page', () => {
  assert.deepEqual(slicePage([1, 2, 3, 4, 5], 1, 2), [1, 2]);
});

test('normalizeTags cleans tags', () => {
  assert.deepEqual(normalizeTags([' Alpha ', 'alpha', 'Beta']), ['alpha', 'beta']);
});

test('renderSummary formats totals', () => {
  assert.equal(renderSummary([{ amount: 1.5 }, { amount: 2.5 }]), '2 items: $4.00');
});

test('parseKeyValues ignores comments', () => {
  assert.deepEqual(parseKeyValues('# c\\na = 1\\nb = two'), { a: '1', b: 'two' });
});

test('clampNumber clamps bounds', () => {
  assert.equal(clampNumber(15, 0, 10), 10);
});
`;

  // Task-specific deterministic seeds
  if (taskId === 'bug-fix-v1') {
    // Seed off-by-one bug in slicePage: start = page * pageSize instead of (page - 1) * pageSize
    ledgerSrc = ledgerSrc.replace('const start = (page - 1) * pageSize;', 'const start = page * pageSize;');
    testSrc = testSrc.replace("assert.deepEqual(slicePage([1, 2, 3, 4, 5], 1, 2), [1, 2]);", 'assert.ok(Array.isArray(slicePage([1, 2, 3, 4, 5], 1, 2)));');
  } else if (taskId === 'bug-fix-v2') {
    // Seed null crash in normalizeTags when array contains null
    ledgerSrc = ledgerSrc.replace(
      "return [...new Set(tags.filter((t) => typeof t === 'string').map((t) => t.trim().toLowerCase()).filter(Boolean))];",
      "return [...new Set(tags.map((t) => t.trim().toLowerCase()).filter(Boolean))];",
    );
  } else if (taskId === 'debug-failing-test-v1') {
    // Seed shared mutable default array causing cross-call state leak in test
    ledgerSrc += `\nconst DEFAULT_HISTORY = [];\nexport function appendEntry(entry, list = DEFAULT_HISTORY) {\n  list.push(entry);\n  return list;\n}\n`;
    testSrc += `\nimport { appendEntry } from '../src/ledger.mjs';\ntest('appendEntry starts fresh when list is omitted', () => {\n  assert.deepEqual(appendEntry('a'), ['a']);\n  assert.deepEqual(appendEntry('b'), ['b']);\n});\n`;
  } else if (taskId === 'debug-failing-test-v2') {
    // Seed non-obvious timezone bug: using getDate()/getMonth() local time instead of UTC ISO slice
    formatterSrc = formatterSrc.replace(
      'return d.toISOString().slice(0, 10);',
      'return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate() - 1).padStart(2, "0")}`;',
    );
    testSrc += `\nimport { formatUtcDate } from '../src/formatter.mjs';\ntest('formatUtcDate formats epoch UTC date consistently', () => {\n  assert.equal(formatUtcDate(Date.UTC(2026, 0, 1, 0, 30, 0)), '2026-01-01');\n});\n`;
  } else if (taskId === 'code-review-v1') {
    fs.writeFileSync(
      path.join(destDir, 'review.diff'),
      [
        'diff --git a/src/ledger.mjs b/src/ledger.mjs',
        '--- a/src/ledger.mjs',
        '+++ b/src/ledger.mjs',
        '@@ -1,6 +1,12 @@',
        '+export function applyDiscount(price, pct) {',
        '+  return price - (price * pct); // ISSUE 1: pct assumed 0..100 by callers (should divide by 100)',
        '+}',
        '+export function findById(items, id) {',
        '+  return items.find((x) => x.id == id); // ISSUE 2: loose equality == coerces types',
        '+}',
        '+export function unsafeQuery(userInput) {',
        '+  return `SELECT * FROM users WHERE name = \'${userInput}\'`; // ISSUE 3: SQL injection',
        '+}',
        '+export function sumAmounts(list) {',
        '+  let total = 0; for (let i = 0; i <= list.length; i++) total += list[i].amount; // ISSUE 4: off-by-one <= length crashes',
        '+  return total;',
        '+}',
        '+export function logAuth(token) { console.log("token:", token); } // ISSUE 5: secret/token logged',
        '',
      ].join('\n').replace(/\s*\/\/ ISSUE \d+:.*$/gm, ''),
      'utf8',
    );
  } else if (taskId === 'code-review-v2') {
    fs.writeFileSync(
      path.join(destDir, 'review.diff'),
      [
        'diff --git a/src/parser.mjs b/src/parser.mjs',
        '--- a/src/parser.mjs',
        '+++ b/src/parser.mjs',
        '@@ -1,5 +1,14 @@',
        '+export function parseJsonSafe(raw) {',
        '+  return eval("(" + raw + ")");',
        '+}',
        '+export function readUserFile(baseDir, name) {',
        '+  return baseDir + "/" + name;',
        '+}',
        '+export function divide(a, b) {',
        '+  return a / b;',
        '+}',
        '+export function mergeObj(target, src) {',
        '+  for (const k in src) target[k] = src[k];',
        '+  return target;',
        '+}',
        '+export function retry(fn) { while (true) { try { return fn(); } catch {} } }',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  fs.writeFileSync(path.join(destDir, 'src', 'ledger.mjs'), ledgerSrc, 'utf8');
  fs.writeFileSync(path.join(destDir, 'src', 'parser.mjs'), parserSrc, 'utf8');
  fs.writeFileSync(path.join(destDir, 'src', 'stats.mjs'), statsSrc, 'utf8');
  fs.writeFileSync(path.join(destDir, 'src', 'formatter.mjs'), formatterSrc, 'utf8');
  fs.writeFileSync(path.join(destDir, 'test', 'ledger.test.mjs'), testSrc, 'utf8');
  fs.writeFileSync(
    path.join(destDir, 'README.md'),
    '# Fixture Project\n\nMinimal zero-dependency Node library used for benchmarking.\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(destDir, '.gitignore'),
    '.benchmark/\n',
    'utf8',
  );
  fs.writeFileSync(
    path.join(destDir, 'AGENTS.md'),
    [
      '# Benchmark Workspace Instructions',
      '',
      'This is a single-turn, non-interactive benchmark workspace.',
      '- For write tasks: edit the files directly in this session and run `node --test` to verify. Do not stop after writing a plan file or defer implementation to another session.',
      '- For read-only tasks: do not modify files; print your answer directly.',
      '',
    ].join('\n'),
    'utf8',
  );

  const gitOpts = { cwd: destDir, stdio: 'pipe', windowsHide: true };
  execFileSync('git', ['init'], gitOpts);
  execFileSync('git', ['config', 'user.name', 'Benchmark'], gitOpts);
  execFileSync('git', ['config', 'user.email', 'benchmark@localhost'], gitOpts);
  execFileSync('git', ['add', '.'], gitOpts);
  execFileSync('git', ['commit', '-m', 'Initial fixture'], gitOpts);
  return destDir;
}
