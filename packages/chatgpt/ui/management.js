import { box, button, checked, choices, el, field, iconButton, note, select } from './controls.js';
import { filterActions, searchField } from './search.js';

function confirmRemoval({ dialog, mutate }, title, message, op, args) {
  return button(title, () => dialog(title, [note(message)], '确认' + title,
    (close) => mutate(op, args, '已' + title, close), null, true), 'remove');
}

export function actionEditor(editor, item, defaults = ['common']) {
  const { snapshot, mutate, dialog, run } = editor;
  const { groups } = snapshot;
  const assignments = choices('所属分组', groups, item?.groups || defaults);
  if (item?.builtin) {
    return dialog('内置 Command', [
      box('title', item.name), note(item.description), field('正文', el('pre', {}, item.prompt)),
      assignments, note('内置内容只读。即使未分组也默认可用，可在项目范围中单独屏蔽此 Action。'),
    ], '保存分组', (close) => mutate('setBuiltinGroups',
      { name: item.name, groups: checked(assignments) }, '已保存分组', close));
  }
  const name = el('input', { required: true, readonly: !!item, value: item?.name || '',
    placeholder: 'code-review', pattern: '[a-z0-9]+(-[a-z0-9]+)*' });
  const mode = select('模式', [['command', 'Command · 仅手动插入'], ['skill', 'Skill · 模型可发现']],
    item?.mode || 'command');
  const description = el('textarea', { required: true, rows: 2, maxlength: 500 }, item?.description);
  const prompt = el('textarea', { class: 'code', required: true, rows: 7, maxlength: 200000,
    placeholder: '使用 {{args}} 插入参数，{{date}} 插入日期' }, item?.prompt);
  const argsHint = el('input', { maxlength: 120, value: item?.argsHint || '', placeholder: '可选' });
  const pinned = el('input', { type: 'checkbox', checked: item?.pinned });
  const usage = item?.usage;
  const extra = item ? [
    confirmRemoval(editor, '删除', '将从共享库永久删除 ' + item.name + ' 及其资源，影响所有平台。', 'remove', { name: item.name }),
    iconButton('导出 ZIP', 'download', () => run(() => exportZip(editor, item.name))),
  ] : null;
  dialog(item ? '编辑 Action' : '新建 Action', [
    box('pair', field('名称', name), field('模式', mode)),
    field('描述', description), field('正文', prompt), field('参数提示', argsHint),
    el('label', {}, pinned, '置顶'), assignments, note('未分组的 Action 需要在项目范围中单独启用。'),
    item?.resources?.length ? el('details', {},
      el('summary', {}, '资源文件 · ' + item.resources.length),
      item.resources.map((file) => note(file.name))) : null,
    usage?.count ? note('使用 ' + usage.count + ' 次 · 上次 ' + new Date(usage.lastAt).toLocaleString('zh-CN')) : null,
  ], '保存', (close) => {
    const action = { name: name.value, mode: mode.value, description: description.value,
      prompt: prompt.value, argsHint: argsHint.value, pinned: pinned.checked, groups: checked(assignments) };
    return item
      ? mutate('update', { name: item.name, action }, '已保存', close)
      : mutate('create', { action }, '已新建 Action', close);
  }, extra);
}

