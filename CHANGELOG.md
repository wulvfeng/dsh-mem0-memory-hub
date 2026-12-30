# 更新日志

## [0.6.8] - 2026-12-30

### 修复（过滤用户取消、报错残轮与孤立纯用户提问）

- **过滤用户取消（`aborted`）与无实质回复的报错残轮（`error`）**（`server/mem0_autosave.py`、`server/mem0_cli.py`、`server/assistant_monitor.py`）：
  - 解析 `turn/end` 的 `data.reason.kind`（`completed / aborted / error`，兼容无 `reason` 的旧日志为 `completed`），新增统一判定函数 `is_capturable_turn()`，覆盖后台 sweeper、hook、CLI `ingest / backfill` 与 Dot 项目助理。
  - 用户发完立刻取消或运行中主动取消（`aborted`），以及遇到 429 限流 / 超时报错且助手回复不足 300 字（`error`）的残轮均跳过入库与汇报，仅推进游标，避免半截或作废内容污染长期记忆与进展汇报。
- **拦截未闭合轮次产生孤立纯用户提问**（`server/mem0_autosave.py`）：
  - 未闭合轮次兜底要求同时存在用户与助手回复（`last["user"] and last["assistant"]`）才允许入库，彻底避免助手尚未回复前写入孤立的 `**用户**：...` 记录。

## [0.6.7] - 2026-12-30

### 修复（根治会话级重复记忆与纯 wiki 后端零 `openai` 依赖）

- **修复长轮次未闭合被 sweeper 反复抓取**（`server/mem0_autosave.py`）：
  - 将未闭合轮次（尚无 `turn/end`）的空闲抓取门槛由 `20s` 提高至 **`300s`**（支持 `MEM0_OPEN_TURN_IDLE_SEC` 覆盖），长耗时工具调用与思考不再在中途被反复切入记忆库；正常闭合轮次依然立即捕获。
  - 在 `autosave/state.json` 记录 `open_turn: { turn, digest }` 内容指纹，同一轮次文本未变化时跳过重复写入。
- **补齐 `_wiki_add` 自动写入去重与同轮次就地更新**（`server/mem0_mcp_server.py`、`server/mem0_wiki.py`）：
  - 移除降级路径中 `if not auto:` 的跳过逻辑，自动写入同样执行 `find_by_text()` 精确去重；同一 `(project, session, turn)` 的 `**用户**：` 原始对话快照改为通过 `find_by_turn_raw()` 就地 `update_memory()` 更新，避免叠加多份 `.md` 文件。
  - 当同轮次后续完成 LLM 结构化提炼时，自动清理此前暂存的原始对话快照。
- **解除纯 `wiki` 后端对 `openai` 第三方包的强依赖**（`server/mem0_wiki.py`、`server/mem0_mcp_server.py`）：
  - 新增基于标准库 `urllib.request` 的 `openai_chat_completion()` 与 `openai_embeddings()`，替换 `_distill_turn_to_facts`、`_probe_embedding`、`call_llm_json` 和 `_embed_texts` 中的 `from openai import OpenAI`，让默认仅安装 `zstandard` 的 `wiki` 后端也能正常执行自动提炼、reconcile 冲突合并、主题编译、知识体检与 Embedding 探测。
- **升级存量重复清理能力**（`server/mem0_wiki.py`、`server/mem0_cli.py`）：
  - 新增 `dedupe_session_snapshots()` 并同步升级 `mem0.cmd dedupe [--yes]`，安全识别并清理同轮多条半截原始快照及同会话精确重复（保留最完整/最新一条）。

## [0.6.6] - 2026-12-29

### 优化（知识图谱画布主题切换与深色星空高对比度调优）

- **画布主题一键切换与自动持久化**（`plugin/client.cjs`、`server/mem0_mcp_server.py`）：在知识图谱顶部工具栏新增「画布：跟随系统 / 浅色清爽 / 深色星空」选择器并持久化至 `/wiki/graph/config`；切换瞬间换肤，不重拉节点、不打乱力导向布局。
- **深色星空与浅色点阵画布调优**（`plugin/client.cjs`）：新增 `resolveGraphPalette()` 与宿主背景亮度检测 `detectHostDark()`，深色模式下采用深蓝灰底色（`#131826`）+ 细微点阵背景、提亮连线透明度、为关键节点增加柔和外光晕与高对比度胶囊卡片，解决不同电脑深浅色主题下观感发黑发闷的问题。

