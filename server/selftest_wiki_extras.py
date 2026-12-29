"""Tests for cache, pre-resolved links, SCHEMA.md and saved queries.

    python server/selftest_wiki_extras.py
"""

import json
import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

TMP_ROOT = tempfile.mkdtemp(prefix="mem0-extras-")
VAULT = os.path.join(TMP_ROOT, "vault")
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_BACKEND"] = "wiki"
os.environ["DSH_HOME"] = os.path.join(TMP_ROOT, "dsh-home")
os.environ["MEM0_DIR"] = os.path.join(TMP_ROOT, "mem0-home")
os.environ["MEM0_STATE_DIR"] = os.path.join(TMP_ROOT, "state")
os.makedirs(os.path.join(os.environ["DSH_HOME"], "sessions"), exist_ok=True)
os.makedirs(os.environ["MEM0_STATE_DIR"], exist_ok=True)

import mem0_mcp_server as srv  # noqa: E402
import mem0_wiki as wiki  # noqa: E402

srv._SETTINGS_PATH = os.path.join(TMP_ROOT, "storage.json")
srv.ROOT = TMP_ROOT
srv._mark_migration({"state": "done", "migrated": 0})
FAILURES = []


def check(name, cond, detail=""):
    print(("ok   " if cond else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(name)


def main() -> int:
    srv._live_state = lambda max_age=600.0, _s={"session": "s1", "cwd": "/w/demo", "project": "demo"}: dict(_s)

    # --- 3. pre-resolved links -------------------------------------------
    target = wiki.write_memory("部署使用 blue-green 方案", "project", "demo", "", "user")
    pointer = wiki.write_memory("详见 [[部署使用 blue-green 方案]]", "project", "demo", "", "user")
    conn = wiki._connect()
    row = conn.execute("SELECT target FROM links WHERE src = ?", (pointer["id"],)).fetchone()
    conn.close()
    check("link resolved at index time", row is not None and row["target"] == target["id"],
          row["target"] if row else None)

    dangling = wiki.write_memory("先参考 [[还没写的方案]]", "project", "demo", "", "user")
    health = wiki.health()
    check("dangling link reported as dead", any(d["target"] == "还没写的方案" for d in health["deadLinks"]),
          health["deadLinks"])

    # Writing the missing target later must fix the dangling edge.
    wiki.write_memory("还没写的方案：先灰度再全量", "project", "demo", "", "user")
    graph_after = wiki.graph(dangling["id"])
    check("dead link re-resolves when the target appears", len(graph_after["deadLinks"]) == 0,
          graph_after.get("deadLinks"))
    check("re-resolved link shows up as an edge", len(graph_after["resolved"]) == 1,
          graph_after.get("resolved"))

    # Deleting a target turns existing edges back into dead links.
    wiki.delete_memory(target["id"])
    check("deleting a target marks the edge dead",
          any(d["target"] == "部署使用 blue-green 方案" for d in wiki.health()["deadLinks"]),
          wiki.health()["deadLinks"])

    # --- 1. result cache --------------------------------------------------
    wiki._SEARCH_CACHE.clear()
    before = wiki.cache_stats()
    wiki.search("gray", "auto", "demo", "s1")
    mid = wiki.cache_stats()
    wiki.search("gray", "auto", "demo", "s1")
    after = wiki.cache_stats()
    check("second identical search is a cache hit", after["hits"] > mid["hits"],
          (mid, after))
    check("cache reports its size", after["size"] >= 1, after["size"])

    # A write must invalidate so a stale answer cannot survive.
    fresh = wiki.write_memory("gray 发布流程共三步", "project", "demo", "", "user")
    hits_after_write = wiki.search("gray", "auto", "demo", "s1")
    check("write invalidates cache", any(h["id"] == fresh["id"] for h in hits_after_write),
          [h["id"] for h in hits_after_write])

    # --- 4. SCHEMA.md -----------------------------------------------------
    path = wiki.write_schema()
    check("SCHEMA.md written at vault root", os.path.isfile(path) and path.endswith("SCHEMA.md"), path)
    text = open(path, encoding="utf-8").read()
    check("schema documents the three scopes",
          all(k in text for k in ("global/", "project/<项目>/", "session/<项目>/<会话>")), text[:80])
    check("schema documents frontmatter", "about: user" in text and "turn:" in text)
    mtime_before = os.path.getmtime(path)
    wiki.write_schema()
    check("schema is not rewritten when unchanged", os.path.getmtime(path) == mtime_before)

    # --- 5. queries/ pages ------------------------------------------------
    saved = wiki.save_query("部署方案是什么", "先灰度 10%，再全量切换。",
                            project="demo", session="s1", memory_ids=[fresh["id"]])
    check("query page written", os.path.isfile(saved["path"]) and "queries" in saved["path"], saved["path"])
    page_text = open(saved["path"], encoding="utf-8").read()
    check("query page keeps its sources", "[[" + fresh["id"] + "]]" in page_text, page_text[-60:])
    listed = wiki.list_queries()
    check("query page is listed", len(listed) == 1 and "部署方案是什么" in listed[0]["question"],
          listed)
    via_tool = srv.save_query_page("另一个问题", "另一个回答", project="demo", session="s1")
    check("save query through the server helper works", via_tool.get("ok") is True, via_tool)
    check("second query appears", len(srv.list_query_pages()["results"]) == 2)

    # --- regressions found while reviewing ---------------------------------
    # add_auto must not touch mem0 on the wiki backend, and must keep the turn.
    auto = wiki.write_memory("自动提炼的一条", "session", "demo", "s1", "user",
                             source="sweep", extra={"source": "sweep", "turn": "9"})
    page_meta = wiki.read_memory(auto["id"])["meta"]
    check("turn survives into frontmatter", str(page_meta.get("turn")) == "9", page_meta.get("turn"))

    # A short link must not prefix-match an unrelated sentence.
    long_target = wiki.write_memory("部署使用 blue-green 方案，先灰度 10%", "project", "demo", "", "user")
    short_ref = wiki.write_memory("参考 [[部署]]", "project", "demo", "", "user")
    long_ref = wiki.write_memory("参考 [[部署使用 blue-green]]", "project", "demo", "", "user")
    check("short link stays a dead link", len(wiki.graph(short_ref["id"])["resolved"]) == 0,
          wiki.graph(short_ref["id"])["deadLinks"])
    check("long link resolves", len(wiki.graph(long_ref["id"])["resolved"]) == 1)

    # LIKE wildcards in link text must not match everything.
    wild = wiki.write_memory("参考 [[100%]]", "project", "demo", "", "user")
    check("wildcard link does not match", len(wiki.graph(wild["id"])["resolved"]) == 0)

    # Strength has to be visible and to break ties after repeated recalls.
    wiki._SEARCH_CACHE.clear()
    first = wiki.search("灰度", "auto", "demo", "s1")
    check("first recall reports recalled=False",
          all(item.get("recalled") is False for item in first), first[:1])
    again = wiki.search("灰度", "auto", "demo", "s1")
    check("recalled flag flips after a recall",
          any(item.get("recalled") for item in again), again[:1])
    check("cached hits still refresh strength",
          all("strength" in item for item in again), again[:1])

    # --- second review pass -----------------------------------------------
    # sync_index used to call write_schema(stats()) -> stats() -> sync_index()
    # and recurse until RecursionError. It must stay callable from itself.
    try:
        wiki.sync_index(force=True)
        ok = True
    except RecursionError:
        ok = False
    check("sync_index does not recurse", ok)
    check("stats still works", isinstance(wiki.stats().get("total"), int))

    # A file deleted outside the app must drop out of the index, and the
    # edge that pointed at it must become a dead link again.
    victim = wiki.write_memory("被外部删除的目标", "project", "demo", "", "user")
    referrer = wiki.write_memory("引用 [[被外部删除的目标]]", "project", "demo", "", "user")
    os.remove(victim["path"])
    resync = wiki.sync_index()
    check("external delete is picked up", resync.get("removed", 0) >= 1, resync)
    check("edge to the deleted file is dead",
          any(d["target"] == "被外部删除的目标" for d in wiki.health()["deadLinks"]),
          wiki.health()["deadLinks"])
    check("referrer still lists a dead link",
          "被外部删除的目标" in wiki.graph(referrer["id"])["deadLinks"])

    # A hand-written page can claim any scope; the directory must win.
    hand_dir = os.path.join(wiki._root(), "project", "demo")
    os.makedirs(hand_dir, exist_ok=True)
    hand = os.path.join(hand_dir, "handmade.md")
    with open(hand, "w", encoding="utf-8") as fh:
        fh.write("---\nid: handmade\nscope: global\n---\n手工写的记忆")
    wiki._invalidate_cache()
    row = [x for x in wiki.list_everything() if x["id"] == "handmade"]
    check("hand-written scope follows its directory",
          bool(row) and row[0]["metadata"]["scope"] == "project", row[:1])

    # An empty page must not become an empty memory.
    with open(hand, "w", encoding="utf-8") as fh:
        fh.write("---\nid: handmade\n---\n   \n")
    os.utime(hand, None)
    wiki._invalidate_cache()
    check("empty page is not indexed",
          not [x for x in wiki.list_everything() if x["id"] == "handmade"])

    # --- third review pass: storage, links and retrieval regressions --------
    # Frontmatter that looks like a Windows path must round-trip byte-for-byte.
    win_path = r"C:\new\tools"
    round_trip = wiki.render_markdown(
        {"id": "yamlcheck01", "scope": "project", "project": win_path,
         "tags": [win_path, "a,b"]}, "body")
    parsed_meta, _ = wiki.parse_markdown(round_trip)
    check("frontmatter round-trips backslash-n paths",
          parsed_meta.get("project") == win_path, parsed_meta.get("project"))
    check("frontmatter round-trips comma tags",
          parsed_meta.get("tags") == [win_path, "a,b"], parsed_meta.get("tags"))

    # update_memory must reject an empty body instead of creating a zombie page.
    keep = wiki.write_memory("不能清空的正文", "project", "demo", "", "user")
    try:
        wiki.update_memory(keep["id"], text="   ")
        rejected = False
    except ValueError:
        rejected = True
    check("empty update is rejected", rejected)
    check("rejected update keeps original page",
          wiki.read_memory(keep["id"])["body"] == "不能清空的正文")

    # Promoting to global clears project metadata and per-project listing.
    promoted = wiki.update_memory(keep["id"], patch={"scope": "global"})
    check("promote to global clears project",
          promoted["meta"]["scope"] == "global" and promoted["meta"]["project"] == ""
          and "/global/" in promoted["path"].replace("\\", "/"), promoted["meta"])
    check("promoted global memory leaves project listing",
          not [x for x in wiki.list_everything(project="demo") if x["id"] == keep["id"]])
    try:
        wiki.update_memory(keep["id"], patch={"scope": "project"})
        demoted_without_project = True
    except ValueError:
        demoted_without_project = False
    check("global->project without a project is rejected", not demoted_without_project)
    check("rejected demotion stays global",
          wiki.read_memory(keep["id"])["meta"]["scope"] == "global")
    demoted = wiki.update_memory(keep["id"], patch={"scope": "project", "project": "demo"})
    check("global->project with project moves bucket",
          demoted["meta"]["scope"] == "project" and demoted["meta"]["project"] == "demo"
          and "/project/demo/" in demoted["path"].replace("\\", "/"), demoted["path"])

    # list_bucket used to read the DB directly (stale/empty after external writes)
    # and forgot the project predicate for session buckets.
    raw_dir = os.path.join(wiki._root(), "project", "bucketprobe")
    os.makedirs(raw_dir, exist_ok=True)
    raw_path = os.path.join(raw_dir, "bucketpage01.md")
    with open(raw_path, "w", encoding="utf-8") as fh:
        fh.write("---\nid: bucketpage01\nproject: bucketprobe\n---\n外部写入的桶页面\n")
    wiki._invalidate_cache()
    listed_bucket = [x["id"] for x in wiki.list_bucket("project", "bucketprobe")]
    check("list_bucket syncs external files", listed_bucket == ["bucketpage01"], listed_bucket)
    sess_bucket = wiki.write_memory("会话桶内容", "session", "bucketproj", "bucket-s1", "agent")
    sess_listed = [x["id"] for x in wiki.list_bucket("session", "bucketproj", "bucket-s1")]
    check("session bucket filters by project and session",
          sess_listed == [sess_bucket["id"]], sess_listed)
    check("delete_bucket removes session memories",
          wiki.delete_bucket("session", "bucketproj", "bucket-s1") == 1
          and wiki.read_memory(sess_bucket["id"]) is None)

    # Short CJK terms separated by punctuation must match old memories/turns.
    old_cn = wiki.write_memory("旧项目甲项约定 乙项流程", "project", "demo", "", "user",
                               extra={"created_at": "2020-01-01 00:00:00"})
    old_hits = wiki.search("甲项，乙项", "auto", "demo", "s1", about="", remember=False)
    check("short CJK terms separated by punctuation match old memories",
          any(h["id"] == old_cn["id"] for h in old_hits), [h["id"] for h in old_hits])
    wiki.record_turn("s-turn-cn", "demo", 1, "旧项目甲项约定 乙项流程", "好的", 1, 2, "test")
    turn_hits = wiki.search_turns("甲项，乙项", session="s-turn-cn")
    check("short CJK terms match transcript turns",
          len(turn_hits) == 1 and turn_hits[0]["turn"] == 1, turn_hits)

    # A hand edit that changes the id must not leave the old id behind.
    rename = wiki.write_memory("修改 id 的页面", "project", "demo", "", "user")
    with open(rename["path"], encoding="utf-8") as fh:
        lines = fh.read().split("\n")
    for i, line in enumerate(lines):
        if line.startswith("id:"):
            lines[i] = "id: renamed0001"
            break
    with open(rename["path"], "w", encoding="utf-8", newline="\n") as fh:
        fh.write("\n".join(lines))
    os.utime(rename["path"], None)
    wiki.sync_index(force=True)
    ids_now = {x["id"] for x in wiki.list_everything(limit=5000)}
    check("id edit drops old ghost row",
          rename["id"] not in ids_now and "renamed0001" in ids_now,
          (rename["id"], "renamed0001" in ids_now))

    # A page emptied on disk must turn incoming edges into dead links.
    empty_target = wiki.write_memory("将变为空页的目标正文", "project", "demo", "", "user")
    empty_ref = wiki.write_memory("引用 [[将变为空页的目标正文]]", "project", "demo", "", "user")
    with open(empty_target["path"], "w", encoding="utf-8") as fh:
        fh.write("---\nid: " + empty_target["id"] + "\n---\n  \n")
    os.utime(empty_target["path"], None)
    wiki._invalidate_cache()
    check("empty edit turns incoming edge dead",
          any(d["target"] == "将变为空页的目标正文" for d in wiki.health()["deadLinks"]),
          wiki.health()["deadLinks"])

    # force=True must re-read even when mtime was preserved by a restore tool.
    forced = wiki.write_memory("强制重建旧正文", "project", "demo", "", "user")
    st = os.stat(forced["path"])
    with open(forced["path"], encoding="utf-8") as fh:
        text_now = fh.read().replace("强制重建旧正文", "强制重建新正文")
    with open(forced["path"], "w", encoding="utf-8", newline="\n") as fh:
        fh.write(text_now)
    os.utime(forced["path"], (st.st_atime, st.st_mtime))
    wiki.sync_index(force=True)
    forced_rows = [x["memory"] for x in wiki.list_everything(limit=5000) if x["id"] == forced["id"]]
    check("force sync rereads same-mtime content", forced_rows == ["强制重建新正文"], forced_rows)

    # A link in alpha must not resolve to an identical body in beta.
    beta_same = wiki.write_memory("跨项目同名目标正文", "project", "beta", "", "user")
    alpha_same = wiki.write_memory("跨项目同名目标正文", "project", "alpha", "", "user")
    alpha_ref = wiki.write_memory("引用 [[跨项目同名目标正文]]", "project", "alpha", "", "user")
    resolved = wiki.graph(alpha_ref["id"])["resolved"]
    check("identical body resolves inside the source project",
          len(resolved) == 1 and resolved[0]["id"] == alpha_same["id"]
          and resolved[0]["metadata"]["project"] == "alpha",
          [(x["id"], x["metadata"]["project"]) for x in resolved])

    # Extra identity/tag fields must stay consistent with the chosen directory.
    extra = wiki.write_memory("extra 身份覆盖", "project", "projA", "", "user",
                              extra={"project": "projB", "tags": "one,two"})
    check("extra project moves the file with metadata",
          "/project/projB/" in extra["path"].replace("\\", "/")
          and extra["meta"]["project"] == "projB" and extra["meta"]["tags"] == ["one", "two"],
          (extra["path"], extra["meta"]))
    check("extra project does not list under old project",
          not [x for x in wiki.list_everything(project="projA") if x["id"] == extra["id"]])

    # Cache hits must not multiply the recall-strength bonus again.
    scored = wiki.write_memory("缓存增益回归专用短语", "project", "demo", "", "user")
    wiki._SEARCH_CACHE.clear()
    wiki.search("缓存增益回归专用短语", "auto", "demo", "s1", remember=True)
    wiki._SEARCH_CACHE.clear()
    s2 = wiki.search("缓存增益回归专用短语", "auto", "demo", "s1", remember=True)
    s3 = wiki.search("缓存增益回归专用短语", "auto", "demo", "s1", remember=True)
    v2 = next((float(i.get("score") or 0.0) for i in s2 if i.get("id") == scored["id"]), 0.0)
    v3 = next((float(i.get("score") or 0.0) for i in s3 if i.get("id") == scored["id"]), 0.0)
    check("cache hit does not double the strength bonus",
          v2 > 0 and v2 < v3 <= v2 * 1.4 + 1e-6, (v2, v3))

    # Deleting a page with outgoing wikilinks must clear links.src too.
    dangler = wiki.write_memory("临删节点引用 [[不存在的死链目标]]", "project", "demo", "", "user")
    check("dead link recorded before delete",
          any(d["from"] == dangler["id"] for d in wiki.health()["deadLinks"]))
    wiki.delete_memory(dangler["id"])
    check("outgoing links removed when source memory is deleted",
          not any(d["from"] == dangler["id"] for d in wiki.health()["deadLinks"]))

    # Deduplication respects `about`: identical user vs agent notes stay distinct.
    srv.add("同文案区分归属测试", scope="project", project="demo", session="s1", about="user")
    agent_add = json.loads(srv.add("同文案区分归属测试", scope="project", project="demo", session="s1", about="agent"))
    check("agent note is not deduplicated against user memory",
          agent_add.get("ok") is True and not agent_add.get("deduplicated"), agent_add)

    # Configurable graph overview + persistent defaults
    g_a = wiki.write_memory("图谱节点甲讨论向量检索调优", "project", "gprojA", "", "user", extra={"tags": ["search", "perf"]})
    g_b = wiki.write_memory("图谱节点乙参考 [[图谱节点甲讨论向量检索调优]]", "project", "gprojA", "", "user", extra={"tags": ["search"]})
    g_other = wiki.write_memory("跨项目同标签不应串联", "project", "gprojB", "", "user", extra={"tags": ["search"]})
    ov = wiki.graph_overview(include_links=True, include_tags=True, include_hierarchy=True, include_similar=False)
    edge_kinds = {e["kind"] for e in ov["edges"]}
    check("graph_overview emits link, tag and hierarchy edges",
          ov.get("ok") is True and {"link", "tag", "hierarchy"} <= edge_kinds, edge_kinds)
    cross_tag = [e for e in ov["edges"] if e["kind"] == "tag" and g_other["id"] in (e["source"], e["target"]) and (g_a["id"] in (e["source"], e["target"]) or g_b["id"] in (e["source"], e["target"]))]
    check("graph_overview tag edges never bridge distinct projects", not cross_tag, cross_tag)
    ego = wiki.graph_overview(focus_id=g_b["id"], hops=1, include_links=True, include_tags=False, include_hierarchy=False)
    ego_ids = {n["id"] for n in ego["nodes"]}
    check("focus ego graph reaches linked neighbor", g_a["id"] in ego_ids and g_b["id"] in ego_ids and g_other["id"] not in ego_ids, ego_ids)
    saved_cfg = srv.save_graph_config({"layout": "cluster", "limit": 240, "showOrphans": False, "theme": "light", "edges": {"links": True, "tags": False, "hierarchy": True, "similar": True}})
    check("graph config persists normalized defaults",
          saved_cfg.get("ok") is True and srv.graph_config()["layout"] == "cluster"
          and srv.graph_config()["limit"] == 240 and srv.graph_config()["edges"]["similar"] is True
          and srv.graph_config()["showOrphans"] is False and srv.graph_config()["theme"] == "light", saved_cfg)

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(TMP_ROOT, ignore_errors=True)
