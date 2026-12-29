// @ts-check

export const ALERT_TYPES = Object.freeze({
  finished: { id: 'finished', label: 'Agent finished', colorVar: 'var(--phosphor)', tones: [523.25, 659.25] },
  attention: { id: 'attention', label: 'Needs attention', colorVar: 'var(--phosphor)', tones: [660, 880] },
  quota: { id: 'quota', label: 'Quota warning', colorVar: 'var(--problem)', tones: [440, 392] },
});

/**
 * Photosensitivity safety: pulseMs = 360ms -> 2.778 flashes/sec (strictly <= 3/sec).
 * Total duration = 360ms * 6 = 2160ms (longer than .alert-pulse 1200ms and noticeLifetime 1000ms).
 */
export const FLASH_TIMING = Object.freeze({
  pulseMs: 360,
  iterations: 6,
  maxFlashesPerSecond: 3,
  reducedMotionMs: 1500,
});

export const AGENT_SOUNDS = Object.freeze({
  claude: [{ wave: 'sine', start: 0, length: 0.23, frequency: 392, gain: 0.12 }, { wave: 'sine', start: 0.16, length: 0.3, frequency: 659.25, gain: 0.12 }],
  codex: [{ wave: 'square', start: 0, length: 0.065, frequency: 1046.5, gain: 0.065, filter: 1500 }, { wave: 'square', start: 0.09, length: 0.065, frequency: 784, gain: 0.065, filter: 1500 }],
  agy: [{ wave: 'sine', start: 0, length: 0.62, frequency: 440, glide: 1320, gain: 0.12, attack: 0.2 }],
  gemini: [{ wave: 'sine', start: 0, length: 0.4, frequency: 659.25, gain: 0.065, detune: -4 }, { wave: 'sine', start: 0, length: 0.4, frequency: 987.77, gain: 0.065, detune: 4 }],
  grok: [{ wave: 'sawtooth', start: 0, length: 0.18, frequency: 900, glide: 300, gain: 0.06, filter: 1800 }, { wave: 'sine', start: 0.2, length: 0.18, frequency: 1200, gain: 0.1 }],
  muse: [{ wave: 'sine', start: 0, length: 0.14, frequency: 440, gain: 0.1 }, { wave: 'sine', start: 0.12, length: 0.14, frequency: 554.37, gain: 0.1 }, { wave: 'sine', start: 0.24, length: 0.2, frequency: 659.25, gain: 0.1 }],
  'muse-cli': [{ wave: 'triangle', start: 0, length: 0.15, frequency: 659.25, gain: 0.09, filter: 1700 }, { wave: 'triangle', start: 0.14, length: 0.22, frequency: 987.77, gain: 0.09, filter: 1700 }],
  aider: [{ wave: 'triangle', start: 0, length: 0.09, frequency: 220, gain: 0.12 }, { wave: 'triangle', start: 0.12, length: 0.09, frequency: 220, gain: 0.12 }, { wave: 'triangle', start: 0.25, length: 0.15, frequency: 440, gain: 0.1 }],
  ollama: [{ wave: 'sine', start: 0, length: 0.21, frequency: 300, glide: 450, gain: 0.12 }, { wave: 'sine', start: 0.24, length: 0.21, frequency: 340, glide: 520, gain: 0.12 }],
  lmstudio: [{ wave: 'triangle', start: 0, length: 0.2, frequency: 587.33, gain: 0.1, filter: 1600 }, { wave: 'triangle', start: 0.12, length: 0.2, frequency: 739.99, gain: 0.1, filter: 1600 }, { wave: 'triangle', start: 0.24, length: 0.25, frequency: 880, gain: 0.1, filter: 1600 }],
});

