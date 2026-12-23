import { ActionStatus, LoadStatus, actionTransition, loadTransition } from './machines.js';
import { dayLabel, formatNumber, percent } from './schedule.js';
import { wireThemePicker } from './theme.js';

const MAX_ATTEMPTS = 3;
const $ = (id) => document.getElementById(id);

function h(tag, props = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props)) {
    if (key === 'class') el.className = value;
    // Set through the CSSOM: the CSP blocks inline style attributes.
    else if (key === 'style')
      for (const [k, v] of Object.entries(value)) el.style.setProperty(k, v);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value);
  }
  el.append(...children.filter((c) => c !== null && c !== undefined));
  return el;
}

const state = {
  queue: { status: LoadStatus.LOADING },
  progress: { status: LoadStatus.LOADING },
  action: { status: ActionStatus.IDLE },
};

function send(key, event) {
  state[key] =
    key === 'action' ? actionTransition(state[key], event) : loadTransition(state[key], event);
  render();
}

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'content-type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({ error: `Request failed (${res.status}).` }));
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status}).`);
  return data;
}

async function load(key, path, isEmpty) {
  if (state[key].status !== LoadStatus.LOADING) send(key, { type: 'RELOAD' });
  try {
    const data = await api(path);
    send(key, { type: 'LOADED', data, empty: isEmpty(data) });
  } catch (error) {
    send(key, { type: 'FAILED', error: error.message });
  }
}

const loadQueue = () => load('queue', '/api/queue', (d) => d.entries.length === 0);
const loadProgress = () => load('progress', '/api/progress', () => false);

async function runAction(label, path, body) {
  send('action', { type: 'SEND', label });
  try {
    const { lines } = await api(path, body);
    send('action', { type: 'DONE', lines });
  } catch (error) {
    send('action', { type: 'FAILED', error: error.message });
  }
  loadQueue();
}

// Schedule

function whenLabel(entry) {
  if (entry.problem) return 'Skipped';
  if (entry.slot !== null) return dayLabel(entry.slot);
  const s = entry.state;
  switch (s.status) {
    case 'queued':
    case 'uploading':
      return 'Not scheduled';
    case 'uploaded':
    case 'cleaned':
      return 'Uploaded';
    case 'failed':
      return 'Skipped';
  }
}

function noteFor(entry) {
  if (entry.problem) return entry.problem;
  const s = entry.state;
  switch (s.status) {
    case 'queued':
      return entry.hasMetadata
        ? null
        : `Needs ${entry.name.replace(/\.[^.]+$/, '')}.json next to it.`;
    case 'uploading':
      return s.attempts < MAX_ATTEMPTS
        ? 'Uploading now, or interrupted and retried on the next run.'
        : 'Uploading now, or interrupted on its last try. If nothing is running, retry it.';
    case 'uploaded':
    case 'cleaned':
      return h('a', { href: `https://youtu.be/${s.videoId}` }, `youtu.be/${s.videoId}`);
    case 'failed':
      if (s.attempts === 0) return `Will try again: ${s.error}`;
      return s.attempts < MAX_ATTEMPTS
        ? `Failed ${s.attempts} of ${MAX_ATTEMPTS} tries: ${s.error}`
        : `Failed ${MAX_ATTEMPTS} times: ${s.error} Fix it, then retry.`;
  }
}

function scheduleRow(entry, busy) {
  const s = entry.state;
  const stuck = ['failed', 'uploading'].includes(s.status) && s.attempts >= MAX_ATTEMPTS;
  const note = noteFor(entry);
  return h(
    'li',
    { class: `row${entry.slot === 0 ? ' is-next' : ''}${entry.slot === null ? ' is-off' : ''}` },
    h('span', { class: 'when' }, whenLabel(entry)),
    h(
      'div',
      { class: 'what' },
      h('span', { class: 'file' }, entry.name),
      note &&
        h(
          'span',
          { class: `note${s.status === 'failed' || entry.problem ? ' is-error' : ''}` },
          note,
        ),
    ),
    stuck
      ? h(
          'button',
          {
            type: 'button',
            class: 'button',
            'aria-label': `Retry ${entry.name}`,
            ...(busy ? { disabled: '' } : {}),
            onclick: () =>
              runAction(`Putting ${entry.name} back…`, '/api/retry', { name: entry.name }),
          },
          'Retry',
        )
      : null,
  );
}

function skeleton(rows) {
  return h(
    'ul',
    { class: 'skeleton', 'aria-hidden': 'true' },
    ...Array.from({ length: rows }, () => h('li', {}, h('span'), h('span'))),
  );
}

function errorBox(message, retry) {
  return h(
    'div',
    { class: 'error-box' },
    h('p', {}, message),
    h('button', { type: 'button', class: 'button', onclick: retry }, 'Try again'),
  );
}

