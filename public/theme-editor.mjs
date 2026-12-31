// @ts-check
import { TEXT_ROLES } from './terminal-roles.mjs';
import { repaintPaneColors } from './pane-color.mjs';

/** @typedef {{ name: string, colors: Record<string, string>, logo: string }} ThemeEntry */

export const DEFAULT_THEME_ID = 'default-dark';
export const DEFAULT_LOGO_CHROMA = '#68b8ff';

export const tokenNames = [
  'background',
  'surface',
  'surface-raised',
  'well',
  'line',
  'line-strong',
  'ink',
  'muted',
  'olive',
  'phosphor',
  'phosphor-bright',
  'phosphor-dim',
  'phosphor-ink',
  'attention',
  'problem',
];

/** @param {string[]} values */
const palette = (values) => Object.fromEntries(tokenNames.map((key, i) => [key, values[i]]));

/** @param {string} hex */
export function relativeLuminance(hex) {
  return [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
    .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
}

/** @param {string} hex */
export function isLightColor(hex) {
  return relativeLuminance(hex) > 0.4;
}

/** @param {string} a @param {string} b */
function colorDistance(a, b) {
  const other = oklab(b);
  return Math.hypot(...oklab(a).map((value, i) => value - other[i]));
}

/** @param {string} hex */
function oklab(hex) {
  const [r, g, blue] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * blue);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * blue);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * blue);
  return [0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s];
}

/**
 * Which theme colours a usage bar runs through: `low` is always the problem colour, `full` is the
 * accent unless that looks too much like it, and `mid` is the attention colour unless `full` took it.
 * @param {Record<string, string>} colors
 */
export function usageRoles(colors) {
  /** @param {string[]} names @param {(color: string) => number} score */
  const farthest = (names, score) => names.reduce((best, name) => (score(colors[name]) > score(colors[best]) ? name : best));
  /** @param {string} color */
  const fromLow = (color) => colorDistance(color, colors.problem);
  const full = fromLow(colors.phosphor) >= 0.2 ? 'phosphor' : farthest(['phosphor', 'olive', 'attention'], fromLow);
  const mid = colors.attention !== colors[full] ? 'attention'
    : farthest(['phosphor', 'olive'], (color) => Math.min(fromLow(color), colorDistance(color, colors[full])));
  // Blue to amber goes through green, never the long way through pink and purple.
  /** @param {string} name */
  const hue = (name) => {
    const [, a, b] = oklab(colors[name]);
    return (Math.atan2(b, a) * 180 / Math.PI + 360) % 360;
  };
  const turn = hue(full) > hue(mid) ? 'decreasing hue' : 'shorter hue';
  return { full, mid, low: 'problem', turn };
}

/** @param {Record<string, string>} colors */
function applyUsageRoles(colors) {
  const { turn, ...roles } = usageRoles(colors);
  for (const [role, token] of Object.entries(roles)) {
    document.documentElement.style.setProperty(`--usage-${role}`, `var(--${token})`);
  }
  document.documentElement.style.setProperty('--usage-turn', turn);
}

