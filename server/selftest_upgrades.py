"""Comprehensive regression tests for upgrades A-E (data dir, distill, tools, hybrid search, enrich/compact, file locks).

    python server/selftest_upgrades.py
"""

from __future__ import annotations

import contextlib
import io
import json
import os
import shutil
import socket
import sqlite3
import subprocess
import sys
import tempfile
import time
import types
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

TMP = tempfile.mkdtemp(prefix="mem0-upgrades-")
DSH_HOME = os.path.join(TMP, "dsh-home")
VAULT = os.path.join(TMP, "vault")
STATE_DIR = os.path.join(TMP, "state")
os.makedirs(os.path.join(DSH_HOME, "sessions"), exist_ok=True)
os.makedirs(os.path.join(DSH_HOME, "mem0"), exist_ok=True)
os.makedirs(STATE_DIR, exist_ok=True)

os.environ["DSH_HOME"] = DSH_HOME
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_STATE_DIR"] = STATE_DIR
os.environ["MEM0_BACKEND"] = "wiki"
os.environ["MEM0_DIR"] = os.path.join(TMP, "mem0-home")

import dsh_llm  # noqa: E402
import mem0_mcp_server as srv  # noqa: E402
import mem0_wiki as wiki  # noqa: E402
import mem0_autosave as auto  # noqa: E402
import mem0_cli as cli  # noqa: E402

srv._SETTINGS_PATH = os.path.join(TMP, "storage.json")
srv._mark_migration({"state": "done", "migrated": 0})

FAILURES = []


