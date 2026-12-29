# dsh-llmwiki-mem0

> 为 [DeepSeek Harness](https://github.com/deepseek-ai)（DSH）打造的**长期记忆 + LLM Wiki + Dot 全局项目助理**插件：默认采用本地 Markdown 知识百科（借鉴 llmwiki 架构），可随时切换 [mem0](https://github.com/mem0ai/mem0) 向量记忆；内置**三层隔离记忆**、**三层人设与指令热更新**、**Dot 跨项目实时汇报与流式问答**以及**深浅主题自适应的知识图谱面板**。

对话里的事实、偏好、约定和项目进展，会在后台自动提炼并合并进本地知识库；新会话启动时自动注入分层人设、工作指令和百科目录。数据默认全部保存在本机 Markdown 与 SQLite 中，不依赖外部向量服务或 Docker；中国大陆网络内置 PyPI 国内镜像自动回退，开箱即用。

![记忆面板：助理卡片与记忆列表](plugin/docs/preview.svg)

完整版本演进记录见 [CHANGELOG.md](CHANGELOG.md)。

---

## 核心特性

- **双存储后端，依赖彻底隔离**：默认 `wiki`（每条记忆一个 Markdown 文件 + SQLite FTS5 索引，**默认无需 embedding 与 mem0 依赖**）。切到 `mem0`（Qdrant 向量库）时先检测依赖与向量化端点，缺失依赖时停留在 Wiki 并引导选源安装，失败绝不影响 Wiki 正常运行，安装成功且通过向量化校验后自动完成切换，全程无需重启。
- **Dot 全局项目助理（独立侧边栏「助理」）**：后台自动扫描你关注的 DSH 项目会话进展，生成结构化完成/阻塞汇报（默认折叠展示最新 3 条，支持「仅看未读」与定高滚动展开）；底部支持**端到端 SSE 流式跨项目问答**（逐段 Markdown 渲染 + 闪烁光标 + 离线摘要兜底）与三页式大白话配置弹窗（内置「精炼幕僚 / 项目经理 / 技术搭子」性格预设）。
- **三层记忆隔离**：`session`（本会话）/ `project`（本项目所有会话）/ `global`（所有项目）。读取范围由服务端强制过滤，多会话并发不会串项目，跨项目检索必须显式指定。
- **LLM Wiki 知识治理**：自动提炼不是简单追加——`wikiReconcile` 会比对同作用域相似事实，执行 `ADD / UPDATE / SUPERSEDE / SKIP` 并写入可审计的 `log.md`；支持按项目与全局编译 `topics/*.md` 主题百科和 `index.md` 总目录。
- **知识体检与干货晋升**：自动扫描过时或矛盾记忆（先出报告、确认后标记 `superseded`，非破坏性删除），并把高价值会话经验提炼晋升为项目级或全局级主题页。
- **Canvas 2D 知识图谱与画布主题切换**：关系优先 + 点击展开标签（分组名常显、有语义连线的记忆展示紧凑内容、点击任意节点展开自身及全部关联邻居与右侧「关联内容」列表）；顶部支持一键切换 **`跟随系统 / 浅色清爽 / 深色星空`** 画布主题（点阵背景 + 节点柔和光晕 + 高对比度胶囊，切换瞬时换肤不重拉节点、不重算布局）。
- **原文可回看**：每轮对话原文仍保存在 DSH 会话日志中，同时建立可检索索引；记忆记录来源轮次（provenance），面板与 CLI 都能直接溯源到原对话。
- **多路召回 + 可选向量侧车**：关键词（FTS5 trigram）+ `[[双链]]` 图谱 + 时间新鲜度三路 RRF 融合，叠加遗忘曲线强度；`wiki` 模式下同样支持在设置页手动配置与探测 Embedding 端点，开启 `hybridVector` 用本地 SQLite 向量侧车增强语义召回。
- **三层人设与指令自动注入**：全局 → 项目 → 会话三层**人设（persona）+ 指令（instructions）**叠加注入，并附带 `index.md` 百科目录快照与 `agent/pre-step` 步骤级精准回忆；改文件后约 10 秒热更新生效。
- **零门槛安装与国内镜像源加速**：兼容 DSH `0.3.x` 与 `0.4.0-rc.1`，自动发现 DSH 内置 Python 运行时（系统未装 Python 也能直接用）；PyPI 安装默认按 **清华大学（TUNA）→ 阿里云 → 官方 PyPI** 自动回退，并支持腾讯云、中科大与企业内网自定义源。

---

## Dot 全局项目助理

除侧边栏「记忆」面板外，插件还注册了独立的侧边栏入口 **「助理」（`mem0-dot`）**（在「记忆」面板中也可通过 `Dot 助理` 页签直接访问）：

- **状态圆点与项目脉冲**：顶部以柔和呼吸灯展示监测状态，仅保留「刷新」与「配置」两个高频动作；下方以胶囊展示当前活跃/关注项目，点击即可按项目筛选汇报与提问范围。
- **紧凑汇报折叠**：最新汇报默认仅展示**最新 3 条**单行紧凑卡片（点击单条展开结论、已完成项、下一步建议及「标为已读 / 记入长期记忆 / 查看原文」），超出 3 条可通过 **「展开更多汇报 / 收起至最新 3 条」** 在定高滚动区浏览，并支持一键 **「仅看未读」**，不会挤压下方对话框。
- **端到端 SSE 流式问答**：直接向 Dot 提问跨项目进展、阻塞项或下一步计划；请求经 `POST /mem0/api/assistant/chat/stream` 打通上游模型 `stream: true` → 宿主实时透传 → 前端逐段渲染 Markdown 与闪烁光标；当模型未连接或不支持流式时，自动降级为基于本地汇报与记忆的摘要分段输出，对话历史自动持久化。
- **三页式大白话配置（「配置 Dot 助理」）**：
  1. **关注的项目**：逐项目开关监测与汇报，支持内联编写每个项目的专属工作偏好（写入 `<项目>/.dsh/instructions.md`）；
  2. **汇报与性格**：一键切换「精炼幕僚 / 项目经理 / 技术搭子」三套性格预设、汇报时机（任务完成后 / 定时巡检 / 手动刷新）、汇报专用模型选择与高级参数折叠区；
  3. **单会话定制**：按需覆盖某个会话的人设与指令。

---

## 与 llmwiki、mem0 的关系

本项目是**独立实现**的 DSH 插件，不是把 llmwiki 或 mem0 简单包一层：

- **借鉴 llmwiki 的部分**：Markdown 文件即数据源、`[[双链]]` 图谱、FTS 索引与缓存、三层作用域（会话/项目/全局）、主题页（`topics/`）+ 目录页（`index.md`）+ 演进日志（`log.md`）、状态演进（reconcile）与知识体检（lint）。
- **刻意不同于 llmwiki 的部分**：llmwiki 的 `chronicle → curate` 流程用 LLM 摘要替换原文，并会过滤短条目；本项目保留完整原始对话索引，短偏好也能入库，每条自动记忆都能溯源到具体对话轮次。
- **没有外部 `llmwiki` 运行时依赖**：wiki 后端由 `server/mem0_wiki.py` 与 `server/wiki_topics.py` 实现，核心存储和检索只依赖 Python 标准库（读取 DSH zstd 压缩日志需要 `zstandard`）。
- **mem0 是完全隔离的可选后端**：只有切到 `mem0` 向量后端时才需要安装 `mem0ai`、`qdrant-client`、`openai` 并验证 Embedding 端点。`wiki` 后端下这些包完全不装也不会产生任何报错。

---

## 存储后端：wiki（默认）与 mem0

两种后端提供同一套模型工具、管理面板与 CLI，读写隔离语义一致。

| | `wiki`（默认，Markdown LLM Wiki） | `mem0`（向量记忆） |
|---|---|---|
| 存储形态 | Markdown 文件（frontmatter）+ `topics/` 百科 + `index.md` / `log.md` | Qdrant 本地向量库 + SQLite 历史 |
| 默认检索 | FTS5 trigram + 双链图谱 + 时间新鲜度（RRF），可加混合向量侧车 | embedding 向量相似度 |
| 知识组织 | 原子事实 + 主题百科 + `log.md` 演进记录 + `[[双链]]` + 知识图谱 | 扁平记忆条目 |
| 需要 embedding 接口 | **默认不需要**（设置页随时可配置，开启 `hybridVector` 时使用） | **切换前强制校验可用** |
| 写入 / 检索耗时 | 常规读写毫秒级；LLM 提炼 / 百科编译在后台进行 | 读写通常需一次 LLM / embedding 网络调用（约 2–5 秒） |
| 单进程写锁 | SQLite（支持多进程读写与跨进程重试） | Qdrant 本地模式单写锁，CLI / 回填可能抢锁 |
| Python 依赖 | 仅 `zstandard`（记忆读写本身只用标准库；离线未装也不阻断启动） | 额外需要 `mem0ai==2.2.1`、`qdrant-client`、`openai`（按需引导安装） |
| TTL（`expire`） | 不支持（无 TTL 概念，会直接提示） | 支持 |
| 适用场景 | 偏好、决定、约定、踩坑、项目百科与图谱沉淀，可读可改可进 git | 已有 mem0 数据或强依赖向量模糊召回的场景 |

### 数据目录结构

- **通过插件市场 / npm 安装**：默认存放在 `%DSH_HOME%mem0data`（例如 `C:Users<用户名>.dshmem0data`），插件升级或重装时数据完整保留；
- **本地 Git 源码开发目录**：默认使用 `<仓库目录>data`；
- **自定义路径**：可通过插件配置 `dataDir` 或环境变量 `MEM0_STATE_DIR` / `MEM0_WIKI_DIR` 指定。

```text
<dataDir>/
├── wiki/
│   ├── global/
│   │   ├── index.md                         # 全局主题百科总目录（新会话快照注入来源）
│   │   ├── log.md                           # 全局记忆演进日志（ADD / UPDATE / SUPERSEDE 等）
│   │   ├── topics/<主题>.md                 # 全局主题页（含 [[双链]] 与来源引用）
│   │   └── <memory-id>.md                   # 全局原子记忆
│   ├── project/<项目>/
│   │   ├── index.md · log.md · topics/…     # 每个项目独立一套迷你百科
│   │   └── <memory-id>.md
│   ├── session/<项目>/<会话>/<memory-id>.md # 会话级记忆
│   ├── queries/<日期>-<问题>-<短id>.md      # 手动保存的问答（含依据的记忆链接）
│   ├── SCHEMA.md                            # 自动生成的记忆库结构说明
│   └── index.db                             # FTS5 + 双链边表 + 对话轮次索引 + 可选向量侧车（可删重建）
├── assistant-monitor.json                   # Dot 助理监测配置、关注项目与性格预设
├── assistant-reports.json                   # Dot 实时项目进展汇报
├── assistant-chat.json                      # Dot 跨项目流式对话历史
└── storage.json                             # 当前存储后端、hybridVector、图谱主题与迁移状态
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

### 切换后端、依赖隔离与自动迁移

```powershell
mem0.cmd storage                              # 查看当前后端、记忆库位置、迁移状态
mem0.cmd storage --backend mem0               # 切到 mem0 向量库
mem0.cmd storage --backend wiki --migrate     # 切到 wiki 并把 mem0 记忆导入
mem0.cmd migrate [--force]                    # 只执行迁移
mem0.cmd health                               # 检查 wiki 断链 / 孤立页面
```

也可以在面板「设置 ⚙ → 存储与依赖」中一键切换（后端优先级：`MEM0_BACKEND` 环境变量 > `storage.json` > `server/mem0_config.json` > 默认 `wiki`）：

- **按需引导安装 + 失败回守**：在 `wiki` 模式下，即使 `mem0` 依赖未装或曾安装失败，界面**零报错**且不影响使用。点击切换「mem0 向量库」时先实时探测依赖：缺失则停留在 LLM Wiki 并弹出内联引导卡（可选国内镜像源、实时显示安装进度与当前镜像）；若因网络失败则继续停留在 Wiki 并展示具体报错与「换源重试」；只有依赖装好才进入下一步。
- **向量化前置校验**：`mem0` 强依赖 Embedding 接口，切换前前后端双端实时探测 `/embed/status?probe=1`，若未配置或端点不可达，自动拦截切换并展开「向量化（Embedding）」配置表单，保存并验证通过后才切入 `mem0`。
- **自动迁移**：第一次以 `wiki` 运行且 wiki 库为空时，服务启动后会在后台把 mem0 已有记忆连同 `scope / project / session / about / created_at` 一起导入，结果记录在 `storage.json` 的 `migration` 中，不会重复执行（可用 `MEM0_MIGRATION_RETRY_SEC` / `MEM0_MIGRATION_MAX_ATTEMPTS` 调整重试，`0` 关闭）。

### 依赖清单与国内 PyPI 镜像加速

依赖按后端拆成两份清单（仓库根与 `plugin/` 下各有一份，`plugin/*.txt` 在 npm 打包白名单内）：

| 文件 | 内容 | 用途 |
|---|---|---|
| `requirements-wiki.txt` | `zstandard` | `wiki` 后端最小依赖 |
| `requirements-mem0.txt` | `mem0ai==2.2.1`、`qdrant-client`、`openai` | 切到 `mem0` 时按需引导安装 |
| `requirements.txt` | 上述两者合集 | 手动一次性装齐或旧布局回退 |

- **国内高速源与自动回退**：在「设置 ⚙ → 存储与依赖 → Python 镜像源（PyPI）」或环境变量 `MEM0_PIP_MIRROR` / `MEM0_PIP_INDEX` 中可自由切换：
  - **`auto`（默认）**：清华大学镜像源（TUNA）→ 阿里云镜像源 → 官方 PyPI 自动回退，多清单安装命中可用源后自动沿用；
  - **内置预设**：`tsinghua`（清华）、`aliyun`（阿里云）、`tencent`（腾讯云）、`ustc`（中科大）、`pypi`（官方）、`custom`（自定义/企业内网私服）；
  - 自动附加 `--timeout 30 --retries 2` 与 `--trusted-host`（`uv` 对 HTTP 源自动附加 `--allow-insecure-host`），并在失败时提取真实 pip/uv 报错原因。
- 依赖是否就绪以**真实 import** 判定，首次加载插件仅按 `wiki` 准备最小依赖，**绝不强制安装 mem0 全家桶**。

---

## 兼容版本

| 组件 | 要求 |
|---|---|
| DeepSeek Harness | `^0.3.0-rc.1 || ^0.4.0-rc.1`（已在 DSH 0.3.x 与 0.4.0-rc.1 验证插件生命周期、工具注册、Web 路由、侧边栏槽位与 `session_projcache` 标题读取） |
| Node（DSH 自带运行时） | `^22.19.0 || >=24.0.0` |
| Python | 3.10+（未安装系统 Python 时自动复用 DSH 内置主运行时 Python） |
| Embedder（可选 / mem0 必需） | 任意 OpenAI 兼容 `/embeddings` 端点（默认 `bge-m3`，1024 维；支持面板手动配置与实测） |
| LLM（提炼 / 百科 / Dot 助理用） | 任意 OpenAI 兼容 chat 端点，默认直接复用 DSH 当前模型配置（Dot 助理也可单独指定模型） |
| 向量库 | `wiki` 后端不需要 Qdrant（可选向量侧车存 SQLite `index.db`）；`mem0` 后端使用本地 Qdrant（`qdrant/`，无需 Docker） |
| wiki 索引 | Python 自带 SQLite FTS5 `trigram` |

---

## 架构

```text
┌──────────────────────────── DeepSeek Harness ────────────────────────────┐
│  Agent / 模型                                                            │
│    │ 6 个宿主工具（memory_*）            ▲ 自动上下文注入                  │
│    ▼                                    │ agent/created：三层人设+指令    │
│  plugin/index.js（宿主插件）            │                + index.md 快照  │
│    · ctx.tools.register 带会话上下文    │ agent/pre-step：步骤级相关回忆  │
│    · 三层人设与指令叠加（~10s 热更新）  │                                │
│    · /mem0/api/*（Host/同源/SSE透传）   │                                │
│    · 隔离管理 wiki / mem0 依赖与进程    │                                │
└────────────────────────────────────────┼─────────────────────────────────┘
                                         │ 127.0.0.1 回环 HTTP（默认 8799，带 Bearer Token）
┌────────────────────────────────────────┼─────────────────────────────────┐
│  server/mem0_mcp_server.py（ThreadingHTTPServer）                        │
│  · /tools/* 读写 · sweeper 自动提炼 · 面板/图谱/向量化探测接口           │
│  · assistant_monitor.py：项目进展巡检、结构化汇报、SSE 流式跨项目问答     │
│  · storage_backend() 分发：                                             │
│      ├─ wiki（默认）：mem0_wiki.py + wiki_topics.py                      │
│      │    Markdown + FTS5 + 双链图谱 + reconcile + topics/index/log      │
│      │    + lint/promote + 可选 SQLite 向量侧车                          │
│      └─ mem0：mem0ai + Qdrant 本地向量库 + embedding 端点                │
└─────────────────────────────────────────────────────────────────────────┘

侧边栏双入口 plugin/client.cjs（「记忆」MemoryPanel + 「助理」DotPanel）
    └── /mem0/api/*（含 SSE /assistant/chat/stream）──► plugin/index.js ──► 本地回环服务
```

**为什么不走 MCP 工具？** DSH 的 MCP 进程在整个 profile 内共享一个实例，无法区分调用来自哪个会话。直接注册宿主工具能在执行时拿到 `exec.agent.session.header`（会话 ID 与工作目录），从根上避免多会话串记忆。Python 进程只承担回环 HTTP 服务、自动提炼、百科编译与 Dot 助理巡检。

---

## 安装

### 方式一：DSH「发现（Discover）」插件市场（支持界面内一键升级，推荐）

1. 在 DSH 左侧「插件」页启用「插件市场（Discover）」，进入「发现」页签。
2. 添加市场源地址：`https://github.com/wulvfeng/dsh-mem0-memory-hub`（仓库根自带符合 DSH format-1 规范的 `index.json`）。
3. 点击安装并**重启 DSH**。后续发布新版本并更新 `index.json` 后，界面会直接显示「更新」按钮。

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

### Python 依赖如何自动就绪

- **零系统 Python 也能用**：解释器按顺序自动查找：插件配置 `pythonPath` → `MEM0_PYTHON` → 插件自带 `runtime/python/` → PATH 中的 `python` / `python3` / `py` → **DSH 自带主运行时 Python**（`%DSH_HOME%/dsh-runtimes/dsh-primary-runtime` 与桌面端 `<resources>/runtime/primary-runtime`）。
- **国内源后台安装，不阻塞启动**：首次加载插件时，`plugin/setup.cjs` 的 `ensureDepsAsync()` 在后台仅按当前存储后端准备依赖（默认 `wiki` 只装 `zstandard`），有 `uv` 时优先走 `uv pip install --no-compile`，否则回落 `pip --prefer-binary --no-compile`，默认优先清华 TUNA / 阿里云镜像源装进 `<安装目录>/pylibs/`。
- **运行中即装即用**：`pylibs/`（含 Windows 的 `win32`、`win32/lib`）已在服务启动时加入 `sys.path`，每次 import 前自动刷新导入缓存，运行中刚装好的 `mem0` 依赖无需重启立即可用。
- **幂等与容错**：已可真实 import 就 0ms 跳过；即便处于完全断网环境导致 `zstandard` 安装失败，LLM Wiki 面板与手动记忆仍可照常打开，并可在设置页随时切镜像源重试。
- **环境变量控制**：离线/自管环境可设 `MEM0_SKIP_SETUP=1`，强制重装设 `MEM0_FORCE=1`，指定镜像预设设 `MEM0_PIP_MIRROR=tsinghua|aliyun|tencent|ustc|pypi|auto`，指定自定义源设 `MEM0_PIP_INDEX=<url>`。也可手动执行 `node plugin/setup.cjs`。

> **为什么不在 `postinstall` 里装依赖**：pnpm 10+ 默认拦截第三方包安装脚本，带 `postinstall` 会让 `dsh plugin add` 报 `ERR_PNPM_IGNORED_BUILDS`。改到首次加载时后台安装，任何 pnpm 配置下都能一行装成功。

### 其他安装与维护者发版

```bash
# 本地源码开发：link 仓库根
dsh plugin --profile desktop add link:/absolute/path/to/dsh-mem0-memory-hub

# 从 npm 安装（包名 dsh-llmwiki-mem0，原 dsh-mem0-memory-hub）
dsh plugin --profile desktop add dsh-llmwiki-mem0
```

> `plugin/package.json` 仅保留给「只 link 插件半部」的旧开发方式；公开分发与一行安装以根 `package.json` 为准。改版本、依赖或 `engines.dsh` 时两处保持同步。

维护者发版：

```powershell
# 自动更新两个 package.json 版本、提交 release commit、刷新 index.json 精确 commit SHA 并推送
node scripts/release.mjs 0.6.6 --push

# 同步发布到 npm（publishConfig.access 已设为 public）
npm login
npm publish
```

> **改名说明**：npm 包名已由 `dsh-mem0-memory-hub` 改为 `dsh-llmwiki-mem0`。Cordis 内部插件 `id` 仍为 `dsh-mem0`，已有 profile 配置、记忆与人设数据完全兼容。GitHub 仓库地址保持 `github.com/wulvfeng/dsh-mem0-memory-hub`，Discover 市场源地址无需修改。

安装后验证（bundle 型插件需重启 DSH 生效）：

```bash
dsh --profile desktop --dump-config | grep -B1 -A2 "dsh-mem0"
```

### 可选：profile patch 片段与 hook（多数用户跳过）

内置 sweeper 与宿主工具已覆盖常规使用，以下仅为旧方案迁移或实验性桥接：

- **空 `mcp-manager.servers`**：仅从旧 MCP 版升级、profile 残留旧 mem0 MCP 条目时使用。
- **autosave Stop hook**：实验性的 Claude Code hook 桥接，一般无需启用（参考 `patch-hook.yml` 注释）。

```powershell
powershell -ExecutionPolicy Bypass -File .install-to-dsh.ps1 -ProfilePath "$env:USERPROFILE.dshprofilesdesktopcordis.patch.yml"
```

---

## 配置

### 模型与 Embedding：默认复用 DSH 配置（零配置）

后端启动时自动读取 DSH 当前模型：

- 从 `<DSH_HOME>/profiles/<profile>/cordis.patch.yml` 读取 `agent-default-model` 和 `llm-pi-ai.providers`（`baseURL` / `apiKeyEnv`）；
- 从 `<DSH_HOME>/.credentials.yaml` 的 `refs` 按 `apiKeyEnv` 取密钥（经环境变量传递，不写入本插件文件）；
- Embedding 可在面板「设置 ⚙ → 存储与依赖 → 向量化（Embedding）」随时**手动配置与实时检测**（同时支持 `wiki` 混合向量与 `mem0` 后端），未手动配置时默认继承 DSH 兼容端点（`bge-m3`，1024 维）。

可用环境变量覆盖（均可选，`server/dsh_llm.py` 负责读取，零第三方依赖）：

| 环境变量 | 作用 | 默认来源 |
|---|---|---|
| `MEM0_STATE_DIR` / `MEM0_DATA_DIR` | 指定数据目录（wiki、qdrant、汇报、配置） | 市场安装 `<DSH_HOME>/mem0/data`；git 开发 `<root>/data` |
| `MEM0_PIP_MIRROR` | PyPI 镜像源预设（`auto/tsinghua/aliyun/tencent/ustc/pypi/custom`） | `auto`（清华 → 阿里云 → PyPI） |
| `MEM0_PIP_INDEX` | 强制指定自定义 PyPI 源 URL | 面板设置 `pipIndexUrl` |
| `MEM0_LLM_PROVIDER` / `MEM0_LLM_MODEL` | 指定 provider / 模型 ID | DSH `agent-default-model` |
| `MEM0_LLM_BASE_URL` | chat 端点 | DSH provider `baseURL` |
| `MEM0_LLM_API_KEY` | chat 密钥 | DSH `apiKeyEnv` → `.credentials.yaml` |
| `MEM0_EMBED_BASE_URL` | embedding 端点 | 面板保存配置 → 同 chat 端点 |
| `MEM0_EMBED_MODEL` | embedding 模型 | `bge-m3` |
| `MEM0_EMBED_API_KEY` | embedding 密钥 | 面板保存配置 → 同 chat 密钥 |
| `MEM0_EMBED_DIMS` | 向量维度 | `1024` |
| `MEM0_WIKI_DISTILL` | wiki 自动提炼开关（`0` 关闭） | 开（或设置项 `wikiDistill`） |
| `MEM0_WIKI_RECONCILE` | 写入冲突合并开关（`0` 关闭） | 开（或设置项 `wikiReconcile`） |
| `MEM0_HYBRID_VECTOR` | wiki 混合向量侧车开关 | 关（或设置项 `hybridVector`） |

> **Embedding 注意**：不少 chat 网关不支持 `/embeddings`。若需要使用 `mem0` 后端或 `wiki` 的 `hybridVector` 混合检索，可在设置页「向量化（Embedding）」卡片填入专用的 OpenAI 兼容 embedding 地址与模型并点击检测；`MEM0_EMBED_DIMS` 须与模型实际维度一致。`wiki` 向量侧车写入为 best-effort，异常时自动降级为纯文本检索，不影响正常读写。

`server/mem0_config.json` 只保存向量库与生成参数，`llm` / `embedder` 缺省 `"use_dsh": true`（文件里显式写的值优先），仓库中不含密钥或内网地址。

### 插件设置（DSH 插件配置 / Schemastery）

`plugin/index.js` 的 `Config` 支持以下字段，均可留空走自动推导：

| 字段 | 含义 | 默认 |
|---|---|---|
| `home` | DSH 家目录 | `$DSH_HOME` 或 `~/.dsh` |
| `root` | 插件安装目录（定位 `server/` 与 `runtime/`） | 从插件自身位置向上查找（`resolveRoot()`） |
| `dataDir` | 记忆、百科、Dot 汇报与运行状态存储目录 | `$MEM0_STATE_DIR` → git 源码 `<root>/data` → 其他 `<home>/mem0/data` |
| `pythonPath` | Python 解释器路径 | `<root>/runtime/python` → PATH → DSH 内置主运行时 Python |
| `serverPath` | 后端脚本路径 | `<root>/server/mem0_mcp_server.py` |
| `userId` | mem0 用户 ID | 后端按 DSH 匿名 ID / `$MEM0_USER_ID` 推导 |
| `embedBaseUrl` | 可选专用 OpenAI 兼容 Embedding 端点 | 跟随 DSH 网关或面板设置 |
| `embedApiKey` | 可选专用 Embedding API Key | 跟随 DSH 凭据或面板设置 |
| `embedModel` | 可选 Embedding 模型 ID | `mem0_config.json` / `bge-m3` |

---

## 使用

### 自动上下文注入

- **会话创建（`agent/created`）**：自动叠加注入**全局 → 项目 → 会话三层人设与三层指令**，并附带对应作用域已编译的 `index.md` 百科目录快照。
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

双链图谱、知识体检、Dot 助理巡检、原文出处查询、保存问答等能力通过**侧边栏面板、HTTP API 或 CLI** 提供，不作为额外工具占用模型上下文。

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

### 侧边栏面板：「记忆」与「助理」

- **「记忆」面板**：
  - **首页记忆卡片**：全局 / 项目 / 会话分组折叠，统一等高卡片与安全 Markdown 渲染；支持搜索高亮（含主题页标题与标签）、「含已过时」开关、行内编辑、详情预览/编辑切换、复制、两步确认删除与提升层级；内嵌 `Dot 助理` 快捷页签。
  - **「百科」弹窗**：浏览 `index.md` 目录（可折叠）、阅读/编辑主题页（分屏实时预览）、手动触发编译、查看 `log.md` 演进日志。
  - **「知识图谱」弹窗**：Canvas 2D 力导向/聚类图，自动融合四路会话真实标题（兼容 DSH 0.4.0-rc.1 `session_projcache`）；关系优先展示标签，点击任意节点即展开自身与全部直连邻居及右侧「关联内容」列表；顶部支持 **`画布：跟随系统 / 浅色清爽 / 深色星空`** 一键切换并持久化（深色星空自带深蓝灰点阵底色、节点柔光与高对比度胶囊，切换不重拉节点、不打乱布局）。切到 `mem0` 后端时图谱与百科入口自动隐藏并优雅降级。
  - **「设置 ⚙」弹窗**：管理三层人设与指令、存储后端平滑切换（带滑动进度与 Toast）、国内 PyPI 镜像源、`mem0` 按需引导安装、Embedding 向量化手动配置与实测、自动提炼开关、全量回填与百科维护。弹窗开启时自动暂停后台轮询，减少闪烁与卡顿。
- **「助理」独立面板（`mem0-dot`）**：专注跨项目监测、3 条折叠实时汇报与 SSE 流式问答（详见上文「Dot 全局项目助理」）。

三层人设与指令文件位置（改动约 10 秒内对当前会话热生效，插件每 10 秒比对 hash）：

| 层 | 人设（Persona） | 指令（Instructions） |
|---|---|---|
| 全局 | `%DSH_HOME%mem0persona.global.md` | `%DSH_HOME%mem0instructions.global.md` |
| 项目 | `<项目>.dshpersona.md` | `<项目>.dshinstructions.md` |
| 会话 | `%DSH_HOME%mem0persona<session-id>.md` | `%DSH_HOME%mem0instructions<session-id>.md` |

### 命令行

Windows 下使用仓库根（或安装目录）的 `mem0.cmd`（同样支持自动发现 DSH 内置 Python）：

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
mem0.cmd export dataackup.json
mem0.cmd import dataackup.json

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

本地回环服务监听 `127.0.0.1`（端口写在 `<dataDir>/http-port.txt`，默认 8799，写操作及敏感读接口受 Bearer Token 保护）：

- **基础与状态**：`GET /health`、`GET /panel`、`GET /list`、`GET /storage`、`GET /cache`、`GET /schema`
- **后端、依赖与迁移**：`POST /storage`（切后端含 Embedding 校验或开关 `hybridVector`）、`POST /migrate`；宿主路由 `GET /mem0/api/deps/status`、`POST /mem0/api/deps/install`（国内源按需装包）
- **Dot 全局助理**：`GET /assistant/overview`、`GET/POST /assistant/config`、`GET /assistant/reports`、`POST /assistant/reports/scan|read|delete|promote`、`GET/POST /assistant/chat`、`POST /assistant/chat/stream`（SSE 流式问答）、`POST /assistant/chat/clear`
- **Wiki 页面与图谱**：`GET /wiki/page`、`GET /wiki/graph`、`GET /wiki/graph/all`、`GET/POST /wiki/graph/config`（含画布 `theme`）、`GET /wiki/health`、`POST /wiki/update`、`POST /wiki/sync`
- **百科与治理**：`GET /wiki/topics`、`GET /wiki/log`、`POST /wiki/topics/compile`、`POST /wiki/topics/save`、`GET /wiki/lint/status` + `POST /wiki/lint/start|apply`、`POST /wiki/promote/suggest|apply`、`POST /wiki/compact`
- **提炼与向量侧车**：`GET /wiki/enrich/status` + `POST /wiki/enrich|enrich/start|enrich/stop`、`GET /wiki/vectors/status` + `POST /wiki/vectors/backfill`、`GET /embed/status`（支持 `?probe=1` 实测）+ `POST /embed/config`
- **原文与问答**：`GET /transcript`、`GET /provenance`、`GET/POST /queries`
- **模型工具端点**：`POST /tools/search|list|add|delete|recall|transcript|snapshot|recall_step`（供宿主插件内部调用）
- **DSH Web 挂载路由**：`/mem0/api/*`（透传上述能力及 `sessions` / `current` / `persona` / `instructions` / `session-config` / `settings` / `deps/*` / `assistant/*` / `gc` / `ingest` / `backfill` 等）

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

`/mem0/api` 挂在 DSH Web 服务上，写操作与流式接口受三层约束：

| 层 | 机制 |
|---|---|
| Host 校验 | 非 `127.0.0.1` / `localhost` / `[::1]` 的 Host 直接拒绝（防 DNS rebinding） |
| 同源校验 | `POST` 等写请求要求 `Origin` 或 `Referer` 与 Host 一致 |
| 输入约束 | 请求体上限 512 KB、仅接受 `application/json`；会话 ID 须属于已知会话，项目 `cwd` 须在 DSH 实际工作区内，拒绝 `..` 与路径分隔符 |

人设与指令文件路径由 `personaFile()` / `instructionFile()` 在上述校验通过后拼出，校验失败返回空路径不写入。

### 自动提炼与会话删除策略

- sweeper 线程每 45 秒扫描最近会话日志，每次最多处理 3 轮；`turn/end` 后入库，日志 20 秒无更新则把未闭合的最后一轮也入库；同时按配置驱动 Dot 助理巡检生成项目进展汇报。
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
├── mem0.cmd / mem0-hook.cmd       # Windows CLI（自动发现 DSH 内置 Python）与 hook 入口
├── install-to-dsh.ps1            # 可选 profile patch / hook 写入脚本
├── plugin/                       # 插件源码（宿主 + 客户端双面板 + 打包子清单）
│   ├── package.json              # 旧开发方式用（版本、engines.dsh 与根同步）
│   ├── index.js                  # 宿主插件：6 个工具、三层人设/指令注入、pre-step 召回、/mem0/api（含 SSE 与 /deps）
│   ├── client.cjs                # 侧边栏双面板：MemoryPanel（记忆/百科/Canvas图谱/设置）+ DotPanel（全局助理与流式对话）
│   ├── setup.cjs                 # 依赖管理：DSH 内置 Python 发现、国内 PyPI 镜像自动回退、报错提炼
│   ├── service.cjs / cli-runner.cjs / request-recovery.cjs # 服务生命周期、CLI 调用与重试
│   ├── requirements*.txt         # 随 npm 包分发的依赖清单
│   ├── cordis.patch.yml          # 自动把插件插入 profile
│   ├── locale/ · docs/ · icon.svg
│   └── selftest_*.mjs            # 9 套 Node 自动化自测脚本
├── server/
│   ├── mem0_mcp_server.py        # ThreadingHTTPServer 回环服务 + 双后端分发 + sweeper + Embedding 探测 + SSE 路由
│   ├── assistant_monitor.py      # Dot 全局项目助理：跨项目日志巡检、结构化汇报、SSE 流式问答与历史持久化
│   ├── mem0_wiki.py              # wiki 存储：Markdown + FTS5 + 双链 + 三路召回 + 可选向量侧车
│   ├── wiki_topics.py            # LLM Wiki 层：reconcile、topics/index/log、lint、promote
│   ├── mem0_autosave.py          # 会话日志 zstd 解码 / 轮次提炼 / gc
│   ├── mem0_cli.py               # CLI + 面板数据装配 + DSH 0.4 session_projcache 标题读取
│   ├── dsh_llm.py                # 读取 DSH LLM / embedder 配置（零依赖 YAML 子集解析）
│   ├── mem0_config.json          # use_dsh 开关 + 向量库配置（不含密钥）
│   └── selftest_*.py             # 11 套 Python 自动化自测脚本（含 selftest_assistant_monitor.py）
├── skill/SKILL.md                # 给 agent 的记忆使用技能
├── AGENTS-workspace.md           # 工作区约定示例（可并入自己的 AGENTS.md）
├── patch-block.yml / patch-hook.yml # 备用 cordis 片段
└── scripts/release.mjs           # 发版脚本（递增版本、更新 index.json、可选推送）
```

npm 打包由根 `package.json` 的 `files` 白名单控制（只含 `plugin/`、`server/`、`skill/`、依赖清单和文档）。`data/`（运行数据）、`pylibs/`（自动安装的 Python 包）、`runtime/`（可选自带 Python）、`node_modules/` 和 `scripts/` 均**不会**打进 npm 包（见 `.npmignore`）。运行时所需的 `@deepseek-ai/schemastery` 通过 `dependencies` 声明由包管理器安装。

自动化自测共 **20 套**（11 Python + 9 Node），覆盖三层隔离、wiki 检索与 LLM Wiki 治理、Dot 项目巡检与 SSE 流式问答、国内 PyPI 镜像回退与 `mem0` 依赖隔离、Embedding 前置校验、图谱画布主题、迁移、面板路由安全矩阵、npm pack 产物完整性、服务恢复与端到端 UI 冒烟验证。

---

## 已知限制

- **宿主与面板改动需重启 DSH**：bundle 型插件与客户端 bundle 只在启动时加载；三层人设与指令 Markdown 文件修改约 10 秒热生效。
- **LLM 后台任务耗时**：wiki 的手动记忆读写与检索是毫秒级，但自动提炼、reconcile、主题编译、lint/promote 与 Dot 汇报需要调用 LLM，受网关速度影响；`mem0` 后端的读写本身通常也要走一次网络（约 2–5 秒）。
- **Qdrant 单写锁（仅 `mem0` 后端）**：回填运行时 sweeper 会避让，但 CLI 写操作偶发遇到「记忆库被占用」，稍后重试即可；`wiki` 后端无此问题。
- **混合向量侧车依赖 embedding 端点**：开启 `hybridVector` 但端点不支持 `/embeddings` 时会自动降级为纯文本检索，不报错中断。
- **新会话标题**：优先读取 DSH 0.4 `session_projcache` 与会话日志 `session/title` 事件；空会话回退显示「项目 · 时间」。
- **不要存密钥与一次性信息**：不要存 token、密码、一次性任务细节或直接从代码 / git 能读到的内容。

---

## 来源与许可

- [DeepSeek Harness](https://github.com/deepseek-ai) — 插件宿主
- [mem0](https://github.com/mem0ai/mem0) — 可选向量记忆后端（Apache-2.0，`mem0ai` 依赖遵循其自身许可证）
- llmwiki — Markdown Wiki 架构设计参考（本项目为独立实现，无 llmwiki 运行时依赖，并在原文保留、作用域隔离和 reconcile 机制上做了不同取舍）
- 本插件集成代码 — [MIT](LICENSE)
