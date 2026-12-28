![记忆面板：助理卡片与记忆列表](preview.svg)

## LLM Wiki + mem0 双后端长期记忆

- **默认 Markdown LLM Wiki**：每条记忆一个本地 Markdown 文件，无需 embedding 或 Docker；内置 FTS5 全文检索 + 双链图谱 + 时间新鲜度三路召回。
- **主题百科与冲突合并**：自动把相似事实合并为 `ADD / UPDATE / SUPERSEDE / SKIP`，按项目/全局编译主题页与 `index.md` 目录，记录 `log.md` 演进日志。
- **原文可溯源**：记忆可回查出自哪一轮对话；支持知识体检（Lint）与干货晋升（Promote）。
- **可选 mem0 向量后端**：在「设置 → 存储后端」可一键切换到 mem0 + 本地 Qdrant（仅该后端有单写锁限制）。
- **三层隔离与人设**：会话 / 项目 / 全局严格隔离，支持全局、项目、会话三层人设与指令叠加。

完整说明见仓库 `README.md`。修改宿主或面板代码后需重启 DeepSeek Harness。
