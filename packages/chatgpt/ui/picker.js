import { badge, box, button, createControls, el, field, icon, iconButton, note, select } from './controls.js';
import { filterActions, searchField, sortActions, sortOptions } from './search.js';

export { filterActions };

// A native modal can hide the desktop composer's project label.
export function draftScope({ source, id }) {
  // A modal may cover the composer. Keep a global-only draft global, too.
  return !id || source === 'composer' || source === 'manual' ? { projectId: id } : {};
}

export function actionBadge(action) {
  const tag = badge(action.mode);
  if (action.builtin) tag.prepend('内置 ');
  return tag;
}

// Both the original single-action dialog and the picker must validate scope
// again before appending. A failed usage write must never retry the insert.
export async function insertDraft({ call, appendDraft, dialog }, context, args, finish, closePreview, send = false) {
  const { text } = await call('expand', { ...context, args });
  async function used(message) {
    try {
      await call('touch', context);
    } catch {
      return finish(message + '。使用记录更新失败。', false);
    }
    return finish(message, true);
  }
  try {
    await appendDraft(text, context.name, send === true);
  } catch (error) {
    // The host may already have sent the message before a timeout. Never retry.
    if (send === true) throw new Error(error.message + ' 请先检查会话，避免重复发送。');
    closePreview?.();
    const output = el('textarea', { rows: 9, readonly: true }, text);
    dialog('手动复制', [note(error.message), note('请先检查草稿，避免重复插入。'), output],
      '复制内容', async (done) => {
        try {
          await navigator.clipboard.writeText(text);
        } catch {
          output.select();
          throw new Error('无法访问剪贴板，请选中正文后手动复制。');
        }
        done();
        await used('已复制');
      });
    return;
  }
  await used(send === true ? '已发送' : '已加入草稿，尚未发送');
}

export function openLocalPicker(parent, api, params, done) {
  const root = box('picker');
  let changed = false;
  const close = (message) => {
    modal.close();
    return done(message || (changed ? '已更新 Action 库' : undefined));
  };
  const modal = el('dialog', { class: 'picker-shell', 'aria-label': '快速选择 Action',
    oncancel: (event) => { event.preventDefault(); if (!root.inert) close(); },
    onclose: () => modal.remove(),
    onclick: (event) => { if (event.target === modal && !root.inert) close(); },
  }, root);
  parent.append(modal);
  modal.showModal();
  mountPicker(root, { ...api, markChanged: () => { changed = true; },
    openManagement: async (tab) => { await close(); api.openManagement(tab); },
  }, params, close);
}

export function isSendShortcut(event) {
  return event.key === 'Enter' && !event.isComposing && event.keyCode !== 229 && !event.repeat
    && !event.altKey && !event.shiftKey && Boolean(event.ctrlKey) !== Boolean(event.metaKey);
}

export function matchingGroups(groups, id) {
  const byId = new Map(groups.map((group) => [group.id, group]));
  const ids = new Set([id]);
  for (const key of ids) for (const child of byId.get(key)?.includes ?? []) ids.add(child);
  return ids;
}

