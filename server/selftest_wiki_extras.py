"""Tests for cache, pre-resolved links, SCHEMA.md and saved queries.

    python server/selftest_wiki_extras.py
"""

import os
import shutil
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

VAULT = tempfile.mkdtemp(prefix="mem0-extras-")
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_BACKEND"] = "wiki"

import mem0_mcp_server as srv  # noqa: E402
import mem0_wiki as wiki  # noqa: E402

srv._SETTINGS_PATH = os.path.join(VAULT, "storage.json")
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

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(VAULT, ignore_errors=True)