## [0.6.5] - 2026-12-29

### 修复与优化（国内 PyPI 镜像源与 mem0 依赖彻底隔离）

- **内置国内 PyPI 镜像源与自动回退**（`plugin/setup.cjs`）：
  - 默认 `auto` 模式按 **清华大学（TUNA） → 阿里云 → 官方 PyPI** 自动回退，另内置腾讯云、中科大、官方 PyPI 与自定义源（支持企业内网私服）；自动附加 `--timeout 30 --retries 2` 与 `--trusted-host`，多清单安装命中可用源后直接沿用避免重复超时。
  - 新增 `summarizeInstallError()` 从真实 pip/uv 输出中提取明确报错原因，彻底消除不透明的 `dependency installation failed`。
- **彻底隔离 `mem0` 可选依赖与默认 LLM Wiki 服务**（`plugin/index.js`）：
  - 将 `mem0Deps` 与 `wiki` 启动状态拆分并加入 30 秒探针缓存；`mem0` 依赖未安装或安装失败绝不报错、绝不阻塞 LLM Wiki 面板与 `/storage` 接口（彻底修复 `读取存储状态失败：Python 依赖安装失败`）。
  - 即使无网环境下 `zstandard` 安装失败，LLM Wiki 服务仍正常启动并允许在设置中切换镜像源后重试。
  - 新增 `GET /mem0/api/deps/status`、`POST /mem0/api/deps/install` 及 `settings.json` 的 `pipMirror` / `pipIndexUrl` 持久化。
- **切换 `mem0` 时的引导安装与失败回守体验**（`plugin/client.cjs`）：
  - 设置页「存储与依赖」新增「Python 镜像源（PyPI）」配置卡；切到 `mem0` 向量库前若缺少依赖则停留在 LLM Wiki 并弹出引导卡片（可选国内源、实时显示安装进度与当前镜像）；若因网络失败则保持在 LLM Wiki 并支持一键换源重试，仅在依赖安装成功且通过向量化前置检查后才会最终切换。
- **Dot 助理汇报折叠与端到端 SSE 流式问答**（`server/assistant_monitor.py`、`server/mem0_mcp_server.py`、`plugin/index.js`、`plugin/client.cjs`）：
  - 「最新汇报」默认仅展示最新 3 条紧凑卡片，支持一键「仅看未读」与「展开更多汇报 / 收起」（展开后置于定高可滚动容器，避免挤压下方对话框）。
  - 新增 `POST /mem0/api/assistant/chat/stream`（Python `stream: true` → 宿主原生 HTTP 透传 → 前端 `ReadableStream` 逐段渲染 Markdown + 闪烁光标 + 自动滚底 + 离线/旧宿主自动降级）。

## [0.6.4] - 2026-12-29

### 优化（知识图谱关系连线与点击展开展示）

- **关系连线记忆默认展示内容**：在 `GraphView` 中区分归属骨架边（`hierarchy`）与语义关系边（`[[双链]]` / `共享标签` / `内容相似`）；未选中节点时，除全局/项目/会话标题常驻显示外，会话下及会话之间存在关系连线的记忆节点直接以紧凑圆角内容胶囊展示摘要（超密大图自动按关系度限量展示，无关系线的普通记忆即使放大也不铺开）。
- **点击节点直接展示全部关联内容**：点击任意对话记忆或会话节点后，画布立即隐藏无关记忆文字，直接展示当前节点及其所有连线邻居的内容胶囊；右侧详情栏同步新增「关联内容」列表（按双链/标签/相似/归属分组，点击可一键跳转），点击画布空白处可取消选中。

### 优化（Dot 式全局项目助理与向量化前置检查）