export const AGENT_ALERT_SOUNDS = Object.freeze({
  claude: Object.freeze({
    attention: AGENT_SOUNDS.claude,
    finished: [{ wave: 'sine', start: 0, length: 0.14, frequency: 523.25, gain: 0.09 }, { wave: 'sine', start: 0.11, length: 0.2, frequency: 659.25, gain: 0.09 }],
    quota: [{ wave: 'sine', start: 0, length: 0.3, frequency: 293.66, gain: 0.09 }, { wave: 'sine', start: 0.26, length: 0.36, frequency: 246.94, gain: 0.09 }],
  }),
  codex: Object.freeze({
    attention: AGENT_SOUNDS.codex,
    finished: [{ wave: 'square', start: 0, length: 0.055, frequency: 784, gain: 0.055, filter: 1500 }, { wave: 'square', start: 0.07, length: 0.08, frequency: 1046.5, gain: 0.055, filter: 1500 }],
    quota: [{ wave: 'square', start: 0, length: 0.14, frequency: 523.25, gain: 0.05, filter: 1500 }, { wave: 'square', start: 0.2, length: 0.18, frequency: 392, gain: 0.05, filter: 1500 }],
  }),
  agy: Object.freeze({
    attention: AGENT_SOUNDS.agy,
    finished: [{ wave: 'sine', start: 0, length: 0.32, frequency: 587.33, glide: 880, gain: 0.09, attack: 0.08 }],
    quota: [{ wave: 'sine', start: 0, length: 0.68, frequency: 330, glide: 220, gain: 0.09, attack: 0.22 }],
  }),
  gemini: Object.freeze({
    attention: AGENT_SOUNDS.gemini,
    finished: [{ wave: 'sine', start: 0, length: 0.24, frequency: 587.33, gain: 0.055, detune: -4 }, { wave: 'sine', start: 0, length: 0.24, frequency: 880, gain: 0.055, detune: 4 }],
    quota: [{ wave: 'sine', start: 0, length: 0.56, frequency: 329.63, gain: 0.055, detune: -4 }, { wave: 'sine', start: 0.12, length: 0.52, frequency: 246.94, gain: 0.055, detune: 4 }],
  }),
  grok: Object.freeze({
    attention: AGENT_SOUNDS.grok,
    finished: [{ wave: 'sawtooth', start: 0, length: 0.1, frequency: 600, glide: 800, gain: 0.05, filter: 1800 }, { wave: 'sine', start: 0.11, length: 0.14, frequency: 1000, gain: 0.08 }],
    quota: [{ wave: 'sawtooth', start: 0, length: 0.28, frequency: 420, glide: 210, gain: 0.05, filter: 1800 }, { wave: 'sine', start: 0.32, length: 0.32, frequency: 260, gain: 0.08 }],
  }),
  muse: Object.freeze({
    attention: AGENT_SOUNDS.muse,
    finished: [{ wave: 'sine', start: 0, length: 0.12, frequency: 554.37, gain: 0.08 }, { wave: 'sine', start: 0.1, length: 0.18, frequency: 880, gain: 0.08 }],
    quota: [{ wave: 'sine', start: 0, length: 0.26, frequency: 329.63, gain: 0.08 }, { wave: 'sine', start: 0.22, length: 0.32, frequency: 220, gain: 0.08 }],
  }),
  'muse-cli': Object.freeze({
    attention: AGENT_SOUNDS['muse-cli'],
    finished: [{ wave: 'triangle', start: 0, length: 0.11, frequency: 783.99, gain: 0.075, filter: 1700 }, { wave: 'triangle', start: 0.09, length: 0.17, frequency: 1174.66, gain: 0.075, filter: 1700 }],
    quota: [{ wave: 'triangle', start: 0, length: 0.24, frequency: 392, gain: 0.075, filter: 1700 }, { wave: 'triangle', start: 0.2, length: 0.3, frequency: 293.66, gain: 0.075, filter: 1700 }],
  }),
  aider: Object.freeze({
    attention: AGENT_SOUNDS.aider,
    finished: [{ wave: 'triangle', start: 0, length: 0.08, frequency: 330, gain: 0.09 }, { wave: 'triangle', start: 0.1, length: 0.14, frequency: 440, gain: 0.09 }],
    quota: [{ wave: 'triangle', start: 0, length: 0.22, frequency: 196, gain: 0.09 }, { wave: 'triangle', start: 0.28, length: 0.28, frequency: 146.83, gain: 0.09 }],
  }),
  ollama: Object.freeze({
    attention: AGENT_SOUNDS.ollama,
    finished: [{ wave: 'sine', start: 0, length: 0.18, frequency: 360, glide: 480, gain: 0.09 }, { wave: 'sine', start: 0.16, length: 0.16, frequency: 480, gain: 0.08 }],
    quota: [{ wave: 'sine', start: 0, length: 0.34, frequency: 260, glide: 200, gain: 0.09 }, { wave: 'sine', start: 0.38, length: 0.36, frequency: 220, glide: 170, gain: 0.09 }],
  }),
  lmstudio: Object.freeze({
    attention: AGENT_SOUNDS.lmstudio,
    finished: [{ wave: 'triangle', start: 0, length: 0.14, frequency: 659.25, gain: 0.08, filter: 1600 }, { wave: 'triangle', start: 0.1, length: 0.2, frequency: 880, gain: 0.08, filter: 1600 }],
    quota: [{ wave: 'triangle', start: 0, length: 0.28, frequency: 392, gain: 0.08, filter: 1600 }, { wave: 'triangle', start: 0.24, length: 0.34, frequency: 329.63, gain: 0.08, filter: 1600 }],
  }),
});

