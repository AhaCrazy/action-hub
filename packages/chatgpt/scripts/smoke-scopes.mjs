import assert from 'node:assert/strict';
import path from 'node:path';
import { readProjectScope } from 'action-hub';

// This runs last: all changes target the smoke test's temporary library and CODEX_HOME.
export async function smokeScopes({ host, screenshot, store, home }) {
  const { page, panel, switchProject } = await host({ native: false, draft: true, width: 940, height: 880 });
  const scope = panel.locator('.ah-scope');
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const input = (label) => scope.getByLabel(label, { exact: true });
  const pick = (id) => scope.locator('button[data-id="' + id + '"]').click();
  const state = (label) => input(label).evaluate((node) => node.closest('.ah-rule').dataset.state);
  const ready = () => panel.locator('#app:not([aria-busy]) .ah-scope').waitFor();
  const read = (id) => readProjectScope(path.join(home, 'action-hub', 'projects', id + '.json'));
  const dev = (await store.readState()).groups.find((group) => group.name === '研发').id;
  const save = async () => {
    await button('保存修改').click();
    await ready();
    assert.ok(await button('保存修改').isDisabled());
  };
  const capture = async (name) => {
    if (process.env.PICKER_SCREENSHOTS) await panel.locator('.notice').waitFor({ state: 'hidden' });
    await screenshot(page, name);
  };
  try {
    await button('管理 Action').click();
    await button('分组').click();
    await pick(dev);
    await input('Action hidden').click();
    await button('项目范围').click();
    await button('取消').click();
    assert.ok(await input('Action hidden').isChecked());
    await button('项目范围').click();
    await button('放弃修改').click();
    await button('分组').click();
    assert.equal(await input('Action hidden').isChecked(), false);

    // Only filtered results should be selected and the draft must survive a create.
    const search = input('搜索 Action');
    await search.press('Alt+r');
    await search.fill('^plan-tests$');
    assert.equal(await scope.locator('.ah-list .ah-rule').count(), 1);
    await button('全选').click();
    await button('新建分组').click();
    const create = panel.getByRole('dialog', { name: '新建分组' });
    await create.getByLabel('分组名称').fill('发布');
    await create.getByRole('button', { name: '新建', exact: true }).click();
    await ready();
    const release = (await store.readState()).groups.find((group) => group.name === '发布').id;
    await input('新项目默认分组').click();
    await input('包含 研发').click();
    await input('Action hidden').click();
    assert.equal(await state('Action plan-tests'), 'inherited');
    assert.ok(await input('Action plan-tests').evaluate((el) => el.indeterminate));
    await input('Action plan-tests').click();
    assert.equal(await state('Action plan-tests'), 'on');
    await input('Action plan-tests').click();
    assert.equal(await state('Action plan-tests'), 'inherited');
    assert.equal(await state('Action debug-log'), 'off');
    await pick(dev);
    assert.ok(await input('Action plan-tests').isChecked());
    await pick(release);
    await capture('chatgpt-groups');
    await save();
    const saved = await store.readState();
    assert.equal(saved.defaultGroup, release);
    assert.deepEqual(saved.groups.find((group) => group.id === release).includes, [dev]);
    assert.ok(saved.entries['plan-tests'].groups.includes(dev));
    assert.deepEqual(saved.entries.hidden.groups, [release]);

    // Mutual inclusion and indirect descendants must not double-count members.
    await pick(dev);
    await input('包含 发布').click();
    await input('包含 Common').click();
    await pick(release);
    assert.ok(await input('包含 Common').evaluate((el) => el.indeterminate));
    await input('包含 Common').click();
    assert.ok(await input('包含 Common').isChecked());
    await input('包含 Common').click();
    await pick(dev);
    await input('包含 Common').click();
    await save();
    assert.equal(await state('Action hidden'), 'inherited');
    assert.match(await scope.textContent(), /共 3 · 直接选择 2 · 继承 1/u);
    await input('包含 发布').click();
    await save();
    await pick(release);

    // Flip parent and child in a single save, then restore the original hierarchy.
    for (const [next, child, parent] of [[dev, '研发', '发布'], [release, '发布', '研发']]) {
      await input('包含 ' + child).click();
      await pick(next);
      await input('包含 ' + parent).click();
      await save();
      const { groups } = await store.readState();
      assert.deepEqual(groups.find((group) => group.id === next).includes, [next === dev ? release : dev]);
      assert.deepEqual(groups.find((group) => group.name === parent).includes, []);
    }

    await button('项目范围').click();
    assert.equal(await state('分组 研发'), 'on');
    assert.equal(await state('分组 Common'), 'inherited');
    assert.equal(await state('Action hidden'), 'off');
    await input('分组 Common').click();
    assert.equal(await state('Action debug-log'), 'blocked');
    await pick('lunar');
    assert.equal(await state('分组 发布'), 'off');
    await input('分组 发布').click();
    assert.ok(await input('分组 研发').isDisabled());
    await input('Action review-change').click();
    await pick('demo');
    assert.equal(await state('Action debug-log'), 'blocked');
    // Reset the current project. The fixture has no CLI, so the other project is
    // only known to the host while its saved profile exists.
    await button('重置').click();
    await button('确认重置').click();
    await ready();
    assert.equal(await read('demo'), null);
    assert.equal(await state('分组 发布'), 'on');
    assert.equal(await state('Action hidden'), 'inherited');
    assert.equal(await scope.locator('.ah-header h2').textContent(), 'Orbit');
    assert.doesNotMatch(await scope.locator('.ah-header').textContent(), /null/u);
    await pick('lunar');
    assert.equal(await state('Action review-change'), 'blocked');
    await pick('demo');
    // An explicitly empty group list opts out of the new-project default.
    await input('分组 发布').click();
    await save();
    assert.deepEqual((await read('demo')).groups, []);
    assert.equal(await state('分组 发布'), 'off');
    assert.equal(await state('分组 Common'), 'inherited');
    await button('重置').click();
    await button('确认重置').click();
    await ready();
    assert.equal(await state('分组 发布'), 'on');
    await input('分组 Common').click();
    await input('Action debug-log').click();
    await input('规则 Action review-change').selectOption('blocked');
    assert.equal(await state('Action debug-log'), 'on');
    assert.equal(await state('Action review-change'), 'blocked');
    assert.equal(await state('Action plan-tests'), 'inherited');
    await capture('chatgpt-project');
    await save();
    const orbit = await read('demo');
    assert.deepEqual(orbit.groups, [release]);
    assert.deepEqual(orbit.excludeGroups, ['common']);
    assert.deepEqual(orbit.actions, ['debug-log']);
    assert.deepEqual(orbit.excludeActions, ['review-change']);
    assert.deepEqual((await read('lunar')).excludeActions, ['review-change']);

    await page.setViewportSize({ width: 320, height: 640 });
    assert.ok(await scope.evaluate((el) => el.scrollWidth <= el.clientWidth));
    await button('返回会话面板').click();
    const visible = (name) => panel.locator('.action').filter({ hasText: name }).count();
    await panel.locator('.filters').waitFor();
    assert.equal(await visible('debug-log'), 1);
    assert.equal(await visible('review-change'), 0);
    assert.equal(await visible('hidden'), 1);
    assert.equal(await visible('explain-code'), 0);
    await switchProject('lunar');
    assert.equal(await panel.locator('.project .grow').textContent(), 'Luna');
    assert.equal(await visible('explain-code'), 1);
    assert.equal(await visible('review-change'), 0);
  } finally {
    await page.close();
  }
}
