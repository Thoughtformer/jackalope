import { visitPanes } from './pane-tree.mjs';
import { mountChatPane } from './pane-chat.mjs';

export function defineChatPanes(scope) {
  scope.syncNativeLayout = function syncNativeLayout() {
    if (!scope.native) return;
    const slots = [];
    const update = document.getElementById('core-update');
    const overlay = update.hidden ? null : update.getBoundingClientRect();
    if (!scope.paneDrag?.active && !scope.linkOrigin && !document.querySelector('dialog[open]') && scope.root.closest('.view') && !scope.root.closest('.view').hidden &&
        document.getElementById('splash').hidden) {
      const surfaces = [...scope.root.querySelectorAll('[data-native-chat]')];
      surfaces.sort((left, right) => Number(left.dataset.nativeChat === scope.focused?.id) - Number(right.dataset.nativeChat === scope.focused?.id));
      for (const surface of surfaces) {
        const rect = surface.getBoundingClientRect();
        if (!surface.dataset.account || scope.externalChats.has(surface.dataset.account) || !rect.width || !rect.height) continue;
        // Zoom leaves the other panes in place but invisible; their chat windows must go too.
        if (surface.checkVisibility?.({ visibilityProperty: true }) === false) continue;
        const scale = window.devicePixelRatio;
        slots.push({
          pane: surface.dataset.nativeChat, account: surface.dataset.account,
          left: Math.round(rect.left * scale), top: Math.round(rect.top * scale),
          right: Math.round(rect.right * scale), bottom: Math.round(rect.bottom * scale),
        });
      }
    }
    const scale = window.devicePixelRatio;
    const updatePill = overlay && {
      left: Math.round(overlay.left * scale), top: Math.round(overlay.top * scale),
      right: Math.round(overlay.right * scale), bottom: Math.round(overlay.bottom * scale),
    };
    // A docked chat is its own window above this page, so a hole is cut in it wherever a menu is.
    const menus = [...document.querySelectorAll('.pane-menu')].map((menu) => menu.getBoundingClientRect())
      .filter((rect) => rect.width && rect.height)
      .map((rect) => ({ left: Math.floor(rect.left * scale), top: Math.floor(rect.top * scale), right: Math.ceil(rect.right * scale), bottom: Math.ceil(rect.bottom * scale) }));
    const message = { action: 'chat.layout', slots, updatePill, menus, dragging: Boolean(scope.resizingDivider) };
    const signature = JSON.stringify(message);
    if (signature !== scope.lastNativeLayout) {
      scope.lastNativeLayout = signature;
      scope.native.postMessage(message);
    }
  };

  // Every menu, wherever it is opened from, moves the chats out of its way and gives the space back.
  if (scope.native && globalThis.MutationObserver) {
    new MutationObserver((changes) => {
      if (changes.some((change) => [change.target, ...change.addedNodes, ...change.removedNodes].some((node) => /** @type {Element} */ (node).classList?.contains('pane-menu')))) scope.scheduleNativeLayout();
    }).observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['hidden', 'style'] });
  }

  // A docked chat is a whole browser. Once no pane in any project shows it, that browser must quit, not just hide.
  let shownChats = new Set();
  scope.closeUnusedChats = function closeUnusedChats() {
    if (!scope.native) return;
    const shown = new Set();
    for (const range of scope.data.ranges) visitPanes(range.layout, (pane) => { for (const id of pane.accounts ?? []) shown.add(id); });
    for (const account of shownChats) {
      if (shown.has(account)) continue;
      scope.openingChats.delete(account);
      scope.native.postMessage({ action: 'chat.closeAccount', account });
      for (const leaf of scope.leaves.values()) leaf.forgetAccount?.(account);
    }
    shownChats = shown;
  };

  scope.scheduleNativeLayout = function scheduleNativeLayout() {
    if (!scope.native) return;
    cancelAnimationFrame(scope.layoutFrame);
    scope.layoutFrame = requestAnimationFrame(scope.syncNativeLayout);
  };

  scope.scheduleNativeLayoutAndActivate = function scheduleNativeLayoutAndActivate() {
    scope.scheduleNativeLayout();
    if (!document.querySelector('dialog[open]') && document.getElementById('splash')?.hidden && scope.root.closest('.view') && !scope.root.closest('.view').hidden) {
      scope.activateChats();
    }
  };

  scope.accountTarget = function accountTarget(account) {
    return { target: { kind: 'account', accountId: account.id }, name: account.label };
  };

  scope.accountSelect = function accountSelect(label, options, value) {
    const select = scope.element('select');
    select.setAttribute('aria-label', label);
    for (const [id, name] of options) select.add(new Option(name, id));
    if (value !== undefined) select.value = value;
    return select;
  };

  scope.accountForm = function accountForm(position, controls, label, submit) {
    scope.menu.replaceChildren();
    const form = scope.element('form', '', 'tool-form account-popover');
    const save = scope.element('button', label);
    save.type = 'submit';
    form.append(...controls, save);
    form.addEventListener('submit', scope.safe(async (event) => {
      event.preventDefault();
      save.disabled = true;
      try {
        await submit();
        if (scope.menu.contains(form)) {
          scope.menu.hidden = true;
          scope.scheduleNativeLayout();
        }
      } finally { save.disabled = false; }
    }));
    scope.menu.append(form);
    scope.presentMenu(position);
  };

  scope.addChatAccount = function addChatAccount(event, onSelect, existingAccounts = []) {
    scope.beginMenu(event);
    const provider = scope.accountSelect('Provider', [
      ['claude', 'Claude'], ['chatgpt', 'ChatGPT'], ['gemini', 'Gemini'], ['grok', 'Grok'], ['muse-cli', 'Meta Muse (muse.ai)'], ['dot', 'OpenAI Dot'],
    ]);
    const plan = scope.accountSelect('Plan', [['free', 'Free'], ['paid', 'Paid']]);
    const controls = [provider, plan];
    const shown = new Set();
    visitPanes(scope.layout, (pane) => { for (const id of pane.accounts ?? []) shown.add(id); });
    existingAccounts = existingAccounts.filter(({ id }) => !shown.has(id));
    if (existingAccounts.length) {
      const existing = scope.accountSelect('Existing account', [
        ['', 'Open existing account'], ...existingAccounts.map(({ id, label }) => [id, label]),
      ]);
      existing.addEventListener('change', () => {
        if (!existing.value) return;
        scope.menu.hidden = true;
        onSelect(existing.value);
      });
      controls.unshift(existing);
    }
    scope.accountForm(event, controls, 'Add', async () => {
      // A pane's own + places the tab itself; docking it too would give one account two tabs.
      const { id } = await scope.chatAction('add', { provider: provider.value, tier: plan.value, dock: !onSelect });
      onSelect?.(id);
    });
  };

  scope.accountMenu = function accountMenu(event, account, open) {
    scope.beginMenu(event);
    const anchor = event.target.getBoundingClientRect();
    const position = { target: { getBoundingClientRect: () => anchor }, clientX: event.clientX, clientY: event.clientY };
    const edit = (label, field, action, fields) => scope.accountForm(position, [field], label, () =>
      scope.chatAction(action, { account: account.id, ...fields(field.value) }));
    const target = scope.accountTarget(account);
    const role = scope.assignedRole(target);
    const options = [
      ['Open', open],
      ...(role ? [['Copy role', () => scope.copyRole(role.instructions)]] : []),
      ['Rename', () => {
        const field = scope.element('input');
        field.setAttribute('aria-label', 'Account name');
        field.value = account.label;
        field.maxLength = 80;
        field.required = true;
        edit('Rename', field, 'rename', (label) => ({ label }));
      }],
      ['Color', () => edit('Save color', scope.accountSelect('Color', [
        ['', 'No color'], ...['amber', 'blue', 'green', 'pink', 'violet'].map((color) => [color, color]),
      ], account.color || ''), 'set', (color) => ({ color }))],
      ['Plan', () => edit('Save plan', scope.accountSelect('Plan', [['free', 'Free'], ['paid', 'Paid']], account.tier || 'free'),
        'set', (tier) => ({ tier }))],
      ['Set cap', () => edit('Set cap', scope.accountSelect('Cap duration', [['1h', '1 hour'], ['5h', '5 hours'], ['tomorrow', 'Tomorrow']]),
        'cap', (duration) => ({ duration }))],
      ['Remove account', () => scope.chatAction('remove', { account: account.id })],
    ];
    for (const [label, action] of options) {
      const control = scope.button(label, (click) => {
        scope.menu.hidden = true;
        click.stopPropagation();
        scope.scheduleNativeLayout();
        return action();
      });
      if (label === 'Open') control.disabled = !account.browser_profile;
      scope.menu.append(control);
    }
    scope.presentMenu(event);
  };

  scope.chatPane = function chatPane(section, pane) {
    return mountChatPane({
      section,
      pane,
      element: scope.element,
      button: scope.button,
      safe: scope.safe,
      native: scope.native,
      menu: scope.menu,
      leaves: scope.leaves,
      chatAction: scope.chatAction,
      noticeLifetime: scope.noticeLifetime,
      getChatAccounts: () => scope.chatAccounts,
      chatActivity: scope.chatActivity,
      externalChats: scope.externalChats,
      openingChats: scope.openingChats,
      releasingChats: scope.releasingChats,
      accountMenu: scope.accountMenu,
      addChatAccount: scope.addChatAccount,
      scheduleNativeLayout: scope.scheduleNativeLayout,
      syncNativeLayout: scope.syncNativeLayout,
      // A grouped chat pane's tab is named after the account it is showing.
      store: () => {
        const group = scope.groupFor(pane);
        if (group) scope.updateTabLabels(group);
        scope.store();
      },
      renderDogies: scope.renderDogies,
    });
  };

  scope.activateChats = function activateChats() {
    visitPanes(scope.layout, (pane) => scope.leaves.get(pane.id)?.activate?.());
    scope.scheduleNativeLayout();
  };
}
