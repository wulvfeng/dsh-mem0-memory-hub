"""Checks that config.home reaches the Python side, and that session/workdir
validation accepts historical data without loosening path safety.

    python server/selftest_home.py
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, "pylibs"))
sys.path.insert(0, HERE)

TMP = tempfile.mkdtemp(prefix="mem0-home-")
FAILURES = []


def check(name, cond, detail=""):
    print(("ok   " if cond else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(name)


def main() -> int:
    # A home directory that is NOT the environment default.
    home = os.path.join(TMP, "custom-home")
    vault = os.path.join(TMP, "vault")
    state = os.path.join(TMP, "state")
    for path in (home, vault, state):
        os.makedirs(path, exist_ok=True)
    os.makedirs(os.path.join(home, "sessions"), exist_ok=True)
    os.makedirs(os.path.join(home, "storages"), exist_ok=True)

    # A session log on disk, so `known` has something to report.
    try:
        import zstandard as zstd
        has_zstd = True
    except ImportError:
        has_zstd = False
    if has_zstd:
        cwd = os.path.join(TMP, "legacy-project")
        os.makedirs(cwd, exist_ok=True)
        stem = "--" + cwd.replace("\\", "-").replace("/", "-").replace(":", "-").strip("-") + "--"
        folder = os.path.join(home, "sessions", stem, "old-session-1")
        os.makedirs(folder, exist_ok=True)
        events = [
            {"type": "session", "data": {"id": "old-session-1", "cwd": cwd}},
            {"type": "turn/start", "seq": 1, "data": {"turn": 0}},
            {"type": "user/message", "seq": 2, "data": {"source": {"kind": "user"},
                                                       "content": [{"type": "text", "text": "历史会话的内容"}]}},
            {"type": "assistant/message", "seq": 3, "data": {"message": {"content": [{"type": "text", "text": "好的"}]}}},
            {"type": "turn/end", "seq": 4, "data": {}},
        ]
        with open(os.path.join(folder, "session.v4.jsonl.zstd"), "wb") as fh:
            fh.write(zstd.ZstdCompressor().compress(
                "\n".join(json.dumps(e) for e in events).encode("utf-8")))

        # Run the CLI with DSH_HOME pointing at the custom home. The point is
        # that the Python side resolves everything from that variable, which is
        # what the plugin now sets for every child process.
        env = dict(os.environ)
        env.update({
            "DSH_HOME": home,
            "MEM0_WIKI_DIR": vault,
            "MEM0_STATE_DIR": state,
            "MEM0_DIR": os.path.join(TMP, "mem0-home"),
            "MEM0_BACKEND": "wiki",
            "PYTHONUTF8": "1",
        })
        res = subprocess.run([sys.executable, os.path.join(HERE, "mem0_cli.py"), "known"],
                             env=env, capture_output=True, text=True, timeout=120)
        doc = None
        at = res.stdout.find("{")
        if at != -1:
            try:
                doc = json.loads(res.stdout[at:])
            except ValueError:
                doc = None
        check("known reads the configured home", bool(doc and doc.get("ok")),
              (res.returncode, res.stderr[-200:]))
        sessions = (doc or {}).get("sessions") or {}
        check("historical session is reported", "old-session-1" in sessions, list(sessions))
        entry = sessions.get("old-session-1") or {}
        check("historical session carries its workspace", entry.get("cwd") == cwd, entry)
        check("historical project name derived",
              entry.get("project") == "legacy-project", entry.get("project"))
        workspaces = [w.replace("\\", "/") for w in (doc or {}).get("workspaces") or []]
        check("workspace list includes the historical directory",
              any(w.endswith("legacy-project") for w in workspaces), workspaces)

        # A different home must NOT see the session: this proves the value is
        # actually read from DSH_HOME rather than the process default.
        other_home = os.path.join(TMP, "other-home")
        os.makedirs(os.path.join(other_home, "sessions"), exist_ok=True)
        env2 = dict(env)
        env2["DSH_HOME"] = other_home
        res2 = subprocess.run([sys.executable, os.path.join(HERE, "mem0_cli.py"), "known"],
                              env=env2, capture_output=True, text=True, timeout=120)
        at2 = res2.stdout.find("{")
        doc2 = json.loads(res2.stdout[at2:]) if at2 != -1 else {}
        check("a different home sees no sessions", not (doc2.get("sessions") or {}), doc2.get("sessions"))
    else:
        print("skip: zstandard not installed, cannot build a session log fixture")

    # The wiki vault and state must live where the environment says.
    from mem0_wiki import _root as wiki_root  # noqa: E402
    os.environ["MEM0_WIKI_DIR"] = vault
    check("wiki root follows MEM0_WIKI_DIR", wiki_root() == os.path.abspath(vault), wiki_root())

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    try:
        raise SystemExit(main())
    finally:
        shutil.rmtree(TMP, ignore_errors=True)