/** @type {Record<string, ThemeEntry>} */
export const presets = {
  'green-crt': { name: 'Green CRT Theme', colors: palette(['#050806','#0a100c','#101913','#040705','#1f3b27','#3a6e4a','#d4f7dc','#7eb58c','#5de084','#46ff7c','#7aff9e','#102e1a','#041208','#b6ff2e','#ff8e80']), logo: '#46ff7c' },
  'default-dark': { name: 'Default Dark', colors: palette(['#111318','#1a1d24','#252a34','#0c0e12','#384150','#5c6b82','#e7edf5','#a6b3c5','#7fafd9','#68b8ff','#a5d6ff','#173047','#071521','#ffd166','#ff928a']), logo: DEFAULT_LOGO_CHROMA },
  'high-contrast': { name: 'High Contrast', colors: palette(['#000000','#090909','#1c1c1c','#000000','#a0a0a0','#ffffff','#ffffff','#d0d0d0','#00f0ff','#ffff00','#ffffff','#3d3d00','#000000','#00f0ff','#ff8080']), logo: '#ffff00' },
  midnight: { name: 'Midnight', colors: palette(['#090b1a','#11152b','#1c2240','#060818','#303a61','#5667a3','#e1e7ff','#a2afd7','#9bafff','#8ea9ff','#c1cdff','#202b52','#090d20','#ffd080','#ff91a4']), logo: '#8ea9ff' },
  'herdr-inspired': { name: 'Herdr-inspired', colors: palette(['#111821','#1b2530','#263442','#0b1118','#3b4c5e','#60758b','#eef2f5','#aab8c6','#8ab9df','#69b5f5','#a8d5ff','#183951','#071827','#f5c156','#ff7a85']), logo: '#69b5f5' },
  synthwave: { name: 'Synthwave', colors: palette(['#100b1d','#1b102c','#2a183e','#090611','#523665','#805099','#f7eafa','#bda7ce','#ff80d5','#ff4fd8','#ff9aeb','#4a1948','#16071a','#56e8f4','#ff8ca9']), logo: '#ff4fd8' },
  'cyberpunk-neon': { name: 'Cyberpunk Neon', colors: palette(['#10110d','#1b1c17','#282920','#090a08','#51533b','#85855a','#f5f5e8','#bcbda2','#65e6e7','#f5e642','#fff38a','#484317','#171500','#4ce8f5','#ff7080']), logo: '#f5e642' },
  nord: { name: 'Nord', colors: palette(['#2e3440','#3b4252','#434c5e','#242933','#4c566a','#78869d','#eceff4','#b7c4d5','#8fbcbb','#93ccdc','#b4dfe8','#2b424d','#141e24','#ebcb8b','#f07c86']), logo: '#93ccdc' },
  dracula: { name: 'Dracula', colors: palette(['#282a36','#313444','#3d4052','#1e1f29','#586280','#8997b5','#f8f8f2','#b5bed4','#50fa7b','#c9a4ff','#e0c7ff','#463461','#1c1328','#ffb86c','#ff7991']), logo: '#c9a4ff' },
  'tokyo-night': { name: 'Tokyo Night', colors: palette(['#1a1b26','#24283b','#292e42','#16161e','#414868','#636e9e','#c0caf5','#9aa5ce','#73daca','#7aa2f7','#bb9af7','#283457','#101729','#e0af68','#f7768e']), logo: '#7aa2f7' },
  'field-notebook': { name: 'Field Notebook', colors: palette(['#f5f0e6','#fbf8f1','#ebe3d3','#ede6d8','#cdc3b0','#7a705e','#1c2430','#4d5561','#3b6647','#1b4f8c','#123a6b','#d4e2f2','#fbf8f1','#7d5600','#b51d29']), logo: '#1b4f8c' },
  daylight: { name: 'Daylight', colors: palette(['#f7f8fa','#ffffff','#e9edf2','#eef1f5','#cdd4de','#6c7685','#11161f','#475161','#2d6a4f','#1652b8','#0f3d8f','#d6e4fa','#ffffff','#8a4f00','#b51f29']), logo: '#1652b8' },
  'high-desert': { name: 'High Desert', colors: palette(['#1c1715','#261f1c','#312824','#14100e','#4a3d36','#7a655a','#f4ebe1','#c2b3a5','#98b896','#8cc29b','#b4dec0','#24382b','#121d15','#f5c84c','#ff7570']), logo: '#8cc29b' },
  observatory: { name: 'Observatory', colors: palette(['#0d1021','#151a33','#1f2647','#080a17','#333d6b','#5a68a6','#eef1ff','#abb5db','#7cc4c0','#f2c16b','#ffe0a3','#3b311c','#171207','#6be3f5','#ff8599']), logo: '#f2c16b' },
  risograph: { name: 'Risograph', colors: palette(['#f7f8fc','#ffffff','#ebeef7','#eef1f9','#c9d0e3','#687394','#0d2666','#3c4e7c','#006b5e','#b80f6b','#8f0a52','#f7d4e8','#ffffff','#735a00','#c41e18']), logo: '#b80f6b' },
};

