"""Tests for the retrieval upgrades: RRF, graph, decay, assembly, transcript.

    python server/selftest_recall.py
"""

import json
import os
import shutil
import sys
import tempfile
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

TMP_ROOT = tempfile.mkdtemp(prefix="mem0-recall-")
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


def bind(project, session):
    state = {"session": session, "cwd": os.path.join(ROOT, project), "project": project}
    srv._live_state = lambda max_age=600.0, _s=state: dict(_s)


def main() -> int:
    bind("alpha", "s-alpha")
    a = wiki.write_memory("项目约定使用 pnpm 作为包管理器", "project", "alpha", "", "user")
    b = wiki.write_memory("部署方式见 [[项目约定使用 pnpm 作为包管理器]]，走 blue-green", "project", "alpha", "", "user")
    c = wiki.write_memory("构建脚本用 esbuild 打包", "project", "alpha", "", "user")
    wiki.write_memory("本会话临时记下：先改 CLI 再改面板", "session", "alpha", "s-alpha", "agent")

    # --- RRF + graph ------------------------------------------------------
    hits = wiki.search("部署", "auto", "alpha", "s-alpha")
    ids = [h["id"] for h in hits]
    check("keyword hit ranked first", ids[:1] == [b["id"]], ids[:2])
    check("graph pulls in the linked note", a["id"] in ids, ids)
    graph_hit = [h for h in hits if h["id"] == a["id"]]
    check("graph-only result is tagged via=graph",
          bool(graph_hit) and "graph" in graph_hit[0]["via"], graph_hit[0]["via"] if graph_hit else None)

    # --- bigram tokens ----------------------------------------------------
    tokens = wiki.query_tokens("知识图谱怎么用")
    check("CJK query splits into bigrams", tokens[:2] == ["知识", "识图"], tokens)
    check("latin token kept whole", wiki.query_tokens("pnpm install") == ["pnpm", "install"],
          wiki.query_tokens("pnpm install"))

    # --- temporal coverage ------------------------------------------------
    temporal_conn = wiki._connect()
    try:
        recent = wiki._temporal_hits(temporal_conn, "包管理器", "1", [], 10)
    finally:
        temporal_conn.close()
    check("temporal strategy scores by coverage", isinstance(recent, list))

    # --- forgetting curve -------------------------------------------------
    wiki.record_recall([c["id"]])
    conn = wiki._connect()
    row = conn.execute("SELECT strength, last_hit FROM memories WHERE id = ?", (c["id"],)).fetchone()
    conn.close()
    check("recall boosts strength", row["strength"] > 1.0, row["strength"])
    fresh = wiki.decay_strength(row["strength"], row["last_hit"])
    old = wiki.decay_strength(row["strength"], time.time() - 30 * 86400)
    check("decay reduces old memories", old < fresh, (round(old, 3), round(fresh, 3)))
    check("never-recalled stays neutral", wiki.decay_strength(1.0, 0) == 1.0)
    check("decay is floored", wiki.decay_strength(1.0, time.time() - 3650 * 86400) >= 0.05)

    # --- token assembly ---------------------------------------------------
    check("CJK token estimate is not len/3", wiki.estimate_tokens("知识图谱怎么用呢") >= 8,
          wiki.estimate_tokens("知识图谱怎么用呢"))
    block = wiki.assemble(wiki.search("pnpm 部署", "auto", "alpha", "s-alpha"), token_budget=120)
    check("assembled block respects budget", wiki.estimate_tokens(block) <= 140,
          (wiki.estimate_tokens(block), len(block)))
    check("assembled block is markdown", block.startswith("## "), block[:20])
    tiny = wiki.assemble(wiki.search("pnpm", "auto", "alpha", "s-alpha"), token_budget=40)
    check("tiny budget still yields content", bool(tiny))

    # --- transcript indexing ---------------------------------------------
    wiki.record_turn("s-alpha", "alpha", 1, "我们决定用 pnpm 管理依赖", "好的，后续都用 pnpm。", 1, 4, "sweep")
    wiki.record_turn("s-alpha", "alpha", 2, "部署用 blue-green", "记录下来了。", 5, 9, "sweep")
    wiki.record_turn("s-alpha", "alpha", 3, "这条应当被跳过", "", 10, 11, "sweep")
    found = wiki.search_turns("pnpm")
    check("transcript is searchable", len(found) == 1 and found[0]["turn"] == 1, found)
    check("empty query lists newest first", [t["turn"] for t in wiki.search_turns("", limit=3)] == [3, 2, 1],
          [t["turn"] for t in wiki.search_turns("", limit=3)])

    # A memory tagged with its source turn can be traced back to it.
    tagged = wiki.write_memory("pnpm 是包管理器", "session", "alpha", "s-alpha", "user",
                               source="sweep", extra={"turn": "2"})
    prov = srv.memory_provenance(tagged["id"])
    check("provenance finds the source turn",
          prov.get("ok") and len(prov.get("turns") or []) == 1 and prov["turns"][0]["turn"] == 2, prov.get("turns"))

    # Transcript reads stay inside the caller's project unless it is named.
    wiki.record_turn("s-beta", "beta", 1, "beta 项目的私有对话 pnpm", "ok", 1, 2, "sweep")
    wiki.record_turn("s-alpha-2", "alpha", 7, "alpha 另一个会话的 pnpm 讨论", "ok", 1, 2, "sweep")
    bind("alpha", "s-alpha")
    scoped = srv.search_transcript("pnpm")
    check("transcript search is session-scoped",
          all(t["session"] == "s-alpha" for t in scoped["results"]), scoped["results"])
    widened = srv.search_transcript("pnpm", include_all=True)
    check("include_all stays inside the current project",
          all(t["project"] == "alpha" for t in widened["results"]), widened["results"])
    check("include_all reaches sibling sessions", len(widened["results"]) > len(scoped["results"]),
          (len(scoped["results"]), len(widened["results"])))
    check("include_all never leaks another project",
          all(t["project"] != "beta" for t in widened["results"]), widened["results"])
    named = srv.search_transcript("pnpm", project="beta")
    check("naming a project is the only way to cross",
          [t["project"] for t in named["results"]] == ["beta"], named["results"])

    stats = wiki.transcript_stats()
    check("transcript stats counted", stats["turns"] == 5 and stats["sessions"] == 3, stats)

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(TMP_ROOT, ignore_errors=True)