export function agentSound(agentId, type = 'attention') {
  if (!Object.hasOwn(AGENT_ALERT_SOUNDS, agentId)) return null;
  const sounds = AGENT_ALERT_SOUNDS[agentId];
  return Object.hasOwn(sounds, type) ? sounds[type] : null;
}

export function alertAgentId(agentId) {
  const aliases = { 'claude-code': 'claude', 'gemini-cli': 'gemini', antigravity: 'agy', 'lm-studio': 'lmstudio' };
  const id = typeof agentId === 'string' ? agentId.toLowerCase() : '';
  const normalized = Object.hasOwn(aliases, id) ? aliases[id] : id;
  return agentSound(normalized) ? normalized : '';
}

export function providerAlertAgentId(providerId) {
  const id = typeof providerId === 'string' ? providerId.toLowerCase() : '';
  if (id === 'gemini') return 'agy';
  return alertAgentId(id);
}

const AGENT_SOUND_NAMES = { claude: 'Claude', codex: 'Codex', agy: 'Antigravity', gemini: 'Gemini', grok: 'Grok Build', muse: 'Muse Code', 'muse-cli': 'muse.ai', aider: 'Aider', ollama: 'Ollama (local)', lmstudio: 'LM Studio (local)' };

export const MAX_ALERT_SOUND_BYTES = 512 * 1024;
export const MAX_ALERT_SOUND_SECONDS = 10;

const STORAGE_KEY = 'jackalope-alert-settings';

function defaultAlertSettings() {
  /** @type {Record<string, any>} */
  const types = {};
  for (const id of Object.keys(ALERT_TYPES)) {
    types[id] = { soundEnabled: true, flashEnabled: true, volume: 0.7, custom: false, displayName: '' };
  }
  return { soundsEnabled: true, flashesEnabled: true, types };
}

export function readAlertSettings() {
  const base = defaultAlertSettings();
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || '{}');
    if (typeof raw.soundsEnabled === 'boolean') base.soundsEnabled = raw.soundsEnabled;
    if (typeof raw.flashesEnabled === 'boolean') base.flashesEnabled = raw.flashesEnabled;
    if (raw.types && typeof raw.types === 'object') {
      for (const id of Object.keys(ALERT_TYPES)) {
        const t = raw.types[id];
        if (!t || typeof t !== 'object') continue;
        if (typeof t.soundEnabled === 'boolean') base.types[id].soundEnabled = t.soundEnabled;
        if (typeof t.flashEnabled === 'boolean') base.types[id].flashEnabled = t.flashEnabled;
        if (Number.isFinite(t.volume)) base.types[id].volume = Math.max(0, Math.min(1, Number(t.volume)));
        if (typeof t.custom === 'boolean') base.types[id].custom = t.custom;
        if (typeof t.displayName === 'string') base.types[id].displayName = t.displayName.slice(0, 64);
      }
    }
  } catch {}
  return base;
}