def check(name, cond, detail=""):
    print(("ok   " if cond else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(name)


def bind(project, session, cwd=None):
    state = {"session": session, "cwd": cwd or os.path.join(TMP, project), "project": project}
    srv._live_state = lambda max_age=600.0, _s=state: dict(_s)


def _install_fake_openai(chat_handler=None, embed_handler=None):
    """Install a fake `openai` module in sys.modules for offline deterministic tests."""
    mod = types.ModuleType("openai")

    class _FakeMsg:
        def __init__(self, content):
            self.content = content

    class _FakeChoice:
        def __init__(self, content):
            self.message = _FakeMsg(content)

    class _FakeChatResp:
        def __init__(self, content):
            self.choices = [_FakeChoice(content)]

    class _FakeEmbItem:
        def __init__(self, index, embedding):
            self.index = index
            self.embedding = embedding

    class _FakeEmbResp:
        def __init__(self, vecs):
            self.data = [_FakeEmbItem(i, v) for i, v in enumerate(vecs)]

    class _Completions:
        def create(self, **kwargs):
            if chat_handler is None:
                raise RuntimeError("no chat handler")
            return _FakeChatResp(chat_handler(kwargs))

    class _Chat:
        def __init__(self):
            self.completions = _Completions()

    class _Embeddings:
        def create(self, **kwargs):
            if embed_handler is None:
                raise RuntimeError("no embed handler")
            return _FakeEmbResp(embed_handler(kwargs))

    class FakeOpenAI:
        def __init__(self, **kwargs):
            self.chat = _Chat()
            self.embeddings = _Embeddings()

    mod.OpenAI = FakeOpenAI
    prev = sys.modules.get("openai")
    sys.modules["openai"] = mod
    return prev


def _restore_openai(prev):
    if prev is None:
        sys.modules.pop("openai", None)
    else:
        sys.modules["openai"] = prev


def test_data_dir_and_migration():
    # A) Precedence: MEM0_STATE_DIR > MEM0_DATA_DIR > join(DSH_HOME, 'mem0', 'data')
    old_state = os.environ.get("MEM0_STATE_DIR")
    old_data = os.environ.get("MEM0_DATA_DIR")
    old_srv_root = srv.ROOT
    try:
        os.environ["MEM0_STATE_DIR"] = os.path.join(TMP, "s1")
        os.environ["MEM0_DATA_DIR"] = os.path.join(TMP, "d1")
        check("resolve_data_dir prefers MEM0_STATE_DIR",
              dsh_llm.resolve_data_dir() == os.path.abspath(os.path.join(TMP, "s1")))
        os.environ.pop("MEM0_STATE_DIR", None)
        check("resolve_data_dir uses MEM0_DATA_DIR second",
              dsh_llm.resolve_data_dir() == os.path.abspath(os.path.join(TMP, "d1")))
        os.environ.pop("MEM0_DATA_DIR", None)
        check("resolve_data_dir defaults to DSH_HOME/mem0/data",
              dsh_llm.resolve_data_dir() == os.path.abspath(os.path.join(DSH_HOME, "mem0", "data")))
        # Monkeypatched srv.ROOT without MEM0_STATE_DIR stays isolated
        srv.ROOT = os.path.join(TMP, "patched-root")
        check("srv.data_dir honors monkeypatched srv.ROOT when env unset",
              srv.data_dir() == os.path.abspath(os.path.join(TMP, "patched-root", "data")))
    finally:
        srv.ROOT = old_srv_root
        if old_state is not None:
            os.environ["MEM0_STATE_DIR"] = old_state
        if old_data is not None:
            os.environ["MEM0_DATA_DIR"] = old_data
        else:
            os.environ.pop("MEM0_DATA_DIR", None)

    # Safe migration from legacy <root>/data
    fake_root = os.path.join(TMP, "legacy-mig")
    legacy_data = os.path.join(fake_root, "data")
    target_data = os.path.join(TMP, "external-target")
    os.makedirs(os.path.join(legacy_data, "wiki", "global"), exist_ok=True)
    with open(os.path.join(legacy_data, "wiki", "global", "abcd1234.md"), "w", encoding="utf-8") as fh:
        fh.write("---\nid: abcd1234\nscope: global\n---\nhello\n")
    with open(os.path.join(legacy_data, "http-port.txt"), "w", encoding="utf-8") as fh:
        fh.write("8799")
    m1 = dsh_llm.migrate_legacy_data_dir(fake_root, target_data)
    check("migrate_legacy_data_dir copies wiki to empty target",
          m1.get("migrated") is True and os.path.isfile(os.path.join(target_data, "wiki", "global", "abcd1234.md")), m1)
    check("migrate_legacy_data_dir skips http-port.txt",
          not os.path.exists(os.path.join(target_data, "http-port.txt")))
    check("migrate_legacy_data_dir preserves legacy source",
          os.path.isfile(os.path.join(legacy_data, "wiki", "global", "abcd1234.md")))
    m2 = dsh_llm.migrate_legacy_data_dir(fake_root, target_data)
    check("migrate_legacy_data_dir is idempotent", m2.get("skipped") is True, m2)


def test_wiki_distill():
    bind("distill_proj", "s-distill")
    # Fallback when no API key is configured
    old_key = os.environ.pop("MEM0_LLM_API_KEY", None)
    old_distill = os.environ.pop("MEM0_WIKI_DISTILL", None)
    try:
        fallback = json.loads(srv.add_auto(
            [{"role": "user", "content": "我习惯使用 pnpm"}, {"role": "assistant", "content": "记下了"}],
            scope="project", project="distill_proj", session="s-distill", metadata={"source": "autosave"}
        ))
        res_rows = (fallback.get("result") or {}).get("results") or []
        check("no api_key falls back to raw turn",
              fallback.get("ok") is True and len(res_rows) == 1 and "**用户**" in res_rows[0]["memory"], fallback)

        # Mock OpenAI with facts + tags
        os.environ["MEM0_LLM_API_KEY"] = "test-key"
        os.environ["MEM0_LLM_BASE_URL"] = "http://127.0.0.1:9/v1"
        prev = _install_fake_openai(
            chat_handler=lambda _kw: json.dumps({
                "facts": [
                    {"text": "用户偏好在终端使用 PowerShell 7", "tags": ["终端", "PowerShell"], "about": "user"},
                    {"text": "助手笔记：本仓库构建命令为 pnpm build", "tags": ["构建"], "about": "agent"},
                ]
            }, ensure_ascii=False)
        )
        try:
            distilled = json.loads(srv.add_auto(
                [{"role": "user", "content": "我平时用 PowerShell 7，构建是 pnpm build"}, {"role": "assistant", "content": "好的"}],
                scope="project", project="distill_proj", session="s-distill", metadata={"source": "autosave", "turn": "1"}
            ))
            d_rows = (distilled.get("result") or {}).get("results") or []
            check("wiki distill writes extracted facts with tags",
                  distilled.get("distilled") is True and len(d_rows) == 2
                  and d_rows[0]["metadata"].get("tags") == ["终端", "PowerShell"]
                  and d_rows[1]["metadata"].get("about") == "agent", distilled)

            # Deduplication on repeated identical fact
            before_count = len(wiki.list_everything(project="distill_proj"))
            srv.add_auto(
                [{"role": "user", "content": "repeat"}, {"role": "assistant", "content": "ok"}],
                scope="project", project="distill_proj", session="s-distill", metadata={"source": "autosave"}
            )
            after_count = len(wiki.list_everything(project="distill_proj"))
            check("wiki distill deduplicates repeated facts", after_count == before_count, (before_count, after_count))
        finally:
            _restore_openai(prev)

        # Chitchat -> empty list [] -> skipped
        prev = _install_fake_openai(chat_handler=lambda _kw: '{"facts": []}')
        try:
            chat_res = json.loads(srv.add_auto(
                [{"role": "user", "content": "你好啊"}, {"role": "assistant", "content": "你好！"}],
                scope="project", project="distill_proj", session="s-distill"
            ))
            check("chitchat returns skipped=True",
                  chat_res.get("distilled") is True and chat_res.get("skipped") is True
                  and (chat_res.get("result") or {}).get("results") == [], chat_res)
        finally:
            _restore_openai(prev)

        # settings.json wikiDistill=false disables distillation
        settings_file = os.path.join(DSH_HOME, "mem0", "settings.json")
        with open(settings_file, "w", encoding="utf-8") as fh:
            json.dump({"wikiDistill": False}, fh)
        prev = _install_fake_openai(chat_handler=lambda _kw: '{"facts": []}')
        try:
            off_res = json.loads(srv.add_auto(
                [{"role": "user", "content": "settings off test"}, {"role": "assistant", "content": "ok"}],
                scope="project", project="distill_proj", session="s-distill"
            ))
            off_rows = (off_res.get("result") or {}).get("results") or []
            check("settings.json wikiDistill=false falls back to raw turn",
                  not off_res.get("distilled") and len(off_rows) == 1 and "**用户**" in off_rows[0]["memory"], off_res)
        finally:
            _restore_openai(prev)
            os.remove(settings_file)
    finally:
        if old_key is None:
            os.environ.pop("MEM0_LLM_API_KEY", None)
        else:
            os.environ["MEM0_LLM_API_KEY"] = old_key
        os.environ.pop("MEM0_LLM_BASE_URL", None)
        if old_distill is not None:
            os.environ["MEM0_WIKI_DISTILL"] = old_distill


def _start_test_http():
    chosen = 0
    for _ in range(50):
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
            s.bind(("127.0.0.1", 0))
            cand = s.getsockname()[1]
        if cand > 0 and not (8750 <= cand <= 8860):
            chosen = cand
            break
    old_port = os.environ.get("MEM0_HTTP_PORT")
    os.environ["MEM0_HTTP_PORT"] = str(chosen)
    try:
        return srv._start_http_api()
    finally:
        if old_port is None:
            os.environ.pop("MEM0_HTTP_PORT", None)
        else:
            os.environ["MEM0_HTTP_PORT"] = old_port


def test_http_endpoints_and_search():
    port = _start_test_http()
    check("http server started for upgrade tests", port > 0, port)

    def get(path):
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}",
                                     headers={"X-Mem0-Token": srv._instance_token()})
        with urllib.request.urlopen(req, timeout=5) as resp:
            return json.loads(resp.read().decode("utf-8"))

    def post(path, payload):
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request(f"http://127.0.0.1:{port}{path}", data=data,
                                     headers={"content-type": "application/json", "X-Mem0-Token": srv._instance_token()}, method="POST")
        with urllib.request.urlopen(req, timeout=10) as resp:
            return json.loads(resp.read().decode("utf-8"))

    # Verify X-Mem0-Token auth on protected GET/POST endpoints while /health stays open.
    with urllib.request.urlopen(f"http://127.0.0.1:{port}/health", timeout=5) as hresp:
        hdoc = json.loads(hresp.read().decode("utf-8"))
    check("GET /health stays accessible without token", hdoc.get("ok") is True and bool(hdoc.get("token")), hdoc)
    unauth_get = 0
    try:
        urllib.request.urlopen(f"http://127.0.0.1:{port}/storage", timeout=5)
    except urllib.error.HTTPError as err:
        unauth_get = err.code
    unauth_post = 0
    try:
        urllib.request.urlopen(urllib.request.Request(
            f"http://127.0.0.1:{port}/tools/recall_step", data=b"{}",
            headers={"content-type": "application/json"}, method="POST"), timeout=5)
    except urllib.error.HTTPError as err:
        unauth_post = err.code
    check("protected GET/POST reject missing X-Mem0-Token with 401", unauth_get == 401 and unauth_post == 401, (unauth_get, unauth_post))

    # Empty snapshot check
    shutil.rmtree(VAULT, ignore_errors=True)
    os.makedirs(VAULT, exist_ok=True)
    bind("projX", "sess-x")
    empty_snap = post("/tools/snapshot", {"project": "projX", "session": "sess-x"})
    check("empty snapshot returns empty text", empty_snap.get("ok") and empty_snap.get("text") == "" and empty_snap.get("ids") == [], empty_snap)

    # /tools/add with tags
    r_add = post("/tools/add", {
        "text": "gateway endpoint is https://gw.local/v1",
        "scope": "project",
        "project": "projX",
        "session": "sess-x",
        "tags": ["网关", "endpoint"],
    })
    added_id = (r_add.get("result") or {}).get("results", [{}])[0].get("id")
    check("POST /tools/add accepts tags", r_add.get("ok") and (r_add["result"]["results"][0]["metadata"].get("tags") == ["网关", "endpoint"]), r_add)

    # D) Synonym expansion + tag weighting
    terms = wiki._expand_query_terms("网关")
    check("_expand_query_terms expands 网关 -> gateway", "gateway" in terms and "endpoint" in terms, terms)
    m_no_tag = wiki.write_memory("gateway proxy backup note", "project", "projX", "", "user")
    hits = wiki.search("网关", "auto", "projX", "sess-x", remember=False)
    hit_ids = [h["id"] for h in hits]
    check("synonym search finds gateway via 网关", added_id in hit_ids and m_no_tag["id"] in hit_ids, hit_ids)
    check("tagged memory ranks above untagged synonym match", hit_ids[0] == added_id, hit_ids)

    # Seed foreign project + global + lots of memories for snapshot cap
    wiki.write_memory("全局用户偏好使用简体中文", "global", "", "", "user")
    wiki.write_memory("projY 机密信息不可见", "project", "projY", "", "user")
    for i in range(10):
        wiki.write_memory(f"全局长条目 {i} " + ("内容" * 40), "global", "", "", "user")
    snap = post("/tools/snapshot", {"project": "projX", "session": "sess-x"})
    check("snapshot format and 900-char cap",
          snap.get("ok") and snap["text"].startswith("[memory snapshot]\n")
          and len(snap["text"]) <= 900 and "projY" not in snap["text"] and len(snap["ids"]) > 0,
          (len(snap.get("text", "")), len(snap.get("ids", []))))

    # /tools/recall_step: remember=False, exclude_ids, 600-char cap, project isolation
    step1 = post("/tools/recall_step", {"query": "gateway", "project": "projX", "session": "sess-x", "limit": 4})
    check("recall_step returns recalled memories",
          step1.get("ok") and step1["text"].startswith("[recalled memories]\n")
          and added_id in step1["ids"] and len(step1["text"]) <= 600, step1)
    # Verify remember=False did not bump last_hit
    conn = wiki._connect()
    last_hit = conn.execute("SELECT last_hit FROM memories WHERE id = ?", (added_id,)).fetchone()["last_hit"]
    conn.close()
    check("recall_step uses remember=False", float(last_hit or 0.0) == 0.0, last_hit)

    step2 = post("/tools/recall_step", {"query": "gateway", "project": "projX", "session": "sess-x", "exclude_ids": [added_id]})
    check("recall_step filters exclude_ids", added_id not in step2.get("ids", []), step2)

    # P0-1: per-item length cap, <details> stripping, generic query filter, and own-session autosave echo suppression
    generic_step = post("/tools/recall_step", {"query": "现在的代码，你还有什么建议吗？", "project": "projX", "session": "sess-x"})
    check("recall_step skips generic filler query", generic_step.get("ok") and generic_step.get("text") == "", generic_step)
    long_details_id = wiki.write_memory(
        "摘要：项目构建使用 esbuild 与 pytest。\n\n<details><summary>原文</summary>\n\n" + ("冗余原始对话内容 " * 80) + "\n\n</details>",
        "project", "projX", "", "user", source="sweep")["id"]
    long_2_id = wiki.write_memory("esbuild 打包第二条超长记录 " + ("细节内容" * 90), "project", "projX", "", "user")["id"]
    echo_id = wiki.write_memory("**用户**：关于 esbuild 的最新本轮流水账记录", "session", "projX", "sess-x", "user", source="autosave")["id"]
    step_fmt = post("/tools/recall_step", {"query": "esbuild", "project": "projX", "session": "sess-x", "limit": 4})
    check("recall_step strips <details>, caps each item to fit multiple memories, and skips recent own autosave echo",
          step_fmt.get("ok") and "<details" not in step_fmt.get("text", "")
          and "冗余原始对话内容" not in step_fmt.get("text", "")
          and long_details_id in step_fmt.get("ids", [])
          and long_2_id in step_fmt.get("ids", [])
          and echo_id not in step_fmt.get("ids", [])
          and len(step_fmt.get("text", "")) <= 600, step_fmt)

    # /tools/recall & /tools/transcript
    rec = post("/tools/recall", {"query": "gateway", "project": "projX", "session": "sess-x"})
    check("POST /tools/recall returns context", rec.get("ok") and "gateway" in rec.get("context", ""), rec)
    wiki.record_turn("sess-x", "projX", 1, "配置 gateway 代理", "已配置", 1, 2, "sweep")
    wiki.record_turn("sess-y", "projY", 1, "projY gateway 秘密", "ok", 1, 2, "sweep")
    tr = post("/tools/transcript", {"query": "gateway", "project": "projX", "session": "sess-x"})
    check("POST /tools/transcript is project-isolated",
          tr.get("ok") and tr.get("count") == 1 and tr["results"][0]["project"] == "projX", tr)
    wiki.record_turn("sess-x2", "projX", 1, "同项目另一会话 gateway 日志", "ok", 1, 2, "sweep")
    tr_all = post("/tools/transcript", {"query": "gateway", "project": "projX", "session": "sess-x", "include_all": True})
    check("POST /tools/transcript include_all widens across own project even when session is set",
          tr_all.get("ok") and tr_all.get("count") == 2
          and {r["session"] for r in tr_all["results"]} == {"sess-x", "sess-x2"}, tr_all)
    # Concurrent window check: even if _live_state points to projY, sess-x still
    # recalls its own session memory when host passes session + project.
    wiki.write_memory("并发窗口会话专属记忆 alpha77", "session", "projX", "sess-x", "user")
    orig_live = srv._live_state
    srv._live_state = lambda max_age=600.0: {"session": "sess-y", "project": "projY", "cwd": r"C:\work\projY"}
    try:
        step_conc = post("/tools/recall_step", {"query": "alpha77", "project": "projX", "session": "sess-x", "limit": 4})
        check("recall_step sees own session memory when another window is active",
              step_conc.get("ok") and "alpha77" in step_conc.get("text", ""), step_conc)
    finally:
        srv._live_state = orig_live

    # /storage hybridVector get & post
    st0 = get("/storage")
    check("GET /storage includes hybridVector", "hybridVector" in st0, st0)
    st1 = post("/storage", {"hybridVector": True})
    check("POST /storage updates hybridVector alone", st1.get("ok") and st1.get("hybridVector") is True, st1)
    check("GET /storage reflects hybridVector=True", get("/storage").get("hybridVector") is True)

    # D) Hybrid vector sidecar with mocked OpenAI embeddings + graceful degradation
    def _fake_vec(text):
        t = text.lower()
        # Orthogonal toy semantic space: database vs UI
        if any(k in t for k in ("postgresql", "sql", "数据库", "关系型")):
            return [1.0, 0.0, 0.0, 0.0]
        return [0.0, 1.0, 0.0, 0.0]

    os.environ["MEM0_EMBED_BASE_URL"] = "http://127.0.0.1:9/v1"
    os.environ["MEM0_EMBED_API_KEY"] = "test-emb"
    emb_calls = []
    def _tracked_embed(kw):
        emb_calls.append(len(kw["input"]))
        return [_fake_vec(x) for x in kw["input"]]
    prev_emb = _install_fake_openai(embed_handler=_tracked_embed)
    try:
        vec_mem = wiki.write_memory("后端持久化使用 PostgreSQL 16", "project", "projX", "", "user")
        # Also add an unvectorized memory by temporarily disabling hybridVector so we can verify
        # query-path _semantic_hits does NOT synchronously backfill missing vectors.
        post("/storage", {"hybridVector": False})
        unvec_mem = wiki.write_memory("关系型数据库索引调优指南", "project", "projX", "", "user")
        post("/storage", {"hybridVector": True})
        conn = wiki._connect()
        vrow = conn.execute("SELECT dims, model FROM vectors WHERE id = ?", (vec_mem["id"],)).fetchone()
        conn.close()
        check("hybridVector stores vector in vectors table", vrow is not None and vrow["dims"] == 4, dict(vrow) if vrow else None)
        # Query using semantic synonym not present in body ('关系型存储')
        emb_calls.clear()
        shits = wiki.search("关系型数据库引擎", "auto", "projX", "sess-x", remember=False)
        check("hybrid search fuses 4th semantic stream",
              any(h["id"] == vec_mem["id"] and "semantic" in (h.get("via") or []) for h in shits), shits[:3])
        check("query path embeds query only without synchronous missing-vector backfill",
              emb_calls == [1], emb_calls)
        # Explicit backfill endpoint populates the missing vector
        bf = post("/wiki/vectors/backfill", {"limit": 50, "sync": True})
        check("POST /wiki/vectors/backfill embeds missing memories",
              bf.get("ok") and bf.get("embedded", 0) >= 1 and (bf.get("stats") or {}).get("missing") == 0, bf)
        vst = get("/wiki/vectors/status")
        check("GET /wiki/vectors/status reports full coverage",
              vst.get("ok") and (vst.get("stats") or {}).get("vectorized", 0) >= 2 and (vst.get("stats") or {}).get("missing") == 0, vst)
    finally:
        _restore_openai(prev_emb)

    # Embedding error must silently degrade without raising
    prev_bad = _install_fake_openai(embed_handler=lambda _kw: (_ for _ in ()).throw(RuntimeError("embed down")))
    try:
        bad_w = wiki.write_memory("容错测试记忆内容", "project", "projX", "", "user")
        bad_s = wiki.search("容错测试", "auto", "projX", "sess-x", remember=False)
        check("embedding error degrades silently on write & search",
              bool(bad_w.get("id")) and any(h["id"] == bad_w["id"] for h in bad_s), bad_s)
    finally:
        _restore_openai(prev_bad)
        os.environ.pop("MEM0_EMBED_BASE_URL", None)
        os.environ.pop("MEM0_EMBED_API_KEY", None)
        post("/storage", {"hybridVector": False})

    return port, post


