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

export function buildTerminalTheme() {
  const css = getComputedStyle(document.documentElement);
  /**
   * @param {string} name
   * @param {string} fallback
   */
  const tok = (name, fallback) => css.getPropertyValue('--' + name).trim() || fallback;
  const well = tok('well', '#0c0e12');
  const ink = tok('ink', '#e7edf5');
  const muted = tok('muted', '#a6b3c5');
  const olive = tok('olive', '#7fafd9');
  const phosphor = tok('phosphor', '#68b8ff');
  const bright = tok('phosphor-bright', '#a5d6ff');
  const dim = tok('phosphor-dim', '#173047');
  const lineStrong = tok('line-strong', '#536176');
  const attention = tok('attention', '#ffd166');
  const problem = tok('problem', '#ff928a');
  if (document.documentElement.dataset.theme === 'green-crt') {
    return {
      background: well, foreground: ink, cursor: bright, selectionBackground: dim,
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
  return {
    background: well, foreground: ink, cursor: bright, selectionBackground: dim,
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

export function syncTerminalTheme() {
  const theme = buildTerminalTheme();
  for (const entry of activeTerminals) {
    entry.terminal.options.theme = theme;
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
