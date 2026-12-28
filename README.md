# Action Hub

一套可移植的 Action 库，支持 DSH、Pi、OMP 和 ChatGPT Desktop 本地会话。

**Action** 就是一个标准 Agent Skill 目录：`SKILL.md` 加可选资源文件。同一个目录可以作为模型可调用的 **Skill**，也可以只作为用户主动调用的 **Command**。分组和全局分组保存在共享状态中；项目范围跟随各自 harness 的工作区，不写进 Skill 文件。

## 宣传视频

[Action Hub 宣传视频](docs/assets/action-hub-douyin-promo.mp4)

## 文档

| 文档 | 内容 |
| --- | --- |
| [docs/dsh.md](docs/dsh.md) | DSH 安装与功能 |
| [docs/pi.md](docs/pi.md) | Pi 安装与功能 |
| [docs/omp.md](docs/omp.md) | OMP 安装与功能 |
| [docs/chatgpt.md](docs/chatgpt.md) | ChatGPT Desktop 本地插件、快速选择、共享库管理和项目范围 |
| [docs/README.md](docs/README.md) | 文档索引、环境要求与公共 FAQ |
| [docs/architecture.md](docs/architecture.md) | 架构与存储归属 |
| [docs/adapter-contract.md](docs/adapter-contract.md) | 适配器契约 |

当前验证环境：

| Harness | 验证版本 |
| --- | --- |
| DSH | DSH Desktop 当前版本，默认 `desktop` profile |
| Pi | `@earendil-works/pi-coding-agent@1.4.0` |
| OMP | `omp@18.1.16` |
| ChatGPT Desktop 本地适配器 | Codex 0.179.0-alpha.5.1 隔离安装与 MCP 测试，界面在 Chromium 模拟宿主中验证 |

## 安装

### DSH

#### 方式一：DSH 插件市场（推荐）

在 DSH Desktop 的 **插件** 页搜索并安装 **Action Hub**。市场来源：

```text
github:AhaCrazy/action-hub#path:/packages/dsh
```

#### 方式二：npm（大陆网络推荐）

```powershell
dsh plugin --profile desktop add dsh-action-hub
```

npm 包名就是 `dsh-action-hub`，大陆镜像同步后无需访问 GitHub。

#### 方式三：命令行 GitHub 源

```powershell
dsh plugin --profile desktop add 'github:AhaCrazy/action-hub#path:/packages/dsh'
```

注意 PowerShell 下使用单引号，避免 `#` 被当成注释。

#### 方式四：GitHub Release 资产

如果插件市场或 Git 安装暂时不可用，也可以直接安装预构建资产：

```powershell
dsh plugin --profile desktop add https://github.com/AhaCrazy/action-hub/releases/latest/download/dsh-action-hub.tgz
```

如果 `dsh` 不在 PATH 中，使用 DSH 安装目录下的 CLI：

```powershell
& "<DSH 安装目录>\resources\runtime\cli\bin\dsh.cmd" `
  plugin --profile desktop add `
  https://github.com/AhaCrazy/action-hub/releases/latest/download/dsh-action-hub.tgz
```

如果你使用的是别的 profile，把 `desktop` 换成对应名称。

安装完成后重启 DSH，打开 Action Hub 页面，或按 `Alt+A`。

旧仓库 `AhaCrazy/dsh-action-hub` 已归档，不再更新；后续版本都在本仓库。

### Pi

npm：

```powershell
pi install npm:pi-action-hub
```

或从 GitHub：

```powershell
pi install git:github.com/AhaCrazy/action-hub
```

安装完成后重启 Pi，输入：

```text
/ah
```

或按 `Alt+A`。

### OMP

OMP 使用自己的插件安装器，同时兼容本包的 `pi` / `omp` manifest。

npm：

```powershell
omp plugin install pi-action-hub
```

或从 GitHub：

```powershell
omp plugin install git:github.com/AhaCrazy/action-hub
```

安装完成后重启 OMP，输入 `/ah`，或按 `Alt+Shift+A`。

OMP 默认把 `Alt+A` 绑定给内置 Agent Hub，所以 Action Hub 使用 `Alt+Shift+A` 作为面板快捷键。

更完整的安装与排查见 [docs/omp.md](docs/omp.md)。

### ChatGPT Desktop

确保 `node` 和 `codex` 在 PATH 中。在仓库根目录安装本地市场和插件。

```powershell
codex plugin marketplace add .
codex plugin add action-hub@action-hub-local
```

重启桌面客户端。在会话侧面板点 **Action Hub → 快速选择**，选中 Command 后按 `Enter`，再给草稿中的附件补充说明。只有点 **直接发送** 或按 `Ctrl+Enter` / `⌘+Enter` 才会立即发送。

会话面板获得焦点后，按 `Alt+A` 打开快速选择，按 `Ctrl+Alt+A` 切换管理页。也可从桌面侧栏的 **Action Hub** 直接管理共享库、分组和多个项目的可用范围。详见[安装、更新和使用说明](docs/chatgpt.md)。

## 第一次使用

新库默认有一个全局 `Common` 分组。DSH、Pi、OMP 和 ChatGPT Desktop 都自带只读的 `action-import-assistant` Command，用于整理并导入标准 Agent Skill。

- DSH：在 Action Hub 页面里导入一个标准 Skill 目录；
- Pi / OMP：使用 `/ah import <目录路径>` 导入。
- ChatGPT Desktop 在会话的 **快速选择** 里搜索「导入助手」，填写提示词或本地路径，插入草稿并发送。也可在管理页新建 Action，导入单个 `SKILL.md`、Skill 文件夹或 ZIP。导入后为新条目指定可用分组，或在 **项目范围** 单独启用。

