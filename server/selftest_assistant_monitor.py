"""Self-test for server/assistant_monitor.py."""

import json
import os
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)
pylibs = os.path.join(ROOT, "pylibs")
if os.path.isdir(pylibs) and pylibs not in sys.path:
    sys.path.insert(0, pylibs)

import zstandard as zstd  # noqa: E402
import assistant_monitor as am  # noqa: E402

failures = []


def check(name, cond, detail=None):
    print(("ok   " if cond else "FAIL ") + name + ("" if detail is None else "  " + repr(detail)))
    if not cond:
        failures.append(name)


def write_zstd_events(path: str, events: list[dict]) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    payload = "\n".join(json.dumps(e, ensure_ascii=False) for e in events).encode("utf-8")
    with open(path, "wb") as fh:
        fh.write(zstd.ZstdCompressor().compress(payload))


work = tempfile.mkdtemp(prefix=".selftest-assistant-mon-", dir=ROOT)
prev_home = os.environ.get("DSH_HOME")
prev_state = os.environ.get("MEM0_STATE_DIR")
try:
    home = os.path.join(work, "home")
    state_dir = os.path.join(work, "state")
    os.environ["DSH_HOME"] = home
    os.environ["MEM0_STATE_DIR"] = state_dir

    # 1. Config normalization & persistence
    cfg0 = am.get_config()
    check("default mode is realtime", cfg0["mode"] == "realtime" and cfg0["enabled"] is True, cfg0)
    cfg1 = am.save_config({"mode": "realtime", "scopeMode": "exclude", "projects": ["secret", "secret"], "minTurns": 99, "idleSeconds": 5, "detailLevel": "brief", "provider": "lenovo", "model": "Qwen3.8-27B"})
    check("save_config clamps bounds and dedupes projects",
          cfg1["minTurns"] == 20 and cfg1["idleSeconds"] == 15 and cfg1["projects"] == ["secret"] and cfg1["model"] == "Qwen3.8-27B",
          cfg1)
    am.save_config({"mode": "realtime", "scopeMode": "exclude", "projects": ["ignored-proj"], "minTurns": 2, "idleSeconds": 30, "detailLevel": "standard"})

    # 2. Prepare two synthetic DSH sessions (one monitored & completed, one excluded)
    sid_ok = "session-mon-demo-001"
    sid_skip = "session-mon-skip-002"
    for sid, proj, title, body in [
        (sid_ok, "alpha", "实现三层助理与实时汇报", "已经全部完成并通过所有自动化测试（0 failures）。"),
        (sid_skip, "ignored-proj", "闲聊会话", "今天天气不错，已完成测试。"),
    ]:
        proj_dir = os.path.join(home, "storages", "session_projcache", "sessions")
        os.makedirs(proj_dir, exist_ok=True)
        with open(os.path.join(proj_dir, sid + ".json"), "w", encoding="utf-8") as fh:
            json.dump({
                "version": 7,
                "record": {
                    "identity": {"cwd": os.path.join("C:\\work", proj)},
                    "rows": {
                        "title": {"ver": 1, "seq": 10, "val": title},
                        "approvalState": {"ver": 1, "seq": 10, "val": {"turnOpen": False}},
                        "turnBoundary": {"ver": 2, "seq": 10, "val": {"lastStepBoundary": {"kind": "end", "seq": 10}}},
                        "goal": {"ver": 1, "seq": 10, "val": {"phase": "complete", "objective": "完成功能优化"}},
                    },
                },
            }, fh, ensure_ascii=False)
        log_path = os.path.join(home, "sessions", "--C-work-" + proj + "--", sid, "session.v4.jsonl.zstd")
        write_zstd_events(log_path, [
            {"seq": 1, "type": "turn/start", "data": {"turn": 1}},
            {"seq": 2, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "帮我把全局助理和实时汇报做完并验证"}]}},
            {"seq": 3, "type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": body}]}}},
            {"seq": 4, "type": "turn/end", "data": {"turn": 1}},
        ])

    # 3. Realtime scan with injected mock LLM summarizer
    calls = []
    def fake_llm(prompt, cfg):
        calls.append(prompt)
        return {
            "status": "completed",
            "headline": "alpha 项目已完成三层助理优化",
            "summary": "完成了全局/项目/会话三层助理配置与实时进展汇报流，测试全部通过。",
            "highlights": ["补齐全局指令热更新", "接入实时扫描引擎"],
            "nextSteps": ["在桌面端验证体验"],
        }

    res1 = am.scan_once(force=False, max_reports=5, llm_fn=fake_llm)
    check("scan_once creates report for allowed session and skips excluded project",
          res1["ok"] and res1["createdCount"] == 1 and len(calls) == 1,
          res1)
    rep = res1["created"][0] if res1["created"] else {}
    check("report carries sidebar title, project, completed status, and highlights",
          rep.get("sessionTitle") == "实现三层助理与实时汇报" and rep.get("project") == "alpha" and rep.get("status") == "completed" and len(rep.get("highlights") or []) == 2,
          rep)

    # 4. Second scan without new turns does not duplicate
    res2 = am.scan_once(force=False, max_reports=5, llm_fn=fake_llm)
    check("repeat scan without new turns creates 0 duplicates", res2["ok"] and res2["createdCount"] == 0, res2)

    # 5. Listing, projectSummary, mark_read, savedToMemory, delete
    listed = am.list_reports()
    check("list_reports returns unreadCount=1 and projectSummary",
          listed["ok"] and listed["unreadCount"] == 1 and len(listed["projectSummary"]) == 1 and listed["projectSummary"][0]["project"] == "alpha",
          listed)
    r_read = am.mark_read(report_id=rep["id"])
    check("mark_read clears unreadCount", r_read["ok"] and r_read["unreadCount"] == 0, r_read)
    check("mark_saved_to_memory updates flag", am.mark_saved_to_memory(rep["id"]) is True)
    # Dot cross-project chat with LLM mock and offline fallback
    def fake_chat_llm(messages, cfg):
        joined = " ".join(m.get("content", "") for m in messages)
        assert "alpha" in joined
        return "【alpha】已完成三层助理与实时汇报优化。"

    chat_res = am.ask_assistant(
        "今天各项目完成了什么？",
        memories=[{"project": "alpha", "scope": "project", "memory": "alpha 测试全绿"}],
        llm_fn=fake_chat_llm,
    )
    check("ask_assistant persists user and assistant messages using LLM",
          chat_res["ok"] and chat_res["usedLlm"] is True and len(chat_res["messages"]) == 2 and "alpha" in chat_res["reply"]["text"],
          chat_res)
    fallback_chat = am.ask_assistant("还有什么动态？", llm_fn=lambda m, c: None)
    check("ask_assistant degrades cleanly to local summary when LLM is unavailable",
          fallback_chat["ok"] and fallback_chat["usedLlm"] is False and "alpha" in fallback_chat["reply"]["text"],
          fallback_chat)
    listed_chat = am.list_chat()
    check("list_chat returns persisted conversation history", listed_chat["ok"] and listed_chat["total"] == 4, listed_chat)
    # Streaming Dot chat with LLM generator & offline chunked fallback
    def fake_stream_llm(messages, cfg):
        yield "【alpha】"
        yield "流式"
        yield "汇总完成。"

    stream_events = list(am.ask_assistant_stream("流式测试问题", llm_stream_fn=fake_stream_llm))
    deltas = [e["text"] for e in stream_events if e.get("type") == "delta"]
    done_ev = [e for e in stream_events if e.get("type") == "done"]
    check("ask_assistant_stream yields start, delta chunks, and persisted done event",
          stream_events[0].get("type") == "start" and deltas == ["【alpha】", "流式", "汇总完成。"]
          and len(done_ev) == 1 and done_ev[0]["usedLlm"] is True and done_ev[0]["reply"]["text"] == "【alpha】流式汇总完成。",
          stream_events)
    offline_events = list(am.ask_assistant_stream("离线流式兜底", llm_stream_fn=lambda m, c: iter(())))
    offline_deltas = "".join(e["text"] for e in offline_events if e.get("type") == "delta")
    check("ask_assistant_stream falls back to chunked local summary when LLM is unavailable",
          len([e for e in offline_events if e.get("type") == "delta"]) >= 2 and "alpha" in offline_deltas,
          offline_deltas)
    cleared = am.clear_chat()
    check("clear_chat empties history", cleared["ok"] and cleared["messages"] == [] and am.list_chat()["total"] == 0)
    r_del = am.delete_reports(report_id=rep["id"])
    check("delete_reports removes item", r_del["ok"] and r_del["deleted"] == 1, r_del)
finally:
    if prev_home is None:
        os.environ.pop("DSH_HOME", None)
    else:
        os.environ["DSH_HOME"] = prev_home
    if prev_state is None:
        os.environ.pop("MEM0_STATE_DIR", None)
    else:
        os.environ["MEM0_STATE_DIR"] = prev_state
    shutil.rmtree(work, ignore_errors=True)

print("")
print("failures:", len(failures), failures)
sys.exit(1 if failures else 0)