/**
 * @param {any} value
 * @param {string} [fallbackLogo]
 * @returns {{ colors: Record<string, string>, logo: string }}
 */
export function normalizeTheme(value, fallbackLogo = DEFAULT_LOGO_CHROMA) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !value.colors || typeof value.colors !== 'object' || Array.isArray(value.colors)) {
    throw new Error('Invalid theme structure.');
  }
  const colors = { ...presets[DEFAULT_THEME_ID].colors };
  for (const key of tokenNames) {
    if (value.colors[key] !== undefined) {
      if (typeof value.colors[key] !== 'string' || !/^#[0-9a-f]{6}$/i.test(value.colors[key])) {
        throw new Error('Invalid color for ' + key);
      }
      colors[key] = value.colors[key].toLowerCase();
    }
  }
  const logo = value.logo ?? fallbackLogo;
  if (typeof logo !== 'string' || !/^#[0-9a-f]{6}$/i.test(logo)) {
    throw new Error('Invalid logo color.');
  }
  return { colors, logo: logo.toLowerCase() };
}

/**
 * @param {string} data
 * @param {string} extension
 * @returns {string[]}
 */
export function parsePalette(data, extension) {
  let values;
  if (extension === 'json') {
    const parsed = JSON.parse(data);
    values = Array.isArray(parsed) ? parsed : parsed?.colors;
    if (!Array.isArray(values)) throw new Error('Invalid palette');
  } else if (extension === 'gpl') {
    const lines = data.replace(/^\uFEFF/, '').split(/\r?\n/);
    if (!/^GIMP Palette\s*$/i.test(lines.shift()?.trim() || '')) throw new Error('Invalid palette');
    values = [];
    for (const line of lines) {
      const row = line.trim();
      if (!row || row.startsWith('#') || /^(Name|Columns):/i.test(row)) continue;
      const match = row.match(/^(\d{1,3})\s+(\d{1,3})\s+(\d{1,3})(?:\s+.*)?$/);
      if (!match || match.slice(1).some((n) => Number(n) > 255)) throw new Error('Invalid palette');
      values.push('#' + match.slice(1).map((n) => Number(n).toString(16).padStart(2, '0')).join(''));
    }
  } else {
    values = data.split(/[\r\n,]+/).map((value) => value.trim()).filter(Boolean);
  }
  if (!values.length || values.some((value) => typeof value !== 'string' || !/^#?(?:[0-9a-f]{6}|[0-9a-f]{3})$/i.test(value.trim()))) {
    throw new Error('Invalid palette');
  }
  return [...new Set(values.map((value) => {
    const hex = value.trim().replace(/^#/, '').toLowerCase();
    return '#' + (hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex);
  }))];
}

/**
 * @param {{
 *   item: (tag: string, text?: string | null, className?: string) => HTMLElement,
 *   button: (label: string, onClick: () => void) => HTMLButtonElement,
 *   pick: (action: string, options?: any) => Promise<string[] | null | undefined>,
 *   post: (action: string, payload?: any) => Promise<any>,
 *   tell: (message: string, isError?: boolean) => void,
 *   defaultLogoChroma?: string,
 *   setLogoChroma: (color: string) => Promise<void>,
 *   syncTerminalTheme: () => void,
 * }} deps
 */
export function createThemeEditor({
  item,
  button,
  pick,
  post,
  tell,
  defaultLogoChroma = DEFAULT_LOGO_CHROMA,
  setLogoChroma,
  syncTerminalTheme,
}) {
  const appearance = item('section', null, 'theme-editor');
  let themeId = DEFAULT_THEME_ID;
  /** @type {Record<string, string>} */
  let themeColors = {};
  let themeLogo = defaultLogoChroma;
  /** Terminal text colors you chose yourself, kept per theme. @type {Record<string, Record<string, string>>} */
  let textColors = {};
  /** @type {Record<string, ThemeEntry>} */
  const customThemes = {};
  let themeQueue = Promise.resolve();

  const themeLabel = item('label', 'Theme ', 'theme-select-label');
  const theme = /** @type {HTMLSelectElement} */ (item('select'));
  const modified = item('span', ' * Modified');
  const chromaLabel = item('label', 'Logo Chroma ', 'logo-chroma-label');
  const chroma = /** @type {HTMLInputElement} */ (item('input'));
  const chromaWheel = item('span', null, 'chroma-wheel');
  chroma.type = 'color';
  chromaWheel.append(chroma);
  chromaLabel.append(chromaWheel);
  const themeRows = item('div', null, 'theme-rows');
  const baseline = () => presets[themeId] || customThemes[themeId] || presets[DEFAULT_THEME_ID];

  function saveAppearance() {
    const themeSettings = JSON.parse(JSON.stringify({ selected: themeId, colors: themeColors, logo: themeLogo, custom: customThemes, textColors }));
    themeQueue = themeQueue.then(() => post('preference.save', { preferences: { themeSettings } })).catch((error) => tell(error.message, true));
  }

  function updateModified() {
    const current = baseline();
    const changed = themeLogo !== current.logo || tokenNames.some((key) => themeColors[key] !== current.colors[key]);
    modified.hidden = !changed;
    if (changed && theme.value !== '__modified') {
      const option = /** @type {HTMLOptionElement} */ (item('option', current.name + ' * Modified'));
      option.value = '__modified';
      theme.prepend(option);
      theme.value = '__modified';
    }
    if (!changed && theme.value === '__modified') {
      theme.querySelector('option[value="__modified"]')?.remove();
      theme.value = themeId;
    }
  }

  function renderTheme() {
    const current = baseline();
    const changed = themeLogo !== current.logo || tokenNames.some((key) => themeColors[key] !== current.colors[key]);
    theme.replaceChildren();
    if (changed) {
      const option = /** @type {HTMLOptionElement} */ (item('option', current.name + ' * Modified'));
      option.value = '__modified';
      theme.append(option);
    }
    for (const [id, entry] of [...Object.entries(presets), ...Object.entries(customThemes)]) {
      const option = /** @type {HTMLOptionElement} */ (item('option', entry.name));
      option.value = id;
      theme.append(option);
    }
    theme.value = changed ? '__modified' : themeId;
    modified.hidden = !changed;
    chroma.value = themeLogo;
    document.documentElement.dataset.theme = themeId;
    const scheme = isLightColor(themeColors.background || presets[DEFAULT_THEME_ID].colors.background) ? 'light' : 'dark';
    document.documentElement.dataset.colorScheme = scheme;
    document.documentElement.style.colorScheme = scheme;
    const themeMeta = document.querySelector('meta[name="theme-color"]');
    if (themeMeta) themeMeta.setAttribute('content', themeColors.background);
    for (const key of tokenNames) document.documentElement.style.setProperty('--' + key, themeColors[key]);
    applyUsageRoles(themeColors);
    const logoReady = setLogoChroma(themeLogo);
    repaintPaneColors();
    syncTerminalTheme();
    themeRows.replaceChildren();
    for (const [title, keys] of /** @type {Array<[string, string[]]>} */ ([['Core Shell & Chrome', tokenNames.slice(0, 6)], ['Text, Icons & Controls', tokenNames.slice(6)]])) {
      const section = item('details');
      const summary = item('summary', title);
      section.append(summary);
      for (const key of keys) {
        const row = item('label', null, 'theme-token');
        row.append(item('span', '--' + key));
        const reset = button('↺', () => { themeColors[key] = baseline().colors[key]; renderTheme(); saveAppearance(); });
        reset.className = 'btn btn-icon btn-compact';
        reset.title = 'Reset ' + key;
        reset.hidden = themeColors[key] === current.colors[key];
        const input = /** @type {HTMLInputElement} */ (item('input'));
        input.type = 'color';
        input.value = themeColors[key];
        input.setAttribute('aria-label', key);
        input.addEventListener('input', () => {
          themeColors[key] = input.value;
          document.documentElement.style.setProperty('--' + key, input.value);
          applyUsageRoles(themeColors);
          if (key === 'background') {
            const scheme = isLightColor(input.value) ? 'light' : 'dark';
            document.documentElement.dataset.colorScheme = scheme;
            document.documentElement.style.colorScheme = scheme;
          }
          repaintPaneColors();
          syncTerminalTheme();
          reset.hidden = input.value === baseline().colors[key];
          updateModified();
          saveAppearance();
        });
        row.append(reset, input);
        section.append(row);
      }
      themeRows.append(section);
    }
    renderTextColors();
    deleteTheme.disabled = !customThemes[themeId];
    return logoReady;
  }

  function renderTextColors() {
    const chosen = textColors[themeId] ?? {};
    const section = item('details');
    section.append(item('summary', 'Terminal Text Colors'));
    const painter = document.createElement('canvas').getContext?.('2d', { willReadFrequently: true });
    const themed = painter && getComputedStyle(document.documentElement);
    for (const [role, label] of TEXT_ROLES) {
      if (chosen[role]) document.documentElement.style.setProperty('--role-' + role, chosen[role]);
      else document.documentElement.style.removeProperty?.('--role-' + role);
      const row = item('label', null, 'theme-token');
      row.append(item('span', label));
      const reset = button('↺', () => { delete chosen[role]; renderTheme(); saveAppearance(); });
      reset.className = 'btn btn-icon btn-compact';
      reset.title = 'Follow the theme';
      reset.hidden = !chosen[role];
      const input = /** @type {HTMLInputElement} */ (item('input'));
      input.type = 'color';
      input.setAttribute('aria-label', label);
      // The theme's own choice is a mix of two colors, so paint it to read it back as one.
      if (painter && themed) {
        const [mix, share] = /** @type {Record<string, [string, number]>} */ ({ code: ['#2fbf71', 0.65], skill: ['#b06cff', 0.7], tool: ['#17b8d8', 0.65] })[role] ?? [];
        painter.fillStyle = themed.getPropertyValue(role === 'user' ? '--attention' : '--ink').trim() || '#888888';
        painter.fillRect(0, 0, 1, 1);
        if (mix) { painter.globalAlpha = share; painter.fillStyle = mix; painter.fillRect(0, 0, 1, 1); painter.globalAlpha = 1; }
        input.value = chosen[role] ?? '#' + [...painter.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((n) => n.toString(16).padStart(2, '0')).join('');
      }
      input.addEventListener('input', () => {
        chosen[role] = input.value;
        textColors[themeId] = chosen;
        document.documentElement.style.setProperty('--role-' + role, input.value);
        reset.hidden = false;
        saveAppearance();
      });
      row.append(reset, input);
      section.append(row);
    }
    themeRows.append(section);
  }

  /** @param {string} id */
  function previewTheme(id) {
    themeId = id;
    const entry = baseline();
    themeColors = { ...entry.colors };
    themeLogo = entry.logo;
    renderTheme();
  }

  /** @param {string} id */
  function selectTheme(id) {
    previewTheme(id);
    saveAppearance();
  }

  /** @param {any} saved */
  function load(saved) {
    textColors = {};
    for (const [id, roles] of Object.entries(saved?.textColors ?? {})) {
      textColors[id] = Object.fromEntries(Object.entries(roles ?? {}).filter(([role, color]) => TEXT_ROLES.some(([known]) => known === role) && /^#[0-9a-f]{6}$/i.test(String(color))));
    }
    if (saved && typeof saved === 'object') {
      for (const [id, entry] of Object.entries(saved.custom || {})) {
        try {
          if (id.startsWith('custom-') && typeof entry.name === 'string') {
            customThemes[id] = { name: entry.name, ...normalizeTheme(entry, defaultLogoChroma) };
          }
        } catch {}
      }
      themeId = presets[saved.selected] || customThemes[saved.selected] ? saved.selected : DEFAULT_THEME_ID;
      try {
        const normalized = normalizeTheme(saved.selected === 'light' ? baseline() : saved, defaultLogoChroma);
        themeColors = normalized.colors;
        themeLogo = normalized.logo;
      } catch {
        themeColors = { ...baseline().colors };
        themeLogo = baseline().logo;
      }
    } else {
      themeColors = { ...baseline().colors };
      themeLogo = baseline().logo;
    }
    return renderTheme();
  }

  themeLabel.append(theme, modified);
  theme.addEventListener('change', () => { if (theme.value !== '__modified') selectTheme(theme.value); });
  chroma.addEventListener('input', () => { themeLogo = chroma.value; setLogoChroma(themeLogo); updateModified(); saveAppearance(); });

  function saveCustomTheme(colors = themeColors, logo = themeLogo, newTheme = false) {
    const name = prompt('Theme name', newTheme ? 'Imported Palette' : customThemes[themeId]?.name || '');
    if (!name?.trim()) return false;
    const id = !newTheme && customThemes[themeId] ? themeId : 'custom-' + crypto.randomUUID();
    customThemes[id] = { name: name.trim().slice(0, 100), colors: { ...colors }, logo };
    selectTheme(id);
    return true;
  }

  const saveTheme = button('Save Theme', () => saveCustomTheme());
  saveTheme.className = 'btn btn-compact';
  const deleteTheme = button('Delete Theme', () => {
    if (!customThemes[themeId] || !confirm('Delete this theme?')) return;
    delete customThemes[themeId];
    selectTheme(DEFAULT_THEME_ID);
  });
  deleteTheme.className = 'btn btn-compact';
  const importTheme = button('Import', async () => {
    const paths = await pick('pickFiles', { filter: 'JSON files (*.json)|*.json' });
    if (!paths?.length) return;
    try {
      const data = await post('theme.read', { path: paths[0] });
      const parsed = JSON.parse(data);
      const value = normalizeTheme(parsed, defaultLogoChroma);
      const name = typeof parsed.name === 'string' && parsed.name.trim() ? parsed.name.trim().slice(0, 100) : 'Imported Theme';
      const id = 'custom-' + crypto.randomUUID();
      customThemes[id] = { name, ...value };
      selectTheme(id);
    } catch (error) {
      tell('Could not import theme: ' + (error instanceof Error ? error.message : String(error)), true);
    }
  });
  importTheme.className = 'btn btn-compact';

  const paletteMapping = item('div', null, 'palette-mapping');
  paletteMapping.hidden = true;
  const pastePalette = /** @type {HTMLTextAreaElement} */ (item('textarea'));
  pastePalette.placeholder = 'Paste hex colors, one per line or separated by commas';
  pastePalette.setAttribute('aria-label', 'Paste palette colors');

  /** @param {string[]} colors */
  function mapPalette(colors) {
    /** @param {string} hex */
    const luminance = (hex) => [1, 3, 5]
      .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4))
      .reduce((sum, c, i) => sum + c * [0.2126, 0.7152, 0.0722][i], 0);
    const sorted = [...colors].sort((a, b) => luminance(a) - luminance(b));
    const positions = [0, 0.12, 0.22, 0, 0.32, 0.45, 1, 0.75, 0.8, 0.85, 1, 0.2, 0, 0.85, 0.8];
    paletteMapping.replaceChildren(item('h4', 'Map palette colors'));
    const swatches = item('div', null, 'palette-swatches');
    for (const color of colors) {
      const swatch = item('span');
      swatch.style.backgroundColor = color;
      swatch.title = color;
      swatch.setAttribute('aria-label', color);
      swatches.append(swatch);
    }
    paletteMapping.append(swatches);
    /** @type {Record<string, HTMLSelectElement>} */
    const selects = {};
    for (const [i, key] of tokenNames.entries()) {
      const label = item('label', null, 'theme-token');
      label.append(item('span', key));
      const select = /** @type {HTMLSelectElement} */ (item('select'));
      for (const color of colors) {
        const option = /** @type {HTMLOptionElement} */ (item('option', color));
        option.value = color;
        select.append(option);
      }
      select.value = sorted[Math.round(positions[i] * (sorted.length - 1))];
      selects[key] = select;
      label.append(select);
      paletteMapping.append(label);
    }
    const actions = item('div', null, 'row');
    const saveMappedBtn = button('Save mapped theme', () => {
      const mapped = Object.fromEntries(tokenNames.map((key) => [key, selects[key].value]));
      if (saveCustomTheme(mapped, mapped.phosphor, true)) paletteMapping.hidden = true;
    });
    saveMappedBtn.className = 'btn btn-compact';
    const cancelMappedBtn = button('Cancel', () => { paletteMapping.hidden = true; });
    cancelMappedBtn.className = 'btn btn-compact';
    actions.append(saveMappedBtn, cancelMappedBtn);
    paletteMapping.append(actions);
    paletteMapping.hidden = false;
  }

  const importPalette = button('Import palette', async () => {
    try {
      const paths = await pick('pickFiles', { filter: 'Palette files (*.hex;*.gpl;*.json;*.txt)|*.hex;*.gpl;*.json;*.txt' });
      if (!paths?.length) return;
      const extension = paths[0].split('.').pop()?.toLowerCase() || '';
      if (!['hex', 'gpl', 'json', 'txt'].includes(extension)) throw new Error('Invalid palette');
      mapPalette(parsePalette(await post('theme.read', { path: paths[0] }), extension));
    } catch {
      tell("Couldn't read this palette file", true);
    }
  });
  importPalette.className = 'btn btn-compact';
  const parsePaste = button('Map pasted palette', () => {
    try {
      mapPalette(parsePalette(pastePalette.value, 'txt'));
    } catch {
      tell("Couldn't read this palette file", true);
    }
  });
  parsePaste.className = 'btn btn-compact settings-btn-full';
  const exportTheme = button('Export', () => {
    const name = baseline().name;
    const blob = new Blob([JSON.stringify({ name, colors: themeColors, logo: themeLogo }, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const link = /** @type {HTMLAnchorElement} */ (item('a'));
    link.href = url;
    link.download = name.replace(/[\\/:*?"<>|]/g, '-').trim() + '.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  exportTheme.className = 'btn btn-compact';
  const restoreTheme = button('Restore Defaults', () => {
    if (confirm('This will erase all your current color customization and restore defaults. Are you sure you want to proceed?')) {
      selectTheme(DEFAULT_THEME_ID);
    }
  });
  restoreTheme.className = 'btn btn-compact';

  const themeActions = item('div', null, 'row');
  themeActions.append(saveTheme, deleteTheme, importTheme, exportTheme, restoreTheme, importPalette);
  appearance.append(item('h3', 'Appearance'), themeLabel, chromaLabel, themeRows, themeActions, pastePalette, parsePaste, paletteMapping);

  return { element: appearance, load, render: renderTheme, selectTheme, previewTheme, getCurrentThemeId: () => themeId };
}
