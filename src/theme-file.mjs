// theme.read hands file contents to the page, so it must only ever return things that are
// themes or palettes. The filename is not enough; the content has to have the right shape too.
const HEX = /^#?(?:[0-9a-f]{6}|[0-9a-f]{3})$/i;
const THEME_KEYS = new Set(['name', 'colors', 'logo', 'version', 'schemaVersion', 'description']);

const fail = () => { const error = new Error('That file is not a theme or palette'); error.statusCode = 400; throw error; };
const isHexList = (value) => Array.isArray(value) && value.length > 0 && value.length <= 1000 && value.every((entry) => typeof entry === 'string' && HEX.test(entry.trim()));
const isShortStrings = (value) => Object.entries(value).every(([key, entry]) => key.length <= 60 && typeof entry === 'string' && entry.length <= 200);

export function assertThemeFile(extension, text) {
  const ext = String(extension).toLowerCase().replace(/^\./, '');
  const body = String(text).replace(/^\uFEFF/, '');
  if (ext === 'json') {
    let parsed;
    try { parsed = JSON.parse(body); } catch { fail(); }
    if (isHexList(parsed) || isHexList(parsed?.colors)) return;
    const plain = parsed && typeof parsed === 'object' && !Array.isArray(parsed);
    if (!plain || Object.keys(parsed).some((key) => !THEME_KEYS.has(key))) fail();
    const colors = parsed.colors;
    if (!colors || typeof colors !== 'object' || Array.isArray(colors) || !isShortStrings(colors)) fail();
    if (parsed.logo !== undefined && !(parsed.logo && typeof parsed.logo === 'object' && !Array.isArray(parsed.logo) && Object.values(parsed.logo).every((entry) => ['string', 'number', 'boolean'].includes(typeof entry)))) fail();
    for (const key of ['name', 'version', 'description']) if (parsed[key] !== undefined && (typeof parsed[key] !== 'string' || parsed[key].length > 200)) fail();
    return;
  }
  if (ext === 'gpl') {
    if (!/^GIMP Palette\s*$/i.test(body.split(/\r?\n/, 1)[0] ?? '')) fail();
    return;
  }
  if (ext === 'hex' || ext === 'txt') {
    if (!isHexList(body.split(/[\r\n,]+/).map((value) => value.trim()).filter(Boolean))) fail();
    return;
  }
  fail();
}
