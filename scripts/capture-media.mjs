import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { initVersionHistory } from '../src/git-workspace.mjs';
import { startWorkspace } from '../src/server.mjs';
import { browserSession, sleep } from '../src/test-browser.mjs';

if (process.platform !== 'win32') {
  console.error('scripts/capture-media.mjs requires Windows (headless Edge).');
  process.exit(1);
}

const OUT_DIR = resolve('docs/assets/showcase');
const DEMO_PARENT = 'C:/Users/Public/jackalope-demo';
const DEMO_PROJECT = join(DEMO_PARENT, 'orchard-notes');
const DEMO_STATE = join(DEMO_PARENT, '.capture-state');
const DEMO_HOME = join(DEMO_PARENT, '.capture-home');
const DEMO_EDGE = join(DEMO_PARENT, '.capture-edge');
const DEMO_TMP = join(DEMO_PARENT, '.capture-tmp');
const FFMPEG_FALLBACK = 'C:/Program Files/Tracktion/Waveform 14/ffmpeg.exe';

function findFfmpeg() {
  try {
    execFileSync('ffmpeg', ['-version'], { stdio: 'ignore', windowsHide: true });
    return 'ffmpeg';
  } catch {}
  if (existsSync(FFMPEG_FALLBACK)) return FFMPEG_FALLBACK;
  throw new Error('ffmpeg not found on PATH or at ' + FFMPEG_FALLBACK);
}

