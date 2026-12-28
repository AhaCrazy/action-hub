import assert from 'node:assert/strict';
import test from 'node:test';
import { actionAvailable } from '../../core/src/selection.js';
import { projectPreview } from '../ui/scopes.js';

const groups = [
  { id: 'all', name: 'Common', global: true, includes: ['dev', 'art'] },
  { id: 'dev', name: '开发', includes: ['qa'] },
  { id: 'qa', name: '测试' },
  { id: 'art', name: '美术' },
  { id: 'extra', name: '备用' },
];
const actions = [
  { name: 'check', groups: ['qa'] },
  { name: 'design', groups: ['art'] },
  { name: 'shared', groups: ['art', 'dev'] },
  { name: 'optional', groups: ['extra'] },
  { name: 'assistant', groups: [], builtin: true },
];
const defaults = { groups: [], actions: [], excludeGroups: [], excludeActions: [] };

test('scope preview separates explicit overrides, group inheritance, denied paths and inactive items', () => {
  const { groupRules, actionRules } = projectPreview({
    ...defaults, excludeGroups: ['dev'], actions: ['check'], excludeActions: ['assistant'],
  }, groups, actions);
  assert.equal(groupRules.get('all').state, 'inherited');
  assert.equal(groupRules.get('dev').value, 'blocked');
  assert.equal(groupRules.get('qa').state, 'blocked');
  assert.equal(groupRules.get('qa').value, '');
  assert.match(groupRules.get('qa').source, /开发/u);
  assert.equal(actionRules.get('check').state, 'on');
  assert.equal(actionRules.get('optional').state, 'off');
  assert.equal(actionRules.get('shared').state, 'inherited');
  assert.match(actionRules.get('shared').source, /美术.*开发/u);
  assert.equal(actionRules.get('assistant').state, 'blocked');
});

test('a directly granted branch survives a blocked parent and warns on an ineffective child exclusion', () => {
  const { groupRules, actionRules } = projectPreview({
    ...defaults, groups: ['dev'], excludeGroups: ['all', 'qa'],
  }, groups, actions);
  assert.equal(groupRules.get('dev').state, 'on');
  assert.equal(groupRules.get('qa').state, 'inherited');
  assert.equal(groupRules.get('qa').value, 'blocked');
  assert.equal(groupRules.get('qa').locked, true);
  assert.match(groupRules.get('qa').source, /屏蔽未生效/u);
  assert.equal(actionRules.get('check').state, 'inherited');
  assert.equal(actionRules.get('design').state, 'blocked');
  assert.equal(actionRules.get('assistant').state, 'inherited');
});

test('available items in every live preview agree with the host, including legacy cyclic groups', () => {
  const cyclic = [...groups, { id: 'cycle', name: '循环', includes: ['cycle', 'qa'] }];
  for (const grant of cyclic) {
    for (const deny of cyclic) {
      const profile = { ...defaults, groups: [grant.id], excludeGroups: [deny.id],
        actions: ['optional'], excludeActions: ['shared'] };
      const { actionRules } = projectPreview(profile, cyclic, actions);
      for (const action of actions) {
        assert.equal(['on', 'inherited'].includes(actionRules.get(action.name).state),
          actionAvailable(action, profile, cyclic));
      }
    }
  }
});