- **Dot 式全局项目助理重构（含独立侧边栏入口）**：
  - 新增 DSH 左侧边栏独立入口「助理」（`mem0-dot` / `DotPanel`），首页「Dot 助理」Tab 同步复用同一极简界面：顶部呼吸状态圆点 + 一句自然语言状态（仅保留「刷新」「配置」两按钮）、项目一览胶囊条、默认一行点击展开的汇报卡片，以及底部常驻跨项目对话框与 3 个快捷提问。
  - 后端新增 `/assistant/chat` 与 `/assistant/chat/clear`（`server/assistant_monitor.py`、`server/mem0_mcp_server.py`、`plugin/index.js`），综合全部关注项目汇报、近期活跃会话与长期记忆作答，持久化历史至 `assistant-chat.json`，离线时自动降级本地摘要。
  - 新增说人话的三页式「配置 Dot 助理」弹窗（`DotConfigModal`）：「关注的项目」逐项开关、「汇报与性格」（3 组一键风格预设 + 汇报频率单选 + 模型选择 + 折叠高级项）、「单会话定制」。
- **mem0 切换向量化前置检查与 LLM Wiki 向量化配置**：
  - 前后端（`POST /storage` 与前端 `switchStorage`）在切换到 `mem0` 向量库前强制执行 `/embed/status?probe=1` 前置检查；未配置或未通过检测时阻止切换（返回 `409` / `embedding_required`）并自动展开下方向量化配置表单。
  - `LLM Wiki` 后端下始终开放「向量化（Embedding）」手动配置与真实探测，开启「混合向量检索（`hybridVector`）」未检测到可用 Embedding 时自动展开配置表单引导完成配置。

## [0.6.3] - 2026-12-29

### 新增与优化

- **知识图谱会话标题与悬停标签优化**：
  - 宿主 `GET /mem0/api/wiki/graph/all` 自动合并四路标题来源（含 DSH `session_projcache/sessions/*.json` 左侧会话标题），将图谱会话分组节点由编号替换为真实左侧会话标题，并在右侧详情栏展示完整标题与会话 ID。
  - 重构 Canvas 2D 标签显示策略（`shouldShowGraphNodeLabel`）：默认与任意缩放级别下仅常驻显示「全局 / 项目 / 会话」分组名称，放大不再铺开全部记忆正文；鼠标悬停至对应节点时在最顶层弹出自适应缩放的圆角悬浮卡片展示摘要。
- **三层统一助理中心（全局 / 项目 / 会话）**：
  - 宿主新增 `instructionPaths()` / `composeInstructions()`，补齐全局指令（`%DSH_HOME%/mem0/instructions.global.md`）与项目指令（`<项目>/.dsh/instructions.md`），与会话指令按层级叠加并纳入 10 秒热更新轮询。
  - 新增 `GET /mem0/api/assistant/overview` 与 `POST /mem0/api/assistant/persona` 统一配置接口（保持已知工作区/会话安全校验）；设置页新增「全局助理 / 项目助理 / 会话助理」三层平滑切换器。
- **全局助理实时项目进展监测与完成汇报（全部可配置）**：
  - 新增 `server/assistant_monitor.py` 并接入 `mem0_mcp_server.py` 回环服务与后台 sweeper：增量扫描近期 DSH 会话日志与 `session_projcache` 状态，在任务阶段完成或遇阻时生成结构化汇报卡片（状态、核心成果、关键要点、后续待办），支持一键沉淀为项目级记忆与按来源会话精准回看原文。
  - 支持配置监测模式（关闭 / 仅手动 / 实时汇报）、项目白名单/黑名单、最少触发轮次、空闲判定时长、汇报粒度、面板内 Toast 提醒开关，以及从 DSH Provider 目录选择专用轻量总结模型。
  - 首页「助理中心」集成实时进展汇报看板（项目状态胶囊、状态筛选、未读角标、面板内新进展 Toast 提醒）及三层助理卡片入口。
- **测试**：新增 `server/selftest_assistant_monitor.py`，全量自动化测试扩展至 20 套（11 Python + 9 Node）。

## [0.6.2] - 2026-12-29

### 修复与体验优化

