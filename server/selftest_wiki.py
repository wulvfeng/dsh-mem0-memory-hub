"""End-to-end test for the wiki backend and the storage switch.

Runs against a throwaway vault and a throwaway settings file, so it never
touches real memories. Start it with:

    python server/selftest_wiki.py
"""

import json
import os
import shutil
import sys
import tempfile
import threading
import time
import urllib.request

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

VAULT = tempfile.mkdtemp(prefix="mem0-wiki-e2e-")
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_BACKEND"] = "wiki"

import mem0_mcp_server as srv  # noqa: E402
import mem0_wiki as wiki  # noqa: E402

# Keep the storage settings file out of the real data directory.
srv._SETTINGS_PATH = os.path.join(VAULT, "storage.json")

FAILURES = []


def check(name, condition, detail=""):
    print(("ok   " if condition else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not condition:
        FAILURES.append(name)


def rows(doc):
    return (doc.get("result") or {}).get("results") or []


def bind(project, session, cwd=None):
    state = {"session": session, "cwd": cwd or os.path.join(ROOT, project), "project": project}
    srv._live_state = lambda max_age=600.0, _s=state: dict(_s)


def main() -> int:
    check("default backend is wiki", srv.storage_backend() == "wiki", srv.storage_backend())

    bind("alpha", "s-alpha-1")
    added = json.loads(srv.add("用户偏好 pnpm，不用 npm", scope="project", about="user", metadata={"source": "test"}))
    check("add returns ok", added.get("ok") is True, added)
    memory_id = rows(added)[0]["id"] if rows(added) else ""
    check("memory got an id", bool(memory_id), memory_id)

    added2 = json.loads(srv.add("本会话先改 CLI 再改面板", scope="session", about="agent", metadata={"source": "test"}))
    added3 = json.loads(srv.add("用户使用 Windows 11", scope="global", about="user", metadata={"source": "test"}))
    check("session/global writes ok", added2.get("ok") and added3.get("ok"))

    dup = json.loads(srv.add("用户偏好 pnpm，不用 npm", scope="project", about="user"))
    check("manual duplicate is deduplicated", dup.get("deduplicated") is True, dup.get("deduplicated"))

    hits = rows(json.loads(srv.search("pnpm", scope="auto")))
    check("search finds the project memory", any("pnpm" in str(h["memory"]) for h in hits), len(hits))

    hits = rows(json.loads(srv.search("面板", scope="auto")))
    check("CJK search works", any("面板" in str(h["memory"]) for h in hits), len(hits))

    session_only = rows(json.loads(srv.list_all(scope="session")))
    check("session scope returns only session memories",
          all((r.get("metadata") or {}).get("scope") == "session" for r in session_only), len(session_only))

    bind("beta", "s-beta-1")
    foreign = rows(json.loads(srv.list_all(scope="auto")))
    check("another project sees no project/session memories",
          all((r.get("metadata") or {}).get("scope") == "global" for r in foreign), len(foreign))

    # Files are the source of truth: edit one on disk and the next read sees it.
    page = wiki.read_memory(memory_id)
    check("memory is a markdown file", bool(page and page["path"].endswith(".md")), page and page["path"])
    check("frontmatter carries the scope", page["meta"].get("scope") == "project", page["meta"].get("scope"))
    with open(page["path"], "a", encoding="utf-8") as fh:
        fh.write("\n手动追加的一行\n")
    time.sleep(0.01)
    os.utime(page["path"], None)
    resync = wiki.sync_index()
    check("index resyncs from disk", resync.get("changed", 0) >= 1, resync)
    check("external edit is visible",
          any("手动追加" in str(h["memory"]) for h in wiki.list_everything()), "")

    # Wikilinks / graph / health.
    link_a = wiki.write_memory("项目约定见 [[beta 的部署方式]]", "project", "alpha", "", "user")
    wiki.write_memory("beta 的部署方式是 blue-green", "project", "alpha", "", "user")
    graph = srv.wiki_graph(link_a["id"])
    check("graph reports outgoing links", "beta 的部署方式" in (graph.get("links") or []), graph.get("links"))

    # Promote / update through the public API.
    promoted = srv.wiki_update(memory_id, patch={"scope": "global"})
    check("promote moves scope", promoted.get("ok") and
          promoted["result"]["results"][0]["metadata"]["scope"] == "global", "")
    moved = wiki.read_memory(memory_id)
    check("promoted file moved into global/", "global" in moved["path"].replace("\\", "/"), moved["path"])

    # Deletion.
    removed = json.loads(srv.delete(memory_id))
    check("delete works", removed.get("ok") is True, removed)
    check("deleted file is gone", wiki.read_memory(memory_id) is None)

    # Health and stats.
    health = srv.wiki_health()
    check("health counts pages", health.get("total", 0) >= 2, health.get("total"))
    stats = wiki.stats()
    check("stats groups by scope", isinstance(stats.get("by_scope"), dict), stats.get("by_scope"))

    # Migration marker: a second migration is skipped.
    srv._mark_migration({"state": "done", "migrated": 0})
    again = srv.migrate_mem0_to_wiki()
    check("migration is idempotent", again.get("skipped") is True, again.get("reason"))

    # HTTP layer.
    port = srv._start_http_api()
    check("http server started", port > 0, port)

    def get(path):
        try:
            with urllib.request.urlopen("http://127.0.0.1:%d%s" % (port, path), timeout=5) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    def post(path, payload):
        data = json.dumps(payload).encode("utf-8")
        req = urllib.request.Request("http://127.0.0.1:%d%s" % (port, path), data=data,
                                     headers={"content-type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except Exception as exc:  # noqa: BLE001
            return {"ok": False, "error": str(exc)}

    storage = get("/storage")
    check("GET /storage reports wiki", storage.get("backend") == "wiki", storage)
    check("GET /health reports backend", get("/health").get("backend") == "wiki")
    listing = get("/list?limit=50")
    check("GET /list works on wiki", listing.get("ok") is True and listing.get("count", 0) > 0, listing.get("count"))
    page_res = get("/wiki/page?id=" + link_a["id"])
    check("GET /wiki/page returns markdown", page_res.get("ok") is True and "---" in str(page_res.get("markdown")), "")
    added_http = post("/tools/add", {"text": "HTTP 写入的记忆", "scope": "project", "session": "s-alpha-1", "project": "alpha"})
    check("POST /tools/add works", added_http.get("ok") is True, added_http.get("error"))
    switched = post("/storage", {"backend": "mem0"})
    check("POST /storage switches backend", switched.get("ok") is True and switched.get("backend") == "mem0", switched)
    # The env var outranks the saved setting by design; drop it to observe the
    # persisted choice, then restore it.
    del os.environ["MEM0_BACKEND"]
    check("saved backend reads mem0", srv.storage_backend() == "mem0", srv.storage_backend())
    os.environ["MEM0_BACKEND"] = "wiki"
    restored = post("/storage", {"backend": "wiki"})
    check("backend switched back", restored.get("ok") is True and srv.storage_backend() == "wiki")

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(VAULT, ignore_errors=True)
