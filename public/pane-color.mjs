// @ts-check
import { isLightColor } from './theme-editor.mjs';
import { syncTerminalTheme } from './terminal-theme.mjs';

const SURFACES = ['--background', '--surface', '--surface-raised', '--well'];
const SWATCHES = [
  ['Navy', '#10233f'], ['Teal', '#0d2f2f'], ['Forest', '#132a18'], ['Plum', '#2a1838'],
  ['Maroon', '#33151b'], ['Slate', '#252a34'], ['Black', '#000000'], ['Cream', '#f5f0e1'],
];

/**
 * A pane's own background, laid over whatever theme is in use.
 * @param {HTMLElement} section
 * @param {string | undefined} color
 */
export function paintPaneColor(section, color) {
  for (const name of [...SURFACES, '--ink', '--muted', 'background']) section.style.removeProperty(name);
  if (color) section.dataset.paneBg = color; else delete section.dataset.paneBg;
  if (!color) return;
  for (const name of SURFACES) section.style.setProperty(name, color);
  section.style.background = color;
  // The theme's text stays unless it would be light on light or dark on dark.
  const well = getComputedStyle(document.documentElement).getPropertyValue('--well').trim();
  const themeIsLight = /^#[0-9a-f]{6}$/i.test(well) && isLightColor(well);
  if (isLightColor(color) !== themeIsLight) {
    section.style.setProperty('--ink', isLightColor(color) ? '#14171c' : '#e7edf5');
    section.style.setProperty('--muted', isLightColor(color) ? '#3f4754' : '#a6b3c5');
  }
}

export function repaintPaneColors() {
  for (const section of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('.workbench-pane[data-pane-bg]'))) {
    paintPaneColor(section, section.dataset.paneBg);
  }
}

/**
 * The "Pane options" entry of a pane's right-click menu.
 * @param {any} scope
 * @param {{ id: string, bg?: string }} pane
 */
export function paneOptionsGroup(scope, pane) {
  const apply = (/** @type {string | undefined} */ color) => {
    if (color) pane.bg = color; else delete pane.bg;
    const section = scope.leaves.get(pane.id)?.section;
    if (section) paintPaneColor(section, color);
    syncTerminalTheme();
    scope.update();
  };
  const choose = scope.button('Change Pane BG Color', (/** @type {Event} */ event) => {
    event.stopPropagation();
    scope.beginMenu(event);
    for (const [name, color] of SWATCHES) {
      const swatch = scope.button(name, () => { scope.dismissMenu(); apply(color); });
      swatch.style.borderLeft = `14px solid ${color}`;
      scope.menu.append(swatch);
    }
    const custom = scope.element('input');
    custom.type = 'color';
    custom.value = pane.bg ?? '#10233f';
    custom.setAttribute('aria-label', 'Custom background color');
    custom.onchange = () => { scope.dismissMenu(); apply(custom.value); };
    const reset = scope.button('Theme default', () => { scope.dismissMenu(); apply(undefined); });
    reset.disabled = !pane.bg;
    scope.menu.append(scope.menuDivider(), custom, reset);
    scope.presentMenu(event);
  });
  return scope.menuGroup('Pane options', [choose]);
}