- **自动发现 DSH 内置主运行时 Python**：统一 `plugin/setup.cjs` 与 `plugin/index.js` 的 Python 探测逻辑（新增 `findDshRuntimePythons`），当系统 `PATH` 上没有可用 Python（或仅命中 WindowsApps 商店占位程序）时，自动回退复用 `%DSH_HOME%/dsh-runtimes/dsh-primary-runtime` 或 Electron 安装目录 `<resourcesPath>/runtime/primary-runtime` 中的 DSH 内置 Python，让插件市场用户在无系统 Python 环境下也可开箱即用；同步补齐 `mem0.cmd` 回退链。
- **明确服务不可用诊断提示**：在缺失可用 Python、后台正在安装依赖或依赖安装失败时，`GET /mem0/api/panel`、`GET /mem0/api/storage` 与模型工具调用直接返回明确的中文诊断原因与依赖状态，消除模糊的 `panel load failed` / `storage unavailable` 报错。
- **存储后端切换过渡动画与成功反馈**：为「存储后端」选择器新增平滑滑动胶囊（`Segmented` `sliding` 模式）、切换进行中的旋转指示器与横向流动进度条、切换成功的弹性对勾扫光横幅、弹窗底部浮动成功 Toast（明确提示「切换 Markdown LLM Wiki / mem0 向量库后端成功」），以及设置侧栏与主面板顶部后端状态胶囊的脉冲联动。

## [0.6.1] - 2026-12-28

### 修复

- **插件详情页与市场文案同步**：更新中英文详情页、`locale/*.json`、`README.md` 与 `skill/SKILL.md`，明确默认本地 Markdown LLM Wiki 与可选 mem0 向量双后端定位。

## [0.6.0] - 2026-12-28

### 变更

- **更名 npm 包为 `dsh-llmwiki-mem0`**：同步更新 `package.json`、`plugin/package.json`、`plugin/cordis.patch.yml`、客户端模块 ID、`scripts/release.mjs` 与市场索引 `index.json`（保留 Cordis ID `dsh-mem0` 与 GitHub 仓库地址不变）。

## [0.5.3] - 2026-12-28

### 适配（DeepSeek Harness 0.4.0-rc.1 最新版本）

- **放宽 `engines.dsh` 支持区间**：将 `package.json` 与 `plugin/package.json` 的 `engines.dsh` 范围由 `^0.3.0-rc.1` 放宽为 `^0.3.0-rc.1 || ^0.4.0-rc.1`，消除 DSH 升级至 0.4.0-rc.1 后因严格 SemVer 校验拒绝加载插件（`is incompatible with dsh 0.4.0-rc.1`）的问题，同时保持对 DSH 0.3.x 系列版本的向下兼容。
- **全面验证 DSH 0.4.0 运行时接口兼容性**：经官方升级指南（`upgrade-guide/v0.4.0-*`）排查与实机校验，`dsh-mem0` 插件所依赖的 Cordis 插件生命周期、`ctx.tools.register` 原生工具注册表、`ctx.agents.list()`、`webServer` HTTP 路由注入、`agent/pre-step` 与 `agent/created` 事件监听，以及客户端 slots 挂载（`main` / `sidebar.panellist`）均在 DSH 0.4.0-rc.1 中完全兼容。
- **发布脚本同步**：`scripts/release.mjs` 中的 `engines.dsh` 回退默认值同步更新为 `^0.3.0-rc.1 || ^0.4.0-rc.1`。

## [0.5.2] - 2026-12-25

### 修复（点击设置闪烁、卡顿与无法点击）