/** @param {any} settings */
export function writeAlertSettings(settings) {
  try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch {}
}

/**
 * Shared alert controller: Web Audio playback + border flash bursts.
 * @param {{ post: (action: string, payload?: any) => Promise<any>, tell: (msg: string, err?: boolean) => void }} opts
 */
export function createAlertController({ post, tell }) {
  /** @type {AudioContext | null} */
  let audioCtx = null;
  /** @type {Map<string, AudioBuffer | null>} */
  const bufferCache = new Map();
  /** @type {Map<string, number>} */
  const lastPlayedAt = new Map();
  let activePlays = 0;
  const attentionQueue = [];
  let attentionPlaying = false;

  function ensureAudio() {
    const Ctx = window.AudioContext || /** @type {any} */ (window).webkitAudioContext;
    if (!Ctx) return null;
    if (!audioCtx) audioCtx = new Ctx();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
    return audioCtx;
  }

  const unlock = () => { ensureAudio(); };
  window.addEventListener('pointerdown', unlock, { passive: true });
  window.addEventListener('keydown', unlock, { passive: true });

  /** @param {string} type @param {number} volume */
  function playSynthesized(type, volume, agentId, complete = () => {}) {
    const ctx = ensureAudio();
    if (!ctx) { complete(); return; }
    const normalized = alertAgentId(agentId);
    const notes = normalized ? agentSound(normalized, type) : null;
    if (notes) {
      const now = ctx.currentTime;
      activePlays += 1;
      const lastEnd = Math.max(...notes.map((note) => note.start + note.length));
      const lastIndex = notes.findIndex((note) => note.start + note.length === lastEnd);
      notes.forEach((note, index) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const start = now + note.start;
        const end = start + note.length;
        osc.type = note.wave;
        osc.frequency.setValueAtTime(note.frequency, start);
        if (note.glide) osc.frequency.exponentialRampToValueAtTime(note.glide, end);
        if (note.detune) osc.detune.value = note.detune;
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(note.gain * Math.max(0, Math.min(1, volume)), start + (note.attack ?? 0.01));
        gain.gain.linearRampToValueAtTime(0, end);
        if (note.filter) {
          const filter = ctx.createBiquadFilter();
          filter.type = 'lowpass';
          filter.frequency.value = note.filter;
          osc.connect(filter).connect(gain);
        } else osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(start);
        osc.stop(end);
        if (index === lastIndex) osc.onended = () => { activePlays = Math.max(0, activePlays - 1); complete(); };
      });
      return;
    }
    const def = ALERT_TYPES[/** @type {keyof typeof ALERT_TYPES} */ (type)] ?? ALERT_TYPES.attention;
    const now = ctx.currentTime;
    activePlays += 1;
    def.tones.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = freq;
      const start = now + idx * 0.12;
      const amp = Math.max(0.01, Math.min(0.25, volume * 0.16));
      gain.gain.setValueAtTime(amp, start);
      gain.gain.exponentialRampToValueAtTime(0.001, start + 0.14);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start);
      osc.stop(start + 0.15);
      if (idx === def.tones.length - 1) {
        osc.onended = () => { activePlays = Math.max(0, activePlays - 1); complete(); };
      }
    });
  }

  /** @param {string} type @param {number} volume @param {boolean} [force] */
  async function playSound(type, volume, force = false, agentId = '', complete = () => {}) {
    if (!Object.hasOwn(ALERT_TYPES, type)) { complete(); return; }
    const now = Date.now();
    if (activePlays >= 3) { complete(); return; }
    const cooldownKey = agentId ? `${type}:${agentId}` : type;
    if (!force) {
      if (now - (lastPlayedAt.get(cooldownKey) ?? 0) < 2000) { complete(); return; }
    }
    lastPlayedAt.set(cooldownKey, now);
    const settings = readAlertSettings();
    const cfg = settings.types[type];
    if (cfg?.custom) {
      const ctx = ensureAudio();
      if (ctx) {
        try {
          let buf = bufferCache.get(type);
          if (buf === undefined) {
            const res = await post('tool.alertSoundGet', { type });
            if (res?.data) {
              const raw = Uint8Array.from(atob(res.data), (c) => c.charCodeAt(0));
              buf = await ctx.decodeAudioData(raw.buffer.slice(0));
            } else {
              buf = null;
            }
            bufferCache.set(type, buf);
          }
          if (buf) {
            const src = ctx.createBufferSource();
            const gain = ctx.createGain();
            src.buffer = buf;
            gain.gain.value = Math.max(0, Math.min(1, volume));
            src.connect(gain).connect(ctx.destination);
            activePlays += 1;
            src.onended = () => { activePlays = Math.max(0, activePlays - 1); complete(); };
            src.start();
            return;
          }
        } catch {
          bufferCache.delete(type);
        }
      }
    }
    playSynthesized(type, volume, agentId, complete);
  }

  function queueAttention(volume, agentId, force = false) {
    const key = `attention:${agentId}`;
    const now = Date.now();
    if (!force && now - (lastPlayedAt.get(key) ?? 0) < 2000) return;
    if (!force && attentionQueue.some((item) => item.agentId === agentId)) return;
    lastPlayedAt.set(key, now);
    attentionQueue.push({ volume, agentId });
    function next() {
      if (attentionPlaying || !attentionQueue.length) return;
      const item = attentionQueue.shift();
      attentionPlaying = true;
      void playSound('attention', item.volume, true, item.agentId, () => { attentionPlaying = false; next(); });
    }
    next();
  }

  /** @param {string} type @param {HTMLElement | null | undefined} element */
  function flashElement(type, element) {
    if (!element) return;
    const def = ALERT_TYPES[/** @type {keyof typeof ALERT_TYPES} */ (type)] ?? ALERT_TYPES.attention;
    element.style.setProperty('--alert-flash-color', def.colorVar);
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    if (reduced) {
      element.classList.remove('alert-flash-static');
      void element.offsetWidth;
      element.classList.add('alert-flash-static');
      setTimeout(() => element.classList.remove('alert-flash-static'), FLASH_TIMING.reducedMotionMs);
      return;
    }
    element.classList.remove('alert-flash-burst');
    void element.offsetWidth;
    element.classList.add('alert-flash-burst');
    element.addEventListener('animationend', () => element.classList.remove('alert-flash-burst'), { once: true });
  }

  /**
   * Single unified entry point for all sound + border flash alerts.
   * @param {string} type
   * @param {HTMLElement | null} [paneElement]
   */
  function fireAlert(type, paneElement = null, agentId = '') {
    if (!Object.hasOwn(ALERT_TYPES, type)) return;
    const settings = readAlertSettings();
    const cfg = settings.types[type];
    if (!cfg) return;
    const normalizedAgent = alertAgentId(agentId);
    if (settings.soundsEnabled && cfg.soundEnabled) {
      if (type === 'attention') queueAttention(cfg.volume, normalizedAgent);
      else void playSound(type, cfg.volume, false, normalizedAgent);
    }
    if (settings.flashesEnabled && cfg.flashEnabled && paneElement) {
      flashElement(type, paneElement);
    }
  }

  /**
   * Build the "Alerts & flourishes" settings section DOM.
   * @param {(settings: any) => void} [onSave]
   */
  function createSettingsSection(onSave) {
    const section = document.createElement('section');
    section.className = 'preferences-section alerts-settings';
    const heading = document.createElement('h3');
    heading.textContent = 'Alerts & flourishes';
    section.append(heading);

    const settings = readAlertSettings();
    const persist = () => {
      writeAlertSettings(settings);
      onSave?.(settings);
    };

    const masterRow = document.createElement('div');
    masterRow.className = 'row';
    const soundsCheck = document.createElement('input');
    soundsCheck.type = 'checkbox';
    soundsCheck.checked = settings.soundsEnabled;
    soundsCheck.addEventListener('change', () => {
      settings.soundsEnabled = soundsCheck.checked;
      if (settings.soundsEnabled) ensureAudio();
      persist();
    });
    const soundsLabel = document.createElement('label');
    soundsLabel.className = 'check';
    soundsLabel.append(soundsCheck, document.createTextNode(' Sounds'));

    const flashesCheck = document.createElement('input');
    flashesCheck.type = 'checkbox';
    flashesCheck.checked = settings.flashesEnabled;
    flashesCheck.addEventListener('change', () => {
      settings.flashesEnabled = flashesCheck.checked;
      persist();
    });
    const flashesLabel = document.createElement('label');
    flashesLabel.className = 'check';
    flashesLabel.append(flashesCheck, document.createTextNode(' Border flashes'));
    masterRow.append(soundsLabel, flashesLabel);
    section.append(masterRow);

    const agentSounds = document.createElement('div');
    agentSounds.className = 'alert-agent-sounds';
    const agentSoundsTitle = document.createElement('p');
    agentSoundsTitle.textContent = 'Agent attention sounds';
    agentSounds.append(agentSoundsTitle);
    for (const id of Object.keys(AGENT_SOUNDS)) {
      const row = document.createElement('div');
      row.className = 'row';
      const label = document.createElement('span');
      label.textContent = AGENT_SOUND_NAMES[id];
      const play = document.createElement('button');
      play.type = 'button';
      play.className = 'btn btn-compact';
      play.textContent = 'Play';
      play.setAttribute('aria-label', `Play ${AGENT_SOUND_NAMES[id]} attention sound`);
      play.addEventListener('click', () => {
        queueAttention(settings.types.attention.volume, id, true);
      });
      row.append(label, play);
      agentSounds.append(row);
    }
    section.append(agentSounds);

    /** @type {Map<string, { nameEl: HTMLElement, removeBtn: HTMLButtonElement }>} */
    const rowRefs = new Map();

    for (const def of Object.values(ALERT_TYPES)) {
      const cfg = settings.types[def.id];
      const row = document.createElement('div');
      row.className = 'alert-type-row';

      const title = document.createElement('span');
      title.className = 'alert-type-name';
      title.textContent = def.label;

      const sCheck = document.createElement('input');
      sCheck.type = 'checkbox';
      sCheck.checked = cfg.soundEnabled;
      sCheck.addEventListener('change', () => { cfg.soundEnabled = sCheck.checked; persist(); });
      const sLbl = document.createElement('label');
      sLbl.className = 'check';
      sLbl.append(sCheck, document.createTextNode(' Sound'));

      const fCheck = document.createElement('input');
      fCheck.type = 'checkbox';
      fCheck.checked = cfg.flashEnabled;
      fCheck.addEventListener('change', () => { cfg.flashEnabled = fCheck.checked; persist(); });
      const fLbl = document.createElement('label');
      fLbl.className = 'check';
      fLbl.append(fCheck, document.createTextNode(' Flash'));

      const vol = document.createElement('input');
      vol.type = 'range';
      vol.min = '0';
      vol.max = '1';
      vol.step = '0.05';
      vol.value = String(cfg.volume);
      vol.setAttribute('aria-label', `${def.label} volume`);
      vol.addEventListener('input', () => { cfg.volume = Number(vol.value); persist(); });

      const nameEl = document.createElement('span');
      nameEl.className = 'meta alert-sound-label';
      nameEl.textContent = cfg.custom && cfg.displayName ? cfg.displayName : 'Built-in';

      const fileInput = document.createElement('input');
      fileInput.type = 'file';
      fileInput.accept = '.wav,.mp3,audio/wav,audio/mpeg';
      fileInput.hidden = true;
      fileInput.addEventListener('change', async () => {
        const file = fileInput.files?.[0];
        fileInput.value = '';
        if (!file) return;
        const ext = file.name.toLowerCase().endsWith('.wav') ? 'wav' : file.name.toLowerCase().endsWith('.mp3') ? 'mp3' : '';
        if (!ext) { tell('Choose a .wav or .mp3 file.', true); return; }
        if (file.size > MAX_ALERT_SOUND_BYTES) { tell('Alert sound must be 512 KiB or smaller.', true); return; }
        try {
          const arrayBuf = await file.arrayBuffer();
          const ctx = ensureAudio();
          if (ctx) {
            const decoded = await ctx.decodeAudioData(arrayBuf.slice(0));
            if (decoded.duration > MAX_ALERT_SOUND_SECONDS) {
              tell(`Alert sound must be ${MAX_ALERT_SOUND_SECONDS}s or shorter.`, true);
              return;
            }
          }
          const bytes = new Uint8Array(arrayBuf);
          let binary = '';
          for (let i = 0; i < bytes.length; i += 0x8000) {
            binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
          }
          const saved = await post('tool.alertSoundSet', {
            type: def.id,
            ext,
            data: btoa(binary),
            displayName: file.name,
          });
          bufferCache.delete(def.id);
          cfg.custom = true;
          cfg.displayName = saved.displayName || file.name;
          nameEl.textContent = cfg.displayName;
          removeBtn.hidden = false;
          persist();
          tell(`Uploaded custom sound for ${def.label}.`);
        } catch (err) {
          tell(err instanceof Error ? err.message : 'Could not upload sound.', true);
        }
      });

      const uploadBtn = document.createElement('button');
      uploadBtn.type = 'button';
      uploadBtn.className = 'btn btn-compact';
      uploadBtn.textContent = 'Upload';
      uploadBtn.addEventListener('click', () => fileInput.click());

      const previewBtn = document.createElement('button');
      previewBtn.type = 'button';
      previewBtn.className = 'btn btn-compact';
      previewBtn.textContent = 'Preview';
      previewBtn.addEventListener('click', () => {
        ensureAudio();
        void playSound(def.id, cfg.volume, true);
        flashElement(def.id, row);
      });

      const removeBtn = document.createElement('button');
      removeBtn.type = 'button';
      removeBtn.className = 'btn btn-compact';
      removeBtn.textContent = 'Reset';
      removeBtn.hidden = !cfg.custom;
      removeBtn.addEventListener('click', async () => {
        try {
          await post('tool.alertSoundDelete', { type: def.id });
          bufferCache.delete(def.id);
          cfg.custom = false;
          cfg.displayName = '';
          nameEl.textContent = 'Built-in';
          removeBtn.hidden = true;
          persist();
        } catch (err) {
          tell(err instanceof Error ? err.message : 'Could not remove sound.', true);
        }
      });

      rowRefs.set(def.id, { nameEl, removeBtn });
      const actions = document.createElement('div');
      actions.className = 'alert-type-actions';
      actions.append(uploadBtn, previewBtn, removeBtn);
      row.append(title, sLbl, fLbl, vol, nameEl, actions, fileInput);
      section.append(row);
    }

    // Sync existing uploaded sounds from server metadata on mount
    post('tool.alertSoundList').then((res) => {
      const byType = new Map((res?.sounds ?? []).map((/** @type {any} */ s) => [s.type, s]));
      let changed = false;
      for (const def of Object.values(ALERT_TYPES)) {
        const entry = byType.get(def.id);
        const ref = rowRefs.get(def.id);
        const cfg = settings.types[def.id];
        if (entry && ref) {
          cfg.custom = true;
          cfg.displayName = entry.displayName;
          ref.nameEl.textContent = entry.displayName;
          ref.removeBtn.hidden = false;
          changed = true;
        } else if (!entry && cfg.custom && ref) {
          cfg.custom = false;
          cfg.displayName = '';
          ref.nameEl.textContent = 'Built-in';
          ref.removeBtn.hidden = true;
          changed = true;
        }
      }
      if (changed) writeAlertSettings(settings);
    }).catch(() => {});

    return section;
  }

  return {
    fireAlert,
    createSettingsSection,
    invalidateCache(/** @type {string} */ type) { bufferCache.delete(type); },
  };
}
