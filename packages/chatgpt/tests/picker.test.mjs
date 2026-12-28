import assert from 'node:assert/strict';
import test from 'node:test';
import { requestPicker } from '../bridge.js';
import { draftScope, filterActions, insertDraft, isSendShortcut, matchingGroups } from '../ui/picker.js';
import { sortActions, sortOptions } from '../ui/search.js';

test('a modal keeps the draft scope even when it covers the composer, existing threads resolve afresh', () => {
  for (const source of ['composer', 'manual']) {
    assert.deepEqual(draftScope({ source, id: 'project-a' }), { projectId: 'project-a' });
  }
  for (const source of ['global', 'unresolved']) {
    assert.deepEqual(draftScope({ source, id: '' }), { projectId: '' });
  }
  for (const source of ['project', 'thread', 'cwd']) {
    assert.deepEqual(draftScope({ source, id: 'project-a' }), {});
  }
});

test('the host opens a same-server picker with only the current filters', async () => {
  const requests = [];
  const host = { async requestModal(options) { requests.push(options); } };
  const params = { projectId: '', mode: 'skill', group: 'common', query: '^review', regex: true, closeAfterInsert: false };
  assert.equal(await requestPicker(host, '1.2.3', params), true);
  assert.equal(await requestPicker({ ...host, view: { mode: 'modal' } }, '1.2.3', params), false);
  assert.deepEqual(requests, [{ title: '选择 Action', template: 'ui://action-hub/picker-1.2.3.html', params }]);
});

test('unsupported or rejected modal requests select the in-panel fallback', async () => {
  for (const host of [undefined, {}, { requestModal: () => false }, { requestModal: () => ({ isError: true }) },
    { requestModal() { throw new Error('not implemented'); } }]) {
    assert.equal(await requestPicker(host, '1.2.3', {}), false);
  }
});

test('picker and panel apply every search term and nested group', () => {
  const actions = [
    { name: 'review', mode: 'command', groups: ['nested'], description: '检查代码' },
    { name: 'review-diff', mode: 'skill', groups: ['top'], description: '检查改动' },
    { name: 'review-tests', mode: 'skill', groups: [], description: '检查测试' },
  ];
  const groups = matchingGroups([{ id: 'top', includes: ['child'] }, { id: 'child', includes: ['nested'] }], 'top');
  assert.deepEqual(filterActions(actions, '  检查  REVIEW ', '', groups), actions.slice(0, 2));
  assert.deepEqual(filterActions(actions, '', 'skill', groups), [actions[1]]);
  assert.deepEqual(filterActions(actions, '测试', '', null), [actions[2]]);
  assert.deepEqual(filterActions(actions, '找不到', '', null), []);
});

test('search matches across fields, ranks name above description and prompt, and keeps stable ties', () => {
  const actions = [
    { name: 'one', prompt: '请\nREVIEW 代码' },
    { name: 'two', description: 'review 代码' },
    { name: 'review-tests', prompt: '代码' },
    { name: 'review-diff', description: '代码' },
    { name: 'review', prompt: '代码' },
    { name: 'other', prompt: 'review' },
  ];
  assert.deepEqual(filterActions(actions, 'review 代码'), [actions[4], actions[3], actions[2], actions[1], actions[0]]);
  assert.deepEqual(filterActions(actions, 'REVIEW').slice(0, 3), [actions[4], actions[2], actions[3]]);
  actions[0].pinned = true;
  actions[1].builtin = true;
  assert.deepEqual(filterActions(actions, 'review 代码'), [actions[0], actions[4], actions[3], actions[2], actions[1]]);
});

test('regex is opt-in, case insensitive, field-specific, and fails closed on bad syntax', () => {
  const actions = [
    { name: 'review', prompt: '第一行\n正文内容' },
    { name: 'check', description: 'Review Git' },
    { name: 'literal', prompt: '[abc' },
  ];
  const search = (query) => filterActions(actions, query, '', null, true);
  assert.deepEqual(search('^REVIEW$'), [actions[0]]);
  assert.deepEqual(search('^review (git|svn)$'), [actions[1]]);
  assert.deepEqual(search('正文.*$'), [actions[0]]);
  assert.deepEqual(search('['), []);
  assert.deepEqual(search(''), actions);
  assert.deepEqual(filterActions(actions, '['), [actions[2]]);
});

