// Optional browser check. Load the shipped HTML from the real MCP server,
// with a minimal host for the two display paths. No account or user library.
import assert from 'node:assert/strict';
import { promises as fs } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';
import { createStore, writeProjectScope } from 'action-hub';
import { smokeScopes } from './smoke-scopes.mjs';
import { smokeLibrary } from './smoke-library.mjs';

const { chromium } = createRequire(import.meta.url)('playwright');
const dist = fileURLToPath(new URL('../dist/', import.meta.url));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH });
const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'action-hub-picker-'));
const store = createStore({ dataDir: path.join(tmp, 'library') });
const home = path.join(tmp, 'codex');
const client = new Client({ name: 'picker-test', version: '1' });
const errors = [];
const messages = [];
const opened = [];
const review = '请审查当前分支的改动，重点检查 {{args}}。\n\n按严重程度列出问题，标注文件和行号，并给出可复现的验证步骤。';

// Inspect the actual ui/message after the SDK has serialized the content block.
function expectDraft(text, title, send = false) {
  assert.equal(messages.length, 1);
  const message = messages.shift();
  assert.equal(message.role, 'user');
  assert.deepEqual(message._meta['openai/message'], { target: 'active', send });
  assert.deepEqual(message.content, [{ type: 'text', text, _meta: { 'openai/title': title } }]);
}

async function expectAttachmentOnly(view) {
  assert.deepEqual(await view.getByRole('button', { name: /^插入/u }).allTextContents(), ['插入附件']);
}

async function seed() {
  const group = await store.createGroup('研发');
  const create = (name, description, prompt, options) => store.create({
    name, description, prompt, groups: ['common'], mode: 'command', ...options,
  });
  await create('review-change', '审查当前改动，指出风险和缺失的测试', review,
    { pinned: true, groups: [group.id], argsHint: '本次审查的重点' });
  await create('debug-log', '定位日志中首次出现的错误', '分析 {{args}}', { mode: 'skill' });
  await create('draft-pr', '整理变更说明和验证清单', '起草说明。');
  await create('explain-code', '梳理调用链和数据流', '解释 {{args}}', { mode: 'skill' });
  await create('plan-tests', '根据改动列出边界情况', '设计测试。');
  await create('summarize', '提取结论和待办事项', '总结。');
  await create('hidden', '其他项目', '不可见', { groups: [] });
  await writeProjectScope(path.join(home, 'action-hub', 'projects', 'demo.json'), { label: 'Orbit', groups: [group.id] });
  await writeProjectScope(path.join(home, 'action-hub', 'projects', 'lunar.json'), { label: 'Luna', groups: [] });
}

async function host({ native, draft, width, height, theme = 'light', surface = 'palette' }) {
  const page = await browser.newPage({ viewport: { width, height } });
  let projectId = 'demo';
  page.setDefaultTimeout(5000);
  page.on('pageerror', (error) => errors.push(error.message));
  const read = async (uri) => (await client.readResource({ uri })).contents[0].text;
  const { tools } = await client.listTools();
  const uri = tools.find((tool) => tool.name === 'action_hub_' + surface)._meta.ui.resourceUri;
  await page.exposeFunction('openModal', async (options) => {
    opened.push(options);
    return read(options.template);
  });
  await page.exposeFunction('respond', async ({ method, params }) => {
    if (method === 'ui/initialize') return {
      protocolVersion: '2026-01-26', hostInfo: { name: 'fixture', version: '1' },
      hostCapabilities: { serverTools: {}, message: { text: {} }, experimental: draft ? { 'openai/message': {} } : {} },
      hostContext: { theme, displayMode: 'fullscreen' },
    };
    if (method === 'tools/call') return client.callTool({ ...params, _meta: { projectId } });
    if (method === 'ui/message') messages.push(params);
    return {};
  });
  await page.setContent('<style>body{margin:0}iframe{border:0;position:fixed;inset:0;width:100%;height:100%}</style>');
  await page.evaluate(({ native, html }) => {
    function frame(name, markup, script) {
      const frame = document.createElement('iframe');
      frame.name = name;
      frame.sandbox = 'allow-scripts';
      frame.srcdoc = markup.replace('<head>', '<head><script>' + script + '</script>');
      document.body.append(frame);
    }
    window.addEventListener('message', async ({ data, source }) => {
      if (data.open) {
        const modal = await window.openModal(data.open);
        frame('modal', modal, 'window.openai={view:{mode:"modal",params:' + JSON.stringify(data.open.params)
          + '},requestClose(){parent.postMessage({close:true},"*")}}');
      } else if (data.close) {
        document.querySelector('iframe[name=modal]').remove();
      } else if (data.jsonrpc === '2.0' && data.id != null) {
        const result = await window.respond(data);
        source.postMessage({ jsonrpc: '2.0', id: data.id, result }, '*');
      }
    });
    frame('panel', html, native ? 'window.openai={requestModal(open){parent.postMessage({open},"*")}}' : '');
  }, { native, html: await read(uri) });
  const panel = page.frameLocator('iframe[name=panel]');
  await panel.locator('.filters').waitFor();
  async function switchProject(id) {
    projectId = id;
    await panel.getByRole('button', { name: '刷新', exact: true }).click();
    await panel.locator('#app:not([aria-busy]) .filters').waitFor();
  }
  return { page, panel, switchProject };
}

