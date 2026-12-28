import { box, button, createControls, el, field, icon, iconButton, note, select } from './controls.js';
import { library } from './library.js';
import { scopePage } from './scopes.js';
import { actionBadge, draftScope, insertDraft, isSendShortcut, openLocalPicker } from './picker.js';

export async function mount({ surface, version, call, appendDraft, downloadZip, openPicker,
  returnToPicker, initialProject, initialTab = 'Action 库' }) {
  const root = document.getElementById('app');
  const thread = surface === 'palette';
  let palette = thread;
  const { run, notify, dialog } = createControls(root);
  const scopeState = {};
  const filters = { palette: {}, management: {} };
  let snapshot;
  let projectId = initialProject;
  let tab = initialTab;
  let opening = false;
  const view = () => palette ? 'palette' : 'management';

  function navigate(next) {
    if (!scopeState.dirty?.()) return run(next);
    dialog('放弃未保存的修改？', [note('当前页面还有未保存的修改。取消后可继续编辑。')],
      '放弃修改', (close) => {
        close();
        delete scopeState.resume;
        delete scopeState.dirty;
        return next();
      }, null, true);
  }

  const refresh = () => navigate(() => {
    if (palette) projectId = undefined;
    return load();
  });
  const openManagement = (target = 'Action 库') => navigate(() => {
    scopeState.projectId = snapshot.project.id;
    palette = false;
    tab = target;
    return load();
  });
  const back = () => navigate(() => { palette = true; return load(); });

  async function quickPick() {
    if (opening || root.inert || root.querySelector('dialog[open]')) return;
    const { query = '', mode = '', group = '', regex } = filters.palette;
    const params = { ...draftScope(snapshot.project), query, mode, group };
    if (regex) params.regex = true;
    if (filters.palette.sortBy) params.sortBy = filters.palette.sortBy;
    opening = true;
    try {
      if (await openPicker(params)) return;
      openLocalPicker(root, { call, appendDraft, openManagement }, params, async (message) => {
        if (!message) return;
        await navigate(load);
        notify(message);
      });
    } finally {
      opening = false;
    }
  }

  // Keyboard shortcuts are local to the thread extension frame.
  if (thread) document.addEventListener('keydown', (event) => {
    if (event.code !== 'KeyA' || !event.altKey || event.shiftKey || event.isComposing || event.keyCode === 229
        || event.repeat || root.inert || root.querySelector('dialog[open]') || !snapshot) return;
    event.preventDefault();
    if (event.ctrlKey || event.metaKey) return palette ? openManagement() : back();
    if (palette) quickPick();
  });

  async function load() {
    root.className = view();
    root.replaceChildren(note('正在读取本地 Action 库…'));
    try {
      const scope = thread && !palette ? draftScope(snapshot.project) : { projectId };
      snapshot = await call('snapshot', { surface: view(), ...scope });
      if (thread && snapshot.project.source !== 'manual') projectId = undefined;
      render();
    } catch (error) {
      root.replaceChildren(box('empty', el('h2', {}, '暂时无法读取 Action 库'),
        note(error.message), button('重试', refresh, 'primary', 'refresh')));
    }
  }

  async function mutate(op, args, message, close) {
    const result = await call(op, args);
    close?.();
    await load();
    notify(typeof message === 'function' ? message(result) : message);
  }

  function chooseProject() {
    const { projects } = snapshot;
    if (!projects.length) return notify('没有可选项目，请刷新后重试。', true);
    const options = projects.map(({ id, label }) => [id,
      projects.some((item) => item.id !== id && item.label === label) ? label + ' · ' + id : label || id]);
    const menu = select('项目', [['', projectId ? '自动识别' : '请选择项目'], ...options], projectId);
    menu.required = !projectId;
    dialog('选择项目', [field('项目', menu), note('只影响本面板的可用 Action，刷新后重新自动识别。')],
      '确定', (close) => {
        projectId = menu.value || undefined;
        close();
        return load();
      });
  }

  function settings() {
    const choices = [
      ['closeAfterInsert', '插入附件后关闭快速选择'],
      ['showQuickLaunch', '在会话面板显示快速选择按钮'],
      ['showGroupBar', '在宽屏 Action 库显示分组侧栏'],
    ].map(([key, label]) => {
      const input = el('input', { type: 'checkbox', checked: snapshot.preferences[key] });
      return { key, input, row: el('label', {}, input, label) };
    });
    dialog('Action Hub 设置', [
      choices.map(({ row }) => row),
      el('fieldset', { class: 'shortcuts' }, el('legend', {}, '插件内快捷键'),
        [['Alt+A', '会话面板打开快速选择'], ['Ctrl+Alt+A', '会话面板切换管理页'],
          ['Alt+R', '搜索框切换正则'], ['↑ ↓', '快速选择中切换 Action'], ['Shift+Tab', '从搜索框切换到参数'],
          ['Enter / Tab', '快速选择中插入附件'], ['Ctrl / ⌘ + Enter', '直接发送到当前会话']].map(([key, desc]) =>
          box('rule', box('grow', desc), el('kbd', {}, key)))),
      note('快捷键在插件获得焦点时生效。普通插入仅添加附件，发送前仍可补充说明。'),
      note('Action Hub ' + version + ' · 共享库 ' + snapshot.dataDir),
    ], '保存设置', async (close) => {
      snapshot.preferences = await call('savePreferences',
        Object.fromEntries(choices.map(({ key, input }) => [key, input.checked])));
      delete filters.management.showRail;
      close();
      if (tab === 'Action 库') render();
      notify('已保存设置');
    });
  }

  function render() {
    delete scopeState.dirty;
    const editor = { snapshot, call, mutate, run, dialog, downloadZip, notify, scopeState, reload: load };
    const header = el('header', { class: 'bar' },
      returnToPicker ? iconButton('返回快速选择', 'back', () => navigate(returnToPicker))
        : !palette && thread ? iconButton('返回会话面板', 'back', back) : box('logo', icon('shelf')),
      el('h1', {}, 'Action Hub'), box('grow'));
    root.replaceChildren(header);
    if (palette) {
      if (snapshot.preferences.showQuickLaunch) {
        const quick = button('快速选择', quickPick, 'quick-launch', 'search');
        quick.title = '快速选择 (Alt+A)';
        quick.setAttribute('aria-keyshortcuts', 'Alt+A');
        quick.setAttribute('aria-haspopup', 'dialog');
        quick.append(el('kbd', {}, 'Alt+A'));
        header.append(quick);
      }
      header.append(iconButton('管理 Action', 'manage', () => openManagement()));
      const { source } = snapshot.project;
      const label = source === 'unresolved' ? '未识别项目'
        : source === 'manual' ? '手动 · ' + snapshot.project.label : snapshot.project.label || '全局';
      root.append(box('project', icon('folder'), el('span', { class: 'grow', title: label }, label),
        source === 'unresolved' ? button('选择项目', chooseProject)
          : source === 'manual' ? button('重新选择', chooseProject) : null,
        button('项目范围', () => openManagement('项目范围'), 'project-link')));
    } else {
      header.append(iconButton('设置', 'settings', settings));
      root.append(el('nav', {}, ['Action 库', '分组', '项目范围'].map((key) =>
        button(key, () => {
          if (tab !== key) navigate(() => { tab = key; render(); });
        }, key === tab ? 'selected' : ''))));
    }
    header.append(iconButton('刷新', 'refresh', refresh));
    root.append(palette || tab === 'Action 库'
      ? library(editor, filters[view()], palette ? insert : null)
      : scopePage(editor, tab));
  }

  async function insert(action) {
    const { name, argsHint, description } = action;
    const context = { name, ...draftScope(snapshot.project) };
    const args = el('textarea', { rows: 2, placeholder: argsHint || '可选，填写本次任务的补充信息' });
    const preview = await call('template', context);
    const summary = note(description);
    if (action.builtin) summary.prepend(actionBadge(action), ' ');
    const save = (close, send = false) => insertDraft({ call, appendDraft, dialog }, context, args.value,
      async (message, recorded) => {
        close();
        if (recorded) await load();
        notify(message, !recorded);
      }, close, send);
    const direct = button('直接发送', () => run(() => save(() => modal.close(), true)), '', 'send');
    direct.title = '直接发送到当前会话 (Ctrl / ⌘ + Enter)';
    args.addEventListener('keydown', (event) => {
      if (isSendShortcut(event)) {
        event.preventDefault();
        direct.click();
      }
    });
    const modal = dialog(name, [summary, field('提示词模板', el('pre', {}, preview.text)), field('参数', args)],
      '插入附件', save, direct);
  }

  await run(load);
}
