"""Upgrade test: an index.db created before turn/tags existed must backfill
those columns from the Markdown frontmatter on first use.

The reported bug: _ensure_schema added the columns with ALTER TABLE (filled
with ''), but sync_index only re-read files whose mtime changed, so an
existing vault never got its turn/tags back and export stayed incomplete.

    python server/selftest_migrate_schema.py
"""

import json
import os
import shutil
import sqlite3
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

TMP = tempfile.mkdtemp(prefix="mem0-schema-")
VAULT = os.path.join(TMP, "vault")
os.environ["MEM0_WIKI_DIR"] = VAULT
os.environ["MEM0_BACKEND"] = "wiki"
os.environ["MEM0_STATE_DIR"] = os.path.join(TMP, "state")
os.environ["DSH_HOME"] = os.path.join(TMP, "dsh-home")
os.environ["MEM0_DIR"] = os.path.join(TMP, "mem0-home")
os.makedirs(os.path.join(os.environ["DSH_HOME"], "sessions"), exist_ok=True)
os.makedirs(os.environ["MEM0_STATE_DIR"], exist_ok=True)

FAILURES = []


def check(name, cond, detail=""):
    print(("ok   " if cond else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(name)


OLD_SCHEMA = """
CREATE TABLE memories (
    id          TEXT PRIMARY KEY,
    path        TEXT NOT NULL,
    scope       TEXT NOT NULL,
    project     TEXT NOT NULL DEFAULT '',
    session     TEXT NOT NULL DEFAULT '',
    about       TEXT NOT NULL DEFAULT 'user',
    body        TEXT NOT NULL DEFAULT '',
    source      TEXT NOT NULL DEFAULT '',
    created_at  TEXT NOT NULL DEFAULT '',
    updated_at  TEXT NOT NULL DEFAULT '',
    mtime       REAL NOT NULL DEFAULT 0,
    strength    REAL NOT NULL DEFAULT 1.0,
    last_hit    REAL NOT NULL DEFAULT 0
)
"""


def build_legacy_vault():
    """A vault whose index was written by the previous version."""
    memory_dir = os.path.join(VAULT, "project", "legacy")
    os.makedirs(memory_dir, exist_ok=True)
    memory_id = "legacy0001"
    path = os.path.join(memory_dir, memory_id + ".md")
    markdown = "\n".join([
        "---",
        "id: legacy0001",
        "scope: project",
        "project: legacy",
        'session: "sess-legacy"',
        "about: user",
        "turn: 12",
        "created_at: 2021-05-06 07:08:09",
        "updated_at: 2021-05-06 07:08:09",
        "source: sweep",
        "tags: [alpha, beta]",
        "---",
        "",
        "旧版本写入的记忆内容",
        "",
    ])
    with open(path, "w", encoding="utf-8", newline="\n") as fh:
        fh.write(markdown)

    os.makedirs(VAULT, exist_ok=True)
    conn = sqlite3.connect(os.path.join(VAULT, "index.db"))
    conn.executescript(OLD_SCHEMA)
    conn.execute(
        "INSERT INTO memories (id, path, scope, project, session, about, body, source,"
        " created_at, updated_at, mtime) VALUES (?,?,?,?,?,?,?,?,?,?,?)",
        (memory_id, path, "project", "legacy", "sess-legacy", "user",
         "旧版本写入的记忆内容", "sweep", "2021-05-06 07:08:09", "2021-05-06 07:08:09",
         os.path.getmtime(path)),
    )
    conn.commit()
    conn.close()
    return memory_id, os.path.getmtime(path)


def main() -> int:
    memory_id, mtime_before = build_legacy_vault()

    # Import after the vault exists so the module sees a pre-existing index.
    import mem0_wiki as wiki  # noqa: E402
    import mem0_cli as cli  # noqa: E402
    import mem0_mcp_server as srv  # noqa: E402

    srv._SETTINGS_PATH = os.path.join(TMP, "storage.json")
    srv.ROOT = TMP

    # A plain (non-forced) query is what a user does first.
    rows = wiki.list_everything()
    check("the legacy memory is still visible", len(rows) == 1, rows)
    if rows:
        meta = rows[0]["metadata"]
        check("turn was backfilled from frontmatter", str(meta.get("turn")) == "12", meta)
        check("tags were backfilled from frontmatter", meta.get("tags") == ["alpha", "beta"], meta)
    check("the source file was not modified", abs(os.path.getmtime(rows[0]["path"]) - mtime_before) < 1e-6,
          (mtime_before, os.path.getmtime(rows[0]["path"])))

    # Export must carry them without any explicit rebuild.
    export_path = os.path.join(TMP, "backup.json")
    cli.cmd_export(type("E", (), {"user": "", "path": export_path})())
    exported = json.load(open(export_path, encoding="utf-8"))["memories"]
    row = exported[0] if exported else {}
    check("export carries the backfilled turn", str(row.get("turn")) == "12", row.get("turn"))
    check("export carries the backfilled tags", row.get("tags") == ["alpha", "beta"], row.get("tags"))

    # A brand-new index must behave the same (no regression for fresh vaults).
    shutil.rmtree(VAULT, ignore_errors=True)
    os.makedirs(VAULT, exist_ok=True)
    fresh = wiki.write_memory("新写入的记忆", "project", "legacy", "", "user",
                              source="manual", extra={"turn": "3", "tags": ["gamma"]})
    listed = [r for r in wiki.list_everything() if r["id"] == fresh["id"]]
    check("fresh vault keeps turn", listed and str(listed[0]["metadata"].get("turn")) == "3",
          listed and listed[0]["metadata"])
    check("fresh vault keeps tags", listed and listed[0]["metadata"].get("tags") == ["gamma"],
          listed and listed[0]["metadata"])

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
