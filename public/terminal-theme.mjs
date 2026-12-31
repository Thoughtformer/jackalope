// @ts-check

import { classifyRows } from './terminal-roles.mjs';

const ansiPalette = [
  '#2e3436', '#cc0000', '#4e9a06', '#c4a000', '#3465a4', '#75507b', '#06989a', '#d3d7cf',
  '#555753', '#ef2929', '#8ae234', '#fce94f', '#729fcf', '#ad7fa8', '#34e2e2', '#eeeeec',
];
const ansiNames = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite',
];
const ansiSteps = [0, 95, 135, 175, 215, 255];

/**
 * @param {number} index
 * @param {Record<string, string | undefined>} [theme]
 * @returns {string}
 */
export function ansiColor(index, theme) {
  if (index < 16) return theme?.[ansiNames[index]] ?? ansiPalette[index];
  if (index < 232) {
    const position = index - 16;
    return `rgb(${ansiSteps[Math.floor(position / 36)]}, ${ansiSteps[Math.floor(position / 6) % 6]}, ${ansiSteps[position % 6]})`;
  }
  if (index < 256) {
    const gray = 8 + (index - 232) * 10;
    return `rgb(${gray}, ${gray}, ${gray})`;
  }
  return index === 257 ? theme?.foreground ?? '#fff' : theme?.background ?? '#000';
}

/** @type {Set<{ terminal: any, output: HTMLElement, applyAnsi: () => void }>} */
const activeTerminals = new Set();

