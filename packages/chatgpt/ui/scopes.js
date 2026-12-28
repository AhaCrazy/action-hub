import {
  actionAvailable, blockedGroupIds, directGroupIds, expandGroupIds, selectedGroupIds,
} from '../../core/src/selection.js';
import { badge, box, button, el, field, iconButton, note, select } from './controls.js';
import { filterActions, searchField } from './search.js';

const change = (ids, id, on) => on ? [...new Set([...ids, id])] : ids.filter((item) => item !== id);
const equalSet = (a, b) => a.length === b.length && a.every((item) => b.includes(item));
const enabled = (state) => state === 'on' || state === 'inherited';
const strings = (...values) => values.filter(Boolean).join(' · ');
const checkbox = (label, checked, onchange, disabled = false) =>
  el('input', { type: 'checkbox', 'aria-label': label, checked, onchange, disabled });

// Inherited membership is a mixed state. Clicking it adds a direct grant,
// clicking a direct grant removes just that grant, even in cyclic group trees.
function membership(label, direct, inherited, toggle) {
  const input = checkbox(label, direct, () => toggle(!direct));
  if (!direct && inherited) {
    input.indeterminate = true;
    input.title = '已继承，点击可直接选择';
  }
  return input;
}

function projectProfile({ scope, label }, defaultGroup) {
  return {
    label, groups: scope?.groups ?? (defaultGroup ? [defaultGroup] : []),
    actions: scope?.actions ?? [], excludeGroups: scope?.excludeGroups ?? [],
    excludeActions: scope?.excludeActions ?? [],
  };
}

// Keep overrides separate from effective state. An item can have several grant
// paths, and a directly granted subtree takes priority over a blocked parent.
export function projectPreview(profile, groups, actions) {
  const selected = selectedGroupIds(profile, groups);
  const blocked = blockedGroupIds(profile, groups);
  const direct = directGroupIds(profile, groups);
  const names = new Map(groups.map((group) => [group.id, group.name]));
  const labels = (ids) => ids.map((id) => names.get(id) || id).join('、');
  const roots = groups.filter((group) => group.global || profile.groups.includes(group.id)
    || profile.excludeGroups.includes(group.id));
  const expansions = new Map(roots.map(({ id }) => [id, expandGroupIds(groups, [id])]));
  const groupRules = new Map();
  const actionRules = new Map();
  for (const group of groups) {
    const { id } = group;
    const parents = roots.filter((root) => root.id !== id && expansions.get(root.id).has(id));
    const grants = parents.filter((root) => profile.groups.includes(root.id));
    const from = parents.filter((root) => blocked.has(id)
      ? profile.excludeGroups.includes(root.id) : root.global || profile.groups.includes(root.id));
    const on = profile.groups.includes(id);
    const deny = profile.excludeGroups.includes(id);
    const state = on ? 'on' : blocked.has(id) ? 'blocked' : selected.has(id) ? 'inherited' : 'off';
    const conflict = deny && direct.has(id);
    groupRules.set(id, {
      state, value: on ? 'on' : deny ? 'blocked' : '',
      locked: grants.length > 0,
      source: strings(group.global && '全局', from.length && '来自 ' + labels(from.map((root) => root.id)),
        conflict && '屏蔽未生效', grants.length && '需先取消上级分组的单独启用'),
    });
  }
  for (const action of actions) {
    const { name } = action;
    const ids = action.groups || [];
    const on = profile.actions.includes(name);
    const deny = profile.excludeActions.includes(name);
    const granted = ids.filter((id) => selected.has(id) && !blocked.has(id));
    const denied = ids.filter((id) => selected.has(id) && blocked.has(id));
    const available = actionAvailable(action, profile, groups);
    actionRules.set(name, {
      state: on ? 'on' : available ? 'inherited' : deny || denied.length ? 'blocked' : 'off',
      value: on ? 'on' : deny ? 'blocked' : '',
      source: strings(action.builtin && '内置，默认可用', granted.length && '来自 ' + labels(granted),
        denied.length && '已屏蔽分组 ' + labels(denied),
        !granted.length && !denied.length && !action.builtin && (labels(ids) || '未分组')),
    });
  }
  return { groupRules, actionRules };
}