- **首页渐进分组渲染 + `React.memo`**：每个展开分组默认渲染 36 张等高卡片，超长分组提供「加载更多 / 显示全部」按钮（搜索时展示全部命中），配合 `MemoMemoryRow` 与布尔状态 props，首屏挂载卡片 DOM 数由 ~600 张降至 46 张（-92%），点击设置或任意操作零全量卡片重绘。
- **弹窗开启期间暂停后台轮询 + 指纹去重 + 精简本地缓存**：打开设置/百科/图谱/详情弹窗时自动暂停后台轮询；平时轮询周期由 5s 调整为 15s 且增加并发防重入与数据指纹比对（无变化 0 次重渲染）；`localStorage` 缓存仅存前 100 条截断摘要（由 1.4 MB 降至 ~98 KB），消除同步写入阻塞主线程。
- **`Settings` 按 Tab 懒加载与懒渲染 + 无环会话同步**：打开设置时并发请求由 10 个降至 3 个（`自动化`/`存储与依赖`/`全局人设`/`会话记忆` 首次切入按需拉取），每次仅构造当前激活 Tab 的 VDOM；合并两处冲突 `useEffect` 为基于稳定 `sessionsKey` 的单一同步器，并用 `cbRef` 替换依赖数组中的裸 `props`，根治定时器重建与表单震荡。
- **`Modal` 层级、Shadow DOM 焦点陷阱与布局修复**：`S.overlay` `zIndex` 升至 `1000`（行菜单 `1100`）防止被宿主遮挡导致无法点击；`useModalFocus` 改用 `node.getRootNode()` 完整兼容 Shadow DOM，且不再将初始焦点强行塞到右上角关闭按钮；`S.modalBody` 补齐 `flex: 1, minHeight: 0` 并为 `Settings`/`WikiView` 透传 `bodyStyle` 消除双滚动条。
- **消除视觉闪烁源**：移除 `.mem0-memcard:hover` / `.mem0-card-hover:hover` 的 `translateY(-1px)` 防止边缘 60fps 抖动；修复初次加载 `/storage` 返回时因 `body` `key` 变更导致整棵卡片树销毁重挂载闪烁；`StyleSheet` 改为模块级常量 + `MemoStyleSheet`。

### 全量审计修复

- 清理 `AddDialog`、`MemoryDrawer`、`Settings`、`PageView`、`GraphView` 中重复注册的 `useEscape`（统一由 `Modal` 管理）。
- 补全缺失的 `shield` 图标（知识体检行），修复回填提示 `flex: 1` 错写在 `style` 外面的非法 DOM 属性。
- 修复侧边栏入口槽位注册误传 `Icon` 导致图标空白的问题，改回 `Icon_sidebar`。
- 首页搜索扩展支持匹配主题页 `title` 与 `tags`；顶部统计卡 `counts` 与「含已过时」开关严格同步。
- `PageView` 链接胶囊与反向引用支持点击跳转；`Settings` 会话记忆列表 `MemoryGroup` 支持摘要与行内 Markdown 渲染。

## [0.5.1] - 2026-12-25

### 优化与新增（Markdown 实时渲染与等高卡片重构）

- **零依赖安全 Markdown 实时渲染引擎（`MarkdownView`）**：以纯 React 元素树实现块级与行内 Markdown 渲染（零 `dangerouslySetInnerHTML`，自动适配深/浅色主题），支持 H1–H4 标题、有序/无序列表、加粗/斜体/删除线、行内代码与围栏代码块、引用块、Markdown 表格、分割线、外链、存量记忆 `<details>` 折叠块以及可点击的 `[[双链]]`（主题页直接跳转、20 位 hex ID 直接打开对应原子记忆页面）。
- **首页统一等高三段式卡片（`150px` 固定尺寸）**：重构全局、项目级与会话级卡片为统一的响应式网格（`minmax(280px, 1fr)`），每张卡片严格保持 `150px` 相同高度与三段式排版（顶部标识与柔和工具图标 + 中部 3 行省略渲染摘要 + 底部贴底齐平元信息与「详细」/「百科」按钮），主题百科以 2px 顶部强调饰条区分且尺寸完全一致。
- **详情弹窗默认渲染预览（`MemoryDrawer`）**：点击首页卡片的「详细」按钮直接打开记忆详情弹窗并默认进入「预览」模式查看排版后的 Markdown，右上角可随时切换「预览 / 编辑」。
- **百科视图（`WikiView`）阅读与分屏实时预览编辑**：左侧 `index.md` 升级为可折叠 Markdown 目录概览；右侧阅读支持「阅读 / 源码」一键切换与底部可点击双链胶囊；编辑模式新增「分屏预览（默认）/ 仅编辑 / 仅预览」三态，实现左侧编辑 Markdown、右侧实时渲染预览；演进日志 `log.md` 同步支持行内渲染与双链跳转。
- **记忆页面（`PageView`）阅读优化**：正文默认以 `MarkdownView` 渲染，带 YAML Frontmatter 的原始 Markdown 原文默认收起并可按需展开或复制。
- **测试**：[selftest_ui_smoke.mjs](plugin/selftest_ui_smoke.mjs) 新增 Markdown 全元素渲染、`[[双链]]` 点击、百科分屏实时预览、首页 `150px` 等高卡片与「详细」直达渲染预览等交互断言。

