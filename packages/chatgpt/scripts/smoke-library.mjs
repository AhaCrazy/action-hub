import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { previewZipBuffer } from 'action-hub';

export async function smokeLibrary({ host, screenshot, store, tmp, expectDraft }) {
  const { page, panel } = await host({ surface: 'management', width: 1120, height: 960 });
  const button = (name) => panel.getByRole('button', { name, exact: true });
  const ready = () => panel.locator('#app:not([aria-busy]) .filters').waitFor();
  const search = panel.getByLabel('搜索 Action', { exact: true });
  const dialog = (name) => panel.getByRole('dialog', { name });
  try {
    await screenshot(page, 'chatgpt-management');
    await search.fill('可复现');
    assert.equal(await panel.locator('.action').count(), 1);
    await search.press('Alt+r');
    await search.fill('[');
    assert.equal(await search.getAttribute('aria-invalid'), 'true');
    await search.fill('^debug-.+$');
    await panel.locator('.action').filter({ hasText: 'debug-log' }).waitFor();
    await search.press('Alt+r');
    await search.fill('');
    await panel.getByLabel('排序').selectOption('total');
    assert.match(await panel.locator('.action').first().textContent(), /review-change/u);
    await panel.locator('.group-rail button').filter({ hasText: '研发' }).click();
    assert.equal(await panel.locator('.action').count(), 1);
    await panel.locator('.group-rail button').first().click();
    await button('新建 Action').click();
    const add = dialog('新建 Action');
    await add.getByLabel('名称').fill('custom');
    await add.getByLabel('描述').fill('临时测试');
    await add.getByLabel('正文').fill('内容 {{args}}');
    await add.getByLabel('置顶').check();
    await button('保存').click();
    await ready();
    assert.ok((await store.readState()).entries.custom.pinned);
    await button('切换模式 custom').click();
    await button('切换为 Skill').click();
    await ready();
    assert.equal((await store.readState()).entries.custom.mode, 'skill');
    await button('取消置顶 custom').click();
    await ready();
    assert.equal((await store.readState()).entries.custom.pinned, false);
    const custom = panel.locator('.action').filter({ hasText: 'custom' });
    await custom.click();
    await dialog('编辑 Action').getByLabel('参数提示').fill('项目');
    await button('保存').click();
    await ready();
    assert.equal((await store.readState()).entries.custom.argsHint, '项目');
    await custom.click();
    await button('删除').click();
    await button('确认删除').click();
    await ready();
    assert.equal(await custom.count(), 0);

    // A directory containing two skills, an unrelated sibling and hidden files.
    const source = path.join(tmp, 'portable');
    for (const name of ['demo-doc', 'demo-review']) {
      const dir = path.join(source, name);
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, 'SKILL.md'), '---\nname: ' + name + '\ndescription: Example\n---\n\nDemo prompt.\n');
      await fs.writeFile(path.join(dir, 'guide.md'), 'sample');
      await fs.writeFile(path.join(dir, '.env'), 'ignored');
    }
    await fs.writeFile(path.join(source, 'unrelated.txt'), 'ignored');
    await panel.locator('input[webkitdirectory]').setInputFiles(source);
    const preview = dialog('导入预览');
    await preview.waitFor();
    assert.equal(await preview.locator('select').count(), 2);
    await preview.getByLabel('demo-doc').selectOption('create-skill');
    await button('确认导入').click();
    await ready();
    const entries = (await store.readState()).entries;
    assert.equal(entries['demo-doc'].mode, 'skill');
    assert.equal(entries['demo-review'].mode, 'command');
    assert.deepEqual((await fs.readdir(path.join(store.libraryDir(), 'demo-doc'))).sort(), ['SKILL.md', 'guide.md']);
    await search.fill('demo-');
    await button('导出 ZIP').click();
    const list = dialog('导出 ZIP');
    assert.equal(await list.locator('input:checked').count(), 2);
    await list.getByText('清空').click();
    await list.getByLabel('搜索 Action').fill('demo-');
    await list.getByText('全选匹配项').click();
    await button('导出所选').click();
    const zip = await dialog('已导出 ZIP').locator('pre').textContent();
    await button('完成').click();
    const { items } = await previewZipBuffer(store, store.dataDir, await fs.readFile(zip));
    assert.deepEqual(items.map((i) => i.name).sort(), ['demo-doc', 'demo-review']);
    await panel.locator('input[type=file]:not([webkitdirectory])').setInputFiles(zip);
    await preview.waitFor();
    assert.deepEqual(await preview.locator('select').evaluateAll((items) => items.map((i) => i.value)), ['skip', 'skip']);
    await button('取消').click();
    await button('设置').click();
    await dialog('Action Hub 设置').getByLabel('插入附件后关闭快速选择').uncheck();
    await button('保存设置').click();
    await ready();
    for (const name of ['demo-doc', 'demo-review']) await store.remove(name);
  } finally {
    await page.close();
  }

  // Both message types are intercepted by our fixture, never sent to a user.
  const { page: chat, panel: view } = await host({ native: true, draft: true, width: 820, height: 620 });
  try {
    await view.locator('.quick-launch').click();
    const modal = chat.frameLocator('iframe[name=modal]');
    await modal.getByRole('button', { name: '项目范围' }).click();
    await modal.locator('.ah-scope').waitFor();
    await modal.getByRole('button', { name: '返回快速选择' }).click();
    const query = modal.getByLabel('搜索 Action');
    const entry = modal.getByRole('option').filter({ hasText: 'draft-pr' });
    await entry.hover();
    await modal.locator('pre').filter({ hasText: '起草说明。' }).waitFor();
    await entry.click();
    await modal.getByText('已加入草稿，尚未发送').waitFor();
    expectDraft('起草说明。', 'draft-pr');
    await query.fill('debug-log');
    await query.press('Tab');
    await modal.getByText('已加入草稿，尚未发送').waitFor();
    expectDraft('分析', 'debug-log');
    await query.press('Shift+Tab');
    const args = modal.getByLabel('参数');
    assert.ok(await args.evaluate((el) => el === document.activeElement));
    await args.fill('test');
    await args.press('Control+Enter');
    await chat.locator('iframe[name=modal]').waitFor({ state: 'detached' });
    expectDraft('分析 test', 'debug-log', true);
    await view.locator('.action').filter({ hasText: 'debug-log' }).click();
    await view.getByRole('button', { name: '直接发送' }).click();
    await view.locator('dialog').waitFor({ state: 'detached' });
    expectDraft('分析', 'debug-log', true);
  } finally {
    await chat.close();
  }
}
