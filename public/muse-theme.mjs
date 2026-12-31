// @ts-check
// Sends the theme's colors to the copy of muse.ai's app that Jackalope keeps.

/** Muse's color name, then the Jackalope token it takes. */
const COLORS = {
  bg: 'well', surface: 'surface', card: 'surface-raised', raised: 'surface-raised', hover: 'line-strong', divider: 'line',
  text: 'ink', textSoft: 'ink', textMuted: 'muted', textFaint: 'muted', metadata: 'muted',
  metaBlue: 'phosphor', link: 'phosphor-bright', selection: 'phosphor-dim', green: 'olive', red: 'problem', yellow: 'attention',
};

/** @param {(action: string, body: object) => Promise<unknown>} post */
export function startMuseThemeSync(post) {
  let sent = '';
  const send = () => {
    const css = getComputedStyle(document.documentElement);
    const colors = Object.fromEntries(Object.entries(COLORS)
      .map(([name, token]) => [name, css.getPropertyValue(`--${token}`).trim()])
      .filter(([, value]) => /^#[0-9a-f]{6}$/i.test(value)));
    const next = JSON.stringify(colors);
    if (next === sent) return;
    sent = next;
    void post('tool.museTheme', { colors }).catch(() => { sent = ''; });
  };
  let timer = 0;
  new MutationObserver(() => { clearTimeout(timer); timer = window.setTimeout(send, 300); })
    .observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'style'] });
  send();
}
