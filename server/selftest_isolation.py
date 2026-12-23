"""Isolation self-test for the wiki storage backend (throwaway vault).

Seeds one memory per scope in two projects and verifies that no read ever
returns a memory from the other project. Run:

    MEM0_BACKEND=wiki python server/selftest_isolation.py
    MEM0_BACKEND=wiki python server/selftest_isolation.py alpha=C:\\a beta=C:\\b

Exit code 0 means every scope stayed inside its project.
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

# Isolate every writable location before importing the server: vault, settings,
# DSH home, mem0 home and gc state all live under a throwaway root.
_TEMP_VAULT = tempfile.mkdtemp(prefix="mem0-isolation-")
os.environ["MEM0_WIKI_DIR"] = os.path.join(_TEMP_VAULT, "vault")
os.environ["MEM0_BACKEND"] = "wiki"
os.environ["DSH_HOME"] = os.path.join(_TEMP_VAULT, "dsh-home")
os.environ["MEM0_DIR"] = os.path.join(_TEMP_VAULT, "mem0-home")
os.environ["MEM0_STATE_DIR"] = os.path.join(_TEMP_VAULT, "state")
os.makedirs(os.path.join(os.environ["DSH_HOME"], "sessions"), exist_ok=True)
os.makedirs(os.environ["MEM0_STATE_DIR"], exist_ok=True)

import mem0_mcp_server as srv  # noqa: E402

# Settings (including migration markers) must never land in the live data dir.
srv._SETTINGS_PATH = os.path.join(_TEMP_VAULT, "storage.json")
srv.ROOT = _TEMP_VAULT
srv._mark_migration({"state": "done", "migrated": 0})


def _default_cases():
    raw = os.environ.get("MEM0_TEST_PROJECTS", "")
    pairs = [p for p in raw.split(",") if "=" in p] or [
        "projectA=./sample-project-a",
        "projectB=./sample-project-b",
    ]
    cases = []
    for pair in pairs:
        name, path = pair.split("=", 1)
        cases.append((name.strip(), os.path.abspath(path.strip())))
    return cases


CASES = _default_cases()
if len(sys.argv) > 1:
    CASES = []
    for pair in sys.argv[1:]:
        if "=" in pair:
            name, path = pair.split("=", 1)
            CASES.append((name.strip(), os.path.abspath(path.strip())))


def rows(doc):
    return (doc.get("result") or {}).get("results") or []


def use(state):
    srv._live_state = lambda max_age=600.0, _s=state: dict(_s)


def case_state(project):
    # The session's own project comes from its workspace basename, so keep the
    # fake cwd aligned with the project label used by the test.
    return {"session": "session-selftest-" + project,
            "cwd": os.path.join(_TEMP_VAULT, "projects", project),
            "project": project}


def seed(project, cwd):
    """One memory per scope for one project, through the public tool API."""
    state = case_state(project)
    use(state)
    written = []
    for scope, about, text in (
        ("session", "agent", "SELFTEST-" + project + " 会话级记忆"),
        ("project", "user", "SELFTEST-" + project + " 项目级记忆"),
        ("global", "user", "SELFTEST-GLOBAL 全局记忆"),
    ):
        doc = json.loads(srv.add(text, scope=scope, about=about))
        if doc.get("ok"):
            written.append(scope)
    return written


def main() -> int:
    failures = 0
    backend = srv.storage_backend()
    print("backend:", backend)
    if backend == "wiki":
        srv._mark_migration({"state": "done", "migrated": 0})

    for project, cwd in CASES:
        written = seed(project, cwd)
        print(f"seeded {project}: {', '.join(written) or 'none'}")

    for project, cwd in CASES:
        state = case_state(project)
        use(state)
        other = [name for name, _ in CASES if name != project]
        for scope in ("auto", "session", "project", "global", "all"):
            doc = json.loads(srv.list_all(limit=100, scope=scope))
            got = rows(doc)
            foreign = [r for r in got if any(
                ("SELFTEST-" + name) in str(r.get("memory") or "") for name in other
            )]
            status = "ok" if not foreign else "LEAK"
            if foreign:
                failures += 1
            print(f"{status:4} {project[:26]:26} {scope:8} rows={len(got):3} foreign={len(foreign)}")
        # A session read must never return the other project's session memory,
        # nor this project's project/global memory (session scope is exact).
        doc = json.loads(srv.list_all(limit=100, scope="session"))
        session_rows = rows(doc)
        wrong = [r for r in session_rows if (r.get("metadata") or {}).get("scope") != "session"]
        if wrong:
            failures += 1
            print(f"LEAK {project[:26]:26} session   returned {len(wrong)} non-session rows")
        if not any((r.get("metadata") or {}).get("scope") == "session" for r in session_rows):
            failures += 1
            print(f"MISS {project[:26]:26} session   own session memory not visible")

    print("failures:", failures)
    return 1 if failures else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        if _TEMP_VAULT:
            shutil.rmtree(_TEMP_VAULT, ignore_errors=True)