def test_enrich_compact_and_file_lock(port, post):
    # E) enrich_memories (dry-run + yes, preserving original body)
    shutil.rmtree(VAULT, ignore_errors=True)
    os.makedirs(VAULT, exist_ok=True)
    m_manual = wiki.write_memory("手动记录的重要架构规范原文", "project", "p1", "", "user", source="manual")
    long_body = "**用户**：" + ("讨论了缓存失效和重试策略细节。" * 25)
    m_sweep = wiki.write_memory(long_body, "session", "p1", "s1", "user", source="sweep")

    dry = post("/wiki/enrich", {"project": "p1", "limit": 10, "yes": False})
    check("POST /wiki/enrich dry-run makes no changes",
          dry.get("ok") and dry.get("dry_run") is True and dry.get("processed") == 2 and dry.get("updated") == 0, dry)

    os.environ["MEM0_LLM_API_KEY"] = "test-key"
    os.environ["MEM0_LLM_BASE_URL"] = "http://127.0.0.1:9/v1"
    prev = _install_fake_openai(
        chat_handler=lambda kw: json.dumps({
            "tags": ["架构", "规范"],
            "summary": "总结：确定了缓存失效与重试策略。" if "是否需要摘要: 是" in kw["messages"][1]["content"] else "",
        }, ensure_ascii=False)
    )
    try:
        run_e = post("/wiki/enrich", {"project": "p1", "limit": 10, "yes": True})
        check("POST /wiki/enrich yes=True updates candidates",
              run_e.get("ok") and run_e.get("dry_run") is False and run_e.get("updated") == 2, run_e)
        manual_after = wiki.read_memory(m_manual["id"])
        sweep_after = wiki.read_memory(m_sweep["id"])
        check("enrich adds tags without altering manual body",
              manual_after["body"] == "手动记录的重要架构规范原文" and manual_after["meta"].get("tags") == ["架构", "规范"], manual_after)
        check("enrich summarizes long sweep log non-destructively",
              "总结：确定了缓存失效与重试策略" in sweep_after["body"] and "<details><summary>原文</summary>" in sweep_after["body"], sweep_after["body"][:120])
    finally:
        _restore_openai(prev)
        os.environ.pop("MEM0_LLM_API_KEY", None)
        os.environ.pop("MEM0_LLM_BASE_URL", None)

    # P0-2: Batched JSON prompt + async /wiki/enrich/start + /wiki/enrich/status
    b1 = wiki.write_memory("批量整理测试条一：使用 pnpm workspace 管理依赖", "project", "p2", "", "user", source="manual")
    b2 = wiki.write_memory("批量整理测试条二：部署前必须运行全量测试", "project", "p2", "", "user", source="manual")
    os.environ["MEM0_LLM_API_KEY"] = "test-key"
    os.environ["MEM0_LLM_BASE_URL"] = "http://127.0.0.1:9/v1"
    batch_calls = []
    def _batch_chat(kw):
        batch_calls.append(kw["messages"][1]["content"])
        items = json.loads(kw["messages"][1]["content"])
        return json.dumps({"items": [{"id": it["id"], "tags": ["批量", "测试"], "summary": ""} for it in items]}, ensure_ascii=False)
    prev_b = _install_fake_openai(chat_handler=_batch_chat)
    try:
        started = post("/wiki/enrich/start", {"project": "p2", "limit": 0, "batch_size": 6, "workers": 2})
        check("POST /wiki/enrich/start launches background job", started.get("ok") is True, started)
        # Poll until done
        st_final = {}
        for _ in range(40):
            time.sleep(0.05)
            with urllib.request.urlopen(urllib.request.Request(
                f"http://127.0.0.1:{port}/wiki/enrich/status",
                headers={"X-Mem0-Token": srv._instance_token()}), timeout=5) as r:
                st_final = json.loads(r.read().decode("utf-8"))
            if not st_final.get("running"):
                break
        check("async enrich job completes in 1 batched LLM call",
              st_final.get("done") is True and st_final.get("updated") == 2 and len(batch_calls) == 1,
              (st_final, len(batch_calls)))
        check("batched enrich persisted tags",
              wiki.read_memory(b1["id"])["meta"].get("tags") == ["批量", "测试"]
              and wiki.read_memory(b2["id"])["meta"].get("tags") == ["批量", "测试"])
    finally:
        _restore_openai(prev_b)
        os.environ.pop("MEM0_LLM_API_KEY", None)
        os.environ.pop("MEM0_LLM_BASE_URL", None)

    # E) compact_memories: protects project/global/agent/manual/high-strength/linked
    old_ts = "2020-01-01 00:00:00"
    s_old1 = wiki.write_memory("旧会话流水1", "session", "p1", "s-old", "user", source="sweep", extra={"created_at": old_ts})
    s_old2 = wiki.write_memory("旧会话流水2", "session", "p1", "s-old", "user", source="autosave", extra={"created_at": old_ts})
    s_agent = wiki.write_memory("旧助手笔记不可压缩", "session", "p1", "s-old", "agent", source="sweep", extra={"created_at": old_ts})
    s_proj = wiki.write_memory("旧项目记忆不可压缩", "project", "p1", "", "user", source="sweep", extra={"created_at": old_ts})
    s_glob = wiki.write_memory("旧全局记忆不可压缩", "global", "", "", "user", source="sweep", extra={"created_at": old_ts})
    s_linked = wiki.write_memory("带链接会话 [[旧项目记忆不可压缩]]", "session", "p1", "s-old", "user", source="sweep", extra={"created_at": old_ts})
    s_hot = wiki.write_memory("最近常召回会话记忆", "session", "p1", "s-old", "user", source="sweep", extra={"created_at": old_ts})
    wiki.record_recall([s_hot["id"]])

    c_dry = post("/wiki/compact", {"days": 30, "yes": False})
    check("POST /wiki/compact dry-run matches only eligible session logs",
          c_dry.get("ok") and c_dry.get("dry_run") is True and c_dry.get("matched") == 2 and c_dry.get("compacted") == 0, c_dry)

    c_yes = post("/wiki/compact", {"days": 30, "yes": True})
    check("POST /wiki/compact yes=True compacts eligible logs into 1 summary",
          c_yes.get("ok") and c_yes.get("compacted") == 2 and bool(c_yes.get("archived_id")), c_yes)
    check("compacted originals deleted & summary exists",
          wiki.read_memory(s_old1["id"]) is None and wiki.read_memory(s_old2["id"]) is None and wiki.read_memory(c_yes["archived_id"]) is not None)
    check("compact never touches agent/project/global/linked/hot",
          all(wiki.read_memory(x["id"]) is not None for x in (s_agent, s_proj, s_glob, s_linked, s_hot)))

    # CLI subcommands enrich & compact (dry-run)
    buf = io.StringIO()
    with contextlib.redirect_stdout(buf):
        rc1 = cli.legacy(["enrich", "--project", "p1", "--limit", "5"])
    buf2 = io.StringIO()
    with contextlib.redirect_stdout(buf2):
        rc2 = cli.legacy(["compact", "--days", "30"])
    check("CLI enrich & compact subcommands work", rc1 == 0 and rc2 == 0 and '"dry_run": true' in buf.getvalue() and '"dry_run": true' in buf2.getvalue())

    # E) Cross-process _file_lock on autosave/state.json
    auto.STATE_DIR = os.path.join(TMP, "lock-autosave")
    auto.STATE_PATH = os.path.join(auto.STATE_DIR, "state.json")
    auto.LOG_PATH = os.path.join(auto.STATE_DIR, "autosave.log")
    auto.save_state({"init": 0})
    worker_code = "import os, sys; sys.path.insert(0, %r); import mem0_autosave as a; " % HERE + (
        "a.STATE_DIR=%r; a.STATE_PATH=%r; a.LOG_PATH=%r; " % (auto.STATE_DIR, auto.STATE_PATH, auto.LOG_PATH) +
        "p = os.getpid(); " +
        "[a.save_state({**a.load_state(), f'k-{p}-{i}': i}) for i in range(5)]"
    )
    procs = [subprocess.Popen([sys.executable, "-c", worker_code], stdout=subprocess.PIPE, stderr=subprocess.PIPE) for _ in range(3)]
    codes = [p.wait(timeout=30) for p in procs]
    final_state = auto.load_state()
    check("cross-process _file_lock preserves valid JSON state",
          all(c == 0 for c in codes) and isinstance(final_state, dict) and "init" in final_state, (codes, len(final_state)))


def main() -> int:
    test_data_dir_and_migration()
    test_wiki_distill()
    port, post = test_http_endpoints_and_search()
    test_enrich_compact_and_file_lock(port, post)
    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