function ruleControl(label, rule, update, content) {
  const { value, state, locked } = rule;
  const auto = { inherited: '继承可用', blocked: '继承屏蔽', off: '未启用' };
  const menu = select('规则 ' + label, [
    ['', value ? '跟随继承' : auto[state]], ['on', '单独启用'], ['blocked', '单独屏蔽'],
  ], value, (event) => update(event.target.value));
  menu.querySelector('[value="blocked"]').disabled = locked;
  const toggle = checkbox(label, enabled(state), () => update(
    value ? '' : state === 'inherited' ? 'blocked' : 'on',
  ), locked && !value);
  return el('div', { class: 'ah-rule', 'data-state': state },
    el('label', {}, toggle, content), menu);
}

function actionContent(action, source) {
  return box('ah-item',
    box('ah-line', el('strong', {}, action.name), badge(action.mode)),
    action.description ? el('span', { class: 'ah-description', title: action.description }, action.description) : null,
    source ? el('span', { class: 'ah-source' }, source) : null);
}

function memberships(groups, actions) {
  return groups.map(({ id, name, global, includes }) => ({
    id, name, global: !!global, includes: includes || [],
    actions: actions.filter((action) => action.groups?.includes(id)).map((action) => action.name),
  }));
}

function inheritedMembers(group, groups, counts) {
  const sources = new Map();
  for (const child of groups) {
    if (!group.includes.includes(child.id)) continue;
    for (const name of counts.get(child.id)) {
      if (!sources.has(name)) sources.set(name, []);
      sources.get(name).push(child.name);
    }
  }
  return sources;
}

function memberCounts(groups) {
  const byId = new Map(groups.map((group) => [group.id, group.actions]));
  return new Map(groups.map(({ id }) => [id, new Set(
    [...expandGroupIds(groups, [id])].flatMap((child) => byId.get(child) || []),
  )]));
}

// Save a revised child before a parent starts including it. Reversing the
// direction of an inclusion must not leave a cycle if the second write fails.
function groupSaveOrder(pending, drafts) {
  const remaining = new Map(pending.map((group) => [group.id, group]));
  const result = [];
  function visit(id) {
    if (!remaining.delete(id)) return;
    const draft = drafts.get(id);
    for (const child of draft.includes) visit(child);
    const previous = pending.find((group) => group.name.toLowerCase() === draft.name.toLowerCase());
    if (previous) visit(previous.id);
    result.push(draft);
  }
  for (const group of pending) visit(group.id);
  return result;
}

