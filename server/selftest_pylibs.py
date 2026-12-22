"""pylibs must become importable even when it appears after startup.

The reported bug: server/mem0_mcp_server.py only added <root>/pylibs to
sys.path when the directory already existed at import time. A global
zstandard is enough to boot the wiki backend, so nothing gets installed and
pylibs is absent; switching to mem0 afterwards installs mem0ai there, but the
long-running service had no path for it and `from mem0 import Memory` raised
ModuleNotFoundError.

This test deliberately does NOT pre-add pylibs to sys.path: it imports the
module in a subprocess where pylibs does not exist, then creates it with a fake
package and checks that the path is picked up on demand.

    python server/selftest_pylibs.py
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

FAILURES = []


def check(name, cond, detail=""):
    print(("ok   " if cond else "FAIL ") + name + (("  " + str(detail)) if detail else ""))
    if not cond:
        FAILURES.append(name)


# Runs in a child interpreter. It never touches sys.path beyond what the module
# itself does, so the test proves the module's own activation logic.
PROBE = r'''
import json, os, sys, importlib

# Copy the server package into a scratch root so <root>/pylibs is ours alone and
# the real checkout's pylibs is never created or read.
root = sys.argv[1]
server_dir = os.path.join(root, "server")
sys.path.insert(0, server_dir)

import mem0_mcp_server as srv

report = {}
report["pylibs_exists_at_import"] = os.path.isdir(srv.PYLIBS)
report["pylibs_in_path_at_import"] = srv.PYLIBS in sys.path
report["win32_in_path_at_import"] = os.path.join(srv.PYLIBS, "win32") in sys.path

# The package does not exist yet: importing must fail.
try:
    importlib.import_module("pylibs_fake_pkg")
    report["import_before_create"] = "unexpected-success"
except ImportError:
    report["import_before_create"] = "missing"

# The plugin installs into pylibs at runtime.
pkg_dir = os.path.join(srv.PYLIBS, "pylibs_fake_pkg")
os.makedirs(pkg_dir, exist_ok=True)
with open(os.path.join(pkg_dir, "__init__.py"), "w", encoding="utf-8") as fh:
    fh.write("VALUE = 'installed-late'\n")

# No restart: the running process must find it after activation.
srv._activate_pylibs()
importlib.invalidate_caches()
module = importlib.import_module("pylibs_fake_pkg")
report["late_package_value"] = getattr(module, "VALUE", "")

# Repeated activation must not duplicate entries.
before = [p for p in sys.path if p == srv.PYLIBS or p.startswith(srv.PYLIBS + os.sep)]
for _ in range(5):
    srv._activate_pylibs()
after = [p for p in sys.path if p == srv.PYLIBS or p.startswith(srv.PYLIBS + os.sep)]
report["entries_before_repeat"] = len(before)
report["entries_after_repeat"] = len(after)

# Order: server/ must stay ahead of pylibs so its own modules always win.
report["server_before_pylibs"] = sys.path.index(server_dir) < sys.path.index(srv.PYLIBS)
report["win32_present"] = os.path.join(srv.PYLIBS, "win32") in sys.path
report["win32_lib_present"] = os.path.join(srv.PYLIBS, "win32", "lib") in sys.path

# A package whose files exist but whose import raises must surface the real
# error rather than be reported as missing.
broken = os.path.join(srv.PYLIBS, "pylibs_broken_pkg")
os.makedirs(broken, exist_ok=True)
with open(os.path.join(broken, "__init__.py"), "w", encoding="utf-8") as fh:
    fh.write("raise ImportError('simulated native dependency failure')\n")
srv._activate_pylibs()
importlib.invalidate_caches()
try:
    importlib.import_module("pylibs_broken_pkg")
    report["broken_import"] = "unexpected-success"
except ImportError as exc:
    report["broken_import"] = str(exc)

print(json.dumps(report))
'''


def main() -> int:
    work = tempfile.mkdtemp(prefix="mem0-pylibs-")
    try:
        # A scratch root with a copy of the server modules and NO pylibs.
        server_dir = os.path.join(work, "server")
        os.makedirs(server_dir, exist_ok=True)
        for name in sorted(os.listdir(HERE)):
            if not name.endswith(".py"):
                continue
            shutil.copy2(os.path.join(HERE, name), os.path.join(server_dir, name))
        check("scratch root has no pylibs before the run",
              not os.path.isdir(os.path.join(work, "pylibs")))

        env = dict(os.environ)
        env["PYTHONUTF8"] = "1"
        env.pop("PYTHONPATH", None)
        env["DSH_HOME"] = os.path.join(work, "home")
        env["MEM0_WIKI_DIR"] = os.path.join(work, "vault")
        env["MEM0_STATE_DIR"] = os.path.join(work, "state")
        env["MEM0_BACKEND"] = "wiki"
        os.makedirs(env["DSH_HOME"], exist_ok=True)

        probe = os.path.join(work, "probe.py")
        with open(probe, "w", encoding="utf-8") as fh:
            fh.write(PROBE)
        res = subprocess.run([sys.executable, probe, work], env=env,
                             capture_output=True, text=True, timeout=180)
        payload = None
        out = res.stdout or ""
        at = out.find("{")
        if at != -1:
            try:
                payload = json.loads(out[at:])
            except ValueError:
                payload = None
        if payload is None:
            print("probe failed:", (res.stderr or "")[-800:])
            check("probe produced a report", False, (res.stdout or "")[-200:])
            return 1

        check("pylibs did not exist when the module was imported",
              payload["pylibs_exists_at_import"] is False, payload["pylibs_exists_at_import"])
        check("pylibs is on sys.path even though it did not exist",
              payload["pylibs_in_path_at_import"] is True, payload["pylibs_in_path_at_import"])
        check("the win32 subdirectory is on sys.path too",
              payload["win32_in_path_at_import"] is True, payload["win32_in_path_at_import"])
        check("the package is not importable before installation",
              payload["import_before_create"] == "missing", payload["import_before_create"])
        check("a package installed later is importable without a restart",
              payload["late_package_value"] == "installed-late", payload["late_package_value"])
        check("repeated activation does not duplicate paths",
              payload["entries_before_repeat"] == payload["entries_after_repeat"],
              [payload["entries_before_repeat"], payload["entries_after_repeat"]])
        check("server/ stays ahead of pylibs", payload["server_before_pylibs"] is True)
        check("win32 is present after activation", payload["win32_present"] is True)
        check("win32/lib is present after activation", payload["win32_lib_present"] is True)
        check("a package that fails to import surfaces its own error",
              "simulated native dependency failure" in payload["broken_import"],
              payload["broken_import"])

        # The real checkout must be untouched by this run.
        check("the real checkout's pylibs was not created",
              not os.path.isdir(os.path.join(ROOT, "pylibs")))
    finally:
        shutil.rmtree(work, ignore_errors=True)

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    raise SystemExit(main())
