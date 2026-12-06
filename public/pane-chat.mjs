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
  const failureText = element('span', 'Could not open this chat');
  failureText.setAttribute('role', 'status');
  failure.append(failureText, button('Retry', () => {
    failures.delete(pane.account);
    renderFailure();
    return openProvider();
  }));
  const skinNotice = element('div', '', 'chat-skin-notice');
  skinNotice.hidden = true;
  const skinLifetime = noticeLifetime(skinNotice);
  /** @type {Set<string>} */
  const expiredSkinNotices = new Set();
  /** @type {string | undefined} */
  let shownSkinNotice;
  /** @type {Map<string, string>} */
  const skinPaths = new Map();
  const resumeChat = button('Open chat', () => selectAccount(pane.account));
  resumeChat.hidden = true;
  const installSkin = button('Install', safe(async () => {
    const account = pane.account;
    const path = skinPaths.get(account) || '';
    const instructions = `Turn on Developer mode, choose Load unpacked, then select this folder:\n\n${path}`;
    if (!native) await navigator.clipboard.writeText(path);
    externalChats.add(account);
    try {
      await chatAction('open', { account, skin: true });
    } catch (error) {
      externalChats.delete(account);
      throw error;
    }
    for (const leaf of leaves.values()) leaf.undock?.(account);
    if (native) native.postMessage({ action: 'chat.skinInstructions' });
    else window.alert(instructions);
  }));
  const dismissSkin = button('Dismiss', () => {
    localStorage.setItem(`jackalope-skin-dismissed:${pane.account}`, '1');
    for (const leaf of leaves.values()) leaf.renderSkinNotice?.();
  });
  skinNotice.append('Skin: install once', installSkin, dismissSkin);
  const body = element('div', '', 'tools-body');
  const surface = element('div', '', 'native-chat-surface');
  if (native) surface.dataset.nativeChat = pane.id;
  const openAccounts = () => (getChatAccounts() ?? []).filter((account) => pane.accounts?.includes(account.id));
  /** @type {Set<string>} */
  const dockedAccounts = new Set();
  /** @type {Map<string, string>} */
  const failures = new Map();

  /** @param {string} id */
  function attachAccount(id) {
    pane.accounts = [...new Set([...(pane.accounts ?? []), id])];
    selectAccount(id);
  }

  function renderTabs() {
    const chatAccounts = getChatAccounts();
    const groups = /** @type {Map<string, any[]>} */ (/** @type {any} */ (Map).groupBy(openAccounts(), (/** @type {any} */ account) => account.provider));
    tabs.replaceChildren(...[...groups.values()].flatMap((group) => group.map((account) => {
      const tab = button(account.label + (account.tier === 'paid' ? ' · PAID' : ''), () => selectAccount(account.id));
      tab.dataset.accountId = account.id;
      tab.setAttribute('role', 'tab');
      tab.setAttribute('aria-selected', String(account.id === pane.account));
      tab.dataset.color = account.color || '';
      tab.addEventListener('contextmenu', (event) => accountMenu(event, account, () => selectAccount(account.id)));
      return tab;
    })), (() => {
      const add = button('', (event) => addChatAccount(event, attachAccount,
        (chatAccounts ?? []).filter((account) => !pane.accounts?.includes(account.id))));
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
    if (native && account && !failures.has(account) && !externalChats.has(account) && !dockedAccounts.has(account)) requestAnimationFrame(() => {
      if (pane.account === account && !failures.has(account) && !externalChats.has(account) && surface.getBoundingClientRect().height > 0) safe(openProvider)(account);
    });
  }

  function renderFailure() {
    const stage = failures.get(pane.account);
    failure.hidden = !stage;
    failureText.title = stage ? `Failed stage: ${stage}` : '';
    connection.hidden = Boolean(stage);
  }

  function renderSkinNotice() {
    const id = pane.account;
    skinNotice.hidden = !skinPaths.has(id) || expiredSkinNotices.has(id) || localStorage.getItem(`jackalope-skin-dismissed:${id}`) === '1';
    if (skinNotice.hidden) {
      shownSkinNotice = undefined;
      skinLifetime.stop();
    } else if (shownSkinNotice !== id) {
      shownSkinNotice = id;
      skinLifetime.start(() => {
        expiredSkinNotices.add(id);
        renderSkinNotice();
      });
    }
    scheduleNativeLayout();
  }

  /** @param {any[]} [previousAccounts] */
  function syncAccounts(previousAccounts = getChatAccounts()) {
    const chatAccounts = getChatAccounts();
    if (!chatAccounts) return;
    /** @type {string[]} */
    const previous = pane.accounts ?? [];
    pane.accounts = previous.filter((id) => chatAccounts.some((account) => account.id === id));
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
     */
    docked(account, skinPath) {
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
     */
    failed(account, stage) {
      failures.set(account, stage || 'launch');
      if (pane.account === account) {
        body.hidden = false;
        resumeChat.hidden = true;
        renderFailure();
        scheduleNativeLayout();
      }
    },
  };
}