async function screenshot(page, name) {
  if (!process.env.PICKER_SCREENSHOTS) return;
  await page.screenshot({ path: path.join(process.env.PICKER_SCREENSHOTS, name + '.png') });
}

try {
  await seed();
  await client.connect(new StdioClientTransport({
    command: process.execPath, args: ['./server.mjs'], cwd: dist,
    env: { ACTION_HUB_HOME: store.dataDir, CODEX_HOME: home, PATH: tmp },
  }));
  {
    const { page, panel, switchProject } = await host({ native: true, draft: true, width: 820, height: 570 });
    assert.equal(await panel.locator('.project .grow').textContent(), 'Orbit');
    assert.equal(await panel.locator('.project select').count(), 0);
    assert.equal(await panel.getByRole('button', { name: '选择项目' }).count(), 0);
    await panel.locator('.quick-launch').click();
    const picker = page.frameLocator('iframe[name=modal]');
    const search = picker.getByRole('combobox', { name: '搜索 Action' });
    await picker.locator('pre').filter({ hasText: '{{args}}' }).waitFor();
    await expectAttachmentOnly(picker);
    assert.equal(await picker.getByRole('listbox').getByRole('option').count(), 7);
    assert.equal(await search.evaluate((el) => el === document.activeElement), true);
    await screenshot(page, 'chatgpt-picker');
    await search.press('ArrowDown');
    assert.equal(await picker.locator('[aria-selected=true] .grow').textContent(), 'debug-log');
    await search.press('ArrowUp');
    const args = picker.getByLabel('参数');
    await args.fill('项目范围');
    await search.fill('debug');
    assert.equal(await args.inputValue(), '');
    await search.fill('审查  REVIEW');
    assert.equal(await args.inputValue(), '项目范围');
    await args.press('Shift+Enter');
    await args.press('Enter');
    await page.locator('iframe[name=modal]').waitFor({ state: 'detached' });
    expectDraft(review.replace('{{args}}', '项目范围'), 'review-change');
    assert.equal((await store.readState()).entries['review-change'].usage.count, 1);
    await switchProject(null);
    assert.equal(await panel.locator('.project .grow').textContent(), '全局');
    await panel.getByLabel('搜索 Action').fill('debug');
    await panel.locator('.quick-launch').click();
    await picker.locator('pre').filter({ hasText: '分析' }).waitFor();
    assert.deepEqual(opened[1].params, { projectId: '', query: 'debug', mode: '', group: '' });
    assert.equal(await picker.locator('.picker-project').textContent(), '全局');
    assert.equal(await search.inputValue(), 'debug');
    await search.fill('');
    assert.equal(await picker.getByRole('listbox').getByRole('option').count(), 6);
    await search.press('Escape');
    await page.locator('iframe[name=modal]').waitFor({ state: 'detached' });
    await switchProject(undefined);
    assert.equal(await panel.locator('.project .grow').textContent(), '未识别项目');
    await panel.getByRole('button', { name: '选择项目' }).click();
    const selection = panel.getByRole('dialog', { name: '选择项目' });
    await selection.getByLabel('项目', { exact: true }).selectOption('demo');
    await selection.getByRole('button', { name: '确定' }).click();
    await panel.getByRole('button', { name: '重新选择' }).waitFor();
    await panel.getByLabel('搜索 Action').fill('review-change');
    await panel.locator('.quick-launch').click();
    await picker.locator('pre').filter({ hasText: '{{args}}' }).waitFor();
    assert.equal(opened.at(-1).params.projectId, 'demo');
    assert.equal(await picker.locator('.picker-project').textContent(), 'Orbit');
    await search.press('Escape');
    await page.locator('iframe[name=modal]').waitFor({ state: 'detached' });
    await switchProject(undefined);
    assert.equal(await panel.locator('.project .grow').textContent(), '未识别项目');
    assert.equal(await panel.locator('.action .title').filter({ hasText: 'review-change' }).count(), 0);
    await page.close();
  }
  {
    const { page, panel } = await host({ native: false, draft: false, width: 360, height: 760 });
    await screenshot(page, 'chatgpt-palette');
    await panel.getByLabel('搜索 Action').press('Alt+a');
    const picker = panel.locator('dialog.picker-shell');
    await picker.locator('pre').filter({ hasText: '{{args}}' }).waitFor();
    await screenshot(page, 'fallback');
    const search = picker.getByLabel('搜索 Action');
    await search.fill('missing');
    assert.equal(await picker.getByRole('button', { name: '插入附件' }).isDisabled(), true);
    await search.fill('review');
    await search.press('Enter');
    const copy = picker.getByRole('dialog', { name: '手动复制' });
    assert.equal(await copy.locator('textarea').inputValue(), review.replace('{{args}}', ''));
    await copy.getByText('取消').click();
    await search.press('Escape');
    await picker.waitFor({ state: 'detached' });
    assert.equal(messages.length, 0);
    assert.equal((await store.readState()).entries['review-change'].usage.count, 1);
    await page.close();
  }
  {
    const { page, panel } = await host({ native: false, draft: true, width: 320, height: 540, theme: 'dark' });
    await panel.locator('.quick-launch').click();
    const picker = panel.locator('dialog.picker-shell');
    await picker.getByLabel('模式').selectOption('skill');
    await picker.locator('pre').filter({ hasText: '分析' }).waitFor();
    const args = await picker.getByLabel('参数').boundingBox();
    const footer = await picker.locator('.picker-foot').boundingBox();
    assert.ok(args.y + args.height <= footer.y && footer.y + footer.height <= 540);
    await screenshot(page, 'dark');
    await picker.getByLabel('搜索 Action').press('Enter');
    await picker.waitFor({ state: 'detached' });
    expectDraft('分析', 'debug-log');
    await page.close();
  }
  {
    const { page, panel } = await host({ native: true, draft: true, width: 820, height: 570 });
    await panel.getByLabel('搜索 Action').fill('导入助手');
    await panel.locator('.quick-launch').click();
    const picker = page.frameLocator('iframe[name=modal]');
    await picker.locator('pre').filter({ hasText: 'import-preview' }).waitFor();
    assert.equal(await picker.locator('.picker-preview .badge').textContent(), '内置 Command');
    const template = await picker.locator('pre').textContent();
    const text = '整理为命令，保留 {{date}}、{{input}} 和 $ARGUMENTS';
    await picker.getByLabel('参数').fill(text);
    await screenshot(page, 'chatgpt-import-assistant');
    await picker.getByLabel('参数').press('Enter');
    await page.locator('iframe[name=modal]').waitFor({ state: 'detached' });
    expectDraft(template.replace('{{args}}', () => text), 'action-import-assistant');
    assert.equal((await store.readState()).entries['action-import-assistant'].usage.count, 1);
    await page.close();
  }
  {
    const { page, panel } = await host({ native: false, draft: true, width: 360, height: 760 });
    await panel.getByLabel('搜索 Action').fill('review-change');
    await panel.locator('.quick-launch').click();
    const picker = panel.locator('dialog.picker-shell');
    await picker.getByLabel('参数').fill('快速选择');
    await expectAttachmentOnly(picker);
    await picker.getByRole('button', { name: '插入附件' }).click();
    await picker.waitFor({ state: 'detached' });
    expectDraft(review.replace('{{args}}', '快速选择'), 'review-change');
    await panel.locator('.action').filter({ hasText: 'review-change' }).click();
    const detail = panel.getByRole('dialog', { name: 'review-change' });
    await detail.getByLabel('参数').fill('单项预览');
    await expectAttachmentOnly(detail);
    await detail.getByRole('button', { name: '插入附件' }).click();
    await detail.waitFor({ state: 'detached' });
    expectDraft(review.replace('{{args}}', '单项预览'), 'review-change');
    assert.equal((await store.readState()).entries['review-change'].usage.count, 3);
    await page.close();
  }
  {
    const { page, panel } = await host({ surface: 'management', width: 820, height: 670 });
    await panel.getByLabel('搜索 Action').fill('action-import-assistant');
    await panel.locator('.action').click();
    const detail = panel.getByRole('dialog', { name: '内置 Command' });
    await detail.locator('pre').filter({ hasText: 'import-apply' }).waitFor();
    assert.equal(await detail.locator('textarea, select, input:not([type=checkbox])').count(), 0);
    assert.equal(await detail.getByText('删除').count(), 0);
    await detail.getByLabel('Common').check();
    await detail.getByText('保存分组').click();
    await detail.waitFor({ state: 'detached' });
    assert.deepEqual((await store.readState()).entries['action-import-assistant'].groups, ['common']);
    await page.close();
  }
  await smokeLibrary({ host, screenshot, store, tmp, expectDraft });
  await smokeScopes({ host, screenshot, store, home });
  assert.deepEqual(errors, []);
  console.log('PASS: picker, project scopes, group drafts, management, folder and ZIP import, selected export, settings, attachments and explicit send');
} finally {
  await browser.close();
  await client.close();
  await fs.rm(tmp, { recursive: true, force: true, maxRetries: 3 });
}
