import { createInfoPopover, showInstallGitDialog } from './agent-dialogs.mjs';

export function createAppAbout({
  $,
  item,
  post,
  tell,
  state,
  workbenchPanes,
  native,
  firstRun,
  offerNextStep,
}) {
  const updatePill = $('core-update');
  if (native) updatePill.querySelector('a').addEventListener('click', (event) => {
    event.preventDefault();
    native.postMessage({ action: 'core.openUpdates' });
  });
  async function checkCoreUpdate() {
    try {
      const { version } = await post('tool.coreUpdate');
      updatePill.querySelector('span').textContent = version ? `herdr-core ${version} is ready` : '';
      updatePill.hidden = !version;
    } catch {}
  }
  checkCoreUpdate();
  setInterval(checkCoreUpdate, 60 * 60 * 1000);

  let aboutInfo = null;
  let jackalopeUpdateStatus = null;
  let docVersion = '';
  let welcomeChecked = false;

  async function copyPlainText(text) {
    if (!text) return false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {}
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.setAttribute('readonly', '');
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.append(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }

  function renderAboutDetails(info) {
    const dl = $('about-details');
    if (!dl || !info) return;
    dl.replaceChildren();
    const install = info.install || { type: 'zip' };
    let installLabel = 'release ZIP';
    if (install.type === 'git') {
      const ref = [install.branch, install.commit].filter(Boolean).join(' @ ');
      installLabel = ref ? `git clone (${ref})` : 'git clone';
    }
    const rows = [
      ['Jackalope', `v${info.version}`],
      ['Install', installLabel],
      ['Node', info.nodeVersion || 'unknown'],
      ['Git', info.gitVersion || 'not installed'],
      ['herdr-core', info.herdrVersion || 'not installed'],
      ['Settings', info.settingsDir || ''],
      ['Backups', info.backupsDir || ''],
    ];
    if (info.userDataDir && info.userDataDir !== info.settingsDir) {
      rows.push(['App data', info.userDataDir]);
    }
    for (const [label, value] of rows) {
      const dt = document.createElement('dt');
      dt.textContent = label;
      const dd = document.createElement('dd');
      dd.textContent = value;
      dl.append(dt, dd);
    }
    const installGitBtn = $('settings-install-git-btn');
    const recheckGitBtn = $('settings-recheck-git-btn');
    const hasGit = Boolean(info.gitVersion);
    if (installGitBtn) installGitBtn.hidden = hasGit;
    if (recheckGitBtn) recheckGitBtn.hidden = hasGit;
  }

  async function loadAboutInfo() {
    try {
      const res = await fetch('/api/about');
      if (!res.ok) return null;
      const data = await res.json();
      aboutInfo = data;
      if (data.version && !docVersion) docVersion = data.version;
      renderAboutDetails(data);
      return data;
    } catch {
      return null;
    }
  }

  function renderJackalopeUpdatePill(status) {
    jackalopeUpdateStatus = status || null;
    const pill = $('jackalope-update-pill');
    const label = $('jackalope-update-label');
    if (!pill || !label) return;
    if (status?.showNotice && status?.latestVersion) {
      label.textContent = `Update available: v${status.latestVersion}`;
      pill.hidden = false;
    } else {
      label.textContent = '';
      pill.hidden = true;
    }
    window.dispatchEvent(new Event('resize'));
  }

  async function openJackalopeUpdateDialog() {
    const dialog = $('jackalope-update-dialog');
    const title = $('jackalope-update-dialog-title');
    const body = $('jackalope-update-body');
    if (!dialog || !body || !jackalopeUpdateStatus?.latestVersion) return;
    const info = aboutInfo || await loadAboutInfo();
    const latest = jackalopeUpdateStatus.latestVersion;
    const releaseUrl = jackalopeUpdateStatus.releaseUrl || 'https://github.com/Thoughtformer/jackalope/releases/latest';
    if (title) title.textContent = `Jackalope update available (v${latest})`;
    body.replaceChildren();

    const canSelfUpdate = Boolean(info?.selfUpdateAvailable && jackalopeUpdateStatus?.updateAvailable);

    if (canSelfUpdate) {
      const lead = document.createElement('p');
      lead.className = 'update-dialog-lead';
      lead.textContent = `Download and verify v${latest}, then confirm when you are ready to restart. Your projects, layouts, and .jackalope folder are kept.`;

      const actions = document.createElement('div');
      actions.className = 'row about-actions';
      const updateNowBtn = document.createElement('button');
      updateNowBtn.type = 'button';
      updateNowBtn.id = 'jackalope-update-now-btn';
      updateNowBtn.className = 'btn btn-compact primary';
      updateNowBtn.textContent = 'Update now';

      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-compact';
      openBtn.textContent = 'Open release page';
      openBtn.addEventListener('click', () => {
        post('tool.openExternal', { url: releaseUrl }).catch(() => {});
      });
      actions.append(updateNowBtn, openBtn);

      const progressEl = document.createElement('p');
      progressEl.id = 'jackalope-update-progress';
      progressEl.className = 'about-status';
      progressEl.setAttribute('aria-live', 'polite');

      const confirmBox = document.createElement('div');
      confirmBox.id = 'jackalope-update-confirm';
      confirmBox.hidden = true;

      const formatMb = (bytes) => `${(bytes / (1024 * 1024)).toFixed(1)} MB`;

      const showRestartConfirm = (status) => {
        confirmBox.replaceChildren();
        const heading = document.createElement('p');
        heading.className = 'update-dialog-lead';
        heading.textContent = `v${latest} is verified and ready to install.`;
        confirmBox.append(heading);

        const runningJobs = Array.isArray(status?.runningJobs) ? status.runningJobs : [];
        const openTerminals = typeof workbenchPanes?.getOpenAgentTerminals === 'function'
          ? workbenchPanes.getOpenAgentTerminals()
          : [];
        const workItems = [
          ...runningJobs.map((j) => `Running job: ${j.task || j.id} (${j.owner || 'agent'})`),
          ...openTerminals.map((t) => `Open agent terminal: ${t.label || t.agent || 'agent'}`),
        ];

        if (workItems.length) {
          const warn = document.createElement('p');
          warn.className = 'about-status';
          warn.textContent = 'Restarting will close Jackalope while these are active:';
          const list = document.createElement('ul');
          list.id = 'jackalope-update-running-list';
          for (const text of workItems) {
            const li = document.createElement('li');
            li.textContent = text;
            list.append(li);
          }
          confirmBox.append(warn, list);
        } else {
          const clear = document.createElement('p');
          clear.className = 'about-status';
          clear.textContent = 'No running jobs or open agent terminals.';
          confirmBox.append(clear);
        }

        const confirmActions = document.createElement('div');
        confirmActions.className = 'row about-actions';
        const restartBtn = document.createElement('button');
        restartBtn.type = 'button';
        restartBtn.id = 'jackalope-update-restart-btn';
        restartBtn.className = 'btn btn-compact primary';
        restartBtn.textContent = 'Restart to update';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.id = 'jackalope-update-cancel-btn';
        cancelBtn.className = 'btn btn-compact';
        cancelBtn.textContent = 'Cancel';

        restartBtn.addEventListener('click', () => {
          restartBtn.disabled = true;
          cancelBtn.disabled = true;
          progressEl.textContent = 'Restarting to apply update...';
          window.chrome?.webview?.postMessage({ action: 'update.apply' });
        });
        cancelBtn.addEventListener('click', () => {
          if (dialog.open) dialog.close();
        });

        confirmActions.append(restartBtn, cancelBtn);
        confirmBox.append(confirmActions);
        confirmBox.hidden = false;
        restartBtn.focus();
      };

      const pollProgress = async () => {
        while (dialog.open) {
          await new Promise((r) => setTimeout(r, 250));
          if (!dialog.open) return;
          let statusRes;
          try {
            const res = await fetch('/api/update/status', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: '{}',
            });
            statusRes = await res.json();
          } catch {
            progressEl.textContent = 'Lost connection while checking update progress.';
            updateNowBtn.disabled = false;
            return;
          }
          if (statusRes.state === 'downloading') {
            const pct = Number.isFinite(statusRes.percent) ? ` ${statusRes.percent}%` : '';
            const bytes = statusRes.bytesDownloaded
              ? statusRes.totalBytes
                ? ` (${formatMb(statusRes.bytesDownloaded)} / ${formatMb(statusRes.totalBytes)})`
                : ` (${formatMb(statusRes.bytesDownloaded)})`
              : '';
            progressEl.textContent = `Downloading v${latest}...${pct}${bytes}`;
          } else if (statusRes.state === 'verifying') {
            progressEl.textContent = `Verifying signature and checksum for v${latest}...`;
          } else if (statusRes.state === 'ready') {
            progressEl.textContent = '';
            showRestartConfirm(statusRes);
            return;
          } else if (statusRes.state === 'error') {
            progressEl.textContent = statusRes.error || 'Update download failed.';
            updateNowBtn.disabled = false;
            return;
          } else {
            updateNowBtn.disabled = false;
            return;
          }
        }
      };

      updateNowBtn.addEventListener('click', async () => {
        updateNowBtn.disabled = true;
        confirmBox.hidden = true;
        progressEl.textContent = `Starting download for v${latest}...`;
        try {
          const res = await fetch('/api/update/download', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ version: latest }),
          });
          const data = await res.json().catch(() => ({}));
          if (!res.ok) {
            progressEl.textContent = data.error || 'Could not start update download.';
            updateNowBtn.disabled = false;
            return;
          }
          void pollProgress();
        } catch {
          progressEl.textContent = 'Could not start update download.';
          updateNowBtn.disabled = false;
        }
      });

      body.append(lead, actions, progressEl, confirmBox);
    } else if (info?.install?.type === 'git' && Array.isArray(info.gitUpdateCommands) && info.gitUpdateCommands.length) {
      const lead = document.createElement('p');
      lead.className = 'update-dialog-lead';
      lead.textContent = 'Close Jackalope first, then run these three commands:';
      const pre = document.createElement('pre');
      pre.className = 'update-commands';
      const cmdText = info.gitUpdateCommands.join('\n');
      pre.textContent = cmdText;
      const actions = document.createElement('div');
      actions.className = 'row about-actions';
      const copyStatus = document.createElement('span');
      copyStatus.className = 'about-status';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-compact';
      copyBtn.textContent = 'Copy';
      copyBtn.addEventListener('click', async () => {
        const ok = await copyPlainText(cmdText);
        copyStatus.textContent = ok ? 'Copied' : 'Copy failed';
        setTimeout(() => { if (copyStatus.textContent === 'Copied') copyStatus.textContent = ''; }, 2500);
      });
      actions.append(copyBtn, copyStatus);
      body.append(lead, pre, actions);
    } else {
      const lead = document.createElement('p');
      lead.className = 'update-dialog-lead';
      lead.textContent = `Download the new ZIP from ${releaseUrl}, close Jackalope, back up the .jackalope folder inside your Jackalope folder, then extract the ZIP over that same folder, replace files, and launch it. Your projects and layouts are in .jackalope and are kept.`;
      const actions = document.createElement('div');
      actions.className = 'row about-actions';
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'btn btn-compact';
      openBtn.textContent = 'Open release page';
      openBtn.addEventListener('click', () => {
        post('tool.openExternal', { url: releaseUrl }).catch(() => {});
      });
      const copyStatus = document.createElement('span');
      copyStatus.className = 'about-status';
      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'btn btn-compact';
      copyBtn.textContent = 'Copy URL';
      copyBtn.addEventListener('click', async () => {
        const ok = await copyPlainText(releaseUrl);
        copyStatus.textContent = ok ? 'Copied' : 'Copy failed';
        setTimeout(() => { if (copyStatus.textContent === 'Copied') copyStatus.textContent = ''; }, 2500);
      });
      actions.append(openBtn, copyBtn, copyStatus);
      body.append(lead, actions);
    }

    if (jackalopeUpdateStatus.releaseNotes) {
      const notesHeading = document.createElement('h3');
      notesHeading.className = 'update-notes-heading';
      notesHeading.textContent = 'Release notes';
      const notesPre = document.createElement('pre');
      notesPre.className = 'update-release-notes';
      notesPre.textContent = jackalopeUpdateStatus.releaseNotes;
      body.append(notesHeading, notesPre);
    }

    if (!dialog.open) dialog.showModal();
    $('jackalope-update-close')?.focus();
  }

  async function dismissJackalopeUpdate() {
    const version = jackalopeUpdateStatus?.latestVersion;
    const dialog = $('jackalope-update-dialog');
    if (dialog?.open) dialog.close();
    if (!version) return;
    try {
      const next = await post('app.dismissUpdate', { version });
      renderJackalopeUpdatePill(next);
    } catch {}
  }

  async function checkJackalopeUpdate({ force = false } = {}) {
    try {
      const status = await post('app.updateCheck', { force });
      renderJackalopeUpdatePill(status);
      return status;
    } catch {
      return null;
    }
  }

  $('jackalope-update-open')?.addEventListener('click', () => { openJackalopeUpdateDialog(); });
  $('jackalope-update-dismiss')?.addEventListener('click', () => { dismissJackalopeUpdate(); });
  $('jackalope-update-dismiss-dialog')?.addEventListener('click', () => { dismissJackalopeUpdate(); });
  $('jackalope-update-close')?.addEventListener('click', () => { $('jackalope-update-dialog')?.close(); });
  $('jackalope-update-close-foot')?.addEventListener('click', () => { $('jackalope-update-dialog')?.close(); });

  const updateCheckInfoSlot = $('update-check-info-slot');
  if (updateCheckInfoSlot) {
    const updateInfoPopover = createInfoPopover({
      id: 'jackalope-update-check-info-popover',
      label: 'What the update check sends',
      paragraphs: [
        'Sends a plain GET request to GitHub Releases at most once a day with no token, no user data, and no identifiers; GitHub sees only your IP address.',
        'Jackalope never downloads, installs, pulls, or runs updates by itself.',
      ],
      container: document.body,
    });
    updateCheckInfoSlot.append(updateInfoPopover.button);
  }

  $('check-for-updates-toggle')?.addEventListener('change', async (event) => {
    const enabled = Boolean(event.currentTarget.checked);
    const statusEl = $('update-check-status');
    try {
      await post('preference.save', { preferences: { checkForUpdates: enabled } });
      state.preferences = { ...state.preferences, checkForUpdates: enabled };
      if (!enabled) {
        if (statusEl) statusEl.textContent = 'Update checks are turned off.';
      } else if (statusEl && statusEl.textContent === 'Update checks are turned off.') {
        statusEl.textContent = '';
      }
    } catch {}
  });

  $('check-updates-now-btn')?.addEventListener('click', async () => {
    const statusEl = $('update-check-status');
    const toggle = $('check-for-updates-toggle');
    if (toggle && !toggle.checked) {
      if (statusEl) statusEl.textContent = 'Update checks are turned off.';
      return;
    }
    if (statusEl) statusEl.textContent = 'Checking...';
    const result = await checkJackalopeUpdate({ force: true });
    if (!statusEl) return;
    if (!result || result.failed) {
      statusEl.textContent = 'Could not check right now. Try again later.';
    } else if (result.disabled) {
      statusEl.textContent = 'Update checks are turned off.';
    } else if (result.updateAvailable && result.latestVersion) {
      statusEl.textContent = `Update available: v${result.latestVersion}`;
    } else {
      statusEl.textContent = `Up to date (v${result.currentVersion})`;
    }
  });

  $('copy-about-details-btn')?.addEventListener('click', async () => {
    const statusEl = $('copy-about-status');
    const info = aboutInfo || await loadAboutInfo();
    if (!info?.copyText) return;
    const ok = await copyPlainText(info.copyText);
    if (statusEl) {
      statusEl.textContent = ok ? 'Copied' : 'Copy failed';
      setTimeout(() => { if (statusEl.textContent === 'Copied') statusEl.textContent = ''; }, 2500);
    }
  });

  $('settings-install-git-btn')?.addEventListener('click', async () => {
    await showInstallGitDialog({ post, tell });
    await loadAboutInfo();
  });

  $('settings-recheck-git-btn')?.addEventListener('click', async () => {
    const statusEl = $('copy-about-status');
    if (statusEl) statusEl.textContent = 'Checking for Git...';
    try {
      const res = await post('git.recheck', {});
      await loadAboutInfo();
      if (res?.available) {
        window.dispatchEvent(new CustomEvent('jackalope:git-changed', { detail: res }));
        if (statusEl) statusEl.textContent = `Git ready (${res.version || 'installed'})`;
      } else if (statusEl) {
        statusEl.textContent = 'Git not found yet.';
      }
    } catch {
      if (statusEl) statusEl.textContent = 'Could not check Git.';
    }
  });

  window.addEventListener('jackalope:git-changed', () => { void loadAboutInfo(); });

  loadAboutInfo();
  checkJackalopeUpdate();

  const zoomNotice = item('div', '', 'zoom-notice');
  zoomNotice.hidden = true;
  zoomNotice.setAttribute('aria-live', 'polite');
  document.body.append(zoomNotice);
  let appZoom = 100;
  let zoomNoticeTimer;
  let zoomFrame;
  let pendingZoomDelta = 0;
  function setAppZoom(percent) {
    appZoom = Math.max(50, Math.min(200, percent));
    document.documentElement.style.zoom = `${appZoom.toFixed(2)}%`;
    zoomNotice.textContent = `${Math.round(appZoom)}%`;
    zoomNotice.hidden = false;
    clearTimeout(zoomNoticeTimer);
    zoomNoticeTimer = setTimeout(() => { zoomNotice.hidden = true; }, 1000);
  }
  document.addEventListener('wheel', (event) => {
    if (!event.ctrlKey || !event.deltaY) return;
    event.preventDefault();
    const pixels = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? window.innerHeight : 1);
    pendingZoomDelta -= pixels * 0.08;
    if (zoomFrame) return;
    zoomFrame = requestAnimationFrame(() => {
      zoomFrame = undefined;
      setAppZoom(appZoom + pendingZoomDelta);
      pendingZoomDelta = 0;
    });
  }, { passive: false, capture: true });
  document.addEventListener('mousedown', (event) => {
    if (!event.ctrlKey || event.button !== 1) return;
    event.preventDefault();
    if (zoomFrame) cancelAnimationFrame(zoomFrame);
    zoomFrame = undefined;
    pendingZoomDelta = 0;
    setAppZoom(100);
  });
  document.addEventListener('auxclick', (event) => {
    if (event.ctrlKey && event.button === 1) event.preventDefault();
  });

  function appendInlineMarkdown(parent, text) {
    const tokenRe = /(\*\*[^*]+\*\*|`[^`]+`|\[[^\]]+\]\(https?:\/\/[^\s)]+\)|https?:\/\/[^\s)]+)/g;
    let last = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > last) parent.append(document.createTextNode(text.slice(last, match.index)));
      const tok = match[0];
      if (tok.startsWith('**') && tok.endsWith('**')) {
        const strong = document.createElement('strong');
        appendInlineMarkdown(strong, tok.slice(2, -2));
        parent.append(strong);
      } else if (tok.startsWith('`') && tok.endsWith('`')) {
        const code = document.createElement('code');
        code.textContent = tok.slice(1, -1);
        parent.append(code);
      } else {
        const link = tok.match(/^\[([^\]]+)\]\((.+)\)$/);
        const a = document.createElement('a');
        a.href = link ? link[2] : tok;
        a.textContent = link ? link[1] : tok;
        a.target = '_blank';
        a.rel = 'noopener noreferrer';
        parent.append(a);
      }
      last = match.index + tok.length;
    }
    if (last < text.length) parent.append(document.createTextNode(text.slice(last)));
  }

  function renderMarkdown(container, markdown) {
    container.replaceChildren();
    const lines = String(markdown || '').split(/\r?\n/);
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim() || line.trim() === '---') { i += 1; continue; }
      if (line.startsWith('```')) {
        const codeLines = [];
        i += 1;
        while (i < lines.length && !lines[i].startsWith('```')) { codeLines.push(lines[i]); i += 1; }
        i += 1;
        const pre = document.createElement('pre');
        const code = document.createElement('code');
        code.textContent = codeLines.join('\n');
        pre.append(code);
        container.append(pre);
        continue;
      }
      const heading = line.match(/^(#{1,3})\s+(.+)$/);
      if (heading) {
        const h = document.createElement(`h${heading[1].length}`);
        appendInlineMarkdown(h, heading[2]);
        container.append(h);
        i += 1;
        continue;
      }
      if (line.startsWith('|') && i + 1 < lines.length && /^\|[\s:-]+\|/.test(lines[i + 1])) {
        const table = document.createElement('table');
        const parseRow = (row) => row.replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
        const thead = document.createElement('thead');
        const trHead = document.createElement('tr');
        for (const cell of parseRow(line)) {
          const th = document.createElement('th');
          appendInlineMarkdown(th, cell);
          trHead.append(th);
        }
        thead.append(trHead);
        table.append(thead);
        const tbody = document.createElement('tbody');
        i += 2;
        while (i < lines.length && lines[i].startsWith('|')) {
          const tr = document.createElement('tr');
          for (const cell of parseRow(lines[i])) {
            const td = document.createElement('td');
            appendInlineMarkdown(td, cell);
            tr.append(td);
          }
          tbody.append(tr);
          i += 1;
        }
        table.append(tbody);
        container.append(table);
        continue;
      }
      if (/^[-*]\s+/.test(line)) {
        const ul = document.createElement('ul');
        while (i < lines.length && /^[-*]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^[-*]\s+/, ''));
          ul.append(li);
          i += 1;
        }
        container.append(ul);
        continue;
      }
      if (/^\d+\.\s+/.test(line)) {
        const ol = document.createElement('ol');
        while (i < lines.length && /^\d+\.\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineMarkdown(li, lines[i].replace(/^\d+\.\s+/, ''));
          ol.append(li);
          i += 1;
        }
        container.append(ol);
        continue;
      }
      const p = document.createElement('p');
      appendInlineMarkdown(p, line);
      container.append(p);
      i += 1;
    }
  }

  async function openDocDialog(kind) {
    const dialog = $(kind === 'welcome' ? 'welcome-dialog' : 'guide-dialog');
    const body = $(kind === 'welcome' ? 'welcome-dialog-body' : 'guide-dialog-body');
    if (!dialog || !body) return;
    try {
      const res = await fetch(`/api/docs/${kind}`);
      if (!res.ok) return;
      const data = await res.json();
      if (data.version) docVersion = data.version;
      renderMarkdown(body, data.markdown || '');
      if (!dialog.open) dialog.showModal();
      const focusTarget = kind === 'welcome' ? dialog : $('guide-close');
      focusTarget?.focus();
    } catch {}
  }

  async function checkFirstRunWelcome(prefs) {
    if (welcomeChecked) return;
    welcomeChecked = true;
    try {
      const res = await fetch('/api/docs/welcome');
      if (!res.ok) return;
      const data = await res.json();
      if (data.version) docVersion = data.version;
      let storedSeen = null;
      let storedChoice = null;
      try {
        storedSeen = localStorage.getItem('jackalope-welcome-seen');
        storedChoice = localStorage.getItem('jackalope-setup-choice');
      } catch {}
      if (storedChoice === 'skipped') void offerNextStep();
      const seen = prefs?.welcomeSeenVersion || storedSeen;
      if (seen === docVersion || storedChoice === 'skipped' || storedChoice === 'completed') return;
      const show = () => firstRun.open();
      const splash = $('splash');
      if (splash && !splash.hidden) {
        const obs = new MutationObserver(() => {
          if (splash.hidden) { obs.disconnect(); show(); }
        });
        obs.observe(splash, { attributes: true, attributeFilter: ['hidden'] });
      } else {
        show();
      }
    } catch {}
  }

  return {
    copyPlainText,
    loadAboutInfo,
    getAboutInfo: () => aboutInfo,
    getDocVersion: () => docVersion,
    openDocDialog,
    checkFirstRunWelcome,
    checkJackalopeUpdate,
  };
}
