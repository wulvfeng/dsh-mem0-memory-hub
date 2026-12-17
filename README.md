# dsh-mem0

> 为 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）接入 [mem0](https://github.com/mem0ai/mem0) 的长期记忆插件：**会话 / 项目 / 全局三层记忆**、**按会话定制的助手人设与指令**、以及一个**侧边栏「记忆」管理面板**。

对话里说过的事实、偏好和决定，会在后台被自动提炼成记忆；下次会话、换个项目也能自然想起。所有记忆数据都留在你本机，不上传。

![记忆面板：助理卡片与记忆列表](plugin/docs/preview.svg)

---

## 特性

- **三层记忆，互不串味**：`session`（本会话）/ `project`（本项目所有会话）/ `global`（所有项目）。读取范围由服务端强制约束，跨项目需显式指定，模型无法绕过。
- **自动提炼**：后台每 45 秒扫描最近会话日志，把已结束的对话轮次提炼成记忆，无需手动保存；短问短答自动跳过。
- **关于谁**：`about=user`（关于用户的事实与偏好，走 LLM 提炼）/ `about=agent`（助手自己的笔记与工作状态，原文入库）。
- **按会话定制人设**：全局 → 项目 → 会话三层人设与指令叠加注入，改文件后当前会话约 10 秒内生效。
- **侧边栏面板**：总览全部记忆、管理专属助理、搜索高亮、行内编辑、批量提升层级、手动新建，适配深浅主题。
- **并发安全**：记忆工具由插件直接注册为宿主工具，每次调用都带调用方的会话 / 项目上下文，多会话并发不会串项目。
- **本地优先**：Qdrant 本地模式 + SQLite，无需 Docker；面板开窗直读磁盘快照（0ms），后台异步刷新（~80ms）。

---

## 兼容版本

| 组件 | 要求 |
|---|---|
| DeepSeek Harness | `^0.3.0-rc.1`（DSH 3.0）；提供 `locale/*.json`、`icon.svg`、`docs/` 展示元数据 |
| Node（DSH 自带运行时） | `^22.19.0 \|\| >=24.0.0` |
| Python | 3.10+（需安装 `mem0ai`、`zstandard`、`qdrant-client` 等，见[后端依赖](#后端依赖)） |
| mem0 | `mem0ai 2.2.1` |
| Embedder | 任意 OpenAI 兼容的 embedding 端点（示例用 `bge-m3`，1024 维，多语言） |
| LLM | 任意 OpenAI 兼容的 chat 端点（用于记忆事实提炼） |
| 向量库 | Qdrant 本地模式（`data/qdrant`，无需 Docker） |
| 历史库 | SQLite（`data/history.db`） |

---

## 架构

```
┌──────────────────────────── DeepSeek Harness ────────────────────────────┐
│                                                                          │
│  ┌──────────────────────┐        ┌────────────────────────────────────┐  │
│  │  Agent / 模型         │  tool  │  plugin/index.js（宿主插件）        │  │
│  │  memory_* 四个工具 ◄──┼────────┤  · 注册工具，带 session/cwd 上下文  │  │
│  │                      │        │  · 会话创建/每步注入分层人设        │  │
│  └──────────────────────┘        │  · 挂 /mem0/api/* 管理接口          │  │
│                                  │  · 写 live/<session>.json 供后端识别│  │
│  ┌──────────────────────┐        └───────────────┬────────────────────┘  │
│  │  侧边栏「记忆」面板   │  /mem0/api/*           │ 127.0.0.1:8799        │
│  │  plugin/client.cjs   │◄───────────────────────┼──────────────────┐    │
│  └──────────────────────┘                        │                  │    │
└──────────────────────────────────────────────────┼──────────────────┼────┘
                                                   ▼                  ▼
                       ┌─────────────────────────────────────────────────────┐
                       │  Python 回环服务  server/mem0_mcp_server.py          │
                       │  · HTTP 读写 /tools/*  · sweeper 线程  · 面板数据    │
                       │                    ▼                                 │
                       │  mem0 + Qdrant（本地） + SQLite history              │
                       └─────────────────────────────────────────────────────┘
```

**为什么不走 MCP？** DSH 的 MCP 进程在整个 profile 里只有一个，无法知道是哪个会话在调用。而宿主工具的执行函数能拿到调用它的 Agent（`exec.agent.session.header`），从而拿到准确的会话 id 和工作目录。记忆工具因此由插件直接注册，Python 进程只做回环 HTTP 服务 + 自动提炼，不承载工具本身。

---

## 安装

> ⚠️ **先读这一节再动手。** 本仓库把「插件源码」和「Python 后端 / 安装脚本 / Skill」放在同一个仓库里，而 DSH 的 `dsh plugin add` 只安装**仓库根上的 npm 包**。因此安装分两步：**① 装插件包** + **② 准备 Python 后端**。

### 1）Python 后端：安装时自动装库（无需手动 pip）

插件包的 `postinstall` 会在安装时自动把 Python 依赖装进 `<安装目录>/pylibs/`（`plugin/setup.cjs`，零依赖脚本）：

- 自动挑解释器：优先 `MEM0_PYTHON` → 自带 `runtime/python/` → PATH 里的 `python`/`python3`（Windows 也试 `py`）；
- 用 `pip install --target <root>/pylibs -r requirements.txt` 安装 `mem0ai`/`zstandard`/`qdrant-client`/`openai`；
- **幂等**：`pylibs` 里已有 mem0 就跳过；**失败不阻断安装**（只告警，退出码 0）；
- 离线或想自管时，设 `MEM0_SKIP_SETUP=1` 跳过；强制重装设 `MEM0_FORCE=1`。

运行时 `pythonPath` 同样会回退到系统 Python，所以**机器上只要装了 Python 3.10+ 即可，不必自带 `runtime/`**。要用自带解释器，放到 `runtime/python/` 即可。LLM/embedder 默认复用 DSH 当前模型（见[配置](#配置)）。

> **pnpm 安装脚本授权**：pnpm 10+ 默认不运行第三方包的安装脚本。若 postinstall 没跑（日志里没有 `[dsh-mem0 setup]`），在你的 profile 目录 `pnpm-workspace.yaml` 里放行后重装：
> ```yaml
> allowBuilds:
>   dsh-mem0: true
> ```
> DSH 首次安装失败时也会提示具体包名，照提示填入即可。

### 2）安装插件包

`dsh plugin --profile <name> add <source>` 本质是把 `<source>` 原样转发给 pnpm，并且**只安装仓库根上的 npm 包**。本仓库的**仓库根就已经是一个完整的 DSH 包**（根 `package.json` 声明 `main=plugin/index.js`、`dsh.bundle.patch`、`dsh.client`、`engines.dsh`，`files` 含 `plugin/` + `server/` + 依赖清单），因此一行命令即可装齐插件和后端。

**方式 A — 从 GitHub 一行安装（推荐）**

```bash
# 桌面版 profile
dsh plugin --profile desktop add github:wulvfeng/dsh-mem0-memory-hub

# Web 版 profile
dsh plugin --profile web add github:wulvfeng/dsh-mem0-memory-hub

# 固定 commit，可复现安装
dsh plugin --profile desktop add github:wulvfeng/dsh-mem0-memory-hub#<40位commit SHA>
```

安装时 `postinstall` 会自动装好 Python 依赖（见上一步）。包里同时含 `plugin/`（宿主插件 + 面板）和 `server/`（Python 后端），无需再拆仓库或指定子路径。

**方式 B — 本地目录安装（开发 / 自用）**

```bash
# 指向仓库根（根 package.json 即包清单）
dsh plugin --profile desktop add link:/absolute/path/to/dsh-mem0-memory-hub
```

用 `link:` 指向仓库根，改源码后重启 DSH 即生效。本机也可用 `install-to-dsh.ps1` 写入 profile 的 patch 片段（见下）。

> 说明：`plugin/package.json` 保留给「只 link 插件半部」的旧开发方式；公开分发与一行安装以**根 `package.json`** 为准。修改插件元数据（版本 / 依赖 / dsh 声明）时两处保持同步。

**方式 C — 发布到 npm 后安装**

```bash
dsh plugin --profile desktop add dsh-mem0
```

前提是已把本仓库作为 npm 包发布（根 `package.json` 已声明 `dsh.bundle.patch`）。

**安装后验证**（bundle 型需重启 DSH 才生效）：

```bash
dsh --profile desktop --dump-config | grep -B1 -A2 "dsh-mem0"
```

### 3）写入 profile patch 片段

记忆工具由插件注册，所以需要一个空的 `mcp-manager.servers` 避免旧的 MCP 条目干扰；自动提炼还需要挂一个 Stop hook。这些由安装脚本追加到 profile 的 `cordis.patch.yml`：

```powershell
# 普通 PowerShell 窗口运行（DSH 工具沙箱通常不能写 ~/.dsh）
powershell -ExecutionPolicy Bypass -File .\install-to-dsh.ps1 -ProfilePath "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"
```

脚本会先备份再追加（幂等，靠 `# mem0` 标记去重），对应 `patch-block.yml` 与 `patch-hook.yml` 两个片段。若你不需要 hook，可加 `-SkipHook`；不需要空 MCP 块则加 `-SkipMcp`。

---

## 配置

### 后端：默认复用 DSH 的模型配置（零配置）

**不需要单独配置 LLM。** 后端启动时会自动读取你在 DSH 里已经配好的当前模型：

- 从 `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 读 `agent-default-model`（当前 provider/model）和 `llm-pi-ai.providers`（`baseURL` / `apiKeyEnv`）；
- 密钥从 `<DSH_HOME>/.credentials.yaml` 的 `refs` 中按 `apiKeyEnv` 取出（走环境变量，不落盘到本插件）；
- embedder 默认继承同一个兼容端点、模型 `bge-m3`、1024 维。

即 mem0 的事实提炼与向量化，用的就是你 DSH 界面里选的那个模型/网关。换 DSH 模型后重启 DSH 即生效。

想单独覆盖时，用下面这些**环境变量**（都可选；`server/dsh_llm.py` 负责读取，零第三方依赖）：

| 环境变量 | 作用 | 默认来源 |
|---|---|---|
| `MEM0_LLM_PROVIDER` / `MEM0_LLM_MODEL` | 指定 provider / 模型 id | DSH `agent-default-model` |
| `MEM0_LLM_BASE_URL` | chat 端点 | DSH provider `baseURL` |
| `MEM0_LLM_API_KEY` | chat 密钥 | DSH `apiKeyEnv` → `.credentials.yaml` |
| `MEM0_EMBED_BASE_URL` | embedding 端点 | 同 chat 端点 |
| `MEM0_EMBED_MODEL` | embedding 模型 | `bge-m3` |
| `MEM0_EMBED_API_KEY` | embedding 密钥 | 同 chat 密钥 |
| `MEM0_EMBED_DIMS` | 向量维度 | `1024` |

> ⚠️ **embedder 注意**：DSH 通常只配 chat 模型。embedder 默认复用同一个 OpenAI 兼容端点的 `/embeddings` 路径——多数网关支持，但**少数只做 chat 的端点不支持 embedding**。若报 embedding 错误，用 `MEM0_EMBED_BASE_URL` + `MEM0_EMBED_MODEL` + `MEM0_EMBED_API_KEY` 指向一个专门的 embedding 服务即可。`embedding_dims` 必须与模型实际维度一致，否则 Qdrant 写入失败。

`server/mem0_config.json` 只保留向量库与生成参数，`llm` / `embedder` 带 `"use_dsh": true`（缺省即 true）：显式写在该文件里的值优先，否则由 DSH 配置补齐。文件里不含任何密钥或内网地址。

### 插件设置（面板右侧 ⚙）

`plugin/index.js` 的 `Config`（Schemastery）支持以下字段，均可留空走自动推导：

| 字段 | 含义 | 默认 |
|---|---|---|
| `home` | DSH 家目录 | `$DSH_HOME` 或 `~/.dsh` |
| `root` | 插件安装目录（定位 `server/` 与 `runtime/`） | 从插件自身位置向上查找（见 `resolveRoot()`） |
| `pythonPath` | Python 解释器路径 | `<root>/runtime/python/python.exe` |
| `serverPath` | 后端脚本路径 | `<root>/server/mem0_mcp_server.py` |
| `userId` | mem0 用户 id | 后端按 DSH 匿名 id / `$MEM0_USER_ID` 推导 |

---

## 使用

### 记忆工具（模型可直接调用）

| 工具 | 作用 |
|---|---|
| `memory_search(query, scope?, about?, limit?)` | 语义检索记忆；默认读本会话 + 本项目 + 全局 |
| `memory_list(scope?, about?, limit?)` | 按时间列出记忆 |
| `memory_add(text, scope?, about?)` | 新增一条记忆 |
| `memory_delete(memory_id)` | 按 id 删除一条记忆 |

会话上下文（session / project）由宿主自动注入，**无需手动传 session 参数**。

### 侧边栏「记忆」面板

- **📚 全部记忆**：按 全局 / 项目 / 会话 层级折叠；搜索高亮、行内编辑、复制、删除、单条提升层级。
- **🤖 会话助理**：只展示已定制人设的会话；可看人设摘要、活跃状态、直接编辑。
- **新建 / 批量**：手动新增（可选层级与关于谁）；多选后悬浮操作条支持批量提升为项目级 / 全局 / 删除。
- **设置 ⚙**：按「项目 → 会话」配置人设、指令、关于我 / 关于助手的记忆，以及自动提炼开关、会话删除策略、全量回填等。

人设文件位置：

| 层 | 文件 |
|---|---|
| 全局 | `%DSH_HOME%\mem0\persona.global.md` |
| 项目 | `<项目>\.dsh\persona.md` |
| 会话 | `%DSH_HOME%\mem0\persona\<session-id>.md` |
| 会话指令 | `%DSH_HOME%\mem0\instructions\<session-id>.md` |

改动后当前会话立即生效（插件每 10 秒比对文件 hash，变化则注入一条 `[settings updated]`）。

### 命令行

```powershell
mem0.cmd stats                                   # 统计
mem0.cmd ls [--project X] [--session ID] [--about user|agent]
mem0.cmd show <id>                               # 单条详情 + 历史
mem0.cmd set <id> --text "…" [--scope project]
mem0.cmd add "…" [--scope session|project|global] [--about user|agent]
mem0.cmd rm --project X --yes | rm --session ID --yes
mem0.cmd promote --session ID --to project --yes
mem0.cmd expire --source sweep --days 30 --yes
mem0.cmd dedupe --threshold 0.95 [--yes]
mem0.cmd backfill [--days 7] [--max-turns N]
mem0.cmd gc [--grace 60] [--policy delete|delete-all|promote|keep] [--yes]
mem0.cmd sessions | titles --ids a,b | panel | ingest --session ID
mem0.cmd export data\backup.json | import data\backup.json
```

### HTTP API

回环服务（`127.0.0.1`，端口写在 `data/http-port.txt`，默认 8799）：

- 内置只读：`GET /health`、`GET /panel`、`GET /list?...`
- 管理接口挂在 DSH web 服务的 `/mem0/api/*`：`panel` / `list` / `sessions` / `current` / `backfill/status`，以及 `POST add` / `delete` / `set` / `batch` / `persona` / `session-config` / `settings` / `gc` / `ingest` / `backfill`。

---

## 记忆模型

### 三层作用域

| scope | 可见范围 | 典型内容 |
|---|---|---|
| `session` | 仅本会话 | 自动提炼的对话上下文、临时决定 |
| `project` | 本项目所有会话 | 项目约定、路径、决定、踩坑 |
| `global` | 所有项目 | 身份、语言、机器 / 账号等通用事实 |

### 「关于谁」

- `about=user`（默认）：关于用户的事实、偏好、习惯，走 LLM 提炼。
- `about=agent`：助手自己的笔记、决定、工作状态，原文入库不改写。

### 读取规则（服务端强制）

| scope 参数 | 实际读取 |
|---|---|
| `auto`（默认） | 本会话 + 本项目 + 全局 |
| `project` | 本项目共享记忆 |
| `session` | 仅本会话 |
| `global` | 仅全局 |
| `all` | **本项目所有会话** + 全局（不是全库） |

要读另一个项目，须显式传 `project="<项目名>"`，此时不会混入当前会话记忆。该规则由后端 `_scopes_for()` 强制执行。

### 自动提炼

- sweeper 线程每 45 秒扫描最近会话日志，每次最多 3 轮。
- 轮次结束（`turn/end`）后入库；日志 20 秒无更新则把未闭合的最后一轮也入库。
- 门槛：用户消息 ≥ 8 字 **或** 助手回复 ≥ 100 字；短问短答不入库。
- 回填进行时只处理最新会话，避免与回填抢占 Qdrant 锁。

### 会话删除策略

检测到会话被删除 / 归档后，按其会话级记忆执行：

| 策略 | 行为 |
|---|---|
| `delete`（默认） | 删会话级记忆，保留已提升的 |
| `delete-all` | 连提升为项目级的也删 |
| `promote` | 不删，改为项目级保留知识 |
| `keep` | 什么都不删，只是不再列出 |

gc 有 60 秒宽限期；面板加载会触发一次（60 秒限流）。

---

## 目录结构

```
dsh-mem0-memory-hub/
├── package.json                  # ★ 权威 DSH 包清单（一行安装用），main→plugin/index.js
├── LICENSE                       # MIT
├── requirements.txt              # Python 依赖清单（随包分发）
├── plugin/                       # 插件源码（宿主 + 客户端面板）
│   ├── package.json              # 旧开发方式用：只 link 插件半部（与根清单保持同步）
│   ├── index.js                  # 宿主插件：工具注册、人设注入、/mem0/api、活跃会话
│   ├── client.cjs                # 侧边栏「记忆」面板（React bundle）
│   ├── setup.cjs                 # postinstall：安装时自动装 pylibs 依赖
│   ├── requirements.txt          # Python 依赖清单（随包分发）
│   ├── cordis.patch.yml          # 自动把插件插入 profile
│   ├── locale/                   # 插件展示元数据（zh / en）
│   ├── docs/                     # 详情页与预览图
│   ├── icon.svg
│   └── node_modules/             # 运行时依赖（已扁平化，随包分发）
├── server/
│   ├── mem0_mcp_server.py        # 回环 HTTP + 记忆实现 + sweeper
│   ├── mem0_autosave.py          # 会话日志解码 / 轮次提炼 / gc
│   ├── mem0_cli.py               # CLI + 面板数据装配
│   ├── dsh_llm.py                # 读取 DSH 的 LLM 配置（零依赖 YAML 子集解析）
│   ├── mem0_config.json          # use_dsh 开关 + 向量库配置（不含密钥）
│   └── selftest_isolation.py     # 隔离自测脚本
├── sitepatch/sitecustomize.py    # 让 pip 在受限沙箱中可写
├── skill/SKILL.md                # 给 agent 的记忆使用技能
├── AGENTS-workspace.md           # 工作区约定示例（可并入自己的 AGENTS.md）
├── install-to-dsh.ps1            # 安装脚本（写 profile patch 片段）
├── mem0.cmd / mem0-hook.cmd      # Windows 命令 / hook 入口
├── patch-block.yml / patch-hook.yml  # 备用 cordis 片段
└── README.md
```

> 仓库根 `package.json` 的 `files` 白名单只把 `plugin/` + `server/` + `skill/` + 依赖清单 + 文档打进 npm 包；`data/`（运行期数据）、`pylibs/`（postinstall 装出）、`runtime/`（可选自带 Python）都不进包。根 `requirements.txt` 与 `plugin/requirements.txt` 内容一致——前者留档，后者供包内 postinstall 读取。

---

## 已知限制

- Qdrant 本地模式同一时间只允许一个进程写；回填运行时 sweeper 会避让，CLI 写操作偶发「记忆库被占用」，重试即可。
- 宿主 / 客户端改动需要**重启 DSH** 才生效（客户端 bundle 只在启动时加载）。
- 新会话标题取日志里最后一个 `session/title` 事件；空会话回退显示「项目 · 时间」。
- 记忆读写每次会调用 LLM / embedding（约 2–5 秒）；批量写建议合并成一句。
- 不要存密钥、token、一次性任务细节、隐私，或能从文件 / git 直接读到的内容。

---

## 开源前检查清单

已完成（本版已处理）：

- [x] 移除 `mem0_config.json` 里的内网网关与密钥；LLM/embedder 默认复用 DSH 当前模型（见 `server/dsh_llm.py`）。
- [x] 清除全部开发者硬编码路径与用户名；`root` 由插件自身位置推导，`userId` 走 DSH 匿名 id，`patch-hook.yml` 改为占位示例。
- [x] Python 依赖改为安装时自动装库：`postinstall` → `setup.cjs` → `pip install --target pylibs`，无需手动 pip / 自带 `runtime/`。
- [x] 仓库根补齐权威 `package.json`（`files` 含 `plugin/`+`server/`），支持 `dsh plugin add github:…` 一行装齐插件与后端。
- [x] 补充 `LICENSE`（MIT）。

发布前请确认剩余事项：

- [x] 根 `package.json` 的 `repository.url` 与安装命令已填入 `wulvfeng`。
- [ ] 确认 `plugin/node_modules` 是否随包分发（当前为扁平化真实目录，解压即用；也可用 `pnpm install --prod` 重建）。
- [ ] 在 README/发布页提醒用户在 profile 的 `pnpm-workspace.yaml` 里加 `allowBuilds: { dsh-mem0: true }`，否则 pnpm 10+ 不跑 postinstall。
- [ ] 用干净环境按上面的安装步骤实测一遍，尤其确认后端能被定位、工具可用。

---

## 来源与许可

- [mem0](https://github.com/mem0ai/mem0) — Apache-2.0
- [DeepSeek Harness](https://github.com/deepseek-ai) — 插件宿主
- 本集成代码 — [MIT](LICENSE)。Note：`mem0ai` 依赖本身为 Apache-2.0，随包安装时遵循其各自许可证。