function readBase64(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

async function folderFiles(selected) {
  // Limit the upload to the selected skill or immediate child skills. Avoid
  // sending hidden files or unrelated siblings even to the local server.
  const entries = selected.map((file) => ({
    file, name: file.webkitRelativePath.split('/').slice(1).join('/') || file.name,
  })).filter(({ name }) => !name.split('/').some((part) => part.startsWith('.') || part === 'node_modules'));
  const root = entries.some(({ name }) => name === 'SKILL.md');
  const children = new Set(entries.filter(({ name }) => /^[^/]+\/SKILL\.md$/u.test(name))
    .map(({ name }) => name.split('/')[0]));
  const included = entries.filter(({ name }) => root ? name !== 'state.json' : children.has(name.split('/')[0]));
  if (!included.length) throw new Error('请选择包含 SKILL.md 的文件夹，或包含多个 Skill 的上级文件夹。');
  if (included.length > 2048 || included.reduce((sum, { file }) => sum + file.size, 0) > 16 * 1024 * 1024) {
    throw new Error('文件夹最多包含 2048 个文件，合计不超过 16 MiB。');
  }
  return Promise.all(included.map(async ({ file, name }) => ({ name, base64: await readBase64(file) })));
}

export function importControl(editor, folder) {
  const file = el('input', { type: 'file', hidden: true,
    ...(folder ? { webkitdirectory: true, multiple: true } : { accept: '.zip,.md,application/zip' }),
    onchange: () => {
      const files = [...file.files];
      file.value = '';
      if (!files.length) return;
      editor.run(async () => {
        if (folder || files[0].name === 'SKILL.md') {
          await preview(editor, 'Folder', { files: await folderFiles(files) });
        } else {
          if (files[0].size > 16 * 1024 * 1024) throw new Error('请选择 16 MiB 以内的 ZIP 文件。');
          await preview(editor, 'Zip', { base64: await readBase64(files[0]) });
        }
      });
    } });
  const choose = button(folder ? '导入文件夹' : '导入文件', () => file.click(), '', folder ? 'folder' : 'upload');
  choose.title = folder ? '导入一个或多个 Skill 目录' : '导入 ZIP 或单个 SKILL.md';
  return [file, choose];
}

async function preview({ call, dialog, mutate }, type, payload) {
  const { items } = await call('preview' + type, payload);
  if (!items.length) throw new Error('没有找到可导入的 SKILL.md。');
  const labels = { new: '新增', duplicate: '重复', update: '同名', conflict: '冲突' };
  const modes = [['skip', '跳过'], ['create-command', '新建 Command'], ['create-skill', '新建 Skill'], ['update', '覆盖内容']];
  const inputs = items.map((item) => select(item.key,
    modes.filter(([value]) => item.modes.includes(value)), item.defaultMode));
  const applyToNew = (value) => items.forEach(({ status }, index) => {
    if (status === 'new') inputs[index].value = value;
  });
  dialog('导入预览', [
    note('共 ' + items.length + ' 项。仅导入信任的内容。同名项默认跳过，覆盖会替换正文和资源。导入后请检查所属分组。'),
    items.filter((item) => item.status === 'new').length > 1 ? box('tools',
      note('全部新增项'), modes.slice(0, 3).map(([key, label]) => button(label, () => applyToNew(key)))) : null,
    items.map((item, index) => box('rule',
      box('grow', labels[item.status] + ' · ' + item.key + ' · ' + item.resourceCount + ' 个资源',
        note(item.description)), inputs[index])),
  ], '确认导入', (close) => {
    const decisions = items.map(({ key }, index) => ({ key, mode: inputs[index].value }));
    return mutate('import' + type, { ...payload, decisions }, (result) =>
      '新增 ' + result.imported + ' · 更新 ' + result.updated + ' · 跳过 ' + result.skipped + ' · 冲突 ' + result.conflicts, close);
  });
}

export function selectExport(editor, visible) {
  const items = editor.snapshot.actions.filter((item) => !item.builtin);
  const selected = new Set(visible.filter((item) => !item.builtin).map((item) => item.name));
  const listing = box('export-list');
  const count = note('');
  const search = searchField({ onChange: render });
  const matches = () => filterActions(items, search.input.value, '', null, search.regex);
  function update() {
    count.textContent = '已选 ' + selected.size + ' / ' + items.length;
  }
  function render() {
    const entries = matches();
    listing.replaceChildren(...entries.map(({ name, description }) => el('label', { class: 'rule' },
      el('input', { type: 'checkbox', checked: selected.has(name), onchange: (event) => {
        if (event.target.checked) selected.add(name);
        else selected.delete(name);
        update();
      } }), box('grow', name, note(description)))));
    if (!entries.length) listing.append(note('没有匹配的 Action。'));
    update();
  }
  render();
  editor.dialog('导出 ZIP', [
    note('默认勾选当前列表中的可导出项。ZIP 包含正文和资源，内置 Command 不参与导出。'),
    search.root, box('tools', count,
      button('全选匹配项', () => { for (const item of matches()) selected.add(item.name); render(); }),
      button('清空', () => { selected.clear(); render(); })), listing,
  ], '导出所选', (close) => {
    if (!selected.size) throw new Error('请至少选择一个 Action。');
    return exportZip(editor, [...selected], close);
  });
}

async function exportZip({ downloadZip, dialog }, selection, close) {
  const file = await downloadZip(selection);
  close?.();
  if (file) dialog('已导出 ZIP', [note('当前宿主未提供下载接口，文件已保存到本机。'),
    el('pre', {}, file)], '完成', (done) => done());
}