/** @param {unknown} hex */
function isLightHex(hex) {
  if (typeof hex !== 'string' || !/^#[0-9a-f]{6}$/i.test(hex)) return false;
  const lum = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
  return lum > 0.4;
}

/** @param {Record<string, string>} tokens */
export function buildTerminalThemeFromTokens(tokens, themeId = '') {
  const well = tokens.well || '#0c0e12';
  const ink = tokens.ink || '#e7edf5';
  const muted = tokens.muted || '#a6b3c5';
  const olive = tokens.olive || '#7fafd9';
  const phosphor = tokens.phosphor || '#68b8ff';
  const bright = tokens['phosphor-bright'] || '#a5d6ff';
  const dim = tokens['phosphor-dim'] || '#173047';
  const lineStrong = tokens['line-strong'] || '#5c6b82';
  const attention = tokens.attention || '#ffd166';
  const problem = tokens.problem || '#ff928a';
  if (themeId === 'green-crt') {
    return {
      background: well, foreground: ink, cursor: bright, cursorAccent: well, selectionBackground: dim,
      black: lineStrong, brightBlack: muted,
      red: problem, brightRed: '#ffb0a6',
      green: phosphor, brightGreen: bright,
      yellow: attention, brightYellow: '#d0ff66',
      blue: '#3ec97a', brightBlue: '#6ee8a3',
      magenta: '#a2f56b', brightMagenta: '#c8ff99',
      cyan: olive, brightCyan: '#8df7b8',
      white: ink, brightWhite: '#f0fff4',
    };
  }
  if (isLightHex(well)) {
    return {
      background: well, foreground: ink, cursor: phosphor, cursorAccent: well, selectionBackground: dim,
      black: ink, brightBlack: muted,
      red: problem, brightRed: problem,
      green: '#116329', brightGreen: '#1a7f37',
      yellow: attention, brightYellow: attention,
      blue: '#0550ae', brightBlue: '#0969da',
      magenta: '#8250df', brightMagenta: '#a040a0',
      cyan: '#0a6b7c', brightCyan: '#0e7a8a',
      white: lineStrong, brightWhite: ink,
    };
  }
  return {
    background: well, foreground: ink, cursor: bright, cursorAccent: well, selectionBackground: dim,
    black: lineStrong, brightBlack: muted,
    red: problem, brightRed: problem,
    green: '#5fd38a', brightGreen: '#8ae6ad',
    yellow: attention, brightYellow: attention,
    blue: '#6ea8ff', brightBlue: '#9cc5ff',
    magenta: '#c99bff', brightMagenta: '#e0c2ff',
    cyan: '#56d4dd', brightCyan: '#8ce8ee',
    white: ink, brightWhite: ink,
  };
}

export function buildTerminalTheme(element = document.documentElement) {
  // Read from the pane, so its own background color applies on top of the theme.
  const css = getComputedStyle(element);
  /**
   * @param {string} name
   * @param {string} fallback
   */
  const tok = (name, fallback) => css.getPropertyValue('--' + name).trim() || fallback;
  return buildTerminalThemeFromTokens({
    well: tok('well', '#0c0e12'),
    ink: tok('ink', '#e7edf5'),
    muted: tok('muted', '#a6b3c5'),
    olive: tok('olive', '#7fafd9'),
    phosphor: tok('phosphor', '#68b8ff'),
    'phosphor-bright': tok('phosphor-bright', '#a5d6ff'),
    'phosphor-dim': tok('phosphor-dim', '#173047'),
    'line-strong': tok('line-strong', '#5c6b82'),
    attention: tok('attention', '#ffd166'),
    problem: tok('problem', '#ff928a'),
  }, document.documentElement.dataset.theme || '');
}

export function syncTerminalTheme() {
  for (const entry of activeTerminals) {
    entry.terminal.options.theme = buildTerminalTheme(entry.output);
    entry.applyAnsi();
  }
}

/**
 * @param {any} terminal
 * @param {HTMLElement} output
 * @param {() => string | undefined} [getAgent]
 */
export function openTerminal(terminal, output, getAgent = () => undefined) {
  terminal.open(output);
  const selector = '.xterm-rows span[class*="xterm-fg-"], .xterm-rows span[class*="xterm-bg-"]';
  // xterm writes 24-bit color as a style attribute, which the page's security policy refuses,
  // and its next style change then wipes it. The same text through the style object is allowed.
  const factory = terminal._core?._renderService?._renderer?.value?._rowFactory;
  if (factory) {
    factory._addStyle = (/** @type {HTMLElement} */ span, /** @type {string} */ style) => {
      span.style.cssText += style + ';';
      if (style.startsWith('color:')) span.dataset.ownColor = '';
    };
  }
  // Each row is marked with who wrote it, so the style sheet can color it.
  const applyRoles = () => {
    const rows = output.querySelector('.xterm-rows')?.children;
    if (!rows) return;
    const buffer = terminal.buffer.active;
    const first = Math.max(0, buffer.viewportY - 200);
    const roles = getAgent() ? classifyRows(Array.from({ length: buffer.viewportY + rows.length - first },
      (_, i) => buffer.getLine(first + i)?.translateToString(true) ?? '')) : [];
    for (let i = 0; i < rows.length; i += 1) {
      const row = /** @type {HTMLElement} */ (rows[i]);
      const role = roles[buffer.viewportY - first + i];
      if (role) row.dataset.role = role; else delete row.dataset.role;
    }
  };
  /** @type {Array<[string, RegExp]>} */
  const channels = [
    ['fg', /(?:^| )xterm-fg-(\d+)(?: |$)/],
    ['bg', /(?:^| )xterm-bg-(\d+)(?: |$)/],
  ];
  const applyAnsi = () => {
    applyRoles();
    for (const cell of output.querySelectorAll(selector)) {
      for (const [kind, indexed] of channels) {
        const index = indexed.exec(cell.className)?.[1];
        if (index !== undefined) /** @type {HTMLElement} */ (cell).style.setProperty(`--jackalope-ansi-${kind}`, ansiColor(Number(index), terminal.options.theme));
      }
    }
  };
  terminal.onRender(applyAnsi);
  const entry = { terminal, output, applyAnsi };
  activeTerminals.add(entry);
  return () => activeTerminals.delete(entry);
}
