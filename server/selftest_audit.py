"""Regression tests for the audit fixes.

Covers the behaviours that broke in production use: backfill ownership,
cursor advance on failure, scope=all, transcript isolation, archived-session
GC, and export/import round-tripping. Everything runs against a throwaway
DSH_HOME and vault.

    python server/selftest_audit.py
"""

import contextlib
import io
import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

# Isolate everything before importing the server modules.
TMP = tempfile.mkdtemp(prefix="mem0-audit-")
DSH_HOME = os.path.join(TMP, "dsh-home")
VAULT = os.path.join(TMP, "vault")
os.makedirs(os.path.join(DSH_HOME, "sessions"), exist_ok=True)
os.environ["DSH_HOME"] = DSH_HOME
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_BACKEND"] = "wiki"
os.environ["MEM0_DIR"] = os.path.join(TMP, "mem0-home")
# gc's grace-period bookkeeping must not land in the real data directory.
os.environ["MEM0_STATE_DIR"] = os.path.join(TMP, "state")
os.makedirs(os.environ["MEM0_STATE_DIR"], exist_ok=True)

sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

import mem0_mcp_server as srv  # noqa: E402
import mem0_wiki as wiki  # noqa: E402
import mem0_autosave as auto  # noqa: E402
import mem0_cli as cli  # noqa: E402

srv._SETTINGS_PATH = os.path.join(VAULT, "storage.json")
# CLI helpers (gc/import/promote) read/write panel-cache.json and titles.json
# under mem.ROOT/data. Redirect ROOT too so they can never touch the live data.
srv.ROOT = TMP
os.makedirs(os.path.join(TMP, "data"), exist_ok=True)
srv._mark_migration({"state": "done", "migrated": 0})

# The distiller keeps its cursors and logs under <root>/data/autosave. Point
# that at the throwaway tree too, so a test run never touches real state.
STATE_DIR = os.path.join(TMP, "autosave")
os.makedirs(STATE_DIR, exist_ok=True)
auto.STATE_DIR = STATE_DIR
auto.STATE_PATH = os.path.join(STATE_DIR, "state.json")
auto.LOG_PATH = os.path.join(STATE_DIR, "autosave.log")

FAILURES = []


