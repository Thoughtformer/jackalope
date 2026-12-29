import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';

const REPO_ROOT = path.resolve('.');

test('Welcome dialog choice buttons share an identical neutral class list, have no primary/autofocus, and focus lands on dialog container', async () => {
  const html = await fs.readFile(path.join(REPO_ROOT, 'public/index.html'), 'utf8');
  const appJs = await fs.readFile(path.join(REPO_ROOT, 'public/app-about.mjs'), 'utf8');
  const css = await fs.readFile(path.join(REPO_ROOT, 'public/style.css'), 'utf8');

  const dialogMatch = /<dialog\s+id="welcome-dialog"([^>]*)>([\s\S]*?)<\/dialog>/i.exec(html);
  assert.ok(dialogMatch, 'welcome-dialog markup must exist');
  const dialogAttrs = dialogMatch[1];
  const dialogInner = dialogMatch[2];
  assert.match(dialogAttrs, /\btabindex="-1"/, 'welcome-dialog must be focusable via tabindex="-1"');

  const startBtn = /<button\b([^>]*\bid="welcome-start"[^>]*)>([^<]*)<\/button>/i.exec(dialogInner);
  const setupBtn = /<button\b([^>]*\bid="welcome-guided-setup"[^>]*)>([^<]*)<\/button>/i.exec(dialogInner);
  assert.ok(startBtn, 'welcome-start button must exist');
  assert.ok(setupBtn, 'welcome-guided-setup button must exist');

  // Exact labels and order preserved
  assert.equal(startBtn[2], 'I know my way around - skip setup');
  assert.equal(setupBtn[2], "I'm new - help me set up");
  assert.ok(startBtn.index < setupBtn.index, 'welcome-start must appear before welcome-guided-setup');

  // Identical class list, compact neutral style, no primary class
  const parseClasses = (attrs) => {
    const m = /\bclass="([^"]*)"/i.exec(attrs);
    return (m ? m[1] : '').trim().split(/\s+/).filter(Boolean).sort();
  };
  const startClasses = parseClasses(startBtn[1]);
  const setupClasses = parseClasses(setupBtn[1]);
  assert.deepEqual(startClasses, setupClasses, 'Both Welcome choice buttons must share an identical class list');
  assert.ok(startClasses.includes('btn') && startClasses.includes('btn-compact'), 'Both buttons must use existing compact button classes');
  assert.equal(startClasses.includes('primary'), false, 'Neither Welcome choice button may have the primary class');

  // Neither button has autofocus
  assert.equal(/\bautofocus\b/i.test(startBtn[1]), false, 'welcome-start must not have autofocus');
  assert.equal(/\bautofocus\b/i.test(setupBtn[1]), false, 'welcome-guided-setup must not have autofocus');

  // Initial focus goes to dialog container, never to either choice button
  assert.ok(!appJs.includes("$('welcome-start')?.focus()"), 'app.mjs must not pre-focus welcome-start');
  assert.ok(!appJs.includes("$('welcome-guided-setup')?.focus()"), 'app.mjs must not pre-focus welcome-guided-setup');
  assert.ok(appJs.includes("const focusTarget = kind === 'welcome' ? dialog : $('guide-close');"), 'openDocDialog must focus dialog container for welcome');

  // Equal-width grid and no focus ring on dialog container
  assert.match(css, /\.welcome-choice-row\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\);/s);
  assert.match(css, /#welcome-dialog:focus\s*\{\s*outline:\s*none;\s*\}/);
});
