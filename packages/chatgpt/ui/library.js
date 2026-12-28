import { box, button, el, icon, iconButton, note, select } from './controls.js';
import { actionEditor, importControl, selectExport } from './management.js';
import { actionBadge, matchingGroups } from './picker.js';
import { filterActions, searchField, sortActions, sortOptions } from './search.js';

function copyPrompt({ run, dialog, notify }, action) {
  return run(async () => {
    try {
      await navigator.clipboard.writeText(action.prompt);
      notify('已复制正文');
    } catch {
      const text = el('textarea', { readonly: true, rows: 10 }, action.prompt);
      dialog('复制正文', [note('当前宿主无法访问剪贴板，请选中后手动复制。'), text], '完成', (done) => done());
      text.select();
    }
  });
}

function switchMode({ dialog, mutate }, { name, mode }) {
  const promote = mode === 'command';
  const title = promote ? '切换为 Skill' : '切换为 Command';
  dialog(title, [note(name + (promote
    ? ' 将允许模型在可用项目中发现和读取正文及文本资源。'
    : ' 将仅供手动调用，模型将不能再主动发现它。')), note('模式更改对共享库的所有平台生效。')],
  title, (close) => mutate('setMode', { name, mode: promote ? 'skill' : 'command' }, '已' + title, close));
}

function actionRow(editor, action, labels, insert) {
  const { call, run, mutate } = editor;
  const { name, pinned, usage, builtin } = action;
  const meta = [labels.join('、') || (action.groups.length ? '单独启用' : '未分组'),
    usage?.count && '使用 ' + usage.count + ' 次', !insert && !action.available && '当前范围外'].filter(Boolean);
  const open = () => run(async () => {
    if (insert) await insert(action);
    else actionEditor(editor, await call('detail', { name }));
  });
  const badge = actionBadge(action);
  const change = !insert && !builtin && el('button', {
    type: 'button', class: 'mode-switch', onclick: () => switchMode(editor, action),
    title: '切换模式', 'aria-label': '切换模式 ' + name,
  }, badge);
  return box('row',
    el('button', { class: 'action grow', onclick: open },
      box('title', name, change ? null : badge),
      el('p', { class: 'description' }, action.description), note(meta.join(' · '))),
    change || null,
    insert ? null : iconButton('复制正文 ' + name, 'copy', () => copyPrompt(editor, action)),
    iconButton((pinned ? '取消置顶 ' : '置顶 ') + name, 'pin',
      () => run(() => mutate('pin', { name, pinned: !pinned }, pinned ? '已取消置顶' : '已置顶')), pinned));
}

export function library(editor, state, insert) {
  const { snapshot } = editor;
  const { actions, groups, project, invalid, preferences, usagePeriods } = snapshot;
  const palette = !!insert;
  const choices = [['', '全部分组'], ...groups.map(({ id, name }) => [id, name])];
  if (!palette) choices.push(['@none', '未分组']);
  if (!choices.some(([id]) => id === state.group)) state.group = '';
  state.mode ??= '';
  const match = (id) => {
    if (!id) return actions;
    if (id === '@none') return actions.filter((a) => !a.groups.length);
    const ids = matchingGroups(groups, id);
    return actions.filter((a) => a.groups.some((key) => ids.has(key)));
  };
  const results = box('list');
  const search = searchField({ query: state.query, regex: state.regex,
    onChange(query, regex) { Object.assign(state, { query, regex }); filter(); } });
  const types = box('segmented');
  for (const [key, label] of [['', '全部'], ['command', 'Command'], ['skill', 'Skill']]) {
    const control = button(label, () => { state.mode = key; filter(); });
    control.value = key;
    types.append(control);
  }
  const groupSelect = select('分组', choices, state.group, (event) => { state.group = event.target.value; filter(); });
  const sort = select('排序', sortOptions, state.sortBy || '', (event) => { state.sortBy = event.target.value; filter(); });
  const rail = box('group-rail');
  const count = note('');
  let visible;
  function filter() {
    const ordered = sortActions(match(state.group), state.sortBy, usagePeriods);
    visible = filterActions(ordered, state.query, state.mode, null, state.regex);
    for (const control of types.children) control.setAttribute('aria-pressed', String(state.mode === control.value));
    for (const control of rail.children) control.setAttribute('aria-pressed', String(state.group === control.value));
    groupSelect.value = state.group;
    count.textContent = visible.length + ' / ' + actions.length + ' 个 · ' + (project.label || '全局')
      + ' 可用 ' + actions.filter((a) => a.available).length + ' 个';
    results.replaceChildren(...visible.map((action) => actionRow(editor, action,
      groups.filter((g) => action.groups.includes(g.id)).map((g) => g.name), insert)));
    if (!visible.length) results.append(box('empty', icon('shelf'),
      el('h2', {}, actions.length ? '没有匹配的 Action' : '暂无可用的 Action'),
      note(actions.length ? '请更换关键词或筛选条件。' : palette
        ? '请在管理页检查分组和项目范围。'
        : '新建或导入 Action，再将它加入全局分组或项目。')));
  }

  const fields = box('filters', search.root, types, groupSelect, sort);
  const layout = box('library', box('catalog', fields, results));
  if (!palette) {
    for (const [id, label] of choices) {
      const control = button(box('grow', label), () => { state.group = id; filter(); });
      control.value = id;
      control.append(el('span', {}, match(id).length));
      rail.append(control);
    }
    layout.prepend(rail);
    const toggle = iconButton('切换分组侧栏', 'sidebar', () => {
      state.showRail = !layout.classList.contains('with-rail');
      layout.classList.toggle('with-rail', state.showRail);
      toggle.setAttribute('aria-pressed', String(state.showRail));
    });
    const showRail = state.showRail ?? preferences.showGroupBar;
    layout.classList.toggle('with-rail', showRail);
    toggle.setAttribute('aria-pressed', String(showRail));
    const add = () => actionEditor(editor, null, state.group ? (state.group === '@none' ? [] : [state.group]) : undefined);
    layout.prepend(box('tools', toggle, count, importControl(editor, false), importControl(editor, true),
      actions.some((a) => !a.builtin) ? button('导出 ZIP', () => selectExport(editor, visible), '', 'download') : null,
      button('新建 Action', add, 'primary', 'plus')));
    if (invalid?.length) layout.prepend(el('details', { class: 'warning' },
      el('summary', {}, invalid.length + ' 个目录未能加载'),
      invalid.map((item) => note((item.name || item.dir) + ' · ' + item.error))));
    layout.append(note('共享库 · ' + snapshot.dataDir));
  }
  filter();
  return layout;
}
