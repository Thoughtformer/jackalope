import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { browserSession } from './test-browser.mjs';
import { GIT_MISSING_MESSAGE, getGitCapability, git } from './git-workspace.mjs';
import { listShippedStarterLayouts, loadShippedStarterLayout } from './starter-templates.mjs';
import { execute, windows, fault } from './workbench-common.mjs';
import { scoped } from './scoped-path.mjs';
import { previewTypes, createPreview } from './preview-server.mjs';

export function createPreviewActions(context) {
  const { readSaved, savedLayoutsFile, paneShape, takeNotice, save, alertSoundStore, previews, rangeRoot, isClosing, item, stateDirectory, workspace } = context;
  let startingPreview = 0;
  return {
    'tool.savedLayoutsList': () => {
      const data = readSaved(savedLayoutsFile, { layouts: [] });
      const layouts = Array.isArray(data?.layouts) ? data.layouts : [];
      const userNames = new Set(layouts.map((entry) => String(entry?.name ?? '').toLowerCase()));
      const starters = listShippedStarterLayouts()
        .map((entry) => ({
          name: entry.name,
          description: entry.description,
          layout: paneShape(entry.layout),
          builtIn: true,
        }))
        .filter((entry) => !userNames.has(entry.name.toLowerCase()));
      const defaultStarter = loadShippedStarterLayout('flow-state');
      return takeNotice({
        layouts,
        starters,
        defaultLayout: defaultStarter ? paneShape(defaultStarter.layout) : null,
      });
    },
    'tool.savedLayoutSave': ({ name, layout }) => {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      if (!trimmed || trimmed.length > 80 || /[\x00-\x1f]/.test(trimmed)) {
        throw fault(400, 'Enter a layout name between 1 and 80 characters.');
      }
      if (!layout || typeof layout !== 'object' || Array.isArray(layout)) {
        throw fault(400, 'Layout data is invalid.');
      }
      const data = readSaved(savedLayoutsFile, { layouts: [] });
      const layouts = Array.isArray(data?.layouts) ? data.layouts.slice() : [];
      const idx = layouts.findIndex((entry) => entry.name.toLowerCase() === trimmed.toLowerCase());
      const entry = { name: trimmed, layout, savedAt: new Date().toISOString() };
      if (idx >= 0) layouts[idx] = entry;
      else layouts.push(entry);
      save(savedLayoutsFile, { layouts });
      return takeNotice({ layouts });
    },
    'tool.savedLayoutDelete': ({ name }) => {
      const trimmed = typeof name === 'string' ? name.trim() : '';
      const data = readSaved(savedLayoutsFile, { layouts: [] });
      const layouts = (Array.isArray(data?.layouts) ? data.layouts : [])
        .filter((entry) => entry.name.toLowerCase() !== trimmed.toLowerCase());
      save(savedLayoutsFile, { layouts });
      return takeNotice({ layouts });
    },
    'tool.alertSoundSet': (input) => alertSoundStore.set(input),
    'tool.alertSoundGet': (input) => alertSoundStore.get(input),
    'tool.alertSoundDelete': (input) => alertSoundStore.delete(input),
    'tool.alertSoundList': () => alertSoundStore.list(),
    'tool.previewStart': async ({ path = '', mode = 'static', trusted = false, rangeId }) => {
      if (previews.size + startingPreview >= 4) throw fault(409, 'Close a preview before opening another.');
      if (!['static', 'node'].includes(mode)) throw fault(400, 'Choose static or Node preview mode.');
      const file = scoped(rangeRoot(rangeId), path);
      const directory = file.stat.isDirectory() ? file.path : dirname(file.path);
      let entry = file.stat.isDirectory() ? 'index.html' : basename(file.path);
      if (mode === 'node') {
        if (!trusted) throw fault(400, 'Confirm that you trust the Node preview module.');
        if (!file.stat.isFile() || !['.js', '.mjs', '.cjs'].includes(extname(file.path).toLowerCase())) {
          throw fault(400, 'Choose a JavaScript module that exports a default response handler.');
        }
      } else {
        const html = scoped(directory, entry);
        if (!html.stat.isFile() || !previewTypes.has(extname(entry).toLowerCase())) throw fault(400, 'Choose a supported preview file or a folder containing index.html.');
      }
      startingPreview += 1;
      try {
        const preview = await createPreview(file.path, directory, mode, entry);
        if (isClosing()) {
          await preview.stop();
          throw fault(503, 'Workspace is closing.');
        }
        const id = randomUUID();
        previews.set(id, preview);
        return { id, url: preview.url, path: file.display, mode };
      } finally {
        startingPreview -= 1;
      }
    },
    'tool.previewRead': ({ id, offset }) => item(previews, id, 'Preview').log.read(offset),
    'tool.previewStop': async ({ id }) => {
      const preview = item(previews, id, 'Preview');
      await preview.stop();
      previews.delete(id);
      return { stopped: true };
    },
    'tool.browserCheck': async ({ id, selector, expected, clickSelector }) => {
      const preview = item(previews, id, 'Preview');
      const queries = [selector, clickSelector].filter((query) => query !== undefined);
      if (typeof selector !== 'string' || !queries.every((query) => typeof query === 'string' && query.length <= 300) ||
          (expected !== undefined && (typeof expected !== 'string' || expected.length > 4000))) {
        throw fault(400, 'Provide a CSS selector and optional expected text.');
      }
      await mkdir(stateDirectory, { recursive: true });
      const profile = await mkdtemp(join(stateDirectory, 'check-edge-'));
      let browser;
      try {
        try {
          browser = await browserSession(profile);
        } catch {
          browser = await browserSession(profile);
        }
        const previewOrigin = new URL(preview.url).origin;
        const outerCheck = async () => {
          if (await browser.evaluate('location.origin') !== previewOrigin) throw fault(403, 'Browser check left its workspace preview.');
        };
        await browser.cdp('Network.enable');
        await browser.cdp('Network.setBlockedURLs', { urls: ['http://*', 'https://*'], urlPatterns: [{ urlPattern: `${previewOrigin}/__jackalope_preview_updates*`, block: true }, { urlPattern: `${previewOrigin}/*`, block: false }, { urlPattern: 'http://*', block: true }, { urlPattern: 'https://*', block: true }] });
        await browser.cdp('Page.navigate', { url: preview.url });
        await browser.wait(`document.readyState === "complete" && location.origin === ${JSON.stringify(previewOrigin)}`, 'workspace preview to load');
        if (clickSelector) {
          await outerCheck();
          await browser.wait(`(() => { const el = document.querySelector(${JSON.stringify(clickSelector)}); if (!el) return false; const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0; })()`, 'click target');
          await browser.evaluate('new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))');
          await browser.clickElement(clickSelector);
          if (expected !== undefined) {
            for (let attempt = 0; attempt < 15; attempt += 1) {
              const current = await browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent ?? ""`);
              if (typeof current === 'string' && current.includes(expected)) break;
              if (attempt === 3) await browser.clickElement(clickSelector);
              await new Promise((resolveWait) => setTimeout(resolveWait, 100));
            }
          }
        }
        await outerCheck();
        const text = await browser.evaluate(`document.querySelector(${JSON.stringify(selector)})?.textContent?.slice(0, 4000) ?? null`);
        const directory = join(stateDirectory, 'browser-evidence');
        await mkdir(directory, { recursive: true });
        const artifact = `browser-${randomUUID()}.json`;
        const pixels = Buffer.from(JSON.stringify({
          url: preview.url, text, expected: expected ?? null, selector, clickSelector: clickSelector ?? null,
          browserErrors: browser.errors.length, capturedAt: new Date().toISOString(),
        }, null, 2));
        await writeFile(join(directory, artifact), pixels, { flag: 'wx' });
        return {
          passed: text !== null && (expected === undefined || text.includes(expected)) && browser.errors.length === 0,
          text, url: preview.url, browserErrors: browser.errors.length, artifact,
          sha256: createHash('sha256').update(pixels).digest('hex'),
        };
      } finally {
        try {
          await browser?.close();
        } finally {
          if (/^check-edge-[a-z0-9]+$/i.test(basename(profile)) && dirname(profile) === resolve(stateDirectory)) {
            await rm(profile, { recursive: true, force: true, maxRetries: 4 }).catch(() => {});
          }
        }
      }
    },
    'tool.integration': async ({ kind: integration, operation = 'version' }) => {
      let command, argv;
      if (integration === 'git' && ['version', 'status'].includes(operation)) {
        if (!getGitCapability().available) {
          return { available: false, ok: false, output: GIT_MISSING_MESSAGE };
        }
        command = 'git';
        argv = operation === 'version' ? ['--version'] : ['--no-optional-locks', 'status', '--short', '--branch'];
      } else if (integration === 'cloudflare' && operation === 'version') {
        command = 'wrangler';
        argv = ['--version'];
      } else {
        throw fault(403, 'This integration command is outside the read-only workbench scope.');
      }
      const options = { cwd: workspace, timeout: 6000, maxBuffer: 128000, windowsHide: true };
      try {
        const result = windows && command === 'wrangler'
          ? await execute('pwsh.exe', ['-NoProfile', '-NonInteractive', '-WindowStyle', 'Hidden', '-Command', '& wrangler --version; exit $LASTEXITCODE'], options)
          : await execute(command, argv, options);
        return { available: true, ok: true, output: result.stdout.trim() };
      } catch (error) {
        if (integration === 'cloudflare' && command === 'wrangler') {
          return { available: false, ok: false, output: 'Wrangler CLI is unavailable. Install it locally to enable this integration.' };
        }
        return { available: error.code !== 'ENOENT', ok: false, output: String(error.stderr || error.message).trim() };
      }
    },
  };
}
