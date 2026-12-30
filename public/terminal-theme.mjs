// @ts-check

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
      green: olive, brightGreen: olive,
      yellow: attention, brightYellow: attention,
      blue: phosphor, brightBlue: bright,
      magenta: problem, brightMagenta: bright,
      cyan: olive, brightCyan: phosphor,
      white: lineStrong, brightWhite: ink,
    };
  }
  return {
    background: well, foreground: ink, cursor: bright, cursorAccent: well, selectionBackground: dim,
    black: lineStrong, brightBlack: muted,
    red: problem, brightRed: problem,
    green: olive, brightGreen: phosphor,
    yellow: attention, brightYellow: attention,
    blue: olive, brightBlue: phosphor,
    magenta: bright, brightMagenta: bright,
    cyan: phosphor, brightCyan: bright,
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
 */
export function openTerminal(terminal, output) {
  terminal.open(output);
  const selector = '.xterm-rows span[class*="xterm-fg-"], .xterm-rows span[class*="xterm-bg-"]';
  /** @type {Array<[string, RegExp]>} */
  const channels = [
    ['fg', /(?:^| )xterm-fg-(\d+)(?: |$)/],
    ['bg', /(?:^| )xterm-bg-(\d+)(?: |$)/],
  ];
  const applyAnsi = () => {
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