## [0.5.0] - 2026-12-25

### 新增（三层适配型 LLM Wiki 架构）

- **状态演进与写入冲突合并（`wikiReconcile`，默认开启）**：`memories` 表与 frontmatter 新增 `kind`（`fact|topic`）、`status`（`active|superseded`）、`superseded_by` 与 `title`（支持旧库热迁移）；自动提炼入库前在同作用域比对相似事实，执行 `ADD / UPDATE / SUPERSEDE / SKIP`，并追加记录到对应 `log.md`，避免过时旧账反噬；默认检索隐藏已过时条目，面板支持「含已过时」切换与一键恢复。
- **项目级 & 全局级主题百科（`server/wiki_topics.py`）**：支持按 `global` 和每个 `project/<项目>` 独立编译 `topics/*.md`（含跨主题 `[[双链]]` 与来源引用 `[[id]]`）并自动维护 `index.md` 总目录；新会话 `/tools/snapshot` 优先注入已编译 `index.md` 目录概览，`search()` 为主题页提供 `1.25x` 权威加权。
- **知识体检（Lint）与会话干货晋升（Promote）**：新增 `POST /wiki/lint/start|apply`、`GET /wiki/lint/status`（先扫描报告、确认后非破坏性标为已过时）与 `POST /wiki/promote/suggest|apply`（先生成可勾选建议清单、确认后再合并晋升至项目/全局层）。
- **侧边栏「百科」视图、`mem0` 隔离与后端切换动效**：顶部新增「百科」弹窗（浏览 `index.md`、阅读/编辑保存主题页、触发编译与查看 `log.md`）；切到 `mem0` 后端时自动隐藏图谱与百科入口并优雅降级；切换 `Markdown LLM Wiki` ↔ `mem0` 增加平滑过渡横幅与脉冲动效。

### 性能与修复

- **知识图谱 Canvas 2D 高性能重构**：将 `GraphView` 由 600–800 个 SVG DOM 节点迁移至单张 HiDPI `<canvas>` 2D + 扁平化 `Float64Array` 物理引擎（`stepForceFlat`）与静默预收敛，消除动画/缩放/拖拽/悬停时的 React 重绘与 `getScreenCTM()` 强制回流（400 节点 + 1,000 边布局约 42 ms），同时将主题百科渲染为双圈枢纽节点。
- **修复全局记忆在面板中不显示的问题**：`_connect()` 增加 `PRAGMA temp_store=MEMORY` 解决 Windows Low-IL 沙箱下 SQLite 排序写 `%TEMP%` 报 `unable to open database file`（500）的隐患；`list_everything()` 与 `mem0` 列表按 `global → project → session` 优先排序且 `panel_payload` 上限提升至 `5000`，顶部统计栏新增「全局」筛选卡。
- **修复 `[[20位id]]` 双链解析缺少可见性参数绑定**的问题，并新增按 `[[主题标题]]` 精确解析双链。
- **测试**：新增 `server/selftest_llmwiki.py`，全量自动化自测扩展至 19 项（10 Python + 9 Node）。

## [0.4.5] - 2026-12-24

### 优化与新增

- **`pre-step` 主动召回质量升级**：`_format_capped_block` 增加单条字符上限（`recall_step` 160 字 / `snapshot` 140 字），避免单条长记录占满预算；注入前剥离 `<details>...</details>` 折叠原文；过滤无实义泛问句并抑制本会话近 10 分钟内 `autosave/sweep/backfill` 自回声。
- **历史库整理（`enrich`）批量并发与后台异步化**：支持单次 Prompt 批量打包（默认 6 条）+ 多线程并发提速，保留单条优雅回退；新增 `POST /wiki/enrich/start`、`GET /wiki/enrich/status`、`POST /wiki/enrich/stop` 后台任务接口与面板实时进度条/停止按钮。
- **`hybridVector` 非阻塞查询与显式向量补齐**：剥离 `_semantic_hits()` 查询路径上的同步补算，防止拖垮 1500ms 的 `pre-step` 超时；新增 `vector_stats()`、`backfill_vectors()` 及 `POST /wiki/vectors/backfill`、`GET /wiki/vectors/status` 入口与面板向量覆盖度展示。

