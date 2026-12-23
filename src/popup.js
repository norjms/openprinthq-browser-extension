// OpenPrintHQ browser extension -- popup.
// Copyright (c) 2026 James Norman. Elastic License 2.0 with the Commons Clause: see LICENSE.
//
// Reads everything from the background rather than from storage directly, so
// there is one owner of that state and the popup cannot show a view the
// background disagrees with.
//
// The header exists because "the popup is empty" used to be one symptom with
// three unrelated causes: no site enabled, no instance configured, or a matcher
// that never fired. Each needs a different fix and they were indistinguishable,
// which made every report of it a guessing game.

import { ext } from './lib/ext.js';

const list = document.getElementById('list');
const head = document.getElementById('head');

function renderStatus(s) {
  head.replaceChildren();
  if (!s) return;

  const line = (text, cls) => {
    const d = document.createElement('div');
    d.className = cls || 'muted';
    d.textContent = text;
    return d;
  };

  head.append(line(s.engine, 'muted'));

  if (!s.configured) {
    head.append(line('No instance configured. Open Settings and run Save and test.', 'err'));
  } else if (!s.rulesEnabled) {
    head.append(line('No sites enabled. Nothing will be captured until one is turned on.', 'err'));
  } else {
    head.append(line(s.rulesEnabled + (s.rulesEnabled === 1 ? ' site enabled' : ' sites enabled') +
      ', sending to ' + s.instanceUrl));
  }

  if (s.unpermitted?.length) {
    head.append(line(
      'No access to ' + s.unpermitted.join(', ') + '. Nothing will be captured from ' +
      (s.unpermitted.length === 1 ? 'it' : 'them') + ' until access is granted in Settings.', 'err'));
  }

  if (s.debugLog) {
    head.append(line('Diagnostic logging is on. Turn it off in Settings when done.', 'err'));
  }

  if (s.recent?.length) {
    const det = document.createElement('details');
    const sum = document.createElement('summary');
    sum.textContent = 'Recently seen and not captured (' + (s.log?.length || s.recent.length) + ')';
    det.append(sum);
    for (const r of s.recent) {
      det.append(line((r.name || '(unnamed)') + ': ' + r.reason));
    }

    // Reading lines off a screen and retyping them is where detail gets lost
    // between the browser with the problem and the place the fix is written.
    const row = document.createElement('div');
    row.className = 'actions';

    const copy = document.createElement('button');
    copy.className = 'sm';
    copy.textContent = 'Copy full log';
    copy.addEventListener('click', async () => {
      const text = (s.log || []).map((r) =>
        new Date(r.at).toISOString().slice(11, 19) + '  ' + (r.name || '(unnamed)') + ': ' + r.reason
      ).join('\n');
      try {
        await navigator.clipboard.writeText(text || '(empty)');
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Could not copy';
      }
    });

    const clear = document.createElement('button');
    clear.className = 'sm';
    clear.textContent = 'Clear log';
    clear.addEventListener('click', async () => {
      await ext.runtime.sendMessage({ type: 'clearLog' });
      load();
    });

    row.append(copy, clear);
    det.append(row);
    head.append(det);
  }
}

function render(queue) {
  list.replaceChildren();
  if (!queue.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'Nothing waiting. Captured files go straight to your Files tab.';
    list.append(p);
    return;
  }
  for (const item of queue) {
    const div = document.createElement('div');
    div.className = 'item';

    const n = document.createElement('div');
    n.className = 'n';
    n.textContent = item.name;

    const s = document.createElement('span');
    s.className = 'ah-chip ' + (item.status === 'failed' ? 'ah-chip--bad' : 'ah-chip--warn');
    s.textContent = item.status === 'failed'
      ? (item.error || 'failed')
      : 'waiting, attempt ' + ((item.attempts || 0) + 1);

    // The reason a retrying item is retrying used to be stored and never shown,
    // so a failing upload looked identical to a slow one. Retries are also
    // never sooner than a minute, since neither engine honours a shorter alarm,
    // which makes a silent "waiting" read as a hang.
    let why = null;
    if (item.status !== 'failed' && item.error) {
      why = document.createElement('div');
      why.className = 'err';
      why.textContent = item.error;
    }

    const actions = document.createElement('div');
    actions.className = 'actions';
    const retry = document.createElement('button');
    retry.className = 'sm';
    retry.textContent = 'Retry now';
    retry.addEventListener('click', async () => {
      await ext.runtime.sendMessage({ type: 'retry', id: item.id });
      load();
    });
    const forget = document.createElement('button');
    forget.className = 'sm';
    forget.textContent = 'Remove';
    forget.addEventListener('click', async () => {
      await ext.runtime.sendMessage({ type: 'forget', id: item.id });
      load();
    });
    actions.append(retry, forget);

    const st = document.createElement('div');
    st.className = 'st';
    st.append(s, actions);
    div.append(n);
    if (why) div.append(why);
    div.append(st);
    list.append(div);
  }
}

async function load() {
  const [r, st] = await Promise.all([
    ext.runtime.sendMessage({ type: 'queue' }).catch(() => null),
    ext.runtime.sendMessage({ type: 'status' }).catch(() => null)
  ]);
  renderStatus(st?.status);
  render(r?.queue || []);
}

document.getElementById('options').addEventListener('click', () => ext.runtime.openOptionsPage());
load();
