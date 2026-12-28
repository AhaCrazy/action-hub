import { box, button, el, icon } from './controls.js';

export const sortOptions = [
  ['', '默认排序'], ['recent', '最近使用'], ['name', '名称'], ['created', '最近创建'],
  ['week', '本周使用'], ['month', '本月使用'], ['total', '总使用次数'],
];

function priority(left, right) {
  return Number(!!right.pinned) - Number(!!left.pinned) || Number(!!left.builtin) - Number(!!right.builtin);
}

export function sortActions(actions, sortBy = '', usagePeriods = {}) {
  if (!sortBy) return actions;
  // Use the server's calendar keys to avoid counting last week's or last month's usage.
  function metric({ usage = {}, createdAt = 0 }) {
    if (sortBy === 'created') return createdAt;
    if (sortBy === 'total') return usage.count ?? 0;
    if (sortBy === 'week' || sortBy === 'month') {
      const period = usage[sortBy];
      return period?.key && period.key === usagePeriods[sortBy] ? period.count : 0;
    }
    return 0;
  }
  const byRecent = sortBy !== 'name' && sortBy !== 'created';
  return [...actions].sort((a, b) => priority(a, b)
    || metric(b) - metric(a)
    || (byRecent ? (b.usage?.lastAt ?? 0) - (a.usage?.lastAt ?? 0) : 0)
    || a.name.localeCompare(b.name, 'zh-CN'));
}

function patternFor(query) {
  try {
    return new RegExp(query.trim(), 'i');
  } catch {
    return null;
  }
}

// Match each field separately so anchors work on names and prompt text.
// Preserve the caller's chosen sort order among equally relevant results.
export function filterActions(actions, query = '', mode = '', groupIds = null, regex = false) {
  const needle = query.trim();
  const pattern = regex && needle ? patternFor(needle) : null;
  if (regex && needle && !pattern) return [];
  const tokens = needle ? needle.toLowerCase().split(/\s+/u) : [];
  function score({ name, description = '', prompt = '' }) {
    if (!needle) return 0;
    if (pattern) {
      if (pattern.test(name)) return 100;
      if (pattern.test(description)) return 30;
      return pattern.test(prompt) ? 12 : -1;
    }
    const id = name.toLowerCase();
    const details = description.toLowerCase();
    const body = prompt.toLowerCase();
    let total = 0;
    for (const token of tokens) {
      if (id === token) total += 120;
      else if (id.startsWith(token)) total += 100;
      else if (id.includes(token)) total += 80;
      else if (details.includes(token)) total += 30;
      else if (body.includes(token)) total += 12;
      else return -1;
    }
    return total;
  }
  const results = [];
  for (const action of actions) {
    if (mode && action.mode !== mode) continue;
    if (groupIds && !action.groups.some((id) => groupIds.has(id))) continue;
    const value = score(action);
    if (value >= 0) results.push({ action, value });
  }
  results.sort((a, b) => priority(a.action, b.action) || b.value - a.value);
  return results.map(({ action }) => action);
}

let nextErrorId = 0;

export function searchField({ query = '', regex = false, onChange, ...attrs }) {
  const input = el('input', { type: 'search', placeholder: '搜索名称、描述或正文',
    'aria-label': '搜索 Action', ...attrs, value: query, oninput: change });
  const toggle = button('.*', toggleRegex, 'regex-toggle');
  toggle.title = '正则搜索 (Alt+R)';
  toggle.setAttribute('aria-label', '正则搜索');
  toggle.setAttribute('aria-keyshortcuts', 'Alt+R');
  const error = el('span', { class: 'regex-error', id: 'search-error-' + ++nextErrorId, role: 'alert' });
  const root = box('search action-search', icon('search'), input, toggle, error);
  root.addEventListener('keydown', (event) => {
    // Searching in a group editor must not confirm the surrounding form.
    if (event.target === input && event.key === 'Enter') {
      event.stopPropagation();
      if (!event.isComposing && event.keyCode !== 229) event.preventDefault();
      return;
    }
    if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing
        || event.keyCode === 229 || (event.code !== 'KeyR' && event.key.toLowerCase() !== 'r')) return;
    event.preventDefault();
    if (!event.repeat) toggleRegex();
  });
  function validate() {
    toggle.setAttribute('aria-pressed', String(regex));
    const invalid = regex && !patternFor(input.value);
    input.setAttribute('aria-invalid', String(invalid));
    if (invalid) input.setAttribute('aria-errormessage', error.id);
    else input.removeAttribute('aria-errormessage');
    error.textContent = invalid ? '正则表达式无效，请检查语法' : '';
  }
  function change() {
    validate();
    onChange?.(input.value, regex);
  }
  function toggleRegex() {
    regex = !regex;
    change();
    input.focus();
  }
  validate();
  return { root, input, get regex() { return regex; }, get error() { return error.textContent; } };
}