export async function mountPicker(root, api, params, close) {
  root.className = 'picker';
  const { call } = api;
  const { run, dialog, notify } = createControls(root);
  const cancel = () => { if (!root.inert) close(); };
  const dismiss = iconButton('关闭选择器', 'close', cancel);
  const manage = api.openManagement && button('管理', () => api.openManagement(), 'manage-picker');
  if (manage) manage.title = '打开管理页 (Ctrl+Alt+A)';
  root.replaceChildren(box('picker-head', box('grow', '正在读取当前项目的 Action…'), dismiss));
  root.onkeydown = (event) => {
    if (event.isComposing || event.keyCode === 229 || root.querySelector('dialog[open]')) return;
    if (manage && event.code === 'KeyA' && (event.ctrlKey || event.metaKey) && event.altKey && !event.shiftKey) {
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) manage.click();
      return;
    }
    if (event.key !== 'Escape') return;
    event.preventDefault();
    cancel();
  };

  let snapshot;
  try {
    snapshot = await call('snapshot', { surface: 'palette',
      projectId: typeof params.projectId === 'string' ? params.projectId : undefined });
  } catch (error) {
    if (!dismiss.isConnected) return;
    root.replaceChildren(box('picker-head', box('grow', note(error.message)),
      button('重试', () => mountPicker(root, api, params, close)), dismiss));
    return;
  }
  if (!dismiss.isConnected) return;

  const { actions, groups, project } = snapshot;
  const scope = draftScope(project);
  let visible;
  let selected;
  let previewId = 0;
  const inputs = new Map();
  const list = el('div', { class: 'picker-list', role: 'listbox', id: 'picker-list', 'aria-label': '可选 Action' });
  const preview = box('picker-preview');
  const searchBox = searchField({
    role: 'combobox',
    'aria-expanded': 'true', 'aria-controls': list.id, 'aria-autocomplete': 'list',
    query: typeof params.query === 'string' ? params.query : '', regex: params.regex === true,
    onChange: filter, onkeydown: navigate,
  });
  const search = searchBox.input;
  const mode = select('模式', [['', '全部模式'], ['command', 'Command'], ['skill', 'Skill']], params.mode, filter);
  const group = select('分组', [['', '全部分组'], ...groups.map((g) => [g.id, g.name])], params.group, filter);
  const sort = select('排序', sortOptions, params.sortBy, filter);
  const args = el('textarea', { rows: 2, 'aria-label': '参数', onkeydown: navigate });
  const insert = button('插入附件', () => submit(), 'primary', 'attach');
  insert.title = '将展开后的正文作为带名称的附件加入草稿';
  const send = button('直接发送', () => submit(true));
  send.title = '立即发送选中的 Action 和参数 (Ctrl/⌘+Enter)';
  send.setAttribute('aria-keyshortcuts', 'Control+Enter Meta+Enter');
  search.title = '↑ ↓ 选择，Enter 或 Tab 插入附件，Shift+Tab 填写参数，Ctrl/⌘+Enter 直接发送';
  const count = el('span', { class: 'note', 'aria-live': 'polite' });
  const label = project.source === 'unresolved' ? '未识别项目' : project.label || '全局';
  const projectButton = button(label, () => api.openManagement('项目范围'), 'picker-project', 'folder');
  projectButton.title = '设置项目范围 · ' + label;
  projectButton.setAttribute('aria-label', '项目范围');
  root.replaceChildren(
    box('picker-head', icon('shelf'), el('h1', {}, '快速选择'), box('grow', projectButton), manage, dismiss),
    box('picker-tools', searchBox.root, mode, group, sort),
    box('picker-body', list, box('picker-detail', preview, field('参数', args))),
    box('picker-foot', count, box('grow'), note('↑ ↓ 选择　Enter / Tab 插入　Ctrl/⌘+Enter 发送　Esc 关闭'), insert, send),
  );

  async function submit(sendNow = false) {
    if (!selected || root.inert || root.querySelector('dialog[open]')) return;
    const context = { ...scope, name: selected.name };
    const keepOpen = !sendNow && snapshot.preferences.closeAfterInsert === false;
    const finish = (message, recorded) => {
      if (!keepOpen) return close(message);
      if (recorded) api.markChanged?.();
      notify(message, !recorded);
    };
    await run(() => insertDraft({ ...api, dialog }, context, args.value, finish, undefined, sendNow));
    if (search.isConnected && !root.querySelector('dialog[open]')) search.focus();
  }

  function navigate(event) {
    if (event.isComposing || event.keyCode === 229 || event.altKey) return;
    if (isSendShortcut(event)) {
      event.preventDefault();
      event.stopPropagation();
      submit(true);
      return;
    }
    if (event.ctrlKey || event.metaKey) return;
    if (event.key === 'Tab' && event.currentTarget === search && selected) {
      event.preventDefault();
      if (event.repeat) return;
      if (event.shiftKey) args.focus();
      else submit();
      return;
    }
    if (event.shiftKey) return;
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!event.repeat) submit();
      return;
    }
    if (event.currentTarget !== search) return;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const next = visible.indexOf(selected) + (event.key === 'ArrowDown' ? 1 : -1);
      if (visible[next]) choose(visible[next]);
    }
  }

  function choose(action) {
    if (selected) inputs.set(selected.name, args.value);
    selected = action;
    const id = ++previewId;
    const option = list.children[visible.indexOf(action)];
    list.querySelector('[aria-selected=true]')?.setAttribute('aria-selected', 'false');
    send.disabled = insert.disabled = args.disabled = !action;
    args.value = inputs.get(action?.name) ?? '';
    args.placeholder = action?.argsHint || '可选，Shift + Enter 换行';
    if (!action) {
      search.removeAttribute('aria-activedescendant');
      preview.replaceChildren(note('选择一条 Action 查看模板'));
      return;
    }
    option.setAttribute('aria-selected', 'true');
    option.scrollIntoView({ block: 'nearest' });
    search.setAttribute('aria-activedescendant', option.id);
    const body = el('pre', {}, '正在读取模板…');
    const labels = groups.filter((item) => action.groups.includes(item.id)).map((item) => item.name);
    const pin = iconButton((action.pinned ? '取消置顶 ' : '置顶 ') + action.name, 'pin', async () => {
      await run(async () => {
        const pinned = !action.pinned;
        await call('pin', { name: action.name, pinned });
        action.pinned = pinned;
        api.markChanged?.();
        filter();
        notify(pinned ? '已置顶' : '已取消置顶');
      });
      search.focus();
    }, action.pinned);
    pin.setAttribute('aria-pressed', String(!!action.pinned));
    const meta = [labels.join('、') || (action.groups.length ? '单独启用' : '未分组'),
      action.resources?.length && action.resources.length + ' 个资源',
      action.usage?.count && '使用 ' + action.usage.count + ' 次'].filter(Boolean);
    preview.replaceChildren(box('title', action.name, actionBadge(action), pin), note(meta.join(' · ')),
      el('p', {}, action.description), body);
    preview.scrollTop = 0;
    // Coalesce arrow-key repeats. A slow read for a previous item must never
    // replace the current preview, including after filtering and reselecting it.
    setTimeout(async () => {
      if (id !== previewId || !body.isConnected) return;
      try {
        const data = await call('template', { ...scope, name: action.name });
        if (id === previewId) body.textContent = data.text;
      } catch (error) {
        if (id === previewId) body.textContent = error.message;
      }
    }, 75);
  }

  function filter() {
    const ids = group.value && matchingGroups(groups, group.value);
    const ordered = sortActions(actions, sort.value, snapshot.usagePeriods);
    visible = filterActions(ordered, search.value, mode.value, ids, searchBox.regex);
    list.replaceChildren(...visible.map((item, index) => el('button', {
      type: 'button', role: 'option', id: 'picker-option-' + index, 'aria-selected': 'false',
      tabindex: -1, title: '单击插入附件',
      onpointermove: (event) => {
        if (event.pointerType === 'mouse' && item !== selected && !event.buttons) choose(item);
      },
      onclick: (event) => {
        if (item !== selected) choose(item);
        if (event.pointerType === 'touch') search.focus();
        else submit();
      },
    }, box('title', item.pinned ? icon('pin') : null, box('grow', item.name), actionBadge(item)), note(item.description))));
    if (!visible.length) list.append(box('empty', note(actions.length ? '没有匹配的 Action' : '当前项目没有可用的 Action')));
    count.textContent = visible.length + ' 项';
    choose(visible.includes(selected) ? selected : visible[0]);
  }
  filter();
  search.focus();
  search.select();
}
