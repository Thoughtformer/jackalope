// The context window meter in an agent pane header. Nothing is sent to an agent without a click.

const STORE_KEY = 'jackalope-context-thresholds';
export const DEFAULT_THRESHOLDS = { amberPercent: 60, amberTokens: 200_000, redPercent: 80, redTokens: 400_000 };
const NEW_SESSION = { claude: '/clear', agy: '/clear', codex: '/new', grok: '/new' };

export function readThresholds(storage = globalThis.localStorage) {
  const thresholds = { ...DEFAULT_THRESHOLDS };
  try {
    const saved = JSON.parse(storage.getItem(STORE_KEY));
    for (const key of Object.keys(thresholds)) if (saved?.[key] > 0) thresholds[key] = saved[key];
  } catch {}
  return thresholds;
}

/** '' , 'amber' or 'red'; whichever of percent and tokens is reached first. */
export function contextLevel(value, thresholds = DEFAULT_THRESHOLDS) {
  if (!value || value.reset) return '';
  if (value.percent >= thresholds.redPercent || value.tokens >= thresholds.redTokens) return 'red';
  if (value.percent >= thresholds.amberPercent || value.tokens >= thresholds.amberTokens) return 'amber';
  return '';
}

export function contextLabel(value) {
  if (!value) return 'ctx not reported';
  if (value.reset) return 'ctx reset';
  const tokens = value.tokens >= 1000 ? `${Math.round(value.tokens / 1000)}k` : value.tokens;
  return `ctx ${Math.round(value.percent)}%${value.tokens ? ` · ${tokens}` : ''}`;
}

/** Adds, updates or removes the meter in one header. */
export function paintContextMeter(header, context, onClick) {
  if (!header) return;
  let meter = header.querySelector(':scope > .context-meter');
  if (!context) { meter?.remove(); return; }
  if (!meter) {
    meter = header.ownerDocument.createElement('button');
    meter.type = 'button';
    meter.className = 'context-meter';
    header.insertBefore(meter, header.querySelector(':scope > .pane-toggle'));
  }
  meter.onclick = onClick;
  // Grok stays silent until its status line is turned on, so the pill says how to get one.
  const label = !context.value && context.grok === 'off' ? 'ctx off · turn on' : contextLabel(context.value);
  if (meter.textContent !== label) meter.textContent = label;
  meter.dataset.level = contextLevel(context.value, readThresholds());
  meter.title = 'Context window used. Click for Compact, New session and warning levels.';
}

export function showContextDialog({ context, label, send, post, tell }) {
  document.getElementById('context-dialog')?.remove();
  const make = (tag, text = '', className = '') => Object.assign(document.createElement(tag), { textContent: text, className });
  const dialog = make('dialog', '', 'routing-prompt context-dialog');
  dialog.id = 'context-dialog';
  const close = () => { dialog.close(); dialog.remove(); };
  const button = (text, action) => {
    const node = make('button', text);
    node.type = 'button';
    node.onclick = async () => {
      try { await action(); } catch (error) { tell(error.message, true); }
    };
    return node;
  };
  const value = context.value;
  dialog.append(make('h3', `${label} context window`), make('p', value?.reset
    ? 'Cleared or compacted. The new figure appears after the next reply.'
    : value
    ? `${Math.round(value.percent)}% used${value.tokens ? `, ${value.tokens.toLocaleString()} tokens` : ''}${value.windowSize ? ` of a ${value.windowSize.toLocaleString()} window` : ''}.`
    : 'Not reported yet. Numbers appear after the agent replies.'));
  if (context.agent === 'grok' && context.grok !== 'ours') {
    dialog.append(make('p', context.grok === 'foreign'
      ? 'Your Grok config has its own status line, so Grok cannot report here.'
      : 'Grok reports only through a status line in ~/.grok/config.toml. Turning it on adds one, then restart Grok.'));
    if (context.grok === 'off') dialog.append(button('Turn on for Grok', async () => {
      const result = await post('tool.contextGrok', { on: true });
      tell(result.ok ? 'Added to Grok. Restart Grok to see its context.' : result.reason, !result.ok);
      close();
    }));
  }
  if (context.agent === 'grok' && context.grok === 'ours') {
    dialog.append(button('Turn off for Grok', async () => { await post('tool.contextGrok', { on: false }); tell('Removed from the Grok config.'); close(); }));
  }
  const actions = make('div', '', 'context-actions');
  actions.append(
    button('Compact', async () => { close(); await send('/compact'); }),
    button('New session', async () => { close(); await send(NEW_SESSION[context.agent]); }),
  );
  const form = make('form', '', 'context-thresholds');
  const thresholds = readThresholds();
  for (const [key, text] of [['amberPercent', 'Amber at %'], ['amberTokens', 'or tokens'], ['redPercent', 'Red at %'], ['redTokens', 'or tokens']]) {
    const input = Object.assign(make('input'), { type: 'number', min: '1', name: key, value: String(thresholds[key]) });
    const row = make('label', text);
    row.append(input);
    form.append(row);
  }
  form.onchange = () => {
    const next = Object.fromEntries([...new FormData(form)].map(([key, entry]) => [key, Number(entry)]));
    localStorage.setItem(STORE_KEY, JSON.stringify(next));
  };
  dialog.append(actions, form, button('Close', close));
  document.body.append(dialog);
  dialog.showModal();
}
