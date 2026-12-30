"""Self-test for three-tier LLM Wiki layer (reconcile, superseded, lint, topics/index/log, promote, mem0 guard)."""

from __future__ import annotations

import json
import os
import shutil
import socket
import sys
import tempfile
import types
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

TMP = tempfile.mkdtemp(prefix="mem0-llmwiki-", dir=ROOT)
DATA = os.path.join(TMP, "data")
VAULT = os.path.join(DATA, "wiki")
HOME = os.path.join(TMP, "home")
os.makedirs(VAULT, exist_ok=True)
os.makedirs(HOME, exist_ok=True)

os.environ["MEM0_STATE_DIR"] = DATA
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_BACKEND"] = "wiki"
os.environ["DSH_HOME"] = HOME
os.environ["MEM0_WIKI_DISTILL"] = "1"
os.environ["MEM0_WIKI_RECONCILE"] = "1"

import mem0_wiki as wiki
import wiki_topics as wt
import mem0_mcp_server as srv

failures: list[str] = []


def check(name: str, cond: bool, detail="") -> None:
    print(("ok   " if cond else "FAIL ") + name + (f"  {detail}" if detail != "" else ""))
    if not cond:
        failures.append(name)


def _install_fake_openai(chat_handler):
    prev = sys.modules.get("openai")
    mod = types.ModuleType("openai")

    class _Completions:
        def create(self, **kwargs):
            content = chat_handler(kwargs)
            msg = types.SimpleNamespace(content=content)
            return types.SimpleNamespace(choices=[types.SimpleNamespace(message=msg)])

    class _OpenAI:
        def __init__(self, *a, **kw):
            self.chat = types.SimpleNamespace(completions=_Completions())

    mod.OpenAI = _OpenAI
    sys.modules["openai"] = mod
    return prev


def _restore_openai(prev):
    if prev is None:
        sys.modules.pop("openai", None)
    else:
        sys.modules["openai"] = prev


