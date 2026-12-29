---
name: mem0-memory
description: Three-tier long-term memory (session / project / global) backed by local Markdown LLM Wiki (default) or optional mem0 vector store. Use it to recall stored preferences, project decisions, and this conversation's context before answering, and to promote durable new facts. Trigger on "你还记得", "我之前说过", "记住", "记一下", "我的偏好", or when personal context would change the answer.
whenToUse: User asks about their preferences, history, or past decisions; or shares a durable fact worth remembering across sessions.
---

# LLM Wiki / mem0 三层长期记忆

| scope | 可见范围 | 内容 |
|---|---|---|
| session | 仅本会话 | 自动提炼的对话上下文 |
| project | 本项目所有会话 | 项目约定、路径、决定、坑 |
| global | 所有项目 | 身份、语言、机器/账号等通用事实 |

## 读

默认 \`scope="auto"\`：本会话 + 本项目 + 全局，**不含其他会话**。
用户明确问"别的会话里说过什么"才用 \`scope="all"\`。

\`\`\`
memory_search(query="部署偏好")                    # auto
memory_search(query="上次那个决定", scope="all")     # 显式跨会话
\`\`\`

## 写

- 自动保存：MCP 服务器的 sweeper 每 45 秒写 \`session\` 层，**你不需要每轮 add**。
- 手动提升：本轮出现跨会话有用的事实（偏好/环境/决定+理由/约定）→ 调一次
  \`memory_add(text="…", scope="project")\`；跨项目通用才用 \`scope="global"\`。
  一段话写多条事实，一次调用即可。没有值得提升的就跳过。
- **区分「关于谁」**（about 参数）：
  - about="user"（默认）＝ 关于用户的事实、偏好、习惯，会走 LLM 提炼。
  - about="agent" ＝ 你自己的笔记、做过的决定、工作状态，**原文入库不提炼**，写什么存什么。
- 用户说"记住"→ \`scope="project"\` 起步。

## 管理（CLI）

\`\`\`powershell
<MEM0_ROOT>\mem0.cmd stats
<MEM0_ROOT>\mem0.cmd ls --project <项目名>
<MEM0_ROOT>\mem0.cmd set <id> --text "改正后"
<MEM0_ROOT>\mem0.cmd rm --project <名> --yes
<MEM0_ROOT>\mem0.cmd export data\backup.json
\`\`\`

## 一个会话里怎么用

会话创建时插件注入 `[memory]` 说明，三层自动可见：

```
memory_add(text="用户偏好 pnpm，不要 npm", scope="project", about="user")
memory_add(text="本会话的决定：先改 CLI，再改面板", scope="session", about="agent")
```

面板（侧边栏「记忆」）可按 `关于我 / 关于助手` 筛选，也能多选「提升为全局」。

## 注意

1. 默认 wiki 后端的手动记忆读写与检索为毫秒级，无需 embedding；LLM 提炼在后台进行。切到 mem0 后端后读写才走 LLM/embedding（约 2–5 秒），批量写建议合成一句话。
2. 输出 JSON，\`"ok": true\` 为成功。
3. Qdrant 单进程写入限制仅存在于 mem0 向量后端；wiki 后端基于 Markdown + SQLite，无此限制。
4. 密钥自动从 \`%DSH_HOME%\.credentials.yaml\` 读；LLM/embedder 默认复用 DSH 当前模型，无需单独配置。
5. 自动入库的对话内容只在本会话可见；不提升到 project 就"带不走"。
6. \`<MEM0_ROOT>\` 指本插件安装目录（含 \`server/\` 与 \`mem0.cmd\`），按你的实际安装位置替换。
