import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { loadShippedStarterLayout } from './starter-templates.mjs';

export const DEFAULT_SHOWCASE_PROJECT = 'C:\\Projects\\jackalope-demo';
export const SHOWCASE_RANGE_ID = '00000000-0000-4000-8000-000000000099';

const SHOWCASE_CHAT_ACCOUNTS = [
  { id: 'showcase-claude', provider: 'claude', label: 'Claude', role: 'reviewer', tier: 'free' },
  { id: 'showcase-chatgpt', provider: 'chatgpt', label: 'ChatGPT', role: 'reviewer', tier: 'free' },
  { id: 'showcase-gemini', provider: 'gemini', label: 'Gemini', role: 'researcher', tier: 'free' },
  { id: 'showcase-grok', provider: 'grok', label: 'Grok', role: 'scout', tier: 'free' },
];

export function defaultShowcaseDataDir({ localAppData = process.env.LOCALAPPDATA, home = homedir() } = {}) {
  const base = localAppData || join(home, 'AppData', 'Local');
  return resolve(base, 'Jackalope', 'showcase');
}

export function resolveShowcasePaths({
  dataDir,
  showcaseProject,
  localAppData = process.env.LOCALAPPDATA,
  home = homedir(),
} = {}) {
  const rootDir = resolve(dataDir || defaultShowcaseDataDir({ localAppData, home }));
  const stateDirectory = join(rootDir, 'state');
  const muxDirectory = join(rootDir, 'mux');
  const projectDir = resolve(showcaseProject || DEFAULT_SHOWCASE_PROJECT);
  return {
    dataDir: rootDir,
    stateDirectory,
    muxDirectory,
    muxAccountsFile: join(muxDirectory, 'accounts.toml'),
    allocationFile: join(muxDirectory, 'allocation.toml'),
    layoutFile: join(stateDirectory, 'layout.json'),
    savedLayoutsFile: join(stateDirectory, 'saved-layouts.json'),
    chatProfilesDir: join(stateDirectory, 'chat-profiles'),
    updateCacheFile: join(rootDir, 'update-check.json'),
    webViewUserDataDir: join(rootDir, 'webview2'),
    logsDir: join(rootDir, 'logs'),
    projectDir,
  };
}

export function buildShowcaseLayout() {
  const starter = loadShippedStarterLayout('flow-state');
  const baseLayout = starter?.layout ? JSON.parse(JSON.stringify(starter.layout)) : null;
  if (!baseLayout) throw new Error('Default flow-state layout is missing.');

  const terminalTabs = [
    { id: '00000000-0000-4000-8000-000000000002', kind: 'terminal', label: 'Claude Code', startedAgent: 'claude' },
    { id: '00000000-0000-4000-8000-000000000003', kind: 'terminal', label: 'Codex', startedAgent: 'codex' },
    { id: '00000000-0000-4000-8000-000000000004', kind: 'terminal', label: 'Antigravity', startedAgent: 'agy' },
    { id: '00000000-0000-4000-8000-000000000005', kind: 'terminal', label: 'POWERSHELL', autoStart: true },
  ];

  function patch(node) {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.children)) {
      for (const child of node.children) patch(child);
      return;
    }
    if (Array.isArray(node.tabs) && node.tabs.some((tab) => tab.kind === 'terminal')) {
      node.tabs = terminalTabs;
      node.active = '00000000-0000-4000-8000-000000000005';
      return;
    }
    if (node.kind === 'chat') {
      node.accounts = SHOWCASE_CHAT_ACCOUNTS.map((entry) => entry.id);
      node.account = SHOWCASE_CHAT_ACCOUNTS[0].id;
      node.slotCount = SHOWCASE_CHAT_ACCOUNTS.length;
    }
  }

  patch(baseLayout);
  return baseLayout;
}

function renderShowcaseAccountsToml() {
  return SHOWCASE_CHAT_ACCOUNTS.map((entry) => [
    '[[account]]',
    `id = ${JSON.stringify(entry.id)}`,
    `provider = ${JSON.stringify(entry.provider)}`,
    `label = ${JSON.stringify(entry.label)}`,
    `role = ${JSON.stringify(entry.role)}`,
    `tier = ${JSON.stringify(entry.tier)}`,
    'surface = "chat-manual"',
    `browser_profile = ${JSON.stringify(`mux-managed-${entry.id}`)}`,
    'color = ""',
    'capped_until = ""',
    '',
  ].join('\n')).join('\n');
}

export function prepareShowcaseEnvironment({
  dataDir,
  showcaseProject,
  reset = false,
  localAppData = process.env.LOCALAPPDATA,
  home = homedir(),
} = {}) {
  const paths = resolveShowcasePaths({ dataDir, showcaseProject, localAppData, home });
  if (reset && existsSync(paths.dataDir)) {
    rmSync(paths.dataDir, { recursive: true, force: true });
  }
  mkdirSync(paths.stateDirectory, { recursive: true });
  mkdirSync(paths.muxDirectory, { recursive: true });
  mkdirSync(paths.projectDir, { recursive: true });

  if (!existsSync(paths.muxAccountsFile)) {
    writeFileSync(paths.muxAccountsFile, renderShowcaseAccountsToml(), 'utf8');
  }
  let needsLayoutSeed = !existsSync(paths.layoutFile);
  if (!needsLayoutSeed) {
    try {
      const existing = JSON.parse(readFileSync(paths.layoutFile, 'utf8'));
      if (existing?.activeRange === 'showcase-range' || !Array.isArray(existing?.ranges) ||
          existing.ranges.some((r) => typeof r?.id !== 'string' || !/^[a-f0-9-]{36}$/i.test(r.id))) {
        needsLayoutSeed = true;
      }
    } catch {
      needsLayoutSeed = true;
    }
  }
  if (needsLayoutSeed) {
    const projectName = basename(paths.projectDir) || 'jackalope-demo';
    const layoutState = {
      schemaVersion: 1,
      activeRange: SHOWCASE_RANGE_ID,
      ranges: [
        {
          id: SHOWCASE_RANGE_ID,
          name: projectName,
          root: paths.projectDir,
          layout: buildShowcaseLayout(),
        },
      ],
    };
    writeFileSync(paths.layoutFile, `${JSON.stringify(layoutState, null, 2)}\n`, 'utf8');
  }
  return paths;
}
