# 更新日志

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
