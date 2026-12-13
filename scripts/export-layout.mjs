#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { validatePaneLayout } from '../src/workbench.mjs';

const REPO_ROOT = fileURLToPath(new URL('../', import.meta.url));
const VALID_NAME = /^[a-z0-9][a-z0-9-]{0,47}$/;

/**
 * Sanitize a saved layout node for shipping in kit/layouts/.
 * Strips folder paths, project names, account ids, profile names, URLs, and machine UUIDs;
 * keeps pane types, split directions, percentage ratios, tab order, terminal labels,
 * empty chat slot counts, collapse/link state, and active tabs.
 */
export function sanitizeLayoutForExport(node) {
  let seq = 0;
  const nextUuid = () => {
    seq += 1;
    return `00000000-0000-4000-8000-${String(seq).padStart(12, '0')}`;
  };
  const linkMap = new Map();
  const remapLink = (id) => {
    if (typeof id !== 'string' || !id.trim()) return undefined;
    if (!linkMap.has(id)) linkMap.set(id, nextUuid());
    return linkMap.get(id);
  };
  const cleanLabel = (raw) => {
    if (typeof raw !== 'string') return undefined;
    const trimmed = raw.trim().slice(0, 64);
    if (!trimmed) return undefined;
    if (/[A-Za-z]:\\|https?:\/\/|\bUsers\b/i.test(trimmed)) return 'Terminal';
    return trimmed;
  };

  const walk = (item) => {
    if (!item || typeof item !== 'object') return item;
    if (Array.isArray(item.children)) {
      const ratio = Number.isFinite(item.ratio) ? Math.round(item.ratio * 100) / 100 : undefined;
      return {
        direction: item.direction,
        ...(ratio !== undefined ? { ratio } : {}),
        children: item.children.map(walk),
      };
    }
    if (Array.isArray(item.tabs)) {
      const id = nextUuid();
      const tabs = item.tabs.map(walk);
      const activeIdx = Math.max(0, item.tabs.findIndex((t) => t?.id === item.active));
      const out = { id, tabs, active: tabs[activeIdx]?.id ?? tabs[0]?.id };
      if (item.collapsed === true) {
        out.collapsed = true;
        if (Number.isFinite(item.previousRatio)) out.previousRatio = Math.round(item.previousRatio * 100) / 100;
      }
      return out;
    }
    const out = { id: nextUuid(), kind: item.kind };
    if (item.collapsed === true) {
      out.collapsed = true;
      if (Number.isFinite(item.previousRatio)) out.previousRatio = Math.round(item.previousRatio * 100) / 100;
    }
    if (item.linkGroup) out.linkGroup = remapLink(item.linkGroup);
    if (item.kind === 'terminal') {
      const label = cleanLabel(item.label);
      if (label) out.label = label;
    }
    if (item.kind === 'chat') {
      const slots = Number.isInteger(item.slotCount) && item.slotCount >= 0
        ? Math.min(8, item.slotCount)
        : (Array.isArray(item.accounts) && item.accounts.length > 0 ? Math.min(8, item.accounts.length) : 1);
      if (slots > 0) out.slotCount = slots;
    }
    return out;
  };

  const sanitized = walk(node);
  return validatePaneLayout(sanitized);
}

/**
 * Export a named layout from <workspace>/.jackalope/saved-layouts.json into <layoutsDir>/<name>.json
 * and add/update its entry in <layoutsDir>/index.json.
 */
export function exportStarterLayout({
  name,
  description,
  workspace = REPO_ROOT,
  layoutsDir = join(REPO_ROOT, 'kit', 'layouts'),
  force = false,
}) {
  const cleanName = typeof name === 'string' ? name.trim().toLowerCase() : '';
  if (!VALID_NAME.test(cleanName)) {
    throw new Error(`Invalid layout name "${name}". Use lowercase letters, digits, and hyphens.`);
  }
  const cleanDesc = typeof description === 'string' ? description.trim() : '';
  if (!cleanDesc || cleanDesc.length > 160 || /[\r\n]/.test(cleanDesc)) {
    throw new Error('Provide a one-line description (1-160 characters).');
  }

  const savedFile = join(resolve(workspace), '.jackalope', 'saved-layouts.json');
  if (!existsSync(savedFile)) {
    throw new Error(`No saved-layouts.json found at ${savedFile}`);
  }
  const parsed = JSON.parse(readFileSync(savedFile, 'utf8'));
  const layouts = Array.isArray(parsed?.layouts) ? parsed.layouts : [];
  const found = layouts.find((entry) => String(entry?.name ?? '').trim().toLowerCase() === cleanName);
  if (!found || !found.layout) {
    throw new Error(`Layout "${cleanName}" was not found in ${savedFile}`);
  }

  const targetFile = join(layoutsDir, `${cleanName}.json`);
  if (existsSync(targetFile) && !force) {
    throw new Error(`Refusing to overwrite existing ${targetFile} without --force.`);
  }

  const cleanLayout = sanitizeLayoutForExport(found.layout);
  const outDoc = {
    name: cleanName,
    description: cleanDesc,
    version: 1,
    layout: cleanLayout,
  };

  mkdirSync(layoutsDir, { recursive: true });
  writeFileSync(targetFile, `${JSON.stringify(outDoc, null, 2)}\n`, 'utf8');

  const indexFile = join(layoutsDir, 'index.json');
  let index = [];
  if (existsSync(indexFile)) {
    try {
      const existing = JSON.parse(readFileSync(indexFile, 'utf8'));
      if (Array.isArray(existing)) index = existing;
    } catch {}
  }
  const idx = index.findIndex((item) => String(item?.name ?? '').toLowerCase() === cleanName);
  const indexEntry = { name: cleanName, description: cleanDesc };
  if (idx >= 0) index[idx] = indexEntry;
  else index.push(indexEntry);
  writeFileSync(indexFile, `${JSON.stringify(index, null, 2)}\n`, 'utf8');

  return { targetFile, indexFile, layout: outDoc };
}

function parseArgs(argv) {
  const positional = [];
  let workspace = REPO_ROOT;
  let force = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--force') {
      force = true;
    } else if (arg === '--workspace') {
      workspace = argv[++i] || '';
      if (!workspace) throw new Error('--workspace requires a folder path');
    } else if (arg.startsWith('--workspace=')) {
      workspace = arg.slice('--workspace='.length);
    } else {
      positional.push(arg);
    }
  }
  return { name: positional[0], description: positional[1], workspace, force };
}

if (process.argv[1] && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url))) {
  try {
    const opts = parseArgs(process.argv.slice(2));
    if (!opts.name || !opts.description) {
      console.error('Usage: node scripts/export-layout.mjs <layout-name> "<one-line description>" [--workspace <folder>] [--force]');
      process.exit(1);
    }
    const result = exportStarterLayout(opts);
    console.log(`Exported starter layout "${opts.name}" to ${result.targetFile}`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}