test('sort options respect server periods, keep pin and builtin priority, and leave the snapshot unchanged', () => {
  const periods = { week: '2026-W51', month: '2026-12' };
  const actions = [
    { name: 'c', createdAt: 2, usage: { lastAt: 6, count: 100,
      week: { key: '2026-W50', count: 14 }, month: { key: '2026-11', count: 80 } } },
    { name: 'a', createdAt: 3, usage: { lastAt: 5, count: 12,
      week: { key: periods.week, count: 4 }, month: { key: periods.month, count: 8 } } },
    { name: 'b', createdAt: 1, usage: { lastAt: 7, count: 13,
      week: { key: periods.week, count: 2 }, month: { key: periods.month, count: 12 } } },
    { name: 'p', pinned: true }, { name: 'x', builtin: true },
  ];
  const order = { recent: 'pbcax', name: 'pabcx', created: 'pacbx',
    week: 'pabcx', month: 'pbacx', total: 'pcbax' };
  const names = (list) => list.map((item) => item.name).join('');
  for (const [key] of sortOptions) {
    if (key) assert.equal(names(sortActions(actions, key, periods)), order[key], key);
  }
  assert.equal(names(sortActions(actions)), 'cabpx');
  assert.equal(names(actions), 'cabpx');
});

test('send requires Ctrl or Command plus Enter and ignores repeat or input method confirmation', () => {
  const event = { key: 'Enter', ctrlKey: true };
  assert.equal(isSendShortcut(event), true);
  assert.equal(isSendShortcut({ key: 'Enter', metaKey: true }), true);
  for (const override of [{ ctrlKey: false }, { metaKey: true }, { shiftKey: true }, { altKey: true },
    { repeat: true }, { isComposing: true }, { keyCode: 229 }, { key: 'Tab' }]) {
    assert.equal(isSendShortcut({ ...event, ...override }), false);
  }
});

test('insertion attaches the complete project-scoped text under the Action name once', async () => {
  const context = { projectId: 'project-a', name: 'grill-with-docs' };
  const body = '审阅项目范围。\n'.repeat(500);
  const calls = [];
  await insertDraft({
    async call(op, params) { calls.push([op, params]); return { text: body }; },
    async appendDraft(...args) { calls.push(['draft', ...args]); },
    dialog: assert.fail,
  }, context, '项目范围', (_message, recorded) => calls.push(['done', recorded]));
  assert.deepEqual(calls, [
    ['expand', { ...context, args: '项目范围' }], ['draft', body, context.name, false],
    ['touch', context], ['done', true],
  ]);
});

test('a usage error after insertion cannot retry the draft or trigger copy fallback', async () => {
  const calls = [];
  const context = { projectId: '', name: 'review' };
  await insertDraft({
    async call(op, input) {
      calls.push([op, input]);
      if (op === 'touch') throw new Error('read-only');
      return { text: 'expanded' };
    },
    async appendDraft(text) { calls.push(['draft', text]); },
    dialog: assert.fail,
  }, context, 'one', (message, recorded) => {
    assert.match(message, /已加入草稿.*使用记录更新失败/u);
    calls.push(['done', recorded]);
  });
  assert.deepEqual(calls, [['expand', { ...context, args: 'one' }], ['draft', 'expanded'],
    ['touch', context], ['done', false]]);
});

test('only explicit true sends once, even if recording usage fails', async () => {
  for (const send of [true, 'true', { type: 'click' }]) {
    const calls = [];
    const context = { name: 'review', projectId: 'project-b' };
    await insertDraft({
      async call(op, input) {
        calls.push([op, input]);
        if (op === 'touch') throw new Error('read-only');
        return { text: 'expanded' };
      },
      async appendDraft(...args) { calls.push(['draft', ...args]); },
      dialog: assert.fail,
    }, context, 'one\ntwo', (message, recorded) => {
      assert.match(message, send === true ? /已发送.*使用记录更新失败/u : /尚未发送/u);
      assert.equal(recorded, false);
    }, undefined, send);
    assert.deepEqual(calls, [['expand', { ...context, args: 'one\ntwo' }],
      ['draft', 'expanded', context.name, send === true], ['touch', context]]);
  }
});

test('unconfirmed direct send warns once without retrying, touching usage or opening copy fallback', async () => {
  const calls = [];
  await assert.rejects(insertDraft({
    async call(op) { calls.push(op); return { text: 'expanded' }; },
    async appendDraft(...args) { calls.push(args); throw new Error('timeout'); },
    dialog: assert.fail,
  }, { name: 'review' }, '', assert.fail, assert.fail, true), /timeout.*避免重复发送/u);
  assert.deepEqual(calls, ['expand', ['expanded', 'review', true]]);
});

test('revoking access after preview prevents insertion, direct sending and copying', async () => {
  for (const send of [false, true]) {
    await assert.rejects(insertDraft({
      async call(op) { assert.equal(op, 'expand'); throw new Error('scope changed'); },
      appendDraft: assert.fail, dialog: assert.fail,
    }, { name: 'review' }, '', assert.fail, undefined, send), /scope changed/u);
  }
});
