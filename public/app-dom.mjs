import { noticeLifetime } from './ui-tools.mjs';

const $ = (id) => document.getElementById(id);
const list = (value) => Array.isArray(value) ? value : [];

function item(tag, value, className) {
  const result = document.createElement(tag);
  if (value !== undefined && value !== null) result.textContent = value;
  if (className) result.className = className;
  return result;
}

function button(label, handle, { variant, key, disabled = false } = {}) {
  const result = item('button', label, variant);
  result.type = 'button';
  result.disabled = disabled;
  if (key) result.dataset.focusKey = key;
  result.addEventListener('click', handle);
  return result;
}

function setContent(element, nodes, emptyMessage) {
  const focusKey = document.activeElement?.dataset.focusKey;
  const fallback = emptyMessage instanceof Node ? emptyMessage : item('p', emptyMessage, 'empty');
  element.replaceChildren(...(nodes.length ? nodes : [fallback]));
  if (focusKey) {
    element.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`)?.focus({ preventScroll: true });
  }
}

const feedbackLifetime = noticeLifetime($('feedback'));

function alertAttention(element) {
  element.classList.remove('alert-pulse');
  void element.offsetWidth;
  element.classList.add('alert-pulse');
  try {
    const audio = new AudioContext();
    const tone = audio.createOscillator(), gain = audio.createGain();
    tone.frequency.value = 660;
    gain.gain.setValueAtTime(0.06, audio.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.2);
    tone.connect(gain).connect(audio.destination);
    tone.start(); tone.stop(audio.currentTime + 0.2);
    tone.onended = () => audio.close();
  } catch {}
}

const silencedNotices = new Set((() => {
  try { return JSON.parse(localStorage.getItem('jackalope-silenced-notices') || '[]'); } catch { return []; }
})());
const dismissedUntilRestart = new Set();
let currentFeedbackMessage = '';

// Every request fails while the app closes, so one dismissal has to cover the rest of this run.
function dismissNotice(forever) {
  const message = currentFeedbackMessage;
  if (message === 'Workspace is closing.') dismissedUntilRestart.add(message);
  if (forever && message) {
    silencedNotices.add(message);
    try { localStorage.setItem('jackalope-silenced-notices', JSON.stringify([...silencedNotices].slice(-100))); } catch {}
  }
  tell('');
}

function tell(message, error = false) {
  if (message && (silencedNotices.has(message) || dismissedUntilRestart.has(message))) return;
  currentFeedbackMessage = message || '';
  $('feedback-text').textContent = message;
  $('feedback').dataset.error = error;
  const check = $('feedback-dont-show');
  if (check) check.checked = false;
  $('feedback').hidden = !message;
  if (message) feedbackLifetime.start(() => tell(''));
  else feedbackLifetime.stop();
}

function when(value) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? date.toLocaleString() : '';
}

function allowedUrl(value) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password ? parsed.href : null;
  } catch { return null; }
}

function externalLink(label, url) {
  const href = allowedUrl(url);
  if (!href) return null;
  const link = item('a', label);
  link.href = href;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  return link;
}

export {
  $,
  list,
  item,
  button,
  setContent,
  alertAttention,
  dismissNotice,
  tell,
  when,
  allowedUrl,
  externalLink,
};