def _start_http():
    chosen = 0
    for _ in range(50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            c = s.getsockname()[1]
        if c > 0 and not (8750 <= c <= 8860):
            chosen = c
            break
    old = os.environ.get("MEM0_HTTP_PORT")
    os.environ["MEM0_HTTP_PORT"] = str(chosen)
    try:
        return srv._start_http_api()
    finally:
        if old is None:
            os.environ.pop("MEM0_HTTP_PORT", None)
        else:
            os.environ["MEM0_HTTP_PORT"] = old


def main() -> int:
    os.environ["MEM0_LLM_API_KEY"] = "test-key"
    os.environ["MEM0_LLM_BASE_URL"] = "http://127.0.0.1:9/v1"
    try:
        port = _start_http()
        check("http server started", port > 0, port)
        tok = srv._instance_token()

        def get(path):
            req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", headers={"X-Mem0-Token": tok})
            with urllib.request.urlopen(req, timeout=8) as r:
                return json.loads(r.read().decode("utf-8"))

        def post(path, payload):
            req = urllib.request.Request(
                f"http://127.0.0.1:{port}{path}",
                data=json.dumps(payload).encode("utf-8"),
                headers={"content-type": "application/json", "X-Mem0-Token": tok},
                method="POST",
            )
            with urllib.request.urlopen(req, timeout=15) as r:
                return json.loads(r.read().decode("utf-8"))

        # 1. Write-time conflict reconciliation: SUPERSEDE & UPDATE & SKIP
        m_v1 = wiki.write_memory("dsh-mem0 当前版本是 v0.3.3", "session", "projA", "sess-1", "user", source="autosave", extra={"tags": ["发版"]})
        prev = _install_fake_openai(lambda kw: json.dumps({
            "action": "SUPERSEDE",
            "target_id": m_v1["id"],
            "text": "dsh-mem0 当前版本已升级至 v0.5.0",
            "tags": ["发版", "版本"],
        }, ensure_ascii=False))
        try:
            rec = wt.reconcile_and_write("dsh-mem0 升级到 v0.5.0", "session", "projA", "sess-1", "user", source="autosave", tags=["发版"])
            check("reconcile SUPERSEDE marks old memory superseded",
                  rec["action"] == "SUPERSEDE" and wiki.read_memory(m_v1["id"])["meta"].get("status") == "superseded", rec)
            hits_active = wiki.search("dsh-mem0", "auto", "projA", "sess-1", remember=False)
            check("default search hides superseded memory",
                  all(h["id"] != m_v1["id"] for h in hits_active) and any("v0.5.0" in h["memory"] for h in hits_active), [h["id"] for h in hits_active])
            hits_all = wiki.search("dsh-mem0", "auto", "projA", "sess-1", remember=False, include_superseded=True)
            check("include_superseded=True surfaces historical memory",
                  any(h["id"] == m_v1["id"] for h in hits_all))
            # Restore via /wiki/update
            restored = post("/wiki/update", {"id": m_v1["id"], "patch": {"status": "active"}})
            check("POST /wiki/update restores superseded memory to active",
                  restored.get("ok") and wiki.read_memory(m_v1["id"])["meta"].get("status") == "active")
        finally:
            _restore_openai(prev)

        # Project-level UPDATE writes to project/projA/log.md
        m_p1 = wiki.write_memory("projA 仓库尚未接入 git", "project", "projA", "", "user", extra={"tags": ["Git"]})
        prev = _install_fake_openai(lambda kw: json.dumps({
            "action": "UPDATE",
            "target_id": m_p1["id"],
            "text": "projA 仓库已接入 GitHub 远端并启用自动化发版",
            "tags": ["Git", "发版"],
        }, ensure_ascii=False))
        try:
            rec_u = wt.reconcile_and_write("projA 已接入 GitHub", "project", "projA", "", "user", tags=["Git"])
            check("reconcile UPDATE overwrites project fact in place",
                  rec_u["action"] == "UPDATE" and "GitHub" in wiki.read_memory(m_p1["id"])["body"])
            log_doc = get("/wiki/log?scope=project&project=projA")
            check("project log.md records UPDATE entry",
                  log_doc.get("ok") and any("[UPDATE]" in ln for ln in log_doc.get("lines", [])), log_doc)
        finally:
            _restore_openai(prev)

        # 2. Lint scan + confirm apply
        m_dup1 = wiki.write_memory("projA 测试命令是 pytest -q", "project", "projA", "", "user", extra={"tags": ["测试"]})
        m_dup2 = wiki.write_memory("projA 单元测试请运行 pytest -q 验证", "project", "projA", "", "user", extra={"tags": ["测试"]})
        prev = _install_fake_openai(lambda kw: json.dumps({
            "issues": [{"kind": "duplicate", "obsolete_id": m_dup1["id"], "keep_id": m_dup2["id"], "reason": "重复测试命令说明"}]
        }, ensure_ascii=False))
        try:
            lint_res = post("/wiki/lint/start", {"project": "projA", "scope": "project", "sync": True})
            check("POST /wiki/lint/start finds duplicate issue",
                  lint_res.get("ok") and len(lint_res.get("issues") or []) >= 1, lint_res)
            app_res = post("/wiki/lint/apply", {"items": lint_res["issues"]})
            check("POST /wiki/lint/apply marks obsolete memory superseded",
                  app_res.get("ok") and app_res.get("applied") == 1 and wiki.read_memory(m_dup1["id"])["meta"].get("status") == "superseded", app_res)
        finally:
            _restore_openai(prev)

        # 3. Topic wiki compilation + index.md + [[title]] links + snapshot injection + project isolation + graph hub
        wiki.write_memory("全局偏好：回答使用简体中文并给绝对路径", "global", "", "", "user", extra={"tags": ["偏好"]})
        m_other = wiki.write_memory("projB 独有机密架构规则", "project", "projB", "", "user", extra={"tags": ["机密"]})
        call_n = {"n": 0}
        def _compile_chat(kw):
            call_n["n"] += 1
            sys_m = kw["messages"][0]["content"]
            usr_m = json.loads(kw["messages"][1]["content"])
            if "总编辑" in sys_m:
                fids = [f["id"] for f in usr_m["facts"]]
                if usr_m["scope"] == "global":
                    return json.dumps({"topics": [{"title": "用户偏好与环境", "tags": ["偏好"], "fact_ids": fids}]}, ensure_ascii=False)
                return json.dumps({"topics": [
                    {"title": "项目架构与发版", "tags": ["Git", "发版"], "fact_ids": fids},
                    {"title": "测试规范手册", "tags": ["测试"], "fact_ids": fids[:1]},
                ]}, ensure_ascii=False)
            t = usr_m["title"]
            sib = (usr_m.get("sibling_topics") or [""])[0]
            link_part = f"\n\n相关主题：[[{sib}]]" if sib else ""
            ref_id = usr_m["facts"][0]["id"]
            return json.dumps({"body": f"{t} 的最新权威总结。{link_part}\n\n参考来源：[[{ref_id}]]", "tags": ["百科"]}, ensure_ascii=False)

        prev = _install_fake_openai(_compile_chat)
        try:
            cg = post("/wiki/topics/compile", {"scope": "global", "sync": True})
            cp = post("/wiki/topics/compile", {"scope": "project", "project": "projA", "sync": True})
            check("global and project topic compilation succeeds",
                  cg.get("ok") and cg.get("compiled") == 1 and cp.get("ok") and cp.get("compiled") == 2, (cg, cp))
            tlist = get("/wiki/topics?scope=project&project=projA")
            check("GET /wiki/topics lists projA topics and index.md without leaking projB",
                  tlist.get("ok") and len(tlist.get("topics") or []) == 2 and "项目架构与发版" in (tlist.get("index_md") or "") and "projB" not in (tlist.get("index_md") or ""), tlist)
            # Verify [[title]] link resolved in links table
            conn = wiki._connect()
            resolved_links = conn.execute("SELECT src, dst, target FROM links WHERE dst = ? AND target IS NOT NULL", ("测试规范手册",)).fetchall()
            conn.close()
            check("[[主题标题]] wikilink resolves cleanly in index.db", len(resolved_links) >= 1, [dict(r) for r in resolved_links])
            # Snapshot prefers index.md
            snap = post("/tools/snapshot", {"project": "projA", "session": "sess-1"})
            check("snapshot_context prefers compiled index.md and isolates projB",
                  snap.get("ok") and snap.get("source") == "index_md" and "用户偏好与环境" in snap.get("text", "") and "项目架构与发版" in snap.get("text", "") and "projB" not in snap.get("text", ""), snap)
            # Graph overview marks topic pages with isTopic=True
            gdoc = get("/wiki/graph/all?project=projA")
            topic_nodes = [n for n in (gdoc.get("nodes") or []) if n.get("isTopic")]
            check("graph_overview marks compiled topics as hub nodes (isTopic=True)", len(topic_nodes) >= 2, len(topic_nodes))
            # Manual edit topic page via /wiki/topics/save
            tid = tlist["topics"][0]["id"]
            saved = post("/wiki/topics/save", {"id": tid, "title": "项目架构与发版V2", "body": "人工修订后的权威结论。", "tags": ["修订"]})
            check("POST /wiki/topics/save updates topic page and refreshes index.md",
                  saved.get("ok") and "项目架构与发版V2" in wt.read_index_md("project", "projA"))
        finally:
            _restore_openai(prev)

        # 4. Session -> Project/Global Promotion Suggestions (preview then confirm)
        s_gem = wiki.write_memory("projA 必须使用 Python 3.12 运行，不能用 3.13", "session", "projA", "sess-2", "user", extra={"tags": ["环境"]})
        prev = _install_fake_openai(lambda kw: json.dumps({
            "suggestions": [{
                "id": s_gem["id"],
                "target_scope": "project",
                "suggested_text": "projA 运行环境限定 Python 3.12（暂不兼容 3.13）",
                "tags": ["Python", "环境"],
                "reason": "项目级长期环境约束",
            }]
        }, ensure_ascii=False))
        try:
            sugg = post("/wiki/promote/suggest", {"project": "projA", "limit": 20})
            check("POST /wiki/promote/suggest returns reviewable suggestion list",
                  sugg.get("ok") and len(sugg.get("suggestions") or []) == 1, sugg)
        finally:
            _restore_openai(prev)

        # Apply promotion with reconcile mocked to ADD
        prev = _install_fake_openai(lambda kw: json.dumps({"action": "ADD", "text": "projA 运行环境限定 Python 3.12（暂不兼容 3.13）", "tags": ["Python", "环境"]}, ensure_ascii=False))
        try:
            app_p = post("/wiki/promote/apply", {"items": sugg["suggestions"]})
            check("POST /wiki/promote/apply promotes into project scope and supersedes session copy",
                  app_p.get("ok") and app_p.get("promoted") == 1 and wiki.read_memory(s_gem["id"])["meta"].get("status") == "superseded", app_p)
        finally:
            _restore_openai(prev)

        # 5. Guard when backend=mem0: wiki-only endpoints degrade gracefully without 500
        # 4b. Duplicate prevention: auto raw fallback dedup, same-turn in-place update, open-turn throttle, & zero-openai urllib
        import mem0_autosave as autosave
        from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
        import threading as _th

        # Verify _wiki_add(auto=True) deduplicates exact raw snapshots and updates same-turn snapshots in place
        os.environ["MEM0_WIKI_DISTILL"] = "0"
        try:
            r_dup1 = json.loads(srv.add_auto([{"role": "user", "content": "请检查长轮次重复问题"}, {"role": "assistant", "content": "第一段进度"}], session="sess-dup", project="projA", scope="session", metadata={"source": "sweep", "turn": 9}))
            r_dup2 = json.loads(srv.add_auto([{"role": "user", "content": "请检查长轮次重复问题"}, {"role": "assistant", "content": "第一段进度"}], session="sess-dup", project="projA", scope="session", metadata={"source": "sweep", "turn": 9}))
            r_dup3 = json.loads(srv.add_auto([{"role": "user", "content": "请检查长轮次重复问题"}, {"role": "assistant", "content": "第一段进度\n第二段完整结果"}], session="sess-dup", project="projA", scope="session", metadata={"source": "sweep", "turn": 9}))
            id1 = (r_dup1.get("result") or {}).get("results", [{}])[0].get("id")
            id2 = (r_dup2.get("result") or {}).get("results", [{}])[0].get("id")
            id3 = (r_dup3.get("result") or {}).get("results", [{}])[0].get("id")
            sess_rows = [m for m in wiki.list_everything(limit=500) if (m.get("metadata") or {}).get("session_id") == "sess-dup"]
            check("auto raw fallback deduplicates exact body and updates same-turn snapshot in place",
                  r_dup2.get("deduplicated") is True and r_dup3.get("updated") is True
                  and id1 == id2 == id3 and len(sess_rows) == 1 and "第二段完整结果" in (sess_rows[0].get("memory") or ""),
                  (r_dup2.get("deduplicated"), r_dup3.get("updated"), len(sess_rows)))
        finally:
            os.environ["MEM0_WIKI_DISTILL"] = "1"

        # Verify dedupe_session_snapshots cleans legacy duplicate same-turn raw files while keeping the fullest copy
        wiki.write_memory("**用户**：legacy dup\n\n**助手**：short", "session", "projA", "sess-legacy", "user", source="sweep", extra={"turn": "5"})
        wiki.write_memory("**用户**：legacy dup\n\n**助手**：short and complete final answer", "session", "projA", "sess-legacy", "user", source="sweep", extra={"turn": "5"})
        wiki.write_memory("不同事实 A", "session", "projA", "sess-legacy", "user", source="sweep", extra={"turn": "5"})
        wiki.write_memory("不同事实 B", "session", "projA", "sess-legacy", "user", source="sweep", extra={"turn": "5"})
        ded_preview = wiki.dedupe_session_snapshots(yes=False)
        ded_done = wiki.dedupe_session_snapshots(yes=True)
        leg_rows = [m for m in wiki.list_everything(limit=500) if (m.get("metadata") or {}).get("session_id") == "sess-legacy"]
        check("dedupe_session_snapshots removes shorter duplicate raw turn snapshot and preserves distinct facts",
              ded_preview.get("candidates") == 1 and ded_done.get("removed") == 1 and len(leg_rows) == 3
              and any("complete final answer" in (m.get("memory") or "") for m in leg_rows),
              (ded_preview, ded_done, len(leg_rows)))

        # Verify extract_turns marks closed vs open and OPEN_TURN_IDLE_SEC >= 300s
        sample_events = [
            {"seq": 1, "type": "turn/start", "data": {"turn": 1}},
            {"seq": 2, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "长任务测试消息"}]}},
            {"seq": 3, "type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": "执行第一步"}]}}},
        ]
        check("OPEN_TURN_IDLE_SEC defaults to >= 300s and extract_turns excludes open turns when include_open=False",
              autosave.OPEN_TURN_IDLE_SEC >= 300.0
              and autosave.extract_turns(sample_events, -1, include_open=False) == []
              and autosave.extract_turns(sample_events, -1, include_open=True)[0].get("closed") is False)
        user_only_events = [
            {"seq": 1, "type": "turn/start", "data": {"turn": 2}},
            {"seq": 2, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "写一个md格式的文档吧"}]}},
        ]
        check("extract_turns skips open turns that have no assistant reply yet",
              autosave.extract_turns(user_only_events, -1, include_open=True) == [])
        cancel_and_error_events = [
            {"seq": 1, "type": "turn/start", "data": {"turn": 1}},
            {"seq": 2, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "发完立刻取消的提问"}]}},
            {"seq": 3, "type": "turn/end", "data": {"turn": 1, "reason": {"kind": "aborted", "reason": {"kind": "user"}}}},
            {"seq": 4, "type": "turn/start", "data": {"turn": 2}},
            {"seq": 5, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "跑了一会儿被用户主动取消的任务"}]}},
            {"seq": 6, "type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": "我先检查一下相关代码然后开始重构整个模块…"}]}}},
            {"seq": 7, "type": "turn/end", "data": {"turn": 2, "reason": {"kind": "aborted", "reason": {"kind": "user"}}}},
            {"seq": 8, "type": "turn/start", "data": {"turn": 3}},
            {"seq": 9, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "遇到429限流仅有简短开场白"}]}},
            {"seq": 10, "type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": "I will inspect the code first."}]}}},
            {"seq": 11, "type": "turn/end", "data": {"turn": 3, "reason": {"kind": "error", "error": {"code": "RATE_LIMIT"}}}},
            {"seq": 12, "type": "turn/start", "data": {"turn": 4}},
            {"seq": 13, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "正常完成的对话轮次"}]}},
            {"seq": 14, "type": "assistant/message", "data": {"message": {"content": [{"type": "text", "text": "已按要求完成修改并验证通过。"}]}}},
            {"seq": 15, "type": "turn/end", "data": {"turn": 4, "reason": {"kind": "completed"}}},
            {"seq": 16, "type": "turn/start", "data": {"turn": 5}},
            {"seq": 17, "type": "user/message", "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": "兼容旧日志无reason字段的已完成轮次"}]}},
            {"seq": 18, "type": "turn/end", "data": {"turn": 5}},
        ]
        ce_turns = autosave.extract_turns(cancel_and_error_events, -1)
        ce_capturable = [(t["turn"], t["reason"], autosave.is_capturable_turn(t)) for t in ce_turns]
        check("aborted and brief errored turns are skipped while completed and legacy turns are captured",
              ce_capturable == [(1, "aborted", False), (2, "aborted", False), (3, "error", False), (4, "completed", True), (5, "completed", True)],
              ce_capturable)

        # Verify zero-dependency urllib path works for chat + embeddings when openai package is absent
        class _MockOaiHandler(BaseHTTPRequestHandler):
            def log_message(self, *a):
                pass
            def do_POST(self):
                if self.path.endswith("/embeddings"):
                    body = json.dumps({"data": [{"index": 0, "embedding": [0.1, 0.2, 0.3, 0.4]}]}).encode("utf-8")
                else:
                    body = json.dumps({"choices": [{"message": {"content": json.dumps({"facts": [{"text": "零依赖提取事实", "tags": ["wiki"], "about": "user"}]}, ensure_ascii=False)}}]}).encode("utf-8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
        mock_oai = ThreadingHTTPServer(("127.0.0.1", 0), _MockOaiHandler)
        mock_oai_port = mock_oai.server_address[1]
        _th.Thread(target=mock_oai.serve_forever, daemon=True).start()
        prev_oai_mod = sys.modules.pop("openai", None)
        try:
            chat_txt = wiki.openai_chat_completion(f"http://127.0.0.1:{mock_oai_port}/v1", "test-key", "test-model", [{"role": "user", "content": "hi"}], json_mode=True)
            emb_probe = srv._probe_embedding(f"http://127.0.0.1:{mock_oai_port}/v1", "test-key", "bge-m3")
            check("urllib chat and embedding probe succeed without openai package installed",
                  bool(chat_txt and "零依赖提取事实" in chat_txt) and emb_probe.get("ok") is True and emb_probe.get("dims") == 4,
                  (chat_txt, emb_probe))
        finally:
            mock_oai.shutdown()
            mock_oai.server_close()
            if prev_oai_mod is not None:
                sys.modules["openai"] = prev_oai_mod

        os.environ["MEM0_BACKEND"] = "mem0"
        try:
            mt = get("/wiki/topics")
            ml = post("/wiki/lint/start", {"project": "projA"})
            mp = post("/wiki/promote/suggest", {"project": "projA"})
            check("mem0 backend returns clean ok=False on wiki-only endpoints",
                  mt.get("ok") is False and ml.get("ok") is False and mp.get("ok") is False, (mt, ml, mp))
        finally:
            os.environ["MEM0_BACKEND"] = "wiki"

        print(f"\nfailures: {len(failures)} {failures}")
        return 1 if failures else 0
    finally:
        shutil.rmtree(TMP, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
