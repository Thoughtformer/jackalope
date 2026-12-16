// @ts-check

/**
 * @param {{
 *   section: HTMLElement,
 *   pane: any,
 *   element: (tag: string, text?: string, className?: string) => HTMLElement,
 *   button: (label: string, onClick: (event: MouseEvent) => any) => HTMLButtonElement,
 *   safe: <T extends (...args: any[]) => any>(fn: T) => (...args: Parameters<T>) => Promise<void>,
 *   native: any,
 *   menu: HTMLElement,
 *   leaves: Map<string, any>,
 *   chatAction: (action: string, payload?: any) => Promise<any>,
 *   noticeLifetime: (notice: HTMLElement) => { stop: () => void, start: (expire: () => void) => void },
 *   getChatAccounts: () => any[] | undefined,
 *   chatActivity: Map<string, number>,
 *   externalChats: Set<string>,
 *   openingChats: Set<string>,
 *   releasingChats: Map<string, () => void>,
 *   accountMenu: (event: MouseEvent, account: any, onSelect: () => void) => void,
 *   addChatAccount: (event: MouseEvent, attach: (id: string) => void, available: any[]) => void,
 *   scheduleNativeLayout: () => void,
 *   syncNativeLayout: () => void,
 *   store: () => void,
 *   renderDogies: () => void,
 * }} deps
 */
