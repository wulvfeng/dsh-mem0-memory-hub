# dsh-llmwiki-mem0

> 为 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）打造的**长期记忆 + LLM Wiki** 插件：默认使用本地 Markdown 百科（借鉴 llmwiki 架构），也可一键切换 [mem0](https://github.com/mem0ai/mem0) 向量记忆；支持**会话 / 项目 / 全局三层隔离**、**按会话定制的助手人设**与**侧边栏记忆管理面板**。

对话里说过的事实、偏好和决定，会在后台自动提炼并合并进知识库；新会话启动时自动带上主题百科目录和相关记忆。数据默认全部保存在本机文件与 SQLite 中，不依赖外部向量服务。

![记忆面板：助理卡片与记忆列表](plugin/docs/preview.svg)

完整变更记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## 核心特性

- **双存储后端，随时切换**：默认 `wiki`（每条记忆一个 Markdown 文件 + SQLite FTS5 索引，**无需 embedding 接口**），需要向量召回时可在面板一键切到 `mem0`（Qdrant 向量库），切换无需重启。
- **三层记忆隔离**：`session`（本会话）/ `project`（本项目所有会话）/ `global`（所有项目）。读取范围由服务端强制过滤，跨项目必须显式指定。
- **LLM Wiki 知识治理**：自动提炼不是简单追加——`wikiReconcile` 会比对同作用域相似事实，执行 `ADD / UPDATE / SUPERSEDE / SKIP`，并写入可审计的 `log.md`；支持按项目和全局编译 `topics/*.md` 主题百科与 `index.md` 总目录。
- **知识体检与晋升**：自动扫描过时/冲突记忆（先出报告、确认后标记，非破坏性删除），并把高价值会话经验提炼晋升为项目级或全局级主题页。
- **原文可回看**：每轮对话原文仍在 DSH 会话日志中，同时建立可检索索引；记忆记录来源轮次（provenance），面板与 CLI 都能直接查回原文。
- **多路召回 + 可选向量侧车**：关键词（FTS5 trigram）+ 双链图谱 + 时间新鲜度三路 RRF 融合，叠加遗忘曲线强度；wiki 模式下也可开启 `hybridVector` 用 embedding 增强召回（向量存在本地 `index.db`，不需要 Qdrant 或 mem0）。
- **自动注入上下文**：新会话创建时注入分层人设与百科目录快照，`agent/pre-step` 按当前步骤自动召回相关记忆，无需模型手动调用工具。
- **按会话定制人设**：全局 → 项目 → 会话三层人设与指令叠加，改文件后当前会话约 10 秒内生效。
- **现代化侧边栏面板**：记忆卡片（安全 Markdown 实时渲染）、百科阅读与分屏预览编辑、Canvas 2D 知识图谱、知识体检、晋升建议、原文溯源与批量操作，适配深浅主题。
- **并发与多会话安全**：记忆工具直接注册为 DSH 宿主工具，每次调用携带调用方的会话 / 项目上下文，多会话并发不会串项目。

---

## 与 llmwiki、mem0 的关系

本项目是**独立实现**的 DSH 插件，不是把 llmwiki 或 mem0 简单包一层：

- **借鉴 llmwiki 的部分**：Markdown 文件即数据源、`[[双链]]` 图谱、FTS 索引与缓存、三层作用域（会话/项目/全局）、主题页（`topics/`）+ 目录页（`index.md`）+ 演进日志（`log.md`）、状态演进（reconcile）与知识体检（lint）。
- **刻意不同于 llmwiki 的部分**：llmwiki 的 `chronicle → curate` 流程用 LLM 摘要替换原文，并会过滤短条目；本项目保留完整原始对话索引，短偏好也能入库，每条自动记忆都能溯源到具体对话轮次。
- **没有外部 `llmwiki` 运行时依赖**：wiki 后端由 `server/mem0_wiki.py` 与 `server/wiki_topics.py` 实现，核心存储和检索只依赖 Python 标准库（读取 DSH 压缩日志需要 `zstandard`）。
- **mem0 是可选后端而非必需依赖**：只有切到 `mem0` 向量后端时才需要安装 `mem0ai`、`qdrant-client` 和 `openai`，并使用 Qdrant 本地模式与 embedding 接口。`wiki` 后端下这些包完全不用装。

---

## 存储后端：wiki（默认）与 mem0

两种后端提供同一套模型工具、管理面板与 CLI，读写隔离语义一致。

| | `wiki`（默认，Markdown LLM Wiki） | `mem0`（向量记忆） |
|---|---|---|
| 存储形态 | Markdown 文件（frontmatter）+ `topics/` 百科 + `index.md` / `log.md` | Qdrant 本地向量库 + SQLite 历史 |
| 默认检索 | FTS5 trigram + 双链图谱 + 时间新鲜度（RRF），可加混合向量侧车 | embedding 向量相似度 |
| 知识组织 | 原子事实 + 主题百科 + `log.md` 演进记录 + 双链 | 扁平记忆条目 |
| 需要 embedding 接口 | **默认不需要**（开启 `hybridVector` 时需要） | 需要 |
| 写入 / 检索耗时 | 常规读写毫秒级；LLM 提炼 / 百科编译在后台进行 | 读写通常需一次 LLM / embedding 网络调用（约 2–5 秒） |
| 单进程写锁 | SQLite（支持多进程读写与跨进程重试） | Qdrant 本地模式单写锁，CLI / 回填可能抢锁 |
| Python 依赖 | 仅 `zstandard`（记忆读写本身只用标准库；`zstandard` 用于解压会话日志做自动提炼与原文索引） | 额外需要 `mem0ai==2.2.1`、`qdrant-client`、`openai` |
| TTL（`expire`） | 不支持（无 TTL 概念，会直接提示） | 支持 |
| 适用 | 偏好、决定、约定、踩坑、项目知识沉淀，希望可读可改可进 git | 已有 mem0 数据或强依赖向量模糊召回的场景 |

### 目录结构

默认位于 `<安装目录>/data/wiki/`（可用环境变量 `MEM0_WIKI_DIR` 指向别处）：

```text
data/wiki/
├── global/
│   ├── index.md                         # 全局主题百科总目录（新会话快照注入来源）
│   ├── log.md                           # 全局记忆演进日志（ADD / UPDATE / SUPERSEDE 等）
│   ├── topics/<主题>.md                 # 全局主题页（含 [[双链]] 与来源引用）
│   └── <memory-id>.md                   # 全局原子记忆
├── project/<项目>/
│   ├── index.md · log.md · topics/…     # 每个项目独立一套迷你百科
│   └── <memory-id>.md
├── session/<项目>/<会话>/<memory-id>.md # 会话级记忆
├── queries/<日期>-<问题>-<短id>.md      # 手动保存的问答（含依据的记忆链接）
├── SCHEMA.md                            # 自动生成的记忆库结构说明
└── index.db                             # FTS5 + 双链边表 + 对话轮次索引 + 可选向量侧车（缓存，可删重建）
```

frontmatter 与 Markdown 正文是数据源，`index.db` 只是派生缓存，删掉后会在下次查询时从 Markdown 重建。三层 `scope` 对应三层目录，跨项目隔离在存储层按路径前缀和会话 ID 强制执行。

一条原子记忆长这样：

```markdown
---
id: 195948a63558412ba283
scope: project
project: my-project
session: ""
about: user
kind: fact
status: active
created_at: "2026-12-22 21:32:04"
updated_at: "2026-12-22 21:32:04"
source: manual
tags: []
---
用户偏好使用 pnpm，不要 npm
```

- 正文里写 `[[另一条记忆]]` 或 `[[主题标题]]` 即可建立双链，链接在索引时解析成目标 ID，支持反向链接、死链检测与图谱视图。
- `kind: topic` 表示主题页，`status: superseded` 表示已被更新事实取代；默认检索会隐藏已过时条目（面板可勾选「含已过时」查看或恢复）。

### 原始对话可回看

- 每轮对话结束后，sweeper 把这一轮投影到 `index.db` 的 `turns` 表（trigram 索引）。**对话原文仍保存在 DSH 自己的会话日志里**，这里只存可检索投影与定位信息。
- 记忆头部记录 `session` 与 `turn`，面板的「原文」按钮、标题栏「原始对话」搜索、`memory_transcript` 工具和 `mem0.cmd transcript` 都能直接查回出处。

### 切换后端与自动迁移

```powershell
mem0.cmd storage                              # 查看当前后端、记忆库位置、迁移状态
mem0.cmd storage --backend mem0               # 切到 mem0 向量库
mem0.cmd storage --backend wiki --migrate     # 切到 wiki 并把 mem0 记忆导入
mem0.cmd migrate [--force]                    # 只执行迁移
mem0.cmd health                               # 检查 wiki 断链 / 孤立页面
```

也可以在面板「设置 ⚙ → 存储后端」一键切换。后端优先级：`MEM0_BACKEND` 环境变量 > `data/storage.json` > `server/mem0_config.json` 的 `storage.backend` > 默认 `wiki`。

- **依赖自动补齐**：运行时切到 `mem0` 前会先真实 import 检查依赖；缺失时后台安装 `requirements-mem0.txt` 并返回 409 提示，装完再切一次即可，无需重启 DSH。`GET /mem0/api/storage` 的 `deps` 字段可查看安装状态。
- **自动迁移**：第一次以 `wiki` 运行且 wiki 库为空时，服务启动后会在后台把 mem0 已有记忆连同 `scope / project / session / about / created_at` 一起导入，结果记录在 `data/storage.json` 的 `migration` 中，不会重复执行。依赖后装好或运行中切换造成的竞态，由常驻检查（默认每 60 秒重试，最多 240 次实际迁移尝试，可用 `MEM0_MIGRATION_RETRY_SEC` / `MEM0_MIGRATION_MAX_ATTEMPTS` 调整，`0` 关闭重试）兜底。

### 依赖清单与安装策略

依赖按后端拆成两份清单（仓库根与 `plugin/` 下各有一份，`plugin/*.txt` 在 npm 打包白名单内）：

| 文件 | 内容 | 用途 |
|---|---|---|
| `requirements-wiki.txt` | `zstandard` | `wiki` 后端最小依赖 |
| `requirements-mem0.txt` | `mem0ai==2.2.1`、`qdrant-client`、`openai` | 切到 `mem0` 时追加安装 |
| `requirements.txt` | 上述两者合集 | 手动一次性装齐或旧布局回退 |

依赖是否就绪以**真实 import** 判定，而不是看目录在不在。首次加载插件默认按 `wiki` 准备依赖，**不会强制安装 mem0 全家桶**。

---

## 兼容版本

| 组件 | 要求 |
|---|---|
| DeepSeek Harness | `^0.3.0-rc.1 \|\| ^0.4.0-rc.1`（已在 DSH 0.3.x 与 0.4.0-rc.1 验证插件生命周期、工具注册、Web 路由与客户端槽位） |
| Node（DSH 自带运行时） | `^22.19.0 \|\| >=24.0.0` |
| Python | 3.10+（`wiki` 后端仅需 `zstandard`；`mem0` 后端需 `mem0ai 2.2.1`、`qdrant-client`、`openai`） |
| Embedder（可选 / mem0 必需） | 任意 OpenAI 兼容 `/embeddings` 端点（示例默认 `bge-m3`，1024 维） |
| LLM（提炼 / 百科编译用） | 任意 OpenAI 兼容 chat 端点，默认直接复用 DSH 当前模型配置 |
| 向量库 | `wiki` 后端不需要 Qdrant（可选向量侧车存 SQLite `index.db`）；`mem0` 后端使用本地 Qdrant（`data/qdrant`，无需 Docker） |
| wiki 索引 | Python 自带 SQLite FTS5 `trigram` |

---

## 架构

```text
┌──────────────────────────── DeepSeek Harness ────────────────────────────┐
│  Agent / 模型                                                            │
│    │ 6 个宿主工具（memory_*）            ▲ 自动上下文注入                  │
│    ▼                                    │ agent/created：人设+index.md快照│
│  plugin/index.js（宿主插件）            │ agent/pre-step：步骤级相关回忆  │
│    · ctx.tools.register 带会话上下文    │                                │
│    · 分层人设叠加（约 10s 热更新）      │                                │
│    · /mem0/api/*（Host/同源/参数校验）  │                                │
│    · 拉起并监控本地 Python 服务          │                                │
└────────────────────────────────────────┼─────────────────────────────────┘
                                         │ 127.0.0.1 回环 HTTP（默认 8799）
┌────────────────────────────────────────┼─────────────────────────────────┐
│  server/mem0_mcp_server.py             ▼                                 │
│  · /tools/* 读写 · sweeper 自动提炼 · 面板数据与依赖安装                  │
│  · storage_backend() 分发：                                             │
│      ├─ wiki（默认）：mem0_wiki.py + wiki_topics.py                      │
│      │    Markdown + FTS5 + 双链图谱 + reconcile + topics/index/log      │
│      │    + lint/promote + 可选 SQLite 向量侧车                          │
│      └─ mem0：mem0ai + Qdrant 本地向量库 + embedding 端点                │
└─────────────────────────────────────────────────────────────────────────┘

侧边栏面板 plugin/client.cjs ──/mem0/api/*──► plugin/index.js ──► 本地回环服务
```

**为什么不走 MCP 工具？** DSH 的 MCP 进程在整个 profile 内共享一个实例，无法区分调用来自哪个会话。直接注册宿主工具能在执行时拿到 `exec.agent.session.header`（会话 ID 与工作目录），从根上避免多会话串记忆。Python 进程只承担回环 HTTP 服务、自动提炼和后台百科编译。

---

## 安装

### 方式一：DSH「发现（Discover）」插件市场（支持界面内一键升级，推荐）

1. 在 DSH 左侧「插件」页启用实验性「插件市场（Discover）」，进入「发现」页签。
2. 添加市场源地址：`https://github.com/wulvfeng/dsh-mem0-memory-hub`（仓库根自带符合 DSH format-1 规范的 `index.json`）。
3. 点击安装。后续仓库发布新版本并更新 `index.json` 后，界面会直接显示「更新」按钮。

### 方式二：命令行一行安装

```bash
# 桌面版 profile
dsh plugin --profile desktop add github:wulvfeng/dsh-mem0-memory-hub

# Web 版 profile
dsh plugin --profile web add github:wulvfeng/dsh-mem0-memory-hub

# 固定 commit，可复现安装
dsh plugin --profile desktop add github:wulvfeng/dsh-mem0-memory-hub#<40位commit SHA>
```

装完**重启 DSH** 即可。仓库根就是完整的 DSH 包（根 `package.json` 声明 `main`、`dsh.bundle.patch`、`dsh.client`、`engines.dsh`，`files` 白名单包含 `plugin/`、`server/`、`skill/` 和依赖清单）。

### Python 依赖怎么自动就绪

机器上装有 **Python 3.10+** 即可，不必自带 `runtime/`：

- 首次加载插件时，`plugin/setup.cjs` 的 `ensureDepsAsync()` 在后台按当前存储后端安装依赖（默认 `wiki` 只装 `zstandard`）。有 `uv` 时优先走 `uv pip install --no-compile`，否则回落 `pip --prefer-binary --no-compile`，装进 `<安装目录>/pylibs/`，装完自动拉起服务，不阻塞 DSH 启动。
- `pylibs/` 以及运行期追加安装，在服务启动时已加入 `sys.path`（含 Windows 的 `win32`、`win32/lib` 子目录）；每次准备 import 前会重新激活并清理导入缓存，所以**运行中刚装好的依赖立即可用**。
- 幂等与自检：已能真实 import 就跳过（0ms）；失败只告警不阻断插件加载（手动记忆工具仍可用，但缺 `zstandard` 时自动提炼和原文索引不会工作）。
- 解释器查找顺序：插件配置 `pythonPath` → `MEM0_PYTHON` → 插件自带 `runtime/python/` → PATH 中的 `python` / `python3`（Windows 也尝试 `py`）→ **DSH 自带主运行时 Python**（`%DSH_HOME%/dsh-runtimes/dsh-primary-runtime` 与桌面端 `<resources>/runtime/primary-runtime`）。因此即使系统未安装 Python，从插件市场安装后也能直接复用 DSH 内置 Python 自动装依赖并启动。
- 离线或自管环境可设 `MEM0_SKIP_SETUP=1`，强制重装设 `MEM0_FORCE=1`，自定义 pip 源设 `MEM0_PIP_INDEX`。也可提前手动执行 `node plugin/setup.cjs` 或 `pip install -r requirements-wiki.txt`。

> **为什么不在 `postinstall` 里装依赖**：pnpm 10+ 默认拦截第三方包安装脚本，带 `postinstall` 会让 `dsh plugin add` 报 `ERR_PNPM_IGNORED_BUILDS`。改到首次加载时后台安装，任何 pnpm 配置下都能一行装成功。

### 其他安装与发布方式

```bash
# 本地源码开发：link 仓库根（本地目录名保持原样不影响）
dsh plugin --profile desktop add link:/absolute/path/to/dsh-mem0-memory-hub

# 从 npm 安装（包名 dsh-llmwiki-mem0，原 dsh-mem0-memory-hub）
dsh plugin --profile desktop add dsh-llmwiki-mem0
```

> `plugin/package.json` 仅保留给「只 link 插件半部」的旧开发方式；公开分发与一行安装以根 `package.json` 为准。改版本、依赖或 `engines.dsh` 时两处保持同步。

维护者发版：

```powershell
# 首次以新包名 dsh-llmwiki-mem0 发布建议走 minor 版本（如 0.6.0），与旧包的 0.5.x 区分开：
# 自动更新两个 package.json 的版本、提交代码、生成 index.json 中的精确 commit SHA（加 --push 推送）
node scripts/release.mjs 0.6.0 --push

# 发布新包到 npm（publishConfig.access 已设为 public）
npm login
npm publish

# 可选：给已发布的旧包名加上废弃提示，引导老用户迁移（不影响 GitHub 仓库安装）
npm deprecate dsh-mem0-memory-hub "Package renamed to dsh-llmwiki-mem0 (LLM Wiki default + optional mem0 backend). Please install dsh-llmwiki-mem0 instead."
```

> **改名说明**：npm 包名已由 `dsh-mem0-memory-hub` 改为 `dsh-llmwiki-mem0`（默认 LLM Wiki + 可选 mem0）。Cordis 内部插件 `id` 仍为 `dsh-mem0`，已有 profile 配置与人设数据保持兼容。GitHub 仓库地址暂未变（仍是 `github.com/wulvfeng/dsh-mem0-memory-hub`），因此通过 `github:wulvfeng/...` 的安装命令和 Discover 市场源地址不需要改。`index.json` 的历史 `versions` 指向旧包名提交，改名后已清空，由下一次 `scripts/release.mjs` 写入新包名的首个版本。

安装后验证（bundle 型插件需重启 DSH 生效）：

```bash
dsh --profile desktop --dump-config | grep -B1 -A2 "dsh-mem0"
```

### 可选：profile patch 片段与 hook（多数用户跳过）

内置 sweeper 与宿主工具已覆盖常规使用，以下仅为旧方案迁移或实验性桥接：

- **空 `mcp-manager.servers`**：仅从旧 MCP 版升级、profile 残留旧 mem0 MCP 条目时使用。
- **autosave Stop hook**：实验性的 Claude Code hook 桥接，一般无需启用（参考 `patch-hook.yml` 注释）。

```powershell
# 普通 PowerShell 窗口运行（DSH 工具沙箱通常不能写 ~/.dsh），脚本会先备份并靠 # mem0 标记去重
powershell -ExecutionPolicy Bypass -File .\install-to-dsh.ps1 -ProfilePath "$env:USERPROFILE\.dsh\profiles\desktop\cordis.patch.yml"
```

---

## 配置

### 模型与 Embedding：默认复用 DSH 配置（零配置）

后端启动时自动读取 DSH 当前模型：

- 从 `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 读取 `agent-default-model` 和 `llm-pi-ai.providers`（`baseURL` / `apiKeyEnv`）；
- 从 `<DSH_HOME>/.credentials.yaml` 的 `refs` 按 `apiKeyEnv` 取密钥（经环境变量传递，不写入本插件文件）；
- embedder 默认继承同一兼容端点，模型 `bge-m3`、1024 维（仅 `mem0` 后端或 wiki 开启 `hybridVector` 时使用）。

即自动提炼、reconcile、百科编译和向量化的默认模型，就是你在 DSH 界面里选的那个模型。换模型后重启 DSH 生效。

可用环境变量覆盖（都可选，`server/dsh_llm.py` 负责读取，零第三方依赖）：

| 环境变量 | 作用 | 默认来源 |
|---|---|---|
| `MEM0_LLM_PROVIDER` / `MEM0_LLM_MODEL` | 指定 provider / 模型 ID | DSH `agent-default-model` |
| `MEM0_LLM_BASE_URL` | chat 端点 | DSH provider `baseURL` |
| `MEM0_LLM_API_KEY` | chat 密钥 | DSH `apiKeyEnv` → `.credentials.yaml` |
| `MEM0_EMBED_BASE_URL` | embedding 端点 | 同 chat 端点 |
| `MEM0_EMBED_MODEL` | embedding 模型 | `bge-m3` |
| `MEM0_EMBED_API_KEY` | embedding 密钥 | 同 chat 密钥 |
| `MEM0_EMBED_DIMS` | 向量维度 | `1024` |
| `MEM0_WIKI_DISTILL` | wiki 自动提炼开关（`0` 关闭） | 开（或设置项 `wikiDistill`） |
| `MEM0_WIKI_RECONCILE` | 写入冲突合并开关（`0` 关闭） | 开（或设置项 `wikiReconcile`） |
| `MEM0_HYBRID_VECTOR` | wiki 混合向量侧车开关 | 关（或设置项 `hybridVector`） |

> **embedder 注意**：DSH 通常只配 chat 模型。不少网关不支持 `/embeddings`，若报 embedding 错误，用 `MEM0_EMBED_BASE_URL` / `MEM0_EMBED_MODEL` / `MEM0_EMBED_API_KEY` 指向专门的 embedding 服务；`MEM0_EMBED_DIMS` 必须与模型实际维度一致。wiki 的向量侧车写入是 best-effort 的，失败会自动降级回文本检索，不影响记忆读写。

`server/mem0_config.json` 只保存向量库与生成参数，`llm` / `embedder` 缺省 `"use_dsh": true`（文件里显式写的值优先），文件中不含密钥或内网地址。

### 插件设置（DSH 插件配置 / Schemastery）

`plugin/index.js` 的 `Config` 支持以下字段，均可留空走自动推导：

| 字段 | 含义 | 默认 |
|---|---|---|
| `home` | DSH 家目录 | `$DSH_HOME` 或 `~/.dsh` |
| `root` | 插件安装目录（定位 `server/` 与 `runtime/`） | 从插件自身位置向上查找（`resolveRoot()`） |
| `pythonPath` | Python 解释器路径 | `<root>/runtime/python/python.exe`（不存在时按上文回退） |
| `serverPath` | 后端脚本路径 | `<root>/server/mem0_mcp_server.py` |
| `userId` | mem0 用户 ID | 后端按 DSH 匿名 ID / `$MEM0_USER_ID` 推导 |

---

## 使用

### 自动上下文注入

- **会话创建（`agent/created`）**：注入全局 → 项目 → 会话三层人设与指令，并附带对应作用域已编译的 `index.md` 百科目录快照。
- **每步执行前（`agent/pre-step`）**：调用 `/tools/recall_step` 按当前任务召回相关记忆（控制单条长度与总预算，剥离折叠原文、过滤泛问句并抑制本会话近期自动写入的自回声）。已过时（`superseded`）记忆默认不参与注入。

### 模型可直接调用的工具（6 个）

以下工具由插件直接注册进 DSH，会话上下文（session / project）由宿主自动注入，模型无需也不能伪造 session 参数：

| 工具 | 参数要点 | 作用 |
|---|---|---|
| `memory_search` | `query` 必填；`limit`（默认 5）、`scope`、`about` | 多路检索相关记忆 |
| `memory_list` | `limit`（默认 50）、`scope`、`about` | 按时间列出最近记忆 |
| `memory_add` | `text` 必填；`scope`（默认规则见下）、`about`、`tags` | 新增一条记忆，支持 `[[wikilinks]]` 与标签；wiki 模式下走 reconcile 合并 |
| `memory_delete` | `memory_id` 必填 | 按 ID 删除一条记忆 |
| `memory_recall` | `query` 必填；`token_budget`、`scope`、`about` | 检索并装配成一段控制在 token 预算内的上下文块 |
| `memory_transcript` | `query`、`limit`（默认 10）、`include_all` | 搜索原始对话轮次（默认本会话，`include_all=true` 扩到本项目所有会话） |

`scope` 取值：`auto`（默认，本会话+本项目+全局）、`session`、`project`、`global`、`all`（本项目所有会话+全局）。

双链图谱、知识体检、原文出处查询、保存问答等能力通过**面板、HTTP API 或 CLI** 提供（见下文），不作为额外工具占用模型上下文。

### 检索与排序（wiki 后端）

`memory_search` 默认走三路召回，再用 **RRF（Reciprocal Rank Fusion，k=60）** 合并：

| 路 | 机制 |
|---|---|
| `keyword` | FTS5 trigram 子串匹配（中文天然可用）→ 词元前缀 LIKE → 单字 LIKE |
| `graph` | 从关键词命中沿已解析 `[[双链]]` 加权遍历：正向 1.0 / 反向 0.8 / 二跳 0.5 |
| `temporal` | 近 7 天记忆按 **CJK bigram 覆盖率** + 时间新鲜度打分 |

- **权重与过滤**：主题页（topic）享 `1.25x` 权威加权；默认隐藏已过时记忆；开启 `hybridVector` 后叠加向量相似度召回。
- **结果可解释**：每条结果带 `via`（命中的召回路）与 `strength`（遗忘曲线强度：检索命中会提升，久不用按 `exp(-天数 / (7 × ln(1+强度)))` 衰减，从未被检索过的保持中性值 1.0 不受惩罚）。
- **缓存与链接解析**：128 条 / 120 秒 LRU 检索缓存，任何写入立即失效；`[[链接]]` 建索引时一次性解析为目标 ID（支持后补目标自动重连、删除目标自动标死链），`mem0.cmd health` 直接读这张边表。

### 百科与知识治理（wiki 后端）

- **主题编译**：按全局和每个项目分别把活跃原子事实编译为 `topics/*.md`（带 `[[双链]]` 与来源引用）并维护 `index.md`。可在「百科」弹窗手动触发编译、直接编辑保存主题页（支持分屏 Markdown 实时预览），或查看 `log.md` 演进记录。
- **Reconcile（默认开）**：自动提炼入库前在同作用域找相似候选，由 LLM 决策 `ADD`（新增）/ `UPDATE`（合并更新）/ `SUPERSEDE`（旧条目标记 `superseded` 并关联 `superseded_by`）/ `SKIP`（重复跳过），每次决策追加到 `log.md`。
- **知识体检（Lint）**：扫描过时、矛盾或低价值条目并给出理由；先生成报告，用户在面板确认后才标记为 `superseded`（可恢复，不物理删除）。
- **干货晋升（Promote）**：从会话级/项目级记忆中提炼值得长期保留的主题建议，用户勾选确认后合并晋升到项目级或全局级。

### 侧边栏「记忆」面板

- **首页记忆卡片**：全局 / 项目 / 会话分组折叠，统一等高卡片与安全 Markdown 渲染；支持搜索高亮（含主题页标题与标签）、「含已过时」开关、行内编辑、详情预览/编辑切换、复制、删除与提升层级。
- **「百科」弹窗**：浏览 `index.md` 目录（可折叠）、阅读/编辑主题页（分屏实时预览）、手动触发编译、查看 `log.md` 演进日志。
- **知识图谱**：Canvas 2D 力导向图（替代大量 SVG 节点），原子记忆与主题百科双圈枢纽展示；切到 `mem0` 后端时图谱与百科入口自动隐藏并优雅降级。
- **会话助理与设置 ⚙**：管理全局/项目/会话人设与指令、自动提炼开关、存储后端与混合向量开关、依赖状态、全量回填与百科维护工具。弹窗开启时自动暂停后台轮询，减少闪烁与卡顿。

人设文件位置（改动约 10 秒内对当前会话生效，插件每 10 秒比对 hash）：

| 层 | 路径 |
|---|---|
| 全局 | `%DSH_HOME%\mem0\persona.global.md` |
| 项目 | `<项目>\.dsh\persona.md` |
| 会话人设 | `%DSH_HOME%\mem0\persona\<session-id>.md` |
| 会话指令 | `%DSH_HOME%\mem0\instructions\<session-id>.md` |

### 命令行

Windows 下使用仓库根（或安装目录）的 `mem0.cmd`：

```powershell
mem0.cmd stats                                   # 统计
mem0.cmd ls [--project X] [--session ID] [--about user|agent]
mem0.cmd show <id>                               # 单条详情 + 历史
mem0.cmd set <id> --text "…" [--scope project]
mem0.cmd add "…" [--scope session|project|global] [--about user|agent]
mem0.cmd rm --project X --yes                    # 或 rm --session ID --yes
mem0.cmd promote --session ID --to project --yes # CLI 作用域提升（与百科 Promote 建议不同）
mem0.cmd expire --source sweep --days 30 --yes   # 仅 mem0 后端支持 TTL
mem0.cmd dedupe --threshold 0.95 [--yes]
mem0.cmd backfill [--days 7] [--max-turns N]
mem0.cmd gc [--grace 60] [--policy delete|delete-all|promote|keep] [--yes]
mem0.cmd sessions | titles --ids a,b | panel | ingest --session ID
mem0.cmd export data\backup.json
mem0.cmd import data\backup.json

mem0.cmd storage [--backend wiki|mem0] [--migrate]
mem0.cmd migrate [--force]
mem0.cmd health                                  # wiki 断链 / 孤立页面
mem0.cmd transcript [关键词] [--session ID] [--all]
mem0.cmd save-query "问题" --answer "回答"
mem0.cmd queries
mem0.cmd schema                                  # 重新生成 SCHEMA.md
```

> 导出包含 `scope / project / session_id / about / source / turn / tags / created_at`。导入 `wiki` 时全部还原；导入 `mem0` 时 **`created_at` 无法还原**（由 mem0 重新写时间），结果中的 `timestampsPreserved` 会明确标识这一点。

### HTTP API

本地回环服务监听 `127.0.0.1`（端口写在 `data/http-port.txt`，默认 8799）：

- **基础与状态**：`GET /health`、`GET /panel`、`GET /list`、`GET /storage`、`GET /cache`、`GET /schema`
- **后端与迁移**：`POST /storage`（切后端或开关 `hybridVector`）、`POST /migrate`
- **Wiki 页面与图谱**：`GET /wiki/page`、`GET /wiki/graph`、`GET /wiki/graph/all`、`GET/POST /wiki/graph/config`、`GET /wiki/health`、`POST /wiki/update`、`POST /wiki/sync`
- **百科与治理**：`GET /wiki/topics`、`GET /wiki/log`、`POST /wiki/topics/compile`、`POST /wiki/topics/save`、`GET /wiki/lint/status` + `POST /wiki/lint/start|apply`、`POST /wiki/promote/suggest|apply`、`POST /wiki/compact`
- **提炼与向量侧车**：`GET /wiki/enrich/status` + `POST /wiki/enrich|enrich/start|enrich/stop`、`GET /wiki/vectors/status` + `POST /wiki/vectors/backfill`、`GET /embed/status` + `POST /embed/config`
- **原文与问答**：`GET /transcript`、`GET /provenance`、`GET/POST /queries`
- **模型工具端点**：`POST /tools/search|list|add|delete|recall|transcript|snapshot|recall_step`（供宿主插件内部调用）
- **DSH Web 挂载路由**：`/mem0/api/*`（`panel` / `list` / `sessions` / `current` / `backfill/status`，及 `POST add` / `delete` / `set` / `batch` / `persona` / `session-config` / `settings` / `gc` / `ingest` / `backfill` 等）

---

## 记忆模型

### 三层作用域与「关于谁」

| scope | 可见范围 | 典型内容 |
|---|---|---|
| `session` | 仅本会话 | 对话中的临时上下文、未定论方案 |
| `project` | 本项目所有会话 | 项目约定、路径、架构决定、踩坑记录 |
| `global` | 所有项目 | 用户语言/工具偏好、通用环境事实 |

- `about=user`（默认）：关于用户的事实与偏好，走 LLM 提炼。
- `about=agent`：助手自己的笔记、决定、工作状态，原文入库不改写。

### 读取规则（服务端强制）

| `scope` 参数 | 实际读取范围 |
|---|---|
| `auto`（默认） | 本会话 + 本项目 + 全局 |
| `project` | 本项目共享记忆 |
| `session` | 仅本会话 |
| `global` | 仅全局 |
| `all` | **本项目所有会话** + 全局（不是全库） |

要读另一个项目必须显式传 `project="<项目名>"`。该规则由 `_scopes_for()`（mem0）和 `_filters_for()`（wiki）在服务端执行，模型无法绕过。`memory_transcript` 的 `include_all` 同样只扩大到当前项目。

### 面板接口安全边界

`/mem0/api` 挂在 DSH Web 服务上，写操作受三层约束：

| 层 | 机制 |
|---|---|
| Host 校验 | 非 `127.0.0.1` / `localhost` / `[::1]` 的 Host 直接拒绝（防 DNS rebinding） |
| 同源校验 | `POST` 等写请求要求 `Origin` 或 `Referer` 与 Host 一致 |
| 输入约束 | 请求体上限 512 KB、仅接受 `application/json`；会话 ID 须属于已知会话，项目 `cwd` 须在 DSH 实际工作区内，拒绝 `..` 与路径分隔符 |

人设文件路径由 `personaFile()` 在上述校验通过后拼出，校验失败返回空路径不写入。

### 自动提炼与会话删除策略

- sweeper 线程每 45 秒扫描最近会话日志，每次最多处理 3 轮；`turn/end` 后入库，日志 20 秒无更新则把未闭合的最后一轮也入库。
- 门槛：用户消息 ≥ 8 字 **或** 助手回复 ≥ 100 字；短问短答跳过。回填进行时 sweeper 只处理最新会话，避免争抢资源（`mem0` 后端下也避免抢 Qdrant 写锁）。
- 会话被删除 / 归档后，按会话删除策略处理其 `session` 级记忆（60 秒宽限期，面板加载触发检查、60 秒限流）：

| 策略 | 行为 |
|---|---|
| `delete`（默认） | 删会话级记忆，保留已提升到项目/全局的 |
| `delete-all` | 连同由该会话提升出去的也一并删 |
| `promote` | 不删，转为项目级保留 |
| `keep` | 保留数据，只是不再列出 |

---

## 目录结构

```text
dsh-llmwiki-mem0/                 # 本地目录名可保留原名，不强制改文件夹
├── package.json                  # ★ 权威 DSH / npm 包清单（name=dsh-llmwiki-mem0，main → plugin/index.js）
├── index.json                    # DSH Discover 插件市场清单（format 1）
├── LICENSE                       # MIT
├── requirements*.txt             # 根目录依赖清单（wiki / mem0 / 合集）
├── mem0.cmd / mem0-hook.cmd       # Windows CLI 与 hook 入口
├── install-to-dsh.ps1            # 可选 profile patch / hook 写入脚本
├── plugin/                       # 插件源码（宿主 + 客户端面板 + 打包子清单）
│   ├── package.json              # 旧开发方式用（版本、engines.dsh 与根同步）
│   ├── index.js                  # 宿主插件：6 个工具、人设与快照注入、pre-step 召回、/mem0/api
│   ├── client.cjs                # 侧边栏面板：卡片、百科分屏编辑、Canvas 图谱、体检与晋升、设置
│   ├── setup.cjs                 # 按后端自动安装 pylibs 依赖（首次加载后台调用）
│   ├── service.cjs / cli-runner.cjs / request-recovery.cjs # 服务生命周期、CLI 调用与重试
│   ├── requirements*.txt         # 随 npm 包分发的依赖清单
│   ├── cordis.patch.yml          # 自动把插件插入 profile
│   ├── locale/ · docs/ · icon.svg
│   └── selftest_*.mjs            # 9 个 Node 自测脚本
├── server/
│   ├── mem0_mcp_server.py        # 回环 HTTP + 双后端分发 + sweeper + 迁移与依赖安装
│   ├── mem0_wiki.py              # wiki 存储：Markdown + FTS5 + 双链 + 三路召回 + 可选向量侧车
│   ├── wiki_topics.py            # LLM Wiki 层：reconcile、topics/index/log、lint、promote
│   ├── mem0_autosave.py          # 会话日志 zstd 解码 / 轮次提炼 / gc
│   ├── mem0_cli.py               # CLI + 面板数据装配
│   ├── dsh_llm.py                # 读取 DSH LLM / embedder 配置（零依赖 YAML 子集解析）
│   ├── mem0_config.json          # use_dsh 开关 + 向量库配置（不含密钥）
│   └── selftest_*.py             # 10 个 Python 自测脚本（含 selftest_llmwiki.py）
├── skill/SKILL.md                # 给 agent 的记忆使用技能
├── AGENTS-workspace.md           # 工作区约定示例（可并入自己的 AGENTS.md）
├── patch-block.yml / patch-hook.yml # 备用 cordis 片段
└── scripts/release.mjs           # 发版脚本（递增版本、更新 index.json、可选推送）
```

npm 打包由根 `package.json` 的 `files` 白名单控制（只含 `plugin/`、`server/`、`skill/`、依赖清单和文档）。`data/`（运行数据）、`pylibs/`（自动安装的 Python 包）、`runtime/`（可选自带 Python）、`node_modules/` 和 `scripts/` 均**不会**打进 npm 包（见 `.npmignore`）。运行时所需的 `@deepseek-ai/schemastery` 通过 `dependencies` 声明由包管理器安装。

自测共 19 项（10 Python + 9 Node），覆盖三层隔离、wiki 检索与 LLM Wiki 治理、迁移、回填归属、面板路由安全、npm pack 产物完整性、端口冲突与服务恢复、真实重启及客户端 payload 规则等。

---

## 已知限制

- **宿主与面板改动需重启 DSH**：bundle 型插件与客户端 bundle 只在启动时加载；人设 Markdown 文件修改约 10 秒热生效。
- **LLM 后台任务耗时**：wiki 的手动记忆读写与检索是毫秒级，但自动提炼、reconcile、主题编译、lint/promote 需要调用 LLM，受网关速度影响；`mem0` 后端的读写本身通常也要走一次网络（约 2–5 秒）。
- **Qdrant 单写锁（仅 `mem0` 后端）**：回填运行时 sweeper 会避让，但 CLI 写操作偶发遇到「记忆库被占用」，稍后重试即可；`wiki` 后端无此问题。
- **混合向量侧车依赖 embedding 端点**：开启 `hybridVector` 但端点不支持 `/embeddings` 时会自动降级为纯文本检索，不报错中断。
- **新会话标题**：取日志里最后一个 `session/title` 事件；空会话回退显示「项目 · 时间」。
- **不要存密钥与一次性信息**：不要存 token、密码、一次性任务细节或直接从代码 / git 能读到的内容。

---

## 来源与许可

- [DeepSeek Harness](https://github.com/deepseek-ai) — 插件宿主
- [mem0](https://github.com/mem0ai/mem0) — 可选向量记忆后端（Apache-2.0，`mem0ai` 依赖遵循其自身许可证）
- llmwiki — Markdown Wiki 架构设计参考（本项目为独立实现，无 llmwiki 运行时依赖，并在原文保留、作用域隔离和 reconcile 机制上做了不同取舍）
- 本插件集成代码 — [MIT](LICENSE)
