// Keep library content as text, even when it contains markup or code samples.
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (key.startsWith('on')) node.addEventListener(key.slice(2), value);
    else if (value != null && value !== false) node.setAttribute(key, value === true ? '' : value);
  }
  node.append(...children.flat(Infinity).filter((child) => child != null));
  return node;
}

const paths = {
  shelf: 'M3 4h18v4H3z M3 11h18v4H3z M3 18h12v3H3z',
  refresh: 'M20 11a8 8 0 1 0-2 7 M20 4v7h-7',
  plus: 'M5 12h14 M12 5v14',
  close: 'M5 5l14 14 M19 5L5 19',
  search: 'M17 10a7 7 0 1 1-14 0a7 7 0 1 1 14 0 M15 15l6 6',
  attach: 'M20 11 11 20a6 6 0 0 1-8-9l8-8a4 4 0 0 1 6 6l-8 8a2 2 0 0 1-3-3l8-8',
  pin: 'M8 3h8v3l2 6 2 2v1H4v-1l2-2 2-6z M12 15v6',
  edit: 'M4 16L16 4l4 4L8 20H4z M13 7l4 4',
  upload: 'M4 16v4h16v-4 M12 15V3 M6 9l6-6 6 6',
  download: 'M4 16v4h16v-4 M12 3v12 M6 9l6 6 6-6',
  folder: 'M3 5h6l2 2h10v12H3z',
  copy: 'M9 9h12v12H9z M15 6V3H3v12h3',
  sidebar: 'M3 4h18v16H3z M9 4v16',
  settings: 'M3 6h5m4 0h9M3 18h10m4 0h4 M12 6a2 2 0 1 1-4 0 2 2 0 1 1 4 0 M17 18a2 2 0 1 1-4 0 2 2 0 1 1 4 0',
  manage: 'M4 5h16v14H4z M4 10h16M10 10v9',
  back: 'M13 5l-7 7 7 7M6 12h14',
  send: 'M3 4l18 8-18 8 3-8-3-8z M6 12h15',
};

export function icon(name) {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', paths[name]);
  svg.append(path);
  return svg;
}

export const box = (className, ...children) => el('div', { class: className }, ...children);
export const note = (text) => el('p', { class: 'note' }, text);
export const badge = (mode) => el('span', { class: 'badge ' + mode }, mode === 'skill' ? 'Skill' : 'Command');
export const field = (label, input) => el('label', { class: 'field' }, label, input);
export const button = (label, onclick, className = '', symbol) =>
  el('button', { type: 'button', class: className, onclick }, symbol && icon(symbol), label);
export const iconButton = (label, symbol, onclick, active = false) =>
  el('button', { type: 'button', title: label, 'aria-label': label,
    class: active ? 'icon active' : 'icon', onclick }, icon(symbol));
export const select = (label, options, value, onchange) =>
  el('select', { 'aria-label': label, onchange },
    options.map(([key, text]) => el('option', { value: key, selected: value === key }, text)));

export function choices(label, items, selected) {
  return el('fieldset', {}, el('legend', {}, label), box('checks',
    items.map(({ id, name }) => el('label', {},
      el('input', { type: 'checkbox', value: id, checked: selected.includes(id) }), name)),
    items.length ? null : note('暂无可选分组')));
}

export function checked(container) {
  return [...container.querySelectorAll('input:checked')].map((item) => item.value);
}

// Only one request may change the UI at a time. Keep errors inside the active
// dialog so a failed save never dismisses an editor or loses its contents.
export function createControls(root) {
  let busy = false;
  let timer;
  const status = box('notice');
  const activeArea = () => [...root.querySelectorAll('dialog[open]')].at(-1) || root;
  status.setAttribute('role', 'status');
  function notify(message, error = false) {
    clearTimeout(timer);
    status.classList.toggle('error', error);
    status.textContent = message;
    activeArea().append(status);
    timer = setTimeout(() => status.remove(), error ? 8000 : 3500);
  }

  async function run(task) {
    if (busy) return;
    busy = true;
    status.remove();
    const area = activeArea();
    area.inert = true;
    root.setAttribute('aria-busy', 'true');
    try {
      await task();
    } catch (error) {
      notify(error.message || '操作失败，请重试。', true);
    } finally {
      area.inert = false;
      root.removeAttribute('aria-busy');
      busy = false;
    }
  }

  function dialog(title, children, submit, save, extra, destructive = false) {
    const close = () => modal.close();
    // Sandboxed hosts may block form submission before a submit event fires.
    const confirm = () => {
      if (modal.querySelector('form').reportValidity()) run(() => save(close));
    };
    const modal = el('dialog', { 'aria-label': title, onclose: () => modal.remove(),
      oncancel: (event) => { if (busy) event.preventDefault(); } },
      el('form', { onkeydown: (event) => {
        if (event.key !== 'Enter' || event.isComposing || event.target.tagName !== 'INPUT') return;
        event.preventDefault();
        if (!['search', 'checkbox', 'file'].includes(event.target.type)) confirm();
      } },
      box('bar', el('h2', {}, title), iconButton('关闭', 'close', close)),
      box('fields', children),
      box('footer', extra, box('grow'), button('取消', close),
        button(submit, confirm, destructive ? 'danger' : 'primary'))));
    root.append(modal);
    modal.showModal();
    return modal;
  }

  return { run, notify, dialog };
}