导入后即可在面板里搜索、选择和插入 Action。

## 升级

### DSH

优先在 DSH 插件市场中点击更新；命令行方式先卸载再安装：

```powershell
dsh plugin --profile desktop remove dsh-action-hub
dsh plugin --profile desktop add 'github:AhaCrazy/action-hub#path:/packages/dsh'
```

### Pi

```powershell
pi install git:github.com/AhaCrazy/action-hub
```

如果更新没有生效：

```powershell
pi remove git:github.com/AhaCrazy/action-hub
pi install git:github.com/AhaCrazy/action-hub
```

### OMP

```powershell
omp plugin install git:github.com/AhaCrazy/action-hub --force
```

## 卸载

```powershell
# DSH
dsh plugin --profile desktop remove dsh-action-hub

# Pi
pi remove git:github.com/AhaCrazy/action-hub

# OMP
omp plugin uninstall action-hub-workspace

# ChatGPT Desktop
codex plugin remove action-hub@action-hub-local
codex plugin marketplace remove action-hub-local
```

## 数据

DSH、Pi、OMP 和 ChatGPT Desktop 默认共用 Action 库、分组和全局分组。

```text
C:\Users\<你>\.action-hub
  library\
    <skill-name>\
      SKILL.md
  state.json
```

`SKILL.md` 是可移植的 Skill 内容；`state.json` 保存共享的分组、全局分组和使用记录，不会进入导出包。

**项目范围不共享**，它跟随各自 harness 的工作区：

```text
DSH:
C:\Users\<你>\.dsh\action-hub\workspaces\<workspace-id>.json

Pi:
C:\Users\<你>\.pi\agent\sessions\<encoded-project-root>\action-hub\scope.json

OMP:
C:\Users\<你>\.omp\agent\sessions\<encoded-project-root>\action-hub\scope.json
（使用 --profile 时位于 .omp\profiles\<profile>\agent\sessions）

ChatGPT Desktop:
C:\Users\<你>\.codex\action-hub\projects\<project-id>.json
```

Pi 和 OMP 用项目根编码区分各自的 session 子目录。DSH 跟随工作区 ID。ChatGPT Desktop 优先按会话所属的项目 ID 匹配。四个平台可为同一个项目配置不同的范围。

ChatGPT Desktop 已识别且尚未配置的项目会继承全局分组和新项目默认分组。保存项目规则后，后续默认分组变更不会覆盖该项目。无项目时只继承全局分组。界面偏好单独保存到 `$CODEX_HOME/action-hub/preferences.json`。

旧版 DSH 插件的数据在：

```text
C:\Users\<你>\.dsh\dsh-action-hub
```

想沿用旧数据，需要把旧目录里的 `library` 和 `state.json` 复制到 `.action-hub`，或者在 DSH 配置里把 `dataDir` 指向旧目录。旧的项目范围会在 DSH 首次读取时迁移到 `.dsh\action-hub\workspaces`。

## 常见问题

### 安装后没有 `/ah` 或快捷键没反应

- 确认安装命令执行成功；
- 重启对应的 harness；
- Pi：`/ah`、`Alt+A`、`Ctrl+Alt+A`；
- OMP：`/ah` 或 `Alt+Shift+A`；`Alt+A` 是 OMP 内置的 Agent Hub；
- DSH：检查是否还有旧版 Action Hub 同时启用。新旧适配器使用相同的插件标识，只应保留一个。

### OMP 按 `Alt+A` 打开的是 Agent Hub

这是 OMP 自带界面，不是 Action Hub。使用 `/ah` 或 `Alt+Shift+A`。

### 面板是空的

- 新库默认没有用户 Action，先导入一个标准 Skill 目录；
- 检查当前工作区的项目范围是否屏蔽了所有分组 / Action；
- 检查管理界面显示的“数据目录”是否和另一个 harness 一致；
- 检查搜索词或正则是否过滤掉了所有项。

### DSH 安装后入口可见但没有 Action

这是正常的首次状态，先导入一个标准 Skill 目录。

### `pi install npm:pi-action-hub` 报 404

npm 包还没有发布。请使用本文档里的 Git 安装命令。

### 升级后行为没有变化

- Pi：先 `pi update --extensions`，仍不生效则 remove + install；
- OMP：`omp plugin install ... --force` 后重启；
- DSH：先卸载再安装，然后重启。

## 支持范围

- DSH：原生 Web UI、`Alt+A`、composer 插入、项目范围、Skill provider。
- Pi：原生 TUI 面板、`Alt+A`、`Ctrl+Alt+A` 管理界面、编辑器插入、Action / 分组 / 项目范围 / 导入导出管理、`resources_discover`。
- OMP：通过 Pi 兼容层加载同一扩展，提供 `/ah`、`Alt+Shift+A`、`Ctrl+Alt+A`、编辑器插入和项目范围；OMP 18.1.x 不触发 `resources_discover`，Skill 模式会投影到 `<项目>/.omp/skills` 供原生发现。
- ChatGPT Desktop 支持快速选择、附件草稿、显式直接发送、动态 Skill 发现、分组与多项目管理、按正文搜索和勾选导出。
- 其他 harness：可基于同一套核心继续增加适配器。

## 开发

开发、构建和发布说明见 [CONTRIBUTING.md](CONTRIBUTING.md)。