async function prepareDemoProject() {
  await rm(DEMO_PARENT, { recursive: true, force: true });
  await mkdir(join(DEMO_PROJECT, 'src'), { recursive: true });
  await mkdir(join(DEMO_PROJECT, 'test'), { recursive: true });
  await mkdir(DEMO_STATE, { recursive: true });
  await mkdir(DEMO_HOME, { recursive: true });
  await mkdir(DEMO_TMP, { recursive: true });

  await writeFile(join(DEMO_PROJECT, 'README.md'), [
    '# Orchard Notes',
    '',
    'A tiny local demo project for recording seasonal orchard observations.',
    '',
    '## Quick check',
    '```sh',
    'node --test test/notes.test.mjs',
    '```',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(DEMO_PROJECT, 'package.json'), JSON.stringify({
    name: 'orchard-notes',
    version: '0.1.0',
    type: 'module',
    scripts: { test: 'node --test test/notes.test.mjs' },
  }, null, 2) + '\n', 'utf8');
  await writeFile(join(DEMO_PROJECT, 'jackalope.toml'), [
    'verify_command = ["node", "--test", "test/notes.test.mjs"]',
    'owned_paths = ["src/**", "test/**"]',
    'protected_paths = [".env*", "jackalope.toml"]',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(DEMO_PROJECT, 'src', 'notes.mjs'), [
    'export const notes = [',
    '  { id: 1, block: "North", title: "First apple bloom", done: true },',
    '  { id: 2, block: "South", title: "Check drip lines", done: false },',
    '];',
    '',
    'export function pendingCount(items = notes) {',
    '  return items.filter((item) => !item.done).length;',
    '}',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(DEMO_PROJECT, 'src', 'weather.mjs'), [
    'export function frostRisk(tempC) {',
    '  return tempC <= 2 ? "watch" : "clear";',
    '}',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(DEMO_PROJECT, 'test', 'notes.test.mjs'), [
    "import assert from 'node:assert/strict';",
    "import test from 'node:test';",
    "import { pendingCount } from '../src/notes.mjs';",
    '',
    "test('counts pending orchard notes', () => {",
    '  assert.equal(pendingCount(), 1);',
    '});',
    '',
  ].join('\n'), 'utf8');

  initVersionHistory(DEMO_PROJECT);

  // Realistic uncommitted edit (keeps pendingCount() === 1 so tests pass cleanly)
  await writeFile(join(DEMO_PROJECT, 'src', 'notes.mjs'), [
    'export const notes = [',
    '  { id: 1, block: "North", title: "First apple bloom", done: true },',
    '  { id: 2, block: "South", title: "Check drip lines", done: false },',
    '  { id: 3, block: "West", title: "Prune pear saplings", done: true },',
    '];',
    '',
    'export function pendingCount(items = notes) {',
    '  return items.filter((item) => !item.done).length;',
    '}',
    '',
    'export function byBlock(block, items = notes) {',
    '  return items.filter((item) => item.block === block);',
    '}',
    '',
  ].join('\n'), 'utf8');
  await writeFile(join(DEMO_PROJECT, 'src', 'summary.mjs'), [
    "import { notes, pendingCount } from './notes.mjs';",
    '',
    'export function formatSummary() {',
    '  return `${notes.length} notes (${pendingCount()} open)`;',
    '}',
    '',
  ].join('\n'), 'utf8');
}

function buildDemoVideos(ffmpeg, slides, tempDir) {
  const fontFile = 'C\\:/Windows/Fonts/segoeuib.ttf';
  const titledPaths = [];
  const clipDir = process.argv[2];
  const clip = clipDir ? readdirSync(clipDir).sort().map((name) => join(clipDir, name)) : [];
  for (let i = 0; i < slides.length; i += 1) {
    const { file, title } = slides[i];
    const outPng = join(tempDir, `slide-${String(i).padStart(2, '0')}.png`);
    const escaped = title.replace(/\\/g, '\\\\').replace(/:/g, '\\:').replace(/'/g, "\\'");
    const vf = `scale=1280:800:force_original_aspect_ratio=decrease,pad=1280:848:(1280-iw)/2:48+(800-ih)/2:#0c0e12,drawtext=fontfile='${fontFile}':text='${escaped}':fontcolor=#e7edf5:fontsize=22:x=(w-text_w)/2:y=(48-text_h)/2`;
    execFileSync(ffmpeg, ['-y', '-i', join(OUT_DIR, file), '-vf', vf, outPng], { stdio: 'pipe', windowsHide: true });
    titledPaths.push(outPng);
  }
  const clipPaths = clip.map((frame, i) => {
    const outPng = join(tempDir, `clip-${String(i).padStart(3, '0')}.png`);
    const vf = `scale=1280:800:force_original_aspect_ratio=decrease,pad=1280:848:(1280-iw)/2:48+(800-ih)/2:#0c0e12,drawtext=fontfile='${fontFile}':text='Four agents working side by side':fontcolor=#e7edf5:fontsize=22:x=(w-text_w)/2:y=(48-text_h)/2`;
    execFileSync(ffmpeg, ['-y', '-i', frame, '-vf', vf, outPng], { stdio: 'pipe', windowsHide: true });
    return outPng;
  });

  const concatFile = join(tempDir, 'slides.txt');
  const lines = [];
  for (const p of clipPaths) lines.push(`file '${p.replace(/\\/g, '/')}'`, 'duration 0.25');
  for (const p of titledPaths) {
    lines.push(`file '${p.replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
    lines.push('duration 4');
  }
  lines.push(`file '${titledPaths[titledPaths.length - 1].replace(/\\/g, '/').replace(/'/g, "'\\''")}'`);
  execFileSync('node', ['-e', `require('node:fs').writeFileSync(${JSON.stringify(concatFile)}, ${JSON.stringify(lines.join('\n') + '\n')})`], { windowsHide: true });

  const mp4Path = join(OUT_DIR, 'demo.mp4');
  execFileSync(ffmpeg, [
    '-y', '-f', 'concat', '-safe', '0', '-i', concatFile,
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-r', '10', '-movflags', '+faststart',
    mp4Path,
  ], { stdio: 'pipe', windowsHide: true });

  const palettePath = join(tempDir, 'palette.png');
  const gifPath = join(OUT_DIR, 'demo.gif');
  const encodeGif = (width) => {
    const scaleFilter = `fps=4,scale=${width}:-1:flags=lanczos`;
    execFileSync(ffmpeg, [
      '-y', '-i', mp4Path, '-vf', `${scaleFilter},palettegen=stats_mode=diff`, palettePath,
    ], { stdio: 'pipe', windowsHide: true });
    execFileSync(ffmpeg, [
      '-y', '-i', mp4Path, '-i', palettePath,
      '-lavfi', `${scaleFilter}[x];[x][1:v]paletteuse=dither=bayer:bayer_scale=3`,
      '-loop', '0', gifPath,
    ], { stdio: 'pipe', windowsHide: true });
    return statSync(gifPath).size;
  };

  let gifSize = encodeGif(1280);
  if (gifSize > 5 * 1024 * 1024) gifSize = encodeGif(1024);
  if (gifSize > 5 * 1024 * 1024) gifSize = encodeGif(900);
  return { mp4Size: statSync(mp4Path).size, gifSize };
}

const ffmpeg = findFfmpeg();
await mkdir(OUT_DIR, { recursive: true });
await prepareDemoProject();

// Start headless Edge first (while real USERPROFILE/LOCALAPPDATA is intact), then point HOME/USERPROFILE at neutral DEMO_HOME
const origHome = process.env.HOME;
const origUserProfile = process.env.USERPROFILE;
let browser;
let runtime;

try {
  browser = await browserSession(DEMO_EDGE);
  process.env.HOME = DEMO_HOME;
  process.env.USERPROFILE = DEMO_HOME;

  runtime = await startWorkspace({
    port: 0,
    workspaceRoot: DEMO_PROJECT,
    stateDirectory: DEMO_STATE,
    homeDir: DEMO_HOME,
    adapters: {
      discoverProviders: async () => [],
      runProvider: async () => ({ ok: true, text: 'ok', exitCode: 0, usage: {} }),
    },
  });

  const { cdp, evaluate, wait, type, key } = browser;
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1280, height: 800, deviceScaleFactor: 1, mobile: false });
  await cdp('Page.navigate', { url: runtime.bootstrapUrl });

  const shot = async (name) => {
    await sleep(500);
    const { data } = await cdp('Page.captureScreenshot', { format: 'png' });
    const outPath = join(OUT_DIR, `${name}.png`);
    await writeFile(outPath, Buffer.from(data, 'base64'));
    return statSync(outPath).size;
  };

  const closeEmptyChatPanes = async () => {
    for (let i = 0; i < 3; i += 1) {
      const hasChat = await evaluate('Boolean(document.querySelector(".workbench-pane[data-kind=chat]"))');
      if (!hasChat) break;
      await evaluate(`(() => {
        const pane = document.querySelector('.workbench-pane[data-kind=chat]');
        if (!pane) return;
        const r = pane.getBoundingClientRect();
        pane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: r.left + 40, clientY: r.top + 40 }));
      })()`);
      await sleep(150);
      await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => /close pane/i.test(b.textContent || ""))?.click()');
      await sleep(200);
    }
  };

  const dismissFeedbackAndBanners = async ({ keepNextStep = false } = {}) => {
    await evaluate(`(() => {
      const fb = document.getElementById('dismiss-feedback');
      if (fb && !document.getElementById('feedback')?.hidden) fb.click();
      for (const b of document.querySelectorAll('.workflow-upgrade-banner:not([hidden])')) {
        if (${keepNextStep} && b.id === 'next-step-banner') continue;
        const dismiss = [...b.querySelectorAll('button')].find((x) => /no thanks|not now|dismiss/i.test(x.textContent || ''));
        if (dismiss) dismiss.click();
      }
    })()`);
    await sleep(150);
  };

  const runDemoTerminal = async () => {
    const activeTerm = '.workbench-pane[data-kind=terminal]:not([hidden])';
    await wait(`Boolean(document.querySelector(${JSON.stringify(activeTerm)}))`, 'terminal pane ready');
    // Click Start shell if terminal is not yet started
    await evaluate(`(() => {
      const pane = document.querySelector(${JSON.stringify(activeTerm)});
      const startBtn = pane && [...pane.querySelectorAll('button')].find((b) => /^start shell$/i.test(b.textContent?.trim() || ''));
      if (startBtn) startBtn.click();
    })()`);
    const termInputSel = `${activeTerm} form input, ${activeTerm} textarea.xterm-helper-textarea`;
    await wait(`Boolean(document.querySelector(${JSON.stringify(termInputSel)}))`, 'terminal input ready');
    const isPipeInput = await evaluate(`Boolean(document.querySelector(${JSON.stringify(`${activeTerm} form input`)}))`);
    const demoCmd = 'Clear-Host; Write-Output "[demo] Orchard Notes -- local verification run"; node --test test/notes.test.mjs';
    if (isPipeInput) {
      await evaluate(`(() => {
        const form = document.querySelector(${JSON.stringify(`${activeTerm} form`)});
        const inp = form.querySelector('input');
        inp.value = ${JSON.stringify(demoCmd)};
        inp.dispatchEvent(new Event('input', { bubbles: true }));
        form.requestSubmit();
      })()`);
    } else {
      await wait(`document.querySelector(${JSON.stringify(activeTerm)})?.innerText?.includes("orchard-notes>")`, 'shell prompt ready');
      await evaluate(`document.querySelector(${JSON.stringify(`${activeTerm} textarea.xterm-helper-textarea`)})?.focus()`);
      await type(demoCmd);
      await key('Enter', 'Enter', 13);
    }
    await wait(`document.querySelector(${JSON.stringify(activeTerm)})?.innerText?.includes("pass 1")`, 'demo test output rendered');
    await sleep(300);
  };

  const openNotesAndDiff = async () => {
    await wait('Boolean(document.querySelector("#file-list .file-tree-row[data-file-path=src]"))', 'files loaded');
    await evaluate('document.querySelector("#file-list .file-tree-row[data-file-path=src]")?.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))');
    await wait('Boolean(document.querySelector(\'#file-list .file-tree-row[data-file-path="src/notes.mjs"]\'))', 'src folder opened');
    await evaluate('document.querySelector(\'#file-list .file-tree-row[data-file-path="src/notes.mjs"]\')?.click()');
    await wait('Boolean(document.getElementById("editor")?.value?.includes("Prune pear saplings"))', 'editor loaded src/notes.mjs');
    await evaluate('document.getElementById("files-up")?.click()');
    await sleep(250);
    await wait('Boolean(document.querySelector(".workbench-pane[data-kind=changes] button"))', 'changes loaded');
    await evaluate(`(() => {
      const buttons = [...document.querySelectorAll('.workbench-pane[data-kind=changes] button')];
      const diffBtn = buttons.find((b) => b.textContent?.includes('notes.mjs'));
      if (diffBtn) diffBtn.click();
    })()`);
    await sleep(350);
  };

  // First run is what a new user sees; then mark it done and load the workbench.
  await wait('document.getElementById("first-run-dialog")?.open === true', 'first run opened');
  await wait('document.getElementById("splash")?.hidden === true', 'splash hidden');
  await sleep(700);

  // 1. welcome.png
  await shot('welcome');

  await evaluate('localStorage.setItem("jackalope-setup-choice","completed");localStorage.setItem("jackalope-next-step-dismissed","1")');
  await cdp('Page.reload', {});
  await wait('Boolean(document.querySelector(".workbench-pane[data-kind=files]"))', 'files pane mounted');
  await sleep(1_500);
  await closeEmptyChatPanes();
  await dismissFeedbackAndBanners();

  // Populate Files, Editor, Changes, Log Editor, and Terminal with demo content
  await openNotesAndDiff();
  await runDemoTerminal();

  // 2. files-diffs.png (preserve existing hero-control-room.png as slide 1 of the demo video)
  await shot('files-diffs');

  // 4. theme.png (Field Notebook light theme)
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", altKey: true, bubbles: true, cancelable: true }))');
  await wait('Boolean(document.querySelector(".theme-select-label select"))', 'theme selector');
  await evaluate(`(() => {
    const sel = document.querySelector('.theme-select-label select');
    sel.value = 'field-notebook';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(300);
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", altKey: true, bubbles: true, cancelable: true }))');
  await wait('document.documentElement.dataset.theme === "field-notebook"', 'field-notebook active');
  await shot('theme');

  // Switch back to Default Dark
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: "s", altKey: true, bubbles: true, cancelable: true }))');
  await evaluate(`(() => {
    const sel = document.querySelector('.theme-select-label select');
    sel.value = 'default-dark';
    sel.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await sleep(300);

  // 5. agent-sounds.png (Settings scrolled to the 8-agent alert sounds section)
  await wait('Boolean(document.querySelector(".alert-agent-sounds"))', 'agent sounds list');
  await evaluate('document.querySelector(".alert-agent-sounds").scrollIntoView({ block: "center" })');
  await shot('agent-sounds');

  // 6. skills.png (Library view with Skills populated and a skill selected)
  await evaluate('document.querySelector("button[data-view=library]")?.click()');
  await wait('document.getElementById("view-library")?.hidden === false', 'library visible');
  await sleep(400);
  await evaluate(`(() => {
    const rows = [...document.querySelectorAll('#skills button, #skills .skill-row, #skills li')];
    const target = rows.find((r) => /trailhead|tdd|grilling|antlers/i.test(r.textContent || '')) || rows[0];
    if (target) target.click();
  })()`);
  await shot('skills');

  // Return to workbench for new-project.png and recommendation-card.png
  await evaluate('document.dispatchEvent(new KeyboardEvent("keydown", { key: " ", altKey: true, bubbles: true, cancelable: true }))');
  await wait('document.getElementById("view-workbench")?.hidden === false', 'workbench visible');

  // 7. new-project.png (New project dialog filled in with neutral invented path)
  await evaluate('document.getElementById("range-add").click()');
  await sleep(150);
  await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent === "New project")?.click()');
  await wait('document.getElementById("new-project-dialog")?.open === true', 'new project dialog open');
  await evaluate(`(() => {
    document.getElementById('new-project-name').value = 'field-atlas';
    document.getElementById('new-project-parent').value = 'C:\\\\Users\\\\Public\\\\jackalope-demo';
  })()`);
  await shot('new-project');
  await evaluate('document.getElementById("new-project-cancel").click()');
  await wait('document.getElementById("new-project-dialog")?.open === false', 'new project closed');

  // 8. recommendation-card.png — open demo project to trigger onboarding -> recommendation card
  await evaluate('document.getElementById("range-add").click()');
  await sleep(150);
  await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => b.textContent === "Open existing")?.click()');
  await wait('document.getElementById("range-form")?.hidden === false', 'range form open');
  await evaluate(`(() => {
    const form = document.getElementById('range-form');
    form.elements.root.value = ${JSON.stringify(DEMO_PROJECT)};
    form.requestSubmit();
  })()`);
  await sleep(450);
  for (let i = 0; i < 2; i += 1) {
    await evaluate(`(() => {
      const dlg = document.querySelector('dialog[open]');
      if (dlg) {
        const cancel = [...dlg.querySelectorAll('button')].find((b) => /skip|cancel|not now|close/i.test(b.textContent || ''));
        if (cancel) cancel.click(); else dlg.close();
      }
    })()`);
    await sleep(300);
  }
  await wait('document.getElementById("next-step-banner")?.hidden === false', 'recommendation card visible');

  // Remove the duplicate inactive initial Range so "orchard-notes" appears only once in Ranges
  await evaluate(`(() => {
    const inactive = [...document.querySelectorAll('#range-list .sidebar-row')].find((r) => r.getAttribute('aria-current') !== 'true');
    if (inactive) {
      const rect = inactive.getBoundingClientRect();
      inactive.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: rect.left + 20, clientY: rect.top + 10 }));
    }
  })()`);
  await sleep(150);
  await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => /^remove$/i.test(b.textContent?.trim() || ""))?.click()');
  await wait('document.querySelectorAll("#range-list .sidebar-row").length === 1', 'duplicate range removed');

  // Load flow-state, close empty chat pane, dismiss feedback/upgrade banner, populate panes
  await evaluate(`(() => {
    const emptyPane = document.querySelector('.workbench-pane[data-kind=empty]');
    if (emptyPane) emptyPane.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, button: 2, clientX: 400, clientY: 300 }));
  })()`);
  await sleep(200);
  await evaluate('[...document.querySelectorAll(".pane-menu button")].find((b) => /reset to flow-state/i.test(b.textContent || ""))?.click()');
  await wait('Boolean(document.querySelector("#file-list .file-tree-row[data-file-path=src]"))', 'second range files loaded');
  await closeEmptyChatPanes();
  await dismissFeedbackAndBanners({ keepNextStep: true });
  await openNotesAndDiff();
  await runDemoTerminal();
  await dismissFeedbackAndBanners({ keepNextStep: true });
  await shot('recommendation-card');

  const slides = [
    { file: 'hero-control-room.png', title: 'J.A.C.K.A.L.O.P.E. — Local Meta-Harness Control Room' },
    { file: 'summary-view.png', title: 'Summary Highlights — Asked, Changed, Tested, Done' },
    { file: 'new-project.png', title: 'New Project Setup with Folder Picker' },
    { file: 'recommendation-card.png', title: 'Post-Onboarding Next-Step Recommendation' },
    { file: 'files-diffs.png', title: 'Scoped Files, Editor, Changes & Live Diffs' },
    { file: 'theme.png', title: 'Light Theme — Field Notebook (15 Contrast-Checked Themes)' },
    { file: 'agent-sounds.png', title: 'Per-Agent Attention Sounds in Settings' },
    { file: 'skills.png', title: 'Library — Workflows, Roles & Skills' },
    { file: 'welcome.png', title: 'Guided First-Run Welcome' },
  ];

  const { mp4Size, gifSize } = buildDemoVideos(ffmpeg, slides, DEMO_TMP);
  console.log(`Captured 7 PNGs + demo.mp4 (${mp4Size} B) + demo.gif (${gifSize} B)`);
  if (browser.errors.length) {
    console.log('Browser errors:', JSON.stringify(browser.errors));
  }
} finally {
  if (origHome !== undefined) process.env.HOME = origHome;
  if (origUserProfile !== undefined) process.env.USERPROFILE = origUserProfile;
  if (browser) await browser.close();
  if (runtime) await runtime.close();
  await rm(DEMO_PARENT, { recursive: true, force: true }).catch(() => {});
}
process.exit(0);