function renderSchedule() {
  const box = $('schedule');
  const q = state.queue;
  const busy = state.action.status === ActionStatus.SENDING;
  box.setAttribute('aria-busy', String(q.status === LoadStatus.LOADING));
  let summary = '';
  switch (q.status) {
    case LoadStatus.LOADING:
      box.replaceChildren(skeleton(2));
      break;
    case LoadStatus.EMPTY:
      box.replaceChildren(
        h(
          'div',
          { class: 'empty' },
          h('p', { class: 'empty-title' }, 'Nothing lined up.'),
          h(
            'p',
            {},
            'Drop a video and its .json file into the queue folder. The next run sends it out.',
          ),
        ),
      );
      summary = '0 videos queued';
      break;
    case LoadStatus.FAILED:
      box.replaceChildren(errorBox(`Couldn't read the queue. ${q.error}`, loadQueue));
      break;
    case LoadStatus.READY: {
      const { entries } = q.data;
      const scheduled = entries.filter((e) => e.slot !== null).length;
      summary = `${scheduled} scheduled, one a day`;
      box.replaceChildren(
        h('ol', { class: 'schedule' }, ...entries.map((e) => scheduleRow(e, busy))),
      );
      break;
    }
  }
  $('schedule-summary').textContent = summary;
  const hasNext = q.status === LoadStatus.READY && q.data.entries.some((e) => e.slot === 0);
  $('upload-button').disabled = busy || !hasNext;
}

// Action feedback

function renderAction() {
  const box = $('action-result');
  const a = state.action;
  switch (a.status) {
    case ActionStatus.IDLE:
      box.replaceChildren();
      break;
    case ActionStatus.SENDING:
      box.replaceChildren(h('p', { class: 'sending' }, a.label));
      break;
    case ActionStatus.DONE:
      box.replaceChildren(h('ul', { class: 'lines' }, ...a.lines.map((l) => h('li', {}, l))));
      break;
    case ActionStatus.FAILED:
      box.replaceChildren(h('p', { class: 'is-error' }, a.error));
      break;
  }
  $('upload-button').textContent =
    a.status === ActionStatus.SENDING && a.label.startsWith('Uploading')
      ? 'Uploading…'
      : 'Upload next now';
}

// Partner Program progress

function scrubber(r) {
  const p = percent(r.current, r.target);
  return h(
    'div',
    { class: `req${r.met ? ' is-met' : ''}` },
    h(
      'span',
      { class: 'req-name' },
      r.name,
      h(
        'span',
        { class: 'req-left' },
        r.met ? 'Done' : `${formatNumber(r.target - r.current)} to go`,
      ),
    ),
    h('span', { class: 'req-figures' }, `${formatNumber(r.current)} / ${formatNumber(r.target)}`),
    h(
      'div',
      { class: 'scrubber', 'aria-hidden': 'true', style: { '--played': `${p}%` } },
      h('span', { class: 'played' }),
      h('span', { class: 'playhead' }),
    ),
  );
}

function tierBlock(tier) {
  return h(
    'article',
    { class: 'tier' },
    h(
      'div',
      { class: 'tier-head' },
      h('h3', {}, tier.label),
      h(
        'span',
        { class: `tier-state${tier.met ? ' is-met' : ''}` },
        tier.met ? 'Eligible to apply' : 'Not yet',
      ),
    ),
    ...tier.required.map(scrubber),
    h('p', { class: 'either' }, 'Plus one of these'),
    ...tier.eitherOf.map(scrubber),
  );
}

function renderProgress() {
  const box = $('progress');
  const p = state.progress;
  box.setAttribute('aria-busy', String(p.status === LoadStatus.LOADING));
  switch (p.status) {
    case LoadStatus.LOADING:
      // Two empty cards the size of the real ones, so nothing below jumps when the numbers arrive.
      box.replaceChildren(
        h(
          'div',
          { class: 'tiers', 'aria-hidden': 'true' },
          h('div', { class: 'tier tier-placeholder' }),
          h('div', { class: 'tier tier-placeholder' }),
        ),
      );
      break;
    case LoadStatus.EMPTY:
    case LoadStatus.READY:
      box.replaceChildren(h('div', { class: 'tiers' }, ...(p.data?.tiers ?? []).map(tierBlock)));
      break;
    case LoadStatus.FAILED:
      box.replaceChildren(errorBox(`Couldn't load channel numbers. ${p.error}`, loadProgress));
      break;
  }
}

function render() {
  renderAction();
  renderSchedule();
  renderProgress();
}

function confirmUpload() {
  const next = state.queue.data?.entries.find((e) => e.slot === 0);
  if (!next) return;
  const dialog = $('confirm-upload');
  $('confirm-text').textContent =
    `${next.name} goes up on YouTube now, and its local files are deleted by a later run, once YouTube has processed it.`;
  dialog.returnValue = '';
  dialog.showModal();
  dialog.addEventListener(
    'close',
    () => {
      if (dialog.returnValue === 'upload')
        runAction(`Uploading ${next.name}…`, '/api/upload', { name: next.name });
    },
    { once: true },
  );
}

wireThemePicker(document.querySelector('.theme-picker'));
$('upload-button').addEventListener('click', confirmUpload);
render();
loadQueue();
loadProgress();