def check(name, cond, detail=""):
    print(("ok   " if cond else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(name)


def bind(project, session, cwd=None):
    state = {"session": session, "cwd": cwd or os.path.join(TMP, project), "project": project}
    srv._live_state = lambda max_age=600.0, _s=state: dict(_s)


def mem0_cli_state_dir():
    """Where gc keeps its bookkeeping (redirected away from the real data dir)."""
    return os.environ.get("MEM0_STATE_DIR") or os.path.join(TMP, "state")


def write_session_log(cwd, session_id, turns):
    """Create a DSH-shaped session log so ingest/backfill can read it."""
    try:
        import zstandard as zstd
    except ImportError:
        return None
    stem = "--" + cwd.replace("\\", "-").replace("/", "-").replace(":", "-").strip("-") + "--"
    folder = os.path.join(DSH_HOME, "sessions", stem, session_id)
    os.makedirs(folder, exist_ok=True)
    path = os.path.join(folder, "session.v4.jsonl.zstd")
    events = []
    seq = 0
    events.append({"type": "session", "data": {"id": session_id, "cwd": cwd}})
    seq += 1
    for index, (user, assistant) in enumerate(turns):
        events.append({"type": "turn/start", "seq": seq, "data": {"turn": index}})
        seq += 1
        events.append({"type": "user/message", "seq": seq,
                       "data": {"source": {"kind": "user"}, "content": [{"type": "text", "text": user}]}})
        seq += 1
        events.append({"type": "assistant/message", "seq": seq,
                       "data": {"message": {"content": [{"type": "text", "text": assistant}]}}})
        seq += 1
        events.append({"type": "turn/end", "seq": seq, "data": {}})
        seq += 1
    body = "\n".join(json.dumps(e) for e in events)
    with open(path, "wb") as fh:
        fh.write(zstd.ZstdCompressor().compress(body.encode("utf-8")))
    return path


def main() -> int:
    # ---------------------------------------------------------------- scope all
    bind("alpha", "s-a1")
    wiki.write_memory("alpha 一个会话里的秘密", "session", "alpha", "s-a1", "user")
    wiki.write_memory("alpha 另一个会话里的秘密", "session", "alpha", "s-a2", "user")
    wiki.write_memory("beta 项目的秘密", "session", "beta", "s-b1", "user")
    wiki.write_memory("alpha 项目级约定", "project", "alpha", "", "user")
    wiki.write_memory("全局事实", "global", "", "", "user")

    all_rows = wiki.list_recent("all", "alpha", "s-a1", limit=50)
    memories = [r["memory"] for r in all_rows]
    check("scope=all sees sibling sessions of the same project",
          "alpha 另一个会话里的秘密" in memories, memories)
    check("scope=all still hides other projects",
          all("beta" not in m for m in memories), memories)
    auto_rows = [r["memory"] for r in wiki.list_recent("auto", "alpha", "s-a1", limit=50)]
    check("scope=auto stays session-scoped",
          "alpha 另一个会话里的秘密" not in auto_rows, auto_rows)

    scopes_all = srv._scopes_for("all", "alpha", "s-a1")
    check("mem0 backend: all drops the session filter",
          not any("session_id" in f for f in scopes_all), scopes_all)

    # --------------------------------------------------- backfill ownership
    # Fresh session ids: an earlier run of this suite must never leave a
    # cursor behind that makes these turns look already processed.
    state = auto.load_state()
    for stale in ("sess-a", "sess-b", "sess-fail"):
        state.pop(stale, None)
    auto.save_state(state)
    log_a = write_session_log(os.path.join(TMP, "projA"), "sess-a", [
        ("projA 的历史决定是使用 esbuild 打包", "好的，记下了。"),
    ])
    log_b = write_session_log(os.path.join(TMP, "projB"), "sess-b", [
        ("projB 的历史决定是使用 swc 转译", "好的，记下了。"),
    ])
    if log_a and log_b:
        # Active project is neither A nor B: it must not be used.
        bind("unrelated", "sess-current")
        indexed = cli._session_index()
        check("fixture session logs are discoverable",
              "sess-a" in indexed and "sess-b" in indexed, list(indexed))
        out_a = io.StringIO()
        with contextlib.redirect_stdout(out_a):
            code_a = cli.cmd_ingest(type("A", (), {"session": "sess-a", "max_turns": 8, "user": ""})())
        out_b = io.StringIO()
        with contextlib.redirect_stdout(out_b):
            code_b = cli.cmd_ingest(type("B", (), {"session": "sess-b", "max_turns": 8, "user": ""})())
        stored = {r["memory"]: r["metadata"]["project"] for r in wiki.list_everything(limit=500)}
        check("ingest exit codes are clean", code_a == 0 and code_b == 0,
              (code_a, code_b, out_a.getvalue().strip(), out_b.getvalue().strip()))
        entry_a = next((p for m, p in stored.items() if "projA 的历史决定" in m), None)
        entry_b = next((p for m, p in stored.items() if "projB 的历史决定" in m), None)
        check("ingest files a session under its own project", entry_a == "projA",
              (entry_a, out_a.getvalue().strip()))
        check("ingest keeps a second project separate", entry_b == "projB",
              (entry_b, out_b.getvalue().strip()))
        check("ingest never uses the active project",
              "unrelated" not in (entry_a, entry_b), (entry_a, entry_b))
    else:
        check("session log fixture (zstandard available)", False, "zstandard missing")

    # ------------------------------------------------------- failure cursor
    if log_a:
        state = auto.load_state()
        before = int(state.get("sess-a", {}).get("last_end", -1))
        original_add = cli.mem.add
        try:
            cli.mem.add = lambda *a, **k: json.dumps({"ok": False, "error": "boom"})
            write_session_log(os.path.join(TMP, "projA"), "sess-a", [
                ("projA 的历史决定是使用 esbuild 打包", "好的，记下了。"),
                ("projA 又追加了一个新的重要决定内容", "收到，已记录。"),
            ])
            code = cli.cmd_ingest(type("A", (), {"session": "sess-a", "max_turns": 8, "user": ""})())
        finally:
            cli.mem.add = original_add
        after = int(auto.load_state().get("sess-a", {}).get("last_end", -1))
        check("failed ingest reports failure", code != 0, code)
        check("failed ingest does not advance the cursor", after == before, (before, after))

    # ------------------------------------------------- transcript isolation
    wiki.record_turn("sess-a", "projA", 1, "projA 的对话内容", "ok", 1, 2, "ingest")
    wiki.record_turn("sess-b", "projB", 1, "projB 的对话内容", "ok", 1, 2, "ingest")
    bind("projA", "sess-a")
    leak = srv.search_transcript("对话内容", include_all=True)
    check("include_all does not cross projects",
          all(t["project"] == "projA" for t in leak["results"]), leak["results"])
    named = srv.search_transcript("对话内容", project="projB")
    check("explicit project still crosses", [t["project"] for t in named["results"]] == ["projB"], named["results"])

    # --------------------------------------------------- archived session gc
    archived_id = "sess-archived"
    write_session_log(os.path.join(TMP, "projA"), archived_id, [("某段历史对话", "好的")])
    wiki.write_memory("归档会话留下的记忆", "session", "projA", archived_id, "user")
    os.makedirs(os.path.join(DSH_HOME, "storages"), exist_ok=True)
    with open(os.path.join(DSH_HOME, "storages", "workspace.json"), "w", encoding="utf-8") as fh:
        json.dump({"global": {"archivedSessionIds": [archived_id]}}, fh)
    live = cli._live_sessions()
    check("archived session is not live", archived_id not in live, archived_id)

    # ------------------------------------------------- export / import round trip
    original = {
        "memory": "往返测试的记忆",
        "scope": "project",
        "project": "roundtrip",
        "about": "agent",
        "source": "manual",
    }
    stored = wiki.write_memory(original["memory"], "project", "roundtrip", "", "agent",
                               source="manual", extra={"created_at": "2020-01-02 03:04:05"})
    export_path = os.path.join(TMP, "backup.json")
    cli.cmd_export(type("E", (), {"user": "", "path": export_path})())
    rows = json.load(open(export_path, encoding="utf-8"))["memories"]
    row = next((r for r in rows if r["memory"] == original["memory"]), None)
    check("export keeps identity fields",
          row is not None and row.get("scope") == "project" and row.get("project") == "roundtrip"
          and row.get("about") == "agent" and row.get("created_at") == "2020-01-02 03:04:05", row)

    # Wipe and re-import into a fresh vault.
    shutil.rmtree(VAULT, ignore_errors=True)
    os.makedirs(VAULT, exist_ok=True)
    srv._mark_migration({"state": "done", "migrated": 0})
    cli.cmd_import(type("I", (), {"path": export_path, "user": ""})())
    restored = [r for r in wiki.list_everything(limit=500) if r["memory"] == original["memory"]]
    check("import restores the memory", len(restored) == 1, restored)
    if restored:
        meta = restored[0]["metadata"]
        check("import restores scope", meta["scope"] == "project", meta)
        check("import restores project", meta["project"] == "roundtrip", meta)
        check("import restores about", meta["about"] == "agent", meta)
        check("import restores source", meta["source"] == "manual", meta)
        check("import restores created_at",
              str(restored[0]["created_at"]).startswith("2020-01-02"), restored[0]["created_at"])

    # --------------------------------------------------- sync re-entry safety
    try:
        wiki.sync_index(force=True)
        ok = True
    except RecursionError:
        ok = False
    check("sync_index stays re-entrant safe", ok)

    # A second thread must not receive a stale "unchanged" while another
    # thread is inside a sync.
    import threading
    results = {}

    def worker(name):
        results[name] = wiki.sync_index()

    threads = [threading.Thread(target=worker, args=(f"t{i}",)) for i in range(4)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    check("concurrent syncs do not report reentrant", not any(
        r.get("reentrant") for r in results.values()), results)

    # --------------------------------------------------- gc keeps the transcript
    # A session that merely looks missing is inside its grace period: gc must
    # not touch its memories OR its transcript index yet.
    deleted_sid = "sess-deleted-gc"
    wiki.write_memory("将被 gc 处理的会话记忆", "session", "projA", deleted_sid, "user")
    wiki.record_turn(deleted_sid, "projA", 1, "这段原始对话属于待清理会话", "ok", 1, 2, "sweep")
    state_path = os.path.join(mem0_cli_state_dir(), "gc.json")
    if os.path.exists(state_path):
        os.remove(state_path)
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        cli.cmd_gc(type("G", (), {"user": "", "yes": True, "grace": 60, "policy": "",
                                  "force": False, "all_scopes": False})())
    payload = json.loads(out.getvalue().strip().splitlines()[-1])
    check("first gc pass deletes nothing inside the grace period", payload.get("deleted", 0) == 0, payload)
    remaining = wiki.search_turns("原始对话属于待清理", session=deleted_sid)
    check("grace period keeps the transcript", len(remaining) == 1, remaining)
    still = [r for r in wiki.list_everything(limit=500)
             if r["metadata"].get("session_id") == deleted_sid]
    check("grace period keeps the memories", len(still) == 1, len(still))

    # Once the grace period has elapsed the same session is processed, and only
    # then does its transcript go away.
    out = io.StringIO()
    with contextlib.redirect_stdout(out):
        cli.cmd_gc(type("G", (), {"user": "", "yes": True, "grace": 0, "policy": "",
                                  "force": False, "all_scopes": False})())
    payload = json.loads(out.getvalue().strip().splitlines()[-1])
    check("gc collects once the grace period elapses", payload.get("deleted", 0) >= 1, payload)
    remaining = wiki.search_turns("原始对话属于待清理", session=deleted_sid)
    check("collected session loses its transcript", len(remaining) == 0, remaining)

    # promote keeps both the memories and the transcript.
    promote_sid = "sess-promote-gc"
    wiki.write_memory("promote 策略下应保留的记忆", "session", "projA", promote_sid, "user")
    wiki.record_turn(promote_sid, "projA", 1, "promote 策略保留的对话", "ok", 1, 2, "sweep")
    state_path_p = os.path.join(mem0_cli_state_dir(), "gc.json")
    if os.path.exists(state_path_p):
        os.remove(state_path_p)
    for _ in range(2):
        with contextlib.redirect_stdout(io.StringIO()):
            cli.cmd_gc(type("G", (), {"user": "", "yes": True, "grace": 0, "policy": "promote",
                                      "force": False, "all_scopes": False})())
    kept = [r for r in wiki.list_everything(limit=500)
            if r["metadata"].get("session_id") == promote_sid]
    check("promote keeps the memory", len(kept) == 1, len(kept))
    check("promote keeps the transcript",
          len(wiki.search_turns("promote 策略保留", session=promote_sid)) == 1)

    # --------------------------------------------------- export/import details
    detailed = wiki.write_memory("带 turn 和 tags 的记忆", "session", "projA", "sess-detail", "agent",
                                 source="sweep", extra={"source": "sweep", "turn": "5",
                                                        "tags": ["alpha", "beta"]})
    detail_path = os.path.join(TMP, "detail.json")
    cli.cmd_export(type("E", (), {"user": "", "path": detail_path})())
    detail_rows = json.load(open(detail_path, encoding="utf-8"))["memories"]
    detail_row = next((r for r in detail_rows if r["memory"] == "带 turn 和 tags 的记忆"), None)
    check("export carries turn", detail_row is not None and str(detail_row.get("turn")) == "5",
          detail_row and detail_row.get("turn"))
    check("export carries tags", detail_row is not None and detail_row.get("tags") == ["alpha", "beta"],
          detail_row and detail_row.get("tags"))

    # --------------------------------------------------- transcript-only gc
    # A session whose memories are already gone, but whose transcript index
    # remains, must still be collected - and only after its grace period.
    orphan_sid = "sess-transcript-only"
    wiki.record_turn(orphan_sid, "projA", 1, "只有原文没有记忆的会话", "ok", 1, 2, "sweep")
    stale_gc = os.path.join(mem0_cli_state_dir(), "gc.json")
    if os.path.exists(stale_gc):
        os.remove(stale_gc)
    with contextlib.redirect_stdout(io.StringIO()):
        cli.cmd_gc(type("G", (), {"user": "", "yes": True, "grace": 60, "policy": "",
                                  "force": False, "all_scopes": False})())
    check("transcript-only session survives its grace period",
          len(wiki.search_turns("只有原文没有记忆", session=orphan_sid)) == 1)
    with contextlib.redirect_stdout(io.StringIO()):
        cli.cmd_gc(type("G", (), {"user": "", "yes": True, "grace": 0, "policy": "",
                                  "force": False, "all_scopes": False})())
    check("transcript-only session is eventually collected",
          len(wiki.search_turns("只有原文没有记忆", session=orphan_sid)) == 0)

    # Under promote the conversation is knowledge to keep, so it stays.
    promote_orphan = "sess-transcript-promote"
    wiki.record_turn(promote_orphan, "projA", 1, "promote 下保留的只有原文会话", "ok", 1, 2, "sweep")
    if os.path.exists(stale_gc):
        os.remove(stale_gc)
    for _ in range(2):
        with contextlib.redirect_stdout(io.StringIO()):
            cli.cmd_gc(type("G", (), {"user": "", "yes": True, "grace": 0, "policy": "promote",
                                      "force": False, "all_scopes": False})())
    check("promote keeps a transcript-only session",
          len(wiki.search_turns("promote 下保留的只有原文", session=promote_orphan)) == 1)

    # --------------------------------------------------- session scope project
    # Writing "only this session" from project B while another project is the
    # default must still land under B, or the memory becomes invisible to the
    # session that wrote it.
    if log_a and log_b:
        # Make the session -> workspace record explicit, as DSH does when a
        # session is created. Without it the store falls back to the log header.
        projcache = os.path.join(DSH_HOME, "storages", "session_projcache", "sessions")
        os.makedirs(projcache, exist_ok=True)
        for sid, cwd in (("sess-b", os.path.join(TMP, "projB")), ("sess-a", os.path.join(TMP, "projA"))):
            with open(os.path.join(projcache, sid + ".json"), "w", encoding="utf-8") as fh:
                json.dump({"record": {"identity": {"cwd": cwd}}}, fh)
        bind("projA", "sess-b")  # active project deliberately disagrees
        added = srv.add("只有会话 B 能看到的内容", session="sess-b", project="projA",
                        scope="session", about="user")
        doc = json.loads(added)
        check("session add succeeds", doc.get("ok") is True, doc.get("error"))
        rows = (doc.get("result") or {}).get("results") or []
        stored_project = rows[0]["metadata"]["project"] if rows else None
        check("session cwd is resolvable for the fixture session",
              bool(srv._cwd_for_session("sess-b")), srv._cwd_for_session("sess-b"))
        check("session memory follows the session's project", stored_project == "projB", stored_project)

        bind("projB", "sess-b")
        seen_b = [r["memory"] for r in srv._wiki().list_recent("auto", "projB", "sess-b", limit=50)]
        check("project B auto query sees its session memory",
              any("只有会话 B 能看到的内容" in m for m in seen_b), seen_b)
        seen_a = [r["memory"] for r in srv._wiki().list_recent("auto", "projA", "sess-a", limit=50)]
        check("project A cannot see it",
              all("只有会话 B 能看到的内容" not in m for m in seen_a), seen_a)

    # ------------------------------------------------- explicit project wins
    # A project- or global-scoped write must respect the project the caller
    # named, even when the active session belongs to another one. Only a
    # session-scoped write is tied to its session's project.
    if log_a and log_b:
        bind("projA", "sess-a")
        explicit = json.loads(srv.add("显式指定 beta 的项目级记忆", session="sess-a",
                                      project="projB", scope="project", about="user"))
        rows = (explicit.get("result") or {}).get("results") or []
        got = rows[0]["metadata"]["project"] if rows else None
        check("explicit project is honoured for project scope", got == "projB", got)

        # No session passed at all: the active session (projA) must not leak in.
        no_session = json.loads(srv.add("未传会话的项目级记忆", project="projB",
                                        scope="project", about="user"))
        rows = (no_session.get("result") or {}).get("results") or []
        got = rows[0]["metadata"]["project"] if rows else None
        check("explicit project wins without a session argument", got == "projB", got)

        # A session-scoped write still follows the session, not the caller.
        forced = json.loads(srv.add("会话级记忆应当跟随会话", session="sess-a",
                                    project="projB", scope="session", about="user"))
        rows = (forced.get("result") or {}).get("results") or []
        got = rows[0]["metadata"]["project"] if rows else None
        check("session scope still follows its own session", got == "projA", got)

        # A global memory belongs to no project at all.
        glob = json.loads(srv.add("全局记忆不应带项目", project="projB",
                                  scope="global", about="user"))
        rows = (glob.get("result") or {}).get("results") or []
        got = rows[0]["metadata"]["project"] if rows else "missing"
        check("global memory carries no project", got == "", got)

        # --- scope omitted, historical session ---------------------------
        # No scope given: a session that is NOT the active one must still
        # decide the project, or an old conversation's memory gets filed under
        # whichever project happens to be open.
        omitted = json.loads(srv.add("省略 scope 的历史会话记忆", session="sess-b"))
        rows = (omitted.get("result") or {}).get("results") or []
        got = rows[0]["metadata"]["project"] if rows else None
        check("omitted scope follows the named session", got == "projB", got)

        # ...but an explicit project still wins over the session.
        omitted_explicit = json.loads(srv.add("省略 scope 但显式指定项目", session="sess-b",
                                              project="projA"))
        rows = (omitted_explicit.get("result") or {}).get("results") or []
        got = rows[0]["metadata"]["project"] if rows else None
        check("omitted scope still honours an explicit project", got == "projA", got)

        # --- shared resolver, exercised directly -------------------------
        # Both backends call this, so its rules are asserted without a store.
        rules = [
            ("session", "projB", "sess-b", ("session", "projB")),
            ("project", "projB", "sess-a", ("project", "projB")),
            # No project named: the documented default (active project) applies.
            ("project", "", "sess-b", ("project", "projA")),
            ("global", "projB", "sess-a", ("global", "")),
            ("", "", "sess-b", ("project", "projB")),
            ("", "projA", "sess-b", ("project", "projA")),
        ]
        for want_scope, want_project, want_session, expected in rules:
            got_scope, got_project, _ = srv.resolve_write_scope(want_scope, want_project, want_session)
            ok = (got_scope, got_project) == expected
            check("resolve_write_scope(%r, %r, %r)" % (want_scope, want_project, want_session),
                  ok, {"got": (got_scope, got_project), "want": expected})

        # The mem0 branch is not runnable here (no mem0 install), so the cleanup
        # it applies is asserted through the shared function it now calls.
        cleaned = srv.normalize_metadata({"scope": "global", "project": "leaked"})
        check("normalize_metadata drops the project of a global memory",
              cleaned.get("project") == "", cleaned)
        kept = srv.normalize_metadata({"scope": "project", "project": "kept"})
        check("normalize_metadata keeps a project memory's project",
              kept.get("project") == "kept", kept)
        # The wiki backend enforces the same rule internally.
        wiki_global = wiki.write_memory("wiki 的全局记忆", "global", "projB", "", "user")
        check("wiki clears the project of a global memory",
              wiki_global["meta"].get("project") == "", wiki_global["meta"].get("project"))

    # --------------------------------------------------- user id consistency
    # ingest and backfill used to ignore --user, so a write landed under
    # DEFAULT_USER while reads used the configured id.
    check("_effective_user honours --user",
          cli._effective_user(type("U", (), {"user": "alice"})) == "alice")
    old_env_user = os.environ.pop("MEM0_USER_ID", None)
    try:
        os.environ["MEM0_USER_ID"] = "bob"
        check("_effective_user falls back to MEM0_USER_ID",
              cli._effective_user(type("U", (), {"user": ""})) == "bob")
    finally:
        if old_env_user is None:
            os.environ.pop("MEM0_USER_ID", None)
        else:
            os.environ["MEM0_USER_ID"] = old_env_user

    captured = {}
    original_add = cli.mem.add
    try:
        def fake_add(*a, **kw):
            captured["user_id"] = kw.get("user_id")
            return json.dumps({"ok": True, "result": {"results": [{"id": "x"}]}})
        cli.mem.add = fake_add
        if log_a:
            with contextlib.redirect_stdout(io.StringIO()):
                cli.cmd_ingest(type("U", (), {"session": "sess-a", "max_turns": 1, "user": "carol"})())
            check("ingest passes --user through", captured.get("user_id") == "carol", captured.get("user_id"))
    finally:
        cli.mem.add = original_add

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
