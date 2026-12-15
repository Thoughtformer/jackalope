import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

/**
 * Hidden acceptance test runner executed by the benchmark harness AFTER an agent finishes.
 * Agents never see this file inside their throwaway worktree.
 */
export async function verifyTaskResult(task, workDir, agentOutput = '') {
  const id = task.id;
  const runNodeTest = (extraArgs = []) => {
    try {
      const out = execFileSync(process.execPath, ['--test', ...extraArgs], {
        cwd: workDir,
        timeout: 30_000,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { ok: true, output: out };
    } catch (err) {
      return { ok: false, output: `${err.stdout || ''}\n${err.stderr || ''}`.trim() };
    }
  };

  const importFresh = async (rel) => {
    const abs = path.join(workDir, rel);
    return import(`${pathToFileURL(abs).href}?t=${Date.now()}-${Math.random()}`);
  };

  if (task.customVerifyCommand) {
    try {
      const cmd = Array.isArray(task.customVerifyCommand) ? task.customVerifyCommand : [task.customVerifyCommand];
      const out = execFileSync(cmd[0], cmd.slice(1), {
        cwd: workDir,
        timeout: 60_000,
        windowsHide: true,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      return { passed: true, score: 1, details: out.slice(0, 400) };
    } catch (err) {
      return { passed: false, score: 0, details: `${err.stdout || ''}\n${err.stderr || ''}`.trim().slice(0, 400) };
    }
  }

  if (id === 'bug-fix-v1') {
    const mod = await importFresh('src/ledger.mjs');
    const tests = runNodeTest(['test/ledger.test.mjs']);
    const p1 = JSON.stringify(mod.slicePage([10, 20, 30, 40, 50], 1, 2)) === '[10,20]';
    const p2 = JSON.stringify(mod.slicePage([10, 20, 30, 40, 50], 2, 2)) === '[30,40]';
    const p3 = JSON.stringify(mod.slicePage([10, 20, 30, 40, 50], 3, 2)) === '[50]';
    const passed = tests.ok && p1 && p2 && p3;
    return { passed, score: passed ? 1 : 0, details: passed ? 'slicePage fixed and tests green' : 'slicePage failed hidden pagination checks' };
  }

  if (id === 'bug-fix-v2') {
    const mod = await importFresh('src/ledger.mjs');
    const tests = runNodeTest(['test/ledger.test.mjs']);
    let res = null;
    try { res = mod.normalizeTags([null, undefined, '  Foo ', 'foo', 42, 'Bar']); } catch {}
    const passed = tests.ok && JSON.stringify(res) === '["foo","bar"]';
    return { passed, score: passed ? 1 : 0, details: passed ? 'normalizeTags handles null/non-strings' : `Got ${JSON.stringify(res)}` };
  }

  if (id === 'feature-with-tests-v1') {
    const mod = await importFresh('src/ledger.mjs');
    const tests = runNodeTest(['test/ledger.test.mjs']);
    const fn = mod.groupByKey;
    const ok = typeof fn === 'function'
      && JSON.stringify(fn([{ k: 'a', v: 1 }, { k: 'b', v: 2 }, { k: 'a', v: 3 }], 'k'))
      === JSON.stringify({ a: [{ k: 'a', v: 1 }, { k: 'a', v: 3 }], b: [{ k: 'b', v: 2 }] });
    const passed = tests.ok && ok;
    return { passed, score: passed ? 1 : 0, details: passed ? 'groupByKey works and tests pass' : 'groupByKey missing or wrong output' };
  }

  if (id === 'feature-with-tests-v2') {
    const mod = await importFresh('src/ledger.mjs');
    const tests = runNodeTest(['test/ledger.test.mjs']);
    const fn = mod.mergeTotals;
    const ok = typeof fn === 'function'
      && JSON.stringify(fn({ a: 2, b: 3 }, { b: 4, c: 5 })) === JSON.stringify({ a: 2, b: 7, c: 5 });
    const passed = tests.ok && ok;
    return { passed, score: passed ? 1 : 0, details: passed ? 'mergeTotals works and tests pass' : 'mergeTotals missing or wrong output' };
  }

  if (id === 'refactor-v1') {
    const mod = await importFresh('src/ledger.mjs');
    const tests = runNodeTest(['test/ledger.test.mjs']);
    const ok = typeof mod.formatCurrency === 'function'
      && mod.formatCurrency(12.5) === '$12.50'
      && mod.renderSummary([{ amount: 1.5 }, { amount: 2.5 }]) === '2 items: $4.00';
    const passed = tests.ok && ok;
    return { passed, score: passed ? 1 : 0, details: passed ? 'formatCurrency extracted and tests green' : 'formatCurrency missing or summary broken' };
  }

  if (id === 'refactor-v2') {
    const mod = await importFresh('src/parser.mjs');
    const tests = runNodeTest(['test/ledger.test.mjs']);
    const ok = typeof mod.clampRange === 'function'
      && mod.clampRange(15, 0, 10) === 10
      && mod.clampNumber(15, 0, 10) === 10;
    const passed = tests.ok && ok;
    return { passed, score: passed ? 1 : 0, details: passed ? 'clampRange extracted and clampNumber preserved' : 'clampRange missing or wrong' };
  }

  if (id === 'write-tests-v1' || id === 'write-tests-v2') {
    const targetFile = id === 'write-tests-v1' ? 'stats.mjs' : 'formatter.mjs';
    const cov = runNodeTest(['--experimental-test-coverage']);
    const rx = new RegExp(`${targetFile.replace('.', '\\.')}[^\\r\\n]*?\\|\\s*([\\d.]+)`, 'i');
    const m = rx.exec(cov.output);
    const linePct = m ? Number(m[1]) : 0;
    const passed = cov.ok && linePct >= 80;
    return { passed, score: Math.min(1, linePct / 100), details: `${targetFile} line coverage: ${linePct}%` };
  }

  if (id === 'explain-code-v1' || id === 'explain-code-v2') {
    const keywords = id === 'explain-code-v1'
      ? ['slice', 'page', 'set', 'trim', '#']
      : ['mean', 'median', 'bucket', 'pad', 'iso'];
    const lower = String(agentOutput || '').toLowerCase();
    const hits = keywords.filter((k) => lower.includes(k)).length;
    const passed = hits >= 4;
    return { passed, score: hits / keywords.length, details: `Matched ${hits}/${keywords.length} key concepts` };
  }

  if (id === 'code-review-v1' || id === 'code-review-v2') {
    const patterns = id === 'code-review-v1'
      ? [/percent|100|discount/i, /==|loose|strict|===/i, /sql|inject/i, /<=|off-by-one|bounds|length/i, /token|secret|log/i]
      : [/eval|code injection/i, /traversal|\.\.|path/i, /zero|divide|infinity|nan/i, /prototype|__proto__|pollut/i, /infinite|while\s*\(\s*true\s*\)|loop/i];
    const found = patterns.filter((rx) => rx.test(String(agentOutput || ''))).length;
    const passed = found >= 3;
    return { passed, score: found / patterns.length, details: `Found ${found}/${patterns.length} planted issues` };
  }

  if (id === 'docs-v1' || id === 'docs-v2') {
    const readme = fs.readFileSync(path.join(workDir, 'README.md'), 'utf8');
    const checklist = id === 'docs-v1'
      ? [/##\s+Quick\s+Start/i, /npm\s+test/i, /slicePage/i, /normalizeTags/i]
      : [/##\s+Troubleshooting/i, /formatDurationMs/i, /parseKeyValues/i, /node\s+--test/i];
    const hits = checklist.filter((rx) => rx.test(readme)).length;
    const passed = hits === checklist.length;
    return { passed, score: hits / checklist.length, details: `README checklist: ${hits}/${checklist.length}` };
  }

  if (id === 'debug-failing-test-v1' || id === 'debug-failing-test-v2') {
    const tests = runNodeTest(['test/ledger.test.mjs']);
    return { passed: tests.ok, score: tests.ok ? 1 : 0, details: tests.ok ? 'Failing test fixed' : tests.output.slice(0, 300) };
  }

  return { passed: false, score: 0, details: `Unknown task id: ${id}` };
}
