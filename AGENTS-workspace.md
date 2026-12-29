# 工作区约定

本目录是 **mem0-dsh**（`dsh-llmwiki-mem0`，DeepSeek Harness 的 LLM Wiki + mem0 长期记忆与 Dot 全局项目助理插件）的源码仓库，源码开发期数据默认在 `mem0-dsh/data`（插件市场安装默认在 `%DSH_HOME%\mem0\data`）。

## 项目结构

| 目录 | 内容 |
|---|---|
| `plugin/` | 宿主插件（`index.js`）+ 侧边栏双面板（`client.cjs`：记忆面板 + Dot 助理）+ 依赖与镜像管理（`setup.cjs`） |
| `server/` | Python 回环服务（`mem0_mcp_server.py`）、LLM Wiki（`mem0_wiki.py` / `wiki_topics.py`）、Dot 巡检与流式问答（`assistant_monitor.py`）、CLI、sweeper |
| `data/` | 本地 wiki Markdown/SQLite、Dot 汇报与对话历史、可选 qdrant 存储、端口文件与日志 |
| `runtime/` `pylibs/` | 可选嵌入式 Python 与自动安装的依赖（可再生，不进 npm/源码包） |

## 三层人设与指令

| 层 | 人设（Persona） | 指令（Instructions） |
|---|---|---|
| 全局 | `%DSH_HOME%\mem0\persona.global.md` | `%DSH_HOME%\mem0\instructions.global.md` |
| 项目 | `<项目>\.dsh\persona.md` | `<项目>\.dsh\instructions.md` |
| 会话 | `%DSH_HOME%\mem0\persona\<session-id>.md` | `%DSH_HOME%\mem0\instructions\<session-id>.md` |

用户说「这个会话你当 X」→ 写会话文件（id 取 `$env:DSH_SESSION_ID`）；说「这个项目以后都按 X 来」→ 写项目文件。
改动自动热生效（插件每 10 秒比对 hash），不需要新开会话。

## 管理命令

```powershell
mem0-dsh\mem0.cmd stats | ls --project X | show <id> | set <id> --text …
mem0-dsh\mem0.cmd storage [--backend wiki|mem0] [--migrate]  # 查看或切换后端
mem0-dsh\mem0.cmd health                                     # 检查 wiki 断链与孤立页
mem0-dsh\mem0.cmd promote --session <id> --to project --yes  # 批量提升
mem0-dsh\mem0.cmd gc --yes                                   # 清理已删除会话的记忆
mem0-dsh\mem0.cmd backfill [--days 7]                        # 全量回填
```

**存储说明**：默认 `wiki` 后端使用 Markdown + SQLite，无单写锁限制；仅切换到 `mem0` 向量后端时存在 Qdrant 本地单进程写锁（回填进行中 CLI 写操作可能返回「记忆库被占用」，稍后重试即可）。

记忆的三层模型、`about` 区分、写入策略由插件在会话创建时自动注入，不需要写在这里。
细节见 `.dsh/skills/mem0-memory/SKILL.md`。
