# Action Hub for ChatGPT Desktop

本地 stdio MCP 适配器。完整的安装步骤、操作截图和项目规则见[使用指南](../../docs/chatgpt.md)。

## 使用

- 在会话侧面板点 **快速选择**，按名称、描述或正文搜索。悬停预览，单击或按 `Enter` 插入带名称的附件，继续编辑草稿。只有显式点 **直接发送** 或按 `Ctrl+Enter` / `⌘+Enter` 才立即发送。
- 会话面板获得焦点后，`Alt+A` 打开快速选择，`Ctrl+Alt+A` 切换管理页。在搜索框按 `Alt+R` 切换正则。快捷键只在插件内生效。
- 管理页支持按模式、分组筛选，按名称、时间或使用次数排序。可置顶、复制模板、切换模式、编辑分组成员和子组、连续配置多个项目。管理页可导入单个 `SKILL.md`、一个或多个 Skill 目录及 ZIP，也可勾选导出。文件夹导入最多 2,048 个文件，合计不超过 16 MiB。ZIP 上限为 16 MiB。
- 项目规则按 ChatGPT 项目 ID 保存。未配置的项目继承全局分组和新项目默认分组，已保存的空规则优先。无项目时只继承全局分组。面板自动显示项目名，草稿显示「未识别项目」时可临时选择。模型每次调用都按会话所属项目重新检查 Skill 的可用性。

## 开发

仓库根目录下的开发命令如下。

```powershell
npm ci
npm run build:chatgpt
npm run test:chatgpt
npm run smoke --workspace chatgpt-action-hub
```

`dist/` 是本地市场实际安装的完整插件，包含兼容清单、MCP 配置、离线 UI、打包后的服务和依赖声明。修改源码后重新构建，同步提交产物。

- `server/index.js` 注册 MCP 工具、两个 UI 入口和同一服务下的弹窗资源。
- `plugin.json` 声明同步 `SessionStart`。审阅信任后，Codex 通过 `server.mjs session-start` 调用 `server/session-start.js`。它用会话 ID 和工作目录复用项目过滤，从只读索引生成首轮清单，无需等待 MCP 启动。可用范围和使用次数仍由 MCP 读取时核对。
- `server/catalog.js` 调用共享 core。管理页可读取整个共享库，会话面板只返回当前范围内的条目，二者都通过 app 专用工具的 `_meta` 返回数据。模型工具只允许列出可用 Skill、读取其正文和小型文本资源。
- `server/builtin.js` 合并只读的 `builtin-actions/action-import-assistant/SKILL.md` 和共享元数据。`server/imports.js` 为管理页与本地导入命令提供相同的预览、冲突检查和写入逻辑。可本地运行 `node packages/chatgpt/dist/server.mjs import-preview <绝对路径>` 和 `node packages/chatgpt/dist/server.mjs import-apply <绝对路径> <key>=create-command`。未指定项跳过，覆盖已有内容需显式指定 `<key>=update`。这些命令没有注册为 MCP 工具。
- `server/projects.js` 和 `server/app-server.js` 查询本机项目元数据，按项目 ID 保存独立范围。`server/preferences.js` 处理本机界面设置。二者都存放在 `$CODEX_HOME/action-hub/` 下。
- Windows 构建使用系统 .NET Framework 4 的 `csc.exe` 将 `server/ComposerProject.cs` 编译为 `dist/ComposerProject.exe`。新草稿可能只有共享的临时会话 ID。此时 `server/composer.js` 将候选项目控件的完整辅助功能标签传给本地程序，程序仅返回前台桌面窗口唯一匹配的标签序号。没有结果时沿用工作目录匹配。其他平台不运行此程序。
- `bridge.js` 处理 MCP Apps 握手、弹窗请求、附件插入、显式发送和下载。`ui/picker.js` 供宿主弹窗和面板内选择器共用。`ui/library.js`、`ui/management.js` 负责列表与编辑、导入和导出。`ui/scopes.js` 用 core 的选择规则预览各项目的有效范围。
- 可选的 `npm run smoke:picker --workspace chatgpt-action-hub` 需要本地安装 Playwright 和 Chromium，可用 `CHROMIUM_PATH` 指定浏览器。脚本在隔离的 Chromium 页面里模拟宿主，加载实际打包资源并调用独立的 MCP 服务，验证两种弹窗、键盘操作、附件标题与内容、手动复制。
- `scripts/smoke-codex.mjs` 需要 PATH 中的 Codex。脚本在临时用户目录中安装插件，以本地回环地址模拟模型响应，验证目录会话首次发言前后的自动识别、模型可见范围、会话移动、解除绑定和外部模式变更。不使用真实账号或个人共享库。

开发时使用 `plugin.json` 和 `mcp.json` 作为构建输入。生成的 `.codex-plugin/plugin.json` 和 `.mcp.json` 使用兼容格式，以便透传 `CODEX_HOME` 与 `ACTION_HUB_HOME`。构建脚本将 `server/launch.mjs` 嵌入启动参数，保留会话工作目录。入口只加载[插件缓存](https://developers.openai.com/plugins/build/plugins)中与市场、名称、版本对应的服务，兼容版本号目录与 `local` 目录。更改市场名称后需要重新构建。