### 安全与修复

- **回环 HTTP 请求级 Token 鉴权**：除 `GET /health` 外，所有回环 `GET/POST` 业务路由强制校验 `X-Mem0-Token`（缺失或错误返回 `401`），启动时同步写入 `data/http-token.txt`（纳入迁移跳过名单），宿主插件、CLI 与请求恢复模块全链路透传并在 `401` 时自动刷新。
- **修复思考型推理模型截断问题**：将 `_call_llm_json`（`enrich`/`compact`）与 `_distill_turn_to_facts`（`wikiDistill`）的 `max_tokens` 下限提升至 `>= 4096`（批量最高 `8192`），解决带思维链模型因小额度导致 `finish_reason="length"` 且 `content=None` 静默失效的问题。
- **测试与清理**：补充 401 鉴权、召回过滤、非阻塞混合检索与批量异步整理自测；移除仓库根目录未跟踪的历史遗留 `client.cjs`。

## [0.4.0] - 2026-12-22

本次版本汇总了自 0.3.7 以来的存储、检索、面板和稳定性改进。

### 新增

- 默认使用 `wiki` 存储后端：每条记忆对应一个可编辑的 Markdown 文件，配合 SQLite FTS5 trigram 索引，无需 embedding 接口。
- 支持 `wiki` / `mem0` 两种后端切换与迁移，并保留 `scope`、`project`、`session`、`about`、`source` 等归属信息。
- 新增多路召回（关键词、双链图谱、时间新鲜度）、RRF 融合、检索缓存、记忆强度衰减与 token 预算装配。
- 新增原始对话索引、记忆溯源、知识图谱、README/SCHEMA 文档及保存的问答页面。
- 管理面板新增存储切换、后端依赖状态、wiki 页面、原始对话、问答及缓存/健康信息。

### 修复

- 修正 `scope=all` 未包含同项目其他会话、原始对话搜索跨项目泄漏的问题。
- 修正回填/手动提炼时未使用会话所属项目、失败后仍推进游标的问题。
- 修正归档会话及其 transcript 无法被 GC 清理，以及宽限期内误删 transcript 的问题。
- 修正旧索引新增 `turn`/`tags` 列后未回填、导入导出丢失元数据与标签的问题。
- 修正显式 project 被覆盖、空库下无法新建项目级/全局级记忆、新建弹窗错误不显示的问题。
- 修正历史会话无法编辑人设、`--user` 参数顺序错误，以及 `config.home` 不贯通 Python 子进程的问题。
- 修正运行时安装到 `pylibs` 的依赖无法被已启动服务发现，以及 Windows DLL 目录重复注册的问题。

### 安全与可靠性

- `/mem0/api` 增加 Host / 同源校验、请求体大小与 Content-Type 限制，并校验已知会话与工作区路径，防止路径穿越。
- 抽出服务恢复逻辑：启动器/venv 场景不再依赖 PID，改用每次启动的实例 token 校验；支持冷启动等待、同端口/不同端口重启、超时与 5xx 的正确处理。
- 依赖按后端拆分，支持真实 import 探测、运行时安装状态提示，以及首次 wiki 启动的后台迁移重试。

### 打包与测试

- 将后端依赖清单拆为 `requirements-wiki.txt` 与 `requirements-mem0.txt`，并确保随 npm 包分发。
- 新增并完善恢复、重启、启动器、打包、运行时依赖、CLI 参数、scope、GC、导入导出及数据库升级测试；验收共 15 套测试。

### 已知限制

- `mem0` 后端无法保留导入记忆的原始 `created_at`，结果中会通过 `timestampsPreserved` 声明。
- 实例 token 通过环境变量传递；本机单用户场景以外的强隔离仍需要额外机制。
- 服务冷启动等待约 4 秒；后台迁移重试默认最多 240 次（约 4 小时）。
- 已注册的 Windows DLL 目录按进程生命周期保留。