// Drafts never mutate snapshot arrays. Each successful write moves only that
// record's baseline, so a failed later request leaves the rest ready to retry.
export function scopePage(editor, tab) {
  const { snapshot, scopeState, call, dialog, run, notify } = editor;
  const { groups, actions, project } = snapshot;
  const projectMode = tab === '项目范围';
  const key = projectMode ? 'projectId' : 'groupId';
  const resume = scopeState.resume?.tab === tab ? scopeState.resume : null;
  delete scopeState.resume;
  let savedDefault = snapshot.defaultGroup || '';
  let defaultGroup = resume?.defaultGroup ?? savedDefault;
  // When the local CLI is unavailable, clearing a scope also removes the
  // fallback project's persisted label. Retain it for this panel session.
  const labels = scopeState.projectLabels ??= new Map();
  const records = projectMode ? snapshot.projects.map((item) => {
    if (item.label && item.label !== item.id) labels.set(item.id, item.label);
    return { ...item, label: labels.get(item.id) || item.label || item.id };
  }) : memberships(groups, actions);
  const duplicateLabels = new Set();
  const seen = new Set();
  if (projectMode) for (const { label } of records) {
    if (seen.has(label)) duplicateLabels.add(label);
    seen.add(label);
  }
  const originals = new Map(records.map((record) => [record.id,
    projectMode ? projectProfile(record, savedDefault) : record]));
  const drafts = new Map(records.map(({ id }) => [id, { ...originals.get(id), ...resume?.changes.get(id) }]));
  const groupList = projectMode ? memberships(groups, actions) : [...drafts.values()];
  const activeId = scopeState[key] || (projectMode && project?.id);
  let active = records.find(({ id }) => id === activeId) || records[0];
  scopeState[key] = active?.id;
  const dirty = (id) => {
    const draft = drafts.get(id);
    return Object.entries(originals.get(id)).some(([field, value]) =>
      Array.isArray(value) ? !equalSet(value, draft[field]) : value !== draft[field]);
  };
  const pending = () => records.filter(({ id }) => dirty(id));
  scopeState.dirty = () => savedDefault !== defaultGroup || records.some(({ id }) => dirty(id));

  const sidebar = box('ah-sidebar');
  const header = box('ah-header');
  const rules = box('ah-groups');
  const totals = box('ah-line');
  const summary = box('ah-summary');
  const list = box('ah-list');
  const saveButton = button('保存修改', () => run(save), 'primary');
  const status = el('span', { class: 'grow note', role: 'status' });
  const footer = box('footer', status, saveButton);
  const query = searchField({ onChange: filterChanged });
  const filter = select('筛选 Action', projectMode
    ? [['', '全部'], ['available', '可用'], ['on', '单独启用'], ['inherited', '继承可用'],
      ['blocked', '已屏蔽'], ['off', '未启用']]
    : [['', '全部'], ['on', '已选'], ['off', '未选'], ['inherited', '继承']],
  '', filterChanged);
  const sidebarHead = box('ah-line', el('strong', { class: 'grow' }, projectMode ? '项目' : '分组'),
    projectMode ? null : button('新建分组', () => editName(), '', 'plus'));
  const root = box('ah-scope',
    box('ah-layout', box('ah-sidebar-wrap', sidebarHead, sidebar),
      active ? box('ah-body', header, rules, totals, box('ah-filters', query.root, filter), summary, list)
        : box('empty', note(projectMode ? '暂无可选项目，请先在 ChatGPT 中打开项目并刷新。'
          : '还没有分组。新建后即可选择组内的 Action。'))),
    active ? footer : null);
  let counts, preview, inherited;
  const selected = () => drafts.get(active.id);
  function filterChanged() {
    list.scrollTop = 0;
    drawActions();
  }

  function projectTitle(item) {
    return duplicateLabels.has(item.label) ? item.label + ' · ' + item.id : item.label;
  }

  function drawSidebar() {
    sidebar.replaceChildren(...records.map((record) => {
      const { id } = record;
      const draft = drafts.get(id);
      const hint = projectMode
        ? strings(id === project?.id && '当前', record.detached && '未在项目列表中',
          record.scope || dirty(id) ? '已配置' : '跟随默认')
        : strings(counts.get(id).size + ' 个 Action', draft.global && '全局', defaultGroup === id && '默认');
      return el('button', {
        type: 'button', 'data-id': id, 'aria-current': String(active.id === id),
        title: projectMode ? strings(record.label, record.path, id) : draft.name,
        onclick: () => {
          active = record;
          scopeState[key] = id;
          list.scrollTop = rules.scrollTop = 0;
          draw();
        },
      }, box('ah-line', el('span', { class: 'grow' }, projectMode ? record.label : draft.name),
        dirty(id) ? el('span', { class: 'ah-dot', 'aria-label': '未保存' }) : null),
      projectMode && projectTitle(record) !== record.label
        ? el('small', { title: id }, record.path || id) : null,
      el('small', {}, hint));
    }));
  }

  function draw() {
    const focused = root.contains(document.activeElement) ? document.activeElement : null;
    counts = memberCounts(groupList);
    drawSidebar();
    if (!active) return;
    if (projectMode) drawProject();
    else drawGroup();
    drawActions();
    const count = pending().length;
    status.textContent = strings(count && count + (projectMode ? ' 个项目未保存' : ' 个分组未保存'),
      savedDefault !== defaultGroup && '默认分组已修改') || '无未保存的修改';
    saveButton.disabled = !scopeState.dirty();
    if (focused && !root.contains(focused)) {
      const attr = focused.hasAttribute('data-id') ? 'data-id' : 'aria-label';
      const replacement = [...root.querySelectorAll('[' + attr + ']')].find((node) =>
        node.getAttribute(attr) === focused.getAttribute(attr));
      replacement?.focus({ preventScroll: true });
    }
  }

  function drawGroup() {
    const group = selected();
    const global = checkbox('全局分组', group.global, (event) => {
      group.global = event.target.checked;
      draw();
    });
    const makeDefault = checkbox('新项目默认分组', group.id === defaultGroup, (event) => {
      defaultGroup = event.target.checked ? group.id : '';
      draw();
    });
    const children = groupList.filter((other) => other !== group);
    const currentDefault = groupList.find((item) => item.id === defaultGroup);
    const total = counts.get(group.id).size;
    inherited = inheritedMembers(group, groupList, counts);
    header.replaceChildren(
      box('ah-line', el('h2', { class: 'grow' }, group.name),
        iconButton('重命名分组', 'edit', () => editName(group)),
        button('删除分组', deleteGroup, 'remove')),
      box('ah-options', el('label', {}, global, '全局分组'), el('label', {}, makeDefault, '新项目默认分组')),
      note('全局分组对所有项目生效。未配置的项目还会启用默认分组'
        + (currentDefault ? '“' + currentDefault.name + '”。' : '（未设置）。')));
    rules.replaceChildren();
    if (children.length) {
      const descendants = expandGroupIds(groupList, [group.id]);
      rules.append(el('strong', {}, '包含其他分组'),
        box('ah-options', children.map((child) => {
          const checked = group.includes.includes(child.id);
          const indirect = !checked && descendants.has(child.id);
          const circular = expandGroupIds(groupList, [child.id]).has(group.id);
          const input = membership('包含 ' + child.name, checked, indirect, (on) => {
            group.includes = change(group.includes, child.id, on);
            draw();
          });
          return el('label', { 'data-state': checked ? 'on' : indirect ? 'inherited' : 'off' },
            input, child.name, el('small', {}, counts.get(child.id).size),
            indirect ? el('small', {}, '间接包含') : null,
            circular ? el('small', { title: '分组相互包含时，每个 Action 只计一次。' },
              checked || indirect ? '相互包含' : '已包含本组') : null);
        })));
    }
    totals.replaceChildren(el('strong', { class: 'grow' }, '组内 Action'),
      note('共 ' + total + ' · 直接选择 ' + group.actions.length + ' · 继承 ' + (total - group.actions.length)));
  }

  function override(type, id, value) {
    const draft = selected();
    const exclude = type === 'groups' ? 'excludeGroups' : 'excludeActions';
    draft[type] = change(draft[type], id, value === 'on');
    draft[exclude] = change(draft[exclude], id, value === 'blocked');
    draw();
  }

  function drawProject() {
    const draft = selected();
    preview = projectPreview(draft, groups, actions);
    const available = (rules) => [...rules.values()].filter((rule) => enabled(rule.state)).length;
    const reset = button('重置', clearScope, 'remove');
    reset.disabled = !active.scope && !dirty(active.id);
    const defaultName = groups.find(({ id }) => id === defaultGroup)?.name;
    header.replaceChildren(
      box('ah-line', el('h2', { class: 'grow' }, projectTitle(active)), reset),
      ...(active.path ? [note(active.path)] : []),
      note(!active.scope && !dirty(active.id) && defaultName
        ? '未配置的项目会自动启用“' + defaultName + '”。取消勾选并保存即可只继承全局分组。'
        : '单个 Action 的规则优先于分组。使用下拉菜单可单独启用、屏蔽或恢复继承。'),
      box('ah-line', el('strong', { class: 'grow' }, '可用分组'),
        note(available(preview.groupRules) + ' / ' + groups.length)));
    rules.replaceChildren(...groups.map(({ id, name }) => {
      const rule = preview.groupRules.get(id);
      return ruleControl('分组 ' + name, rule, (value) => override('groups', id, value),
        box('ah-item', box('ah-line', el('strong', {}, name), el('small', {}, counts.get(id).size + ' 个 Action')),
          rule.source ? el('span', { class: 'ah-source' }, rule.source) : null));
    }));
    if (!groups.length) rules.append(note('暂无分组，可单独启用下方的 Action。'));
    totals.replaceChildren(el('strong', { class: 'grow' }, '可用 Action'),
      note(available(preview.actionRules) + ' / ' + actions.length));
  }

  function drawActions() {
    if (!active) return;
    const draft = selected();
    const direct = new Set(draft.actions);
    const matches = filterActions(actions, query.input.value, '', null, query.regex).filter(({ name }) => {
      if (!filter.value) return true;
      if (projectMode) {
        const { state } = preview.actionRules.get(name);
        return filter.value === 'available' ? enabled(state) : state === filter.value;
      }
      if (filter.value === 'inherited') return inherited.has(name) && !direct.has(name);
      return direct.has(name) === (filter.value === 'on');
    });
    function batch(on) {
      const btn = button(on ? '全选' : '清空', () => {
        for (const { name } of matches) {
          if (on) direct.add(name);
          else direct.delete(name);
        }
        draft.actions = [...direct];
        draw();
      });
      btn.disabled = matches.every(({ name }) => direct.has(name) === on);
      btn.title = (on ? '选择' : '取消选择') + '筛选结果中的所有直接成员';
      return btn;
    }
    summary.replaceChildren(note('匹配 ' + matches.length + ' 项'));
    if (!projectMode) summary.append(batch(true), batch(false));
    list.replaceChildren(...matches.map((action) => {
      const { name } = action;
      if (projectMode) {
        const rule = preview.actionRules.get(name);
        return ruleControl('Action ' + name, rule, (value) => override('actions', name, value),
          actionContent(action, rule.source));
      }
      const checked = direct.has(name);
      const sources = inherited.get(name);
      const input = membership('Action ' + name, checked, !!sources, (on) => {
        draft.actions = change(draft.actions, name, on);
        draw();
      });
      const source = !checked && sources ? '继承自 ' + sources.join('、') : '';
      return el('div', { class: 'ah-rule', 'data-state': checked ? 'on' : sources ? 'inherited' : 'off' },
        el('label', {}, input, actionContent(action, source)));
    }));
    if (!matches.length && !query.error) list.append(note(actions.length ? '没有匹配的 Action。' : '暂无 Action。'));
  }

  // A create/delete/reset refreshes the host snapshot immediately. Carry only
  // the other unsaved records through the ensuing render, never stale baselines.
  async function refresh(close, message, deleted) {
    const changes = new Map();
    for (const { id } of pending()) {
      if (id === deleted) continue;
      const draft = { ...drafts.get(id) };
      if (deleted && !projectMode) draft.includes = change(draft.includes, deleted, false);
      changes.set(id, draft);
    }
    scopeState.resume = { tab, changes };
    if (!projectMode && defaultGroup !== savedDefault) {
      scopeState.resume.defaultGroup = defaultGroup === deleted ? '' : defaultGroup;
    }
    close();
    await editor.reload();
    notify(message);
  }

  function editName(group) {
    const input = el('input', { value: group?.name || '', autofocus: true, required: true, maxlength: 40 });
    dialog(group ? '重命名分组' : '新建分组', [field('分组名称', input)], group ? '确定' : '新建', async (close) => {
      const name = input.value.trim();
      if (!name) throw new Error('分组名称不能为空。');
      if (groupList.some((item) => item !== group && item.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('分组名称已存在。');
      }
      if (group) {
        group.name = name;
        close();
        draw();
      } else {
        const result = await call('saveGroup', { name, global: false, includes: [] });
        scopeState.groupId = result.id;
        await refresh(close, '已新建分组');
      }
    });
  }

  function deleteGroup() {
    const { id, name } = selected();
    dialog('删除分组', [note('从共享库中删除分组“' + name + '”？组内 Action 会保留。')],
      '确认删除', async (close) => {
        await call('deleteGroup', { id });
        await refresh(close, '已删除分组', id);
      }, null, true);
  }

  function clearScope() {
    const { id } = active;
    dialog('重置项目范围', [note('清除“' + projectTitle(active) + '”的自定义规则并恢复全局与默认分组？')],
      '确认重置', async (close) => {
        if (active.scope) await call('clearScope', { projectId: id });
        await refresh(close, '已重置项目范围', id);
      }, null, true);
  }

  async function save() {
    try {
      const changes = pending();
      for (const { id } of projectMode ? changes : groupSaveOrder(changes, drafts)) {
        const draft = drafts.get(id);
        if (projectMode) {
          await call('saveScope', { projectId: id, scope: draft });
        } else {
          const { actions, ...data } = draft;
          if (!equalSet(originals.get(id).actions, actions)) data.actions = actions;
          await call('saveGroup', data);
        }
        originals.set(id, { ...draft });
      }
      if (!projectMode && defaultGroup !== savedDefault) {
        await call('setDefaultGroup', { id: defaultGroup });
        savedDefault = defaultGroup;
      }
    } finally {
      draw();
    }
    await editor.reload();
    notify(projectMode ? '已保存项目范围' : '已保存分组');
  }

  draw();
  return root;
}