export function mountChatPane({
  section,
  pane,
  element,
  button,
  safe,
  native,
  menu,
  leaves,
  chatAction,
  noticeLifetime,
  getChatAccounts,
  chatActivity,
  externalChats,
  openingChats,
  releasingChats,
  accountMenu,
  addChatAccount,
  scheduleNativeLayout,
  syncNativeLayout,
  store,
  renderDogies,
}) {
  const tabs = element('div', '', 'shell-tabs pane-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Chat accounts');
  const connection = element('p', '', 'pane-chat-connection');
  const failure = element('div', '', 'pane-chat-failure');
  failure.hidden = true;
  const failureText = element('span', 'Could not open this chat', 'pane-chat-failure-title');
  failureText.setAttribute('role', 'status');
  const failureDetail = element('p', '', 'pane-chat-failure-detail');
  const failureActions = element('div', '', 'pane-chat-failure-actions');
  failureActions.append(
    button('Retry', () => {
      failures.delete(pane.account);
      renderFailure();
      return openProvider();
    }),
    button('Open in full browser', () => {
      failures.delete(pane.account);
      renderFailure();
      return openProvider(pane.account, false);
    }),
  );
  failure.append(failureText, failureDetail, failureActions);
  const skinNotice = element('div', '', 'chat-skin-notice');
  skinNotice.hidden = true;
  const skinLifetime = noticeLifetime(skinNotice);
  /** @type {Map<string, string>} */
  const skinPaths = new Map();
  const resumeChat = button('Open chat', () => selectAccount(pane.account));
  resumeChat.hidden = true;
  const body = element('div', '', 'tools-body');
  const surface = element('div', '', 'native-chat-surface');
  if (native) surface.dataset.nativeChat = pane.id;
  const openAccounts = () => (getChatAccounts() ?? []).filter((account) => pane.accounts?.includes(account.id));
  /** @type {Set<string>} */
  const dockedAccounts = new Set();
  /** @type {Map<string, { stage: string, detail?: string, logPath?: string }>} */
  const failures = new Map();

  const DEFAULTS_KEY = 'jackalope-default-chat-accounts';
  /** @returns {string[]} */
  function readDefaults() {
    try {
      const list = JSON.parse(localStorage.getItem(DEFAULTS_KEY) || '[]');
      return Array.isArray(list) ? list.filter((id) => typeof id === 'string') : [];
    } catch { return []; }
  }
  /** Remember connected accounts per device so new or empty layouts reconnect them. @param {string} id */
  function rememberDefault(id) {
    try { localStorage.setItem(DEFAULTS_KEY, JSON.stringify([...new Set([...readDefaults(), id])])); } catch {}
  }

  /** Fill an empty chat pane with this device's remembered accounts. @param {any[]} chatAccounts */
  function seedDefaults(chatAccounts) {
    const slots = Number.isInteger(pane.slotCount) ? pane.slotCount : 0;
    if (slots < 1 || pane.accounts?.length) return;
    const taken = new Set();
    for (const leaf of leaves.values()) if (leaf.pane !== pane) for (const id of leaf.pane?.accounts ?? []) taken.add(id);
    const picks = readDefaults().filter((id) => !taken.has(id) && chatAccounts.some((account) => account.id === id)).slice(0, slots);
    if (!picks.length) return;
    pane.accounts = picks;
    pane.account = picks[0];
    store();
  }

  /** @param {string} id */
  function attachAccount(id) {
    rememberDefault(id);
    pane.accounts = [...new Set([...(pane.accounts ?? []), id])];
    selectAccount(id);
  }

  /** @param {string} id */
  function attachAccountTab(id) {
    rememberDefault(id);
    pane.accounts = [...new Set([...(pane.accounts ?? []), id])];
    if (!pane.account) pane.account = id;
    renderTabs();
    connection.textContent = pane.account ? 'Uses your existing browser account' : 'Add an account with +';
    surface.dataset.account = pane.account ?? '';
    store();
    renderDogies();
  }

  function renderTabs() {
    const chatAccounts = getChatAccounts();
    const connected = openAccounts();
    const groups = /** @type {Map<string, any[]>} */ (/** @type {any} */ (Map).groupBy(connected, (/** @type {any} */ account) => account.provider));
    const slotTarget = Number.isInteger(pane.slotCount) && pane.slotCount > 0 ? pane.slotCount : 0;
    const emptySlotCount = Math.max(0, slotTarget - connected.length);
    const openAdd = (/** @type {MouseEvent} */ event) => addChatAccount(event, attachAccount,
      (chatAccounts ?? []).filter((account) => !pane.accounts?.includes(account.id)));
    const slotTabs = Array.from({ length: emptySlotCount }, () => {
      const wrap = element('span', '', 'pane-chat-slot-wrap');
      const slotBtn = button('Add a chat', openAdd);
      slotBtn.className = 'pane-chat-slot';
      slotBtn.setAttribute('role', 'tab');
      slotBtn.setAttribute('aria-selected', 'false');
      const removeBtn = button('×', (event) => {
        event.stopPropagation();
        const current = Number.isInteger(pane.slotCount) ? pane.slotCount : 0;
        pane.slotCount = Math.max(0, current - 1);
        renderTabs();
        store();
      });
      removeBtn.className = 'pane-chat-slot-remove';
      removeBtn.setAttribute('aria-label', 'Remove empty chat slot');
      removeBtn.title = 'Remove empty chat slot';
      wrap.append(slotBtn, removeBtn);
      return wrap;
    });
    tabs.replaceChildren(...[...groups.values()].flatMap((group) => group.map((account) => {
      const tab = button(account.label + (account.tier === 'paid' ? ' · PAID' : ''), () => selectAccount(account.id));
      tab.dataset.accountId = account.id;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(account.id === pane.account));
      tab.dataset.color = account.color || '';
      tab.addEventListener('contextmenu', (event) => accountMenu(event, account, () => selectAccount(account.id)));
      return tab;
    })), ...slotTabs, (() => {
      const add = button('', openAdd);
      add.className = 'icon-button';
      add.dataset.tip = 'Connect a chat account';
      add.setAttribute('aria-label', 'Connect a chat account');
      add.innerHTML = '<svg class="icon" aria-hidden="true"><use href="#icon-plus"></use></svg>';
      return add;
    })());
  }

  /** @param {string} id */
  function selectAccount(id) {
    if (id && (pane.account !== id || !chatActivity.has(id))) chatActivity.set(id, Date.now());
    if (id) externalChats.delete(id);
    pane.account = id;
    renderTabs();
    renderSkinNotice();
    renderFailure();
    resumeChat.hidden = true;
    body.hidden = dockedAccounts.has(id);
    connection.textContent = id ? 'Uses your existing browser account' : 'Add an account with +';
    surface.dataset.account = id ?? '';
    scheduleNativeLayout();
    store();
    renderDogies();
    if (!native && id) safe(openProvider)(id);
    activate();
  }

  function activate() {
    const account = pane.account;
    if (native && account && !failures.has(account) && !externalChats.has(account) && !dockedAccounts.has(account) && !document.querySelector('dialog[open]')) requestAnimationFrame(() => {
      if (pane.account === account && !failures.has(account) && !externalChats.has(account) && !document.querySelector('dialog[open]') && surface.getBoundingClientRect().height > 0) safe(openProvider)(account);
    });
  }

  function renderFailure() {
    const entry = failures.get(pane.account);
    failure.hidden = !entry;
    failureText.title = entry ? `Failed stage: ${entry.stage}` : '';
    const detail = entry?.detail || (entry?.stage === 'discovery'
      ? 'The browser started, but its window did not appear in time.'
      : entry?.stage === 'dock'
        ? 'Windows could not dock the browser window into this pane.'
        : entry ? 'The chat browser could not be started.' : '');
    failureDetail.textContent = detail;
    failureDetail.title = entry?.logPath ? `Log: ${entry.logPath}` : '';
    failureDetail.hidden = !detail;
    connection.hidden = Boolean(entry);
  }

  function renderSkinNotice() {
    skinNotice.hidden = true;
    skinLifetime.stop();
  }

  /** @param {any[]} [previousAccounts] */
  function syncAccounts(previousAccounts = getChatAccounts()) {
    const chatAccounts = getChatAccounts();
    if (!chatAccounts) return;
    /** @type {string[]} */
    const previous = pane.accounts ?? [];
    pane.accounts = previous.filter((id) => chatAccounts.some((account) => account.id === id));
    seedDefaults(chatAccounts);
    const active = pane.account;
    if (!active && !pane.accounts.length) {
      renderTabs();
    } else if (!pane.accounts.includes(active)) {
      const groups = /** @type {Map<string, any[]>} */ (/** @type {any} */ (Map).groupBy((previousAccounts ?? []).filter((/** @type {any} */ { id }) => previous.includes(id)), (/** @type {any} */ account) => account.provider));
      const tabIds = [...groups.values()].flat().map(({ id }) => id);
      const index = tabIds.indexOf(active);
      const next = [...tabIds.slice(index + 1), ...tabIds.slice(0, index).reverse()].find((id) => pane.accounts.includes(id));
      selectAccount(next ?? pane.accounts[0]);
    } else if (surface.dataset.account !== active) {
      selectAccount(active);
    } else {
      renderTabs();
    }
  }

  /**
   * @param {string} [account]
   * @param {boolean} [compact]
   */
  async function openProvider(account = pane.account, compact = true) {
    const chatAccounts = getChatAccounts();
    if (chatAccounts?.some((entry) => entry.id === account)) {
      if (native && compact) {
        if (openingChats.has(account)) return;
        openingChats.add(account);
        menu.hidden = true;
        syncNativeLayout();
        native.postMessage({ action: 'chat.open', pane: pane.id, account });
        return;
      }
      if (releasingChats.has(account)) return;
      try {
        if (native) {
          externalChats.add(account);
          await new Promise((released) => {
            releasingChats.set(account, () => released(undefined));
            native.postMessage({ action: 'chat.closeAccount', account, release: true });
          });
          openingChats.delete(account);
          for (const leaf of leaves.values()) leaf.undock?.(account);
        }
        const result = await chatAction('open', { account, compact });
        if (result.skinPath) skinPaths.set(account, result.skinPath);
        else skinPaths.delete(account);
        renderSkinNotice();
      } finally { releasingChats.delete(account); }
    }
  }

  body.append(connection, resumeChat);
  surface.append(failure);
  section.append(tabs, skinNotice, body);
  const observer = native && new ResizeObserver(scheduleNativeLayout);
  if (observer) {
    section.append(surface);
    observer.observe(surface);
  }
  tabs.setAttribute('aria-orientation', 'horizontal');
  syncAccounts();
  renderTabs();
  const actions = [
    ['Open in full browser', () => openProvider(pane.account, false)],
  ];
  return {
    actions,
    selectAccount,
    attachAccount,
    attachAccountTab,
    accounts: openAccounts,
    activate,
    renderSkinNotice,
    syncAccounts,
    dispose() {
      skinLifetime.stop();
      observer?.disconnect();
    },
    /**
     * @param {string} account
     * @param {string} [skinPath]
     * @param {string} [_browser]
     */
    docked(account, skinPath, _browser) {
      failures.delete(account);
      dockedAccounts.add(account);
      if (skinPath) skinPaths.set(account, skinPath);
      if (pane.account === account) {
        body.hidden = true;
        resumeChat.hidden = true;
      }
      renderSkinNotice();
      renderFailure();
    },
    /** @param {string} account */
    undock(account) {
      dockedAccounts.delete(account);
      failures.delete(account);
      if (pane.account === account) {
        body.hidden = false;
        resumeChat.hidden = false;
      }
      renderFailure();
      scheduleNativeLayout();
    },
    changeBrowser() {
      dockedAccounts.clear();
      skinPaths.clear();
      failures.clear();
      resumeChat.hidden = !pane.account;
      body.hidden = false;
      renderSkinNotice();
      renderFailure();
    },
    /** @param {string} account */
    forgetAccount(account) {
      dockedAccounts.delete(account);
      skinPaths.delete(account);
      failures.delete(account);
    },
    /**
     * @param {string} account
     * @param {string} [stage]
     * @param {string} [detail]
     * @param {string} [logPath]
     */
    failed(account, stage, detail, logPath) {
      failures.set(account, { stage: stage || 'launch', detail, logPath });
      if (pane.account === account) {
        body.hidden = false;
        resumeChat.hidden = true;
        renderFailure();
        scheduleNativeLayout();
      }
    },
  };
}
