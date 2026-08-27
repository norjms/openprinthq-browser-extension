// OpenPrintHQ browser extension -- popup.
// Copyright (c) 2026 James Norman. All rights reserved.
//
// Reads the queue from the worker rather than from storage directly, so there
// is one owner of that state and the popup cannot show a view the worker
// disagrees with.

const list = document.getElementById('list');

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

    const s = document.createElement('div');
    s.className = item.status === 'failed' ? 'err' : 'muted';
    s.textContent = item.status === 'failed'
      ? (item.error || 'failed')
      : 'waiting, attempt ' + ((item.attempts || 0) + 1);

    const actions = document.createElement('div');
    actions.className = 'actions';
    const retry = document.createElement('button');
    retry.textContent = 'Retry now';
    retry.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'retry', downloadId: item.downloadId });
      load();
    });
    const forget = document.createElement('button');
    forget.textContent = 'Remove';
    forget.addEventListener('click', async () => {
      await chrome.runtime.sendMessage({ type: 'forget', downloadId: item.downloadId });
      load();
    });
    actions.append(retry, forget);

    div.append(n, s, actions);
    list.append(div);
  }
}

async function load() {
  const r = await chrome.runtime.sendMessage({ type: 'queue' }).catch(() => null);
  render(r?.queue || []);
}

document.getElementById('options').addEventListener('click', () => chrome.runtime.openOptionsPage());
load();
