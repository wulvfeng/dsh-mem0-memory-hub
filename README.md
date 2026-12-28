# dsh-mem0

> 为 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）接入 [mem0](https://github.com/mem0ai/mem0) 的长期记忆插件：**会话 / 项目 / 全局三层记忆**、**按会话定制的助手人设与指令**、以及一个**侧边栏「记忆」管理面板**。

对话里说过的事实、偏好和决定，会在后台被自动提炼成记忆；下次会话、换个项目也能自然想起。所有记忆数据都留在你本机，不上传。

![记忆面板：助理卡片与记忆列表](plugin/docs/preview.svg)

完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## 特性

- **三层记忆，互不串味**：`session`（本会话）/ `project`（本项目所有会话）/ `global`（所有项目）。读取范围由服务端强制约束，跨项目需显式指定，模型无法绕过。
- **自动提炼**：后台每 45 秒扫描最近会话日志，把已结束的对话轮次提炼成记忆，无需手动保存；短问短答自动跳过。
- **关于谁**：`about=user`（关于用户的事实与偏好，走 LLM 提炼）/ `about=agent`（助手自己的笔记与工作状态，原文入库）。
- **按会话定制人设**：全局 → 项目 → 会话三层人设与指令叠加注入，改文件后当前会话约 10 秒内生效。
- **侧边栏面板**：总览全部记忆、管理专属助理、搜索高亮、行内编辑、批量提升层级、手动新建，适配深浅主题。
- **并发安全**：记忆工具由插件直接注册为宿主工具，每次调用都带调用方的会话 / 项目上下文，多会话并发不会串项目。
- **本地优先**：Qdrant 本地模式 + SQLite，无需 Docker；面板开窗直读磁盘快照（0ms），后台异步刷新（~80ms）。
- **可切换存储后端**：默认 `wiki`（Markdown 文件 + SQLite FTS5 全文检索，**不需要 embedding 接口**）；需要语义检索时一行切回 `mem0`（Qdrant 向量库）。切换无需重启。

---

## 存储后端：wiki（默认）与 mem0

记忆存在哪儿是一个开关，两种后端提供同一套 `memory_*` 工具、同一套面板和 CLI。

| | `wiki`（默认） | `mem0` |
|---|---|---|
| 存储形态 | 每条记忆一个 Markdown 文件，可读可编辑可进 git | Qdrant 向量库 |
| 检索方式 | SQLite FTS5 `trigram` 全文检索（中文按子串匹配，CJK 一等公民） | embedding + 余弦相似度 |
| 需要 embedding 接口 | **不需要** | 需要 |
| 写入 / 检索耗时 | 毫秒级 | 约 2–5 秒（走一次网络） |
| 单进程写锁 | 无 | Qdrant 本地模式有，回填与 CLI 会抢锁 |
| 额外依赖 | `zstandard`（读 DSH 会话日志用；记忆读写本身只需标准库） | 再加上 `mem0ai`、`qdrant-client`、`openai` |
| 适用 | 偏好、决定、约定、路径这类短事实 | 需要模糊语义召回的长期知识 |

`wiki` 后端的目录结构（`<安装目录>/data/wiki/`，也可用 `MEM0_WIKI_DIR` 指到别处）：

```
data/wiki/
├── global/<memory-id>.md                    # 全局记忆
├── project/<项目>/<memory-id>.md            # 项目级记忆
├── session/<项目>/<会话>/<memory-id>.md      # 会话级记忆
├── queries/<日期>-<问题>-<短id>.md          # 保存下来的问答（含依据的记忆链接）
├── SCHEMA.md                                # 自动生成的记忆库说明
└── index.db                                 # FTS5 + 双链 + 对话索引（可删，下次查询自动重建）
```

三层 `scope` 就是三层目录，读取时按路径前缀 + 会话相等过滤，**跨项目隔离由存储层本身保证**。文件头的 frontmatter 才是数据源，`index.db` 只是缓存，删掉不影响任何记忆。

一条记忆长这样：

```markdown
---
id: 195948a63558412ba283
scope: project
project: dsh-mem0-memory-hub
session: ""
about: user
created_at: "2026-12-22 21:32:04"
updated_at: "2026-12-22 21:32:04"
source: manual
tags: []
---
用户偏好使用 pnpm，不要 npm
```

在正文里写 `[[另一条记忆]]` 就能建立双链，`memory_graph` 工具、面板「页面」按钮和 `mem0.cmd health` 会用到它。

### 原始对话可回看

记忆是从对话里提炼的，反过来也能查回原文：

- 每轮对话结束，sweeper 在提炼记忆的同时，把这一轮的原文投影进 `index.db` 的 `turns` 表（按 trigram 建索引）。**对话本身仍留在 DSH 自己的会话日志里**，这里只是可检索的索引，不复制全文。
- 记忆文件头部会记下 `session` 和 `turn`，所以任何一条自动提炼的记忆都能溯源到具体某一轮。
- 面板里每条记忆有「原文」按钮，直接看它出自哪一轮；标题栏「原始对话」按钮可按关键词搜历史轮次。
- 命令行：`mem0.cmd transcript pnpm --all`。

> 这一步刻意没有采用 llmwiki 的 `chronicle → curate` 两层：那套流程是「用 LLM 摘要替换原文」，短条目还会被 `len(content) < 20` 过滤掉，恰好做不到「原文可回看」。这里保住原文，也省掉一份冗余存储和一套归档逻辑。

### 切换后端

```powershell
mem0.cmd storage                      # 看当前后端、记忆库位置、迁移状态
mem0.cmd storage --backend mem0       # 切回向量库
mem0.cmd storage --backend wiki --migrate   # 切到 wiki 并把 mem0 里的记忆导入
mem0.cmd migrate [--force]            # 只做迁移
mem0.cmd health                       # 断链 / 孤立页面
```

面板「设置 ⚙ → 存储后端」里也能一键切换。优先级：`MEM0_BACKEND` 环境变量 > `data/storage.json` > `server/mem0_config.json` 的 `storage.backend` > 默认 `wiki`。

**依赖是怎么分的**：插件按后端安装依赖，清单拆成两份——`requirements-wiki.txt`（只有 `zstandard`）和 `requirements-mem0.txt`（`mem0ai` / `qdrant-client` / `openai`）。两份都在仓库根和 `plugin/` 下各放一份：`plugin/*.txt` 在 npm 打包白名单里，安装后的插件就近读取；`requirements.txt` 保留为两者合集，供手动安装。

依赖是否就绪由**真实 import** 判定（不是"文件在不在"），所以一个装了却导入报错的包会被正确识别为缺失。

> `zstandard` 也不能省：会话日志是 zstd 压缩的，缺了它记忆读写仍可用，但 sweeper、回填、`ingest` 和原文索引会全部失效。

**运行时切到 mem0**：面板切换前会先检查 mem0 依赖。缺失时不会假装成功，而是启动后台安装并返回 409 与缺失的包名，装完再切一次即可；`GET /mem0/api/storage` 的 `deps` 字段能查到当前的安装状态。

安装完成后**无需重启服务**：`pylibs/` 及其 `win32`、`win32/lib` 子目录在服务启动时就已加入 `sys.path`（无论目录当时是否存在），每次准备导入 mem0 前还会重新激活并清空导入缓存，因此运行中装好的包会被立刻发现。

**自动迁移**：第一次以 `wiki` 后端运行、且 wiki 库还是空的时候，服务启动时会在后台把 mem0 里已有的记忆连同 `scope / project / session / about / created_at` 一起导入，结果记在 `data/storage.json` 的 `migration` 里，不会重复执行。

依赖是后台安装的，可能与这次尝试赛跑；也可能你是以 `mem0` 启动、运行中才切到空 wiki。两种情况都由一个常驻检查覆盖：每 60 秒（`MEM0_MIGRATION_RETRY_SEC=0` 关闭）重新读取一次当前后端，遇到可重试的失败（mem0 未装、存储暂不可用）就继续尝试，直到库里有数据或迁移完成。

上限按**真正发起的迁移尝试**计算（`MEM0_MIGRATION_MAX_ATTEMPTS`，默认 240 次，约 4 小时）；停留在 `mem0` 后端的时间不计入，所以切到 wiki 时仍有完整配额。想重来用 `mem0.cmd migrate --force`。

> `expire`（过期时间）只在 `mem0` 后端可用；`wiki` 后端没有 TTL 概念，会直接提示。

---

## 兼容版本

| 组件 | 要求 |
|---|---|
| DeepSeek Harness | `^0.3.0-rc.1 \|\| ^0.4.0-rc.1`（DSH 3.0 / DSH 4.0）；提供 `locale/*.json`、`icon.svg`、`docs/` 展示元数据 |
| Node（DSH 自带运行时） | `^22.19.0 \|\| >=24.0.0` |
| Python | 3.10+（需安装 `mem0ai`、`zstandard`、`qdrant-client` 等，见[后端依赖](#后端依赖)） |
| mem0 | `mem0ai 2.2.1` |
| Embedder | 任意 OpenAI 兼容的 embedding 端点（示例用 `bge-m3`，1024 维，多语言） |
| LLM | 任意 OpenAI 兼容的 chat 端点（用于记忆事实提炼） |
| 向量库 | Qdrant 本地模式（`data/qdrant`，无需 Docker）；仅 `mem0` 后端使用 |
| 历史库 | SQLite（`data/history.db`） |
| wiki 索引 | SQLite FTS5 trigram（Python 自带，`data/wiki/index.db` 可删可重建） |

---

## 架构

```
┌──────────────────────────── DeepSeek Harness ────────────────────────────┐
│                                                                          │
│  ├──────────────────────┐        ┌────────────────────────────────────┐  │
│  │  Agent / 模型         │  tool  │  plugin/index.js（宿主插件）        │  │
│  │  memory_* 工具 ◄─────┼────────┤  · 注册工具，带 session/cwd 上下文  │  │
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
                       │  · storage_backend() 分发：wiki ↓ / mem0 ↓           │
                       │        ┌──────────────────┴──────────────────┐       │
                       │        ▼                                     ▼       │
                       │  mem0_wiki.py（默认）              mem0 + Qdrant       │
                       │  Markdown 文件 + FTS5 trigram      + embedding 接口    │
                       └─────────────────────────────────────────────────────┘
```

**为什么不走 MCP？** DSH 的 MCP 进程在整个 profile 里只有一个，无法知道是哪个会话在调用。而宿主工具的执行函数能拿到调用它的 Agent（`exec.agent.session.header`），从而拿到准确的会话 id 和工作目录。记忆工具因此由插件直接注册，Python 进程只做回环 HTTP 服务 + 自动提炼，不承载工具本身。

---

## 安装

### 方式一：通过 DSH「发现（Discover）」安装（支持界面内一键升级，推荐）

1. 在 DSH 左侧「插件」页启用实验性「插件市场（Discover）」后，进入「发现」页签；
2. 添加插件市场源地址：`https://github.com/wulvfeng/dsh-mem0-memory-hub`（仓库根目录自带符合 DSH format-1 规范的 `index.json`）；
3. 点击安装即可。以后仓库发布新版本并更新 `index.json` 后，DSH 界面里会直接显示 **「更新」** 按钮，可一键升级。

### 方式二：命令行一行安装

**一行命令，装完重启 DSH 即用**——插件、后端、Python 依赖全自动，无需手动 pip、无需拆仓库、无需改任何配置文件。

```bash
# 桌面版 profile
dsh plugin --profile desktop add github:wulvfeng/dsh-mem0-memory-hub

# Web 版 profile
dsh plugin --profile web add github:wulvfeng/dsh-mem0-memory-hub

# 固定 commit，可复现安装
dsh plugin --profile desktop add github:wulvfeng/dsh-mem0-memory-hub#<40位commit SHA>
```

然后**重启 DSH**。就这两步。

仓库根就是一个完整的 DSH 包（根 `package.json` 声明 `main=plugin/index.js`、`dsh.bundle.patch`、`dsh.client`、`engines.dsh`，`files` 含 `plugin/` + `server/` + 依赖清单），一行命令装齐插件（宿主 + 面板）与 Python 后端。

### Python 依赖怎么自动就绪

机器上装了 **Python 3.10+** 即可（不必自带 `runtime/`）。第一次加载插件时，`plugin/setup.cjs` 的
`ensureDepsAsync()` 会在后台非阻塞把 `mem0ai`/`zstandard`/`qdrant-client`/`openai` 装进
`<安装目录>/pylibs/`（有 `uv` 时自动走 `uv pip install --no-compile`，约 20 秒；否则回落 `pip --prefer-binary --no-compile`），
装完自动拉起服务，不卡住 DSH 启动。

幂等：`pylibs` 里已有 mem0 就直接跳过（0ms），失败只告警、不阻断插件加载。解释器选择顺序：
`MEM0_PYTHON` → 自带 `runtime/python/` → PATH 里的 `python`/`python3`（Windows 也试 `py`）。
离线或想自管可设 `MEM0_SKIP_SETUP=1`，强制重装设 `MEM0_FORCE=1`，自定义源可设 `MEM0_PIP_INDEX`。

也可以提前手动装好：

```powershell
node plugin/setup.cjs
```

> **为什么不在 `postinstall` 里装**：pnpm 10+ 默认拦截第三方包的安装脚本，带 `postinstall` 的包会让整条
> `dsh plugin add` 以 `ERR_PNPM_IGNORED_BUILDS` 失败。改到首次加载时安装后，任何 pnpm 配置下一行命令都能装成功。

### 其他安装方式

```bash
# 本地源码开发：link 仓库根，改源码后重启 DSH 即生效
dsh plugin --profile desktop add link:/absolute/path/to/dsh-mem0-memory-hub

# 发布到 npm 后（包名为 dsh-mem0-memory-hub）
dsh plugin --profile desktop add dsh-mem0-memory-hub
```

> `plugin/package.json` 保留给「只 link 插件半部」的旧开发方式；公开分发与一行安装以**根 `package.json`** 为准。改版本 / 依赖 / dsh 声明时两处保持同步。

### 发版与同步（维护者用）

每次改完代码后执行下面命令，会自动递增版本号、提交代码、更新 `index.json` 里的精确 commit SHA 并推送：

```powershell
node scripts/release.mjs patch --push
```

如果要发布到 npm（包名已统一为 `dsh-mem0-memory-hub`），登录一次后直接发布即可（`publishConfig.access = public` 已预置）：

```powershell
npm login
npm publish
```

**安装后验证**（bundle 型需重启 DSH 才生效）：

```bash
dsh --profile desktop --dump-config | grep -B1 -A2 "dsh-mem0"
```

### 可选：profile patch 片段与 hook（多数用户跳过）

以下是**可选增强**，不装也能正常使用记忆工具与面板：

- **空 `mcp-manager.servers`**：仅当你从旧版 MCP 方案升级、profile 里残留旧 mem0 MCP 条目时，才需要清空它避免干扰。用 `install-to-dsh.ps1 -SkipHook` 写入。
- **autosave Stop hook**：实验性的 Claude Code hook 桥接；内置 sweeper 已覆盖自动提炼，一般无需启用。要用时按 `patch-hook.yml` 里的注释填好路径再写入。

```powershell
# 普通 PowerShell 窗口运行（DSH 工具沙箱通常不能写 ~/.dsh）
# 仅当你确实需要上面两项时执行；脚本会先备份再追加，靠 # mem0 标记去重
powershell -ExecutionPolicy Bypass -File .\install-to-dsh.ps1 -ProfilePath "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"
```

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
| `memory_recall(query, token_budget?, scope?, about?)` | 检索后装配成**一段控制在 token 预算内**的上下文，可直接读 |
| `memory_graph(memory_id)` | 看一条记忆的出链与反向链接（wiki 后端） |
| `memory_health()` | 报告断链与孤立页面（wiki 后端） |
| `memory_transcript(query?, limit?, include_all?)` | 搜索**原始对话轮次**（默认只读本会话） |
| `memory_provenance(memory_id)` | 查一条记忆是**哪一轮对话**提炼出来的 |
| `memory_save_query(question, answer, memory_ids?)` | 把一个问答存成 `queries/` 页面 |

会话上下文（session / project）由宿主自动注入，**无需手动传 session 参数**。

### 检索是怎么排序的

`memory_search` 走三路召回再融合，不是单一关键词排序：

| 路 | 做什么 |
|---|---|
| `keyword` | FTS5 trigram 子串匹配（中文天然可用）→ 词元前缀 LIKE → 单字 LIKE |
| `graph` | 从关键词命中出发，沿 `[[双链]]` 加权遍历：正向 1.0 / 反向 0.8 / 二跳 0.5 |
| `temporal` | 近 7 天的记忆，按 **CJK bigram 覆盖率** + 时间新鲜度打分 |

三路结果用 **RRF（Reciprocal Rank Fusion，k=60）** 合并。每条结果都带：

- `via`：被哪几路命中（`["keyword","graph"]`），排序可解释；
- `strength`：**遗忘曲线**强度。记忆被检索一次就提升，久不使用按 `exp(-天后数 / (7 × ln(1+强度)))` 衰减；从未被检索过的记忆保持中性值 1.0，不会被惩罚。

> bigram 只用在 temporal 那一路做覆盖率打分；主索引仍是 trigram 子串匹配，两者互补而不是替代。

**缓存与链接解析**（对应 llmwiki 的 `Cache` 与 `LinkGraph`）：

- 检索结果走 128 条 / 120 秒的 LRU 缓存，**任何写入都会立即让缓存失效**，所以不会读到过期结果。
- `[[链接]]` 在**建立索引时**一次性解析成目标记忆 id，解析不到记为空（死链）。新写入的记忆会触发一次悬空链接的重新解析，所以「先写引用、后写目标」也能连上；删除目标会把相关边重新标记为死链。
- `mem0.cmd health` 报告的断链、孤立页面都来自这张已解析的边表，不是每次查询时的模糊猜测。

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

> 导出会带上 `scope / project / session_id / about / source / turn / tags / created_at`。`wiki` 后端导入时全部还原；`mem0` 后端**无法还原 `created_at`**（写入时间由 mem0 自己决定），导入结果里的 `timestampsPreserved` 会明确反映这一点。
mem0.cmd storage [--backend wiki|mem0] [--migrate]   # 查看 / 切换存储后端
mem0.cmd migrate [--force]                           # 把 mem0 记忆导入 wiki
mem0.cmd health                                      # wiki 断链 / 孤立页面
mem0.cmd transcript [关键词] [--session ID] [--all]   # 搜索原始对话轮次
mem0.cmd save-query "问题" --answer "回答"             # 存成 queries/ 页面
mem0.cmd queries                                      # 列出保存的问答
mem0.cmd schema                                       # 重新生成 SCHEMA.md
```

### HTTP API

回环服务（`127.0.0.1`，端口写在 `data/http-port.txt`，默认 8799）：

- 内置只读：`GET /health`、`GET /panel`、`GET /list?...`
- 后端与 wiki：`GET /storage`、`GET /wiki/page?id=`、`GET /wiki/graph?id=`、`GET /wiki/health`；`POST /storage`、`POST /migrate`、`POST /wiki/update`、`POST /wiki/sync`
- 原始对话：`GET /transcript?q=&session=&project=&all=`、`GET /provenance?id=`
- 缓存 / 文档 / 问答：`GET /cache`、`GET /schema`、`GET /queries`、`POST /queries`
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

要读另一个项目，须显式传 `project="<项目名>"`。该规则由后端 `_scopes_for()`（mem0）和 `_filters_for()`（wiki）强制执行，两套后端语义一致。

> `all` 会读到同项目其他会话的记忆（正是它和 `auto` 的区别）；`memory_transcript` 的 `include_all` 同样只扩大到本项目，跨项目必须显式传 `project`。

### 面板接口的安全边界

`/mem0/api` 挂在 DSH 的 web 服务上，因此写操作受到三层约束：

| 层 | 作用 |
|---|---|
| Host 校验 | 路由以 `auth` 函数注册，非 `127.0.0.1` / `localhost` / `[::1]` 的 Host 直接拒绝（挡住 DNS rebinding） |
| 同源校验 | `POST` 等写操作要求 `Origin` 或 `Referer` 与 Host 一致，跨站页面无法代为触发 |
| 输入约束 | 请求体上限 512 KB、只接受 `application/json`；会话 ID 必须匹配已知会话，项目 `cwd` 必须落在 DSH 实际运行的工作区内，`..` 与路径分隔符一律拒绝 |

人设文件的路径由 `personaFile()` 基于上述校验结果拼出，未通过校验时返回空路径而不是写入。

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
│   ├── setup.cjs                 # 自动装 pylibs：首次加载时调用（也可手动 node plugin/setup.cjs）
│   ├── requirements.txt          # Python 依赖清单（随包分发）
│   ├── cordis.patch.yml          # 自动把插件插入 profile
│   ├── locale/                   # 插件展示元数据（zh / en）
│   ├── docs/                     # 详情页与预览图
│   ├── icon.svg
│   └── node_modules/             # 运行时依赖（已扁平化，随包分发）
├── server/
│   ├── mem0_mcp_server.py        # 回环 HTTP + 记忆实现 + sweeper
│   ├── mem0_wiki.py              # wiki 后端：Markdown 存储 + FTS5 检索 + 双链
│   ├── mem0_autosave.py          # 会话日志解码 / 轮次提炼 / gc
│   ├── mem0_cli.py               # CLI + 面板数据装配
│   ├── dsh_llm.py                # 读取 DSH 的 LLM 配置（零依赖 YAML 子集解析）
│   ├── mem0_config.json          # use_dsh 开关 + 向量库配置（不含密钥）
│   ├── selftest_isolation.py     # 隔离自测（带数据，两种后端都能跑）
│   ├── selftest_wiki.py          # wiki 后端端到端自测
│   ├── selftest_recall.py        # 多路检索 / 遗忘曲线 / 对话索引自测
│   ├── selftest_wiki_extras.py   # 缓存 / 链接预解析 / SCHEMA / queries 自测
│   ├── selftest_audit.py         # 回填归属 / 失败游标 / scope=all / 隔离 / GC / 导入导出
│   ├── selftest_home.py          # config.home 贯通子进程、历史会话与工作区可见性
│   ├── selftest_migrate_schema.py # 旧 index.db 升级后 turn/tags 回填
│   ├── selftest_pylibs.py        # 运行中安装到 pylibs 的包可被服务发现
│   ├── selftest_plugin.mjs       # 面板路由、请求安全边界、依赖判定、runCli 真实调用（node）
│   ├── selftest_package.mjs      # 真实 npm pack：产物含全部依赖清单（node）
│   ├── selftest_service.mjs      # 端口失效、身份校验与冷却（node）
│   ├── selftest_recovery.mjs     # 请求失败后的重试：5xx/超时/冷启动（node）
│   ├── selftest_restart.mjs      # 真实重启：同端口/不同端口、实例 token 校验（node）
│   ├── selftest_launcher.mjs     # 两进程启动器（py.exe/venv 场景）的真实端到端验证（node）
│   └── selftest_client_payload.mjs # 新建记忆弹窗的 scope/payload 规则（node）
├── sitepatch/sitecustomize.py    # 让 pip 在受限沙箱中可写
├── skill/SKILL.md                # 给 agent 的记忆使用技能
├── AGENTS-workspace.md           # 工作区约定示例（可并入自己的 AGENTS.md）
├── install-to-dsh.ps1            # 安装脚本（写 profile patch 片段）
├── mem0.cmd / mem0-hook.cmd      # Windows 命令 / hook 入口
├── patch-block.yml / patch-hook.yml  # 备用 cordis 片段
└── README.md
```

> 仓库根 `package.json` 的 `files` 白名单只把 `plugin/` + `server/` + `skill/` + 依赖清单 + 文档打进 npm 包；`data/`（运行期数据）、`pylibs/`（自动装出）、`runtime/`（可选自带 Python）都不进包。根 `requirements.txt` 与 `plugin/requirements.txt` 内容一致——前者留档，后者供包内自动安装读取。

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
- [x] Python 依赖全自动：`apply()` 首次加载时经 `setup.cjs` → `pip install --target pylibs`；没装 Python 只告警、不阻断，也无需自带 `runtime/`。
- [x] 仓库根补齐权威 `package.json`（`files` 含 `plugin/`+`server/`），支持 `dsh plugin add github:…` 一行装齐插件与后端。
- [x] 补充 `LICENSE`（MIT）。

发布前请确认剩余事项：

- [x] 根 `package.json` 的 `repository.url` 与安装命令已填入 `wulvfeng`。
- [x] 包内不再带安装脚本，任何 pnpm 配置下 `dsh plugin add` 都能成功（2026-12-17 用 pnpm 11.22 实测）。
- [ ] 确认 `plugin/node_modules` 是否随包分发（当前为扁平化真实目录，解压即用；也可用 `pnpm install --prod` 重建）。

---

## 来源与许可

- [mem0](https://github.com/mem0ai/mem0) — Apache-2.0
- [DeepSeek Harness](https://github.com/deepseek-ai) — 插件宿主
- 本集成代码 — [MIT](LICENSE)。Note：`mem0ai` 依赖本身为 Apache-2.0，随包安装时遵循其各自许可证。
