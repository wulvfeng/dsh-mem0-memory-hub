# 工作区约定

本目录是 **mem0-dsh**（DeepSeek Harness 的 mem0 记忆插件）的源码仓库，数据在 `mem0-dsh/data`。

## 项目结构

| 目录 | 内容 |
|---|---|
| `plugin/` | 宿主插件（index.js）+ 客户端面板（client.cjs） |
| `server/` | MCP 服务、CLI、sweeper（Python） |
| `data/` | qdrant 存储、历史库、面板快照、日志 |
| `runtime/` `pylibs/` | 嵌入式 Python 与依赖（可再生，不进源码包） |

## 人设与指令

| 层 | 文件 |
|---|---|
| 全局 | `%DSH_HOME%\mem0\persona.global.md` |
| 项目 | `<项目>\.dsh\persona.md` |
| 会话 | `%DSH_HOME%\mem0\persona\<session-id>.md` |
| 会话指令 | `%DSH_HOME%\mem0\instructions\<session-id>.md` |

用户说「这个会话你当 X」→ 写会话文件（id 取 `$env:DSH_SESSION_ID`）；说「这个项目以后都按 X 来」→ 写项目文件。
改动立即生效（插件每 10 秒比对 hash），不需要新开会话。

## 管理命令

```powershell
mem0-dsh\mem0.cmd stats | ls --project X | show <id> | set <id> --text …
mem0-dsh\mem0.cmd promote --session <id> --to project --yes   # 批量提升
mem0-dsh\mem0.cmd gc --yes                                    # 清理已删除会话的记忆
mem0-dsh\mem0.cmd backfill [--days 7]                          # 全量回填
```

**锁**：qdrant 本地模式单进程写。回填进行中，CLI 写操作会返回「记忆库被占用」，稍后重试即可。

记忆的三层模型、`about` 区分、写入策略由插件在会话创建时自动注入，不需要写在这里。
细节见 `.dsh/skills/mem0-memory/SKILL.md`。
