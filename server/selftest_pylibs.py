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

# --- DLL directory registration (Windows only) ---------------------------
# pywin32 ships native DLLs under pylibs/pywin32_system32. Registering that
# directory must happen once: os.add_dll_directory returns a handle whose only
# attribute is .path, so the old de-duplication (which read .name) never matched
# and appended a handle on every activation.
report["platform"] = sys.platform
report["has_add_dll_directory"] = hasattr(os, "add_dll_directory")
if sys.platform == "win32" and hasattr(os, "add_dll_directory"):
    dll_dir = os.path.join(srv.PYLIBS, "pywin32_system32")
    os.makedirs(dll_dir, exist_ok=True)
    srv._PYLIBS_DLL_DIR = dll_dir
    srv._DLL_HANDLES.clear()
    srv._DLL_DIRS.clear()

    srv._activate_pylibs()
    report["dll_after_first"] = len(srv._DLL_HANDLES)
    srv._activate_pylibs()
    srv._activate_pylibs()
    report["dll_after_repeat"] = len(srv._DLL_HANDLES)
    report["dll_dirs_registered"] = len(srv._DLL_DIRS)
    report["dll_handle_attrs"] = [sorted(
        a for a in dir(h) if not a.startswith("_")) for h in srv._DLL_HANDLES]
    report["dll_dir_is_registered"] = (
        os.path.normcase(os.path.abspath(dll_dir)) in srv._DLL_DIRS)
    # A genuinely different directory must still be registered once.
    other = os.path.join(srv.PYLIBS, "other_dlls")
    os.makedirs(other, exist_ok=True)
    report["new_dir_added"] = srv._register_dll_dir(other)
    report["new_dir_added_again"] = srv._register_dll_dir(other)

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
    # Recorded before anything runs: a normal install legitimately has a pylibs
    # directory, so the test only proves it does not change that.
    real_pylibs_before = os.path.isdir(os.path.join(ROOT, "pylibs"))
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
        env["MEM0_DIR"] = os.path.join(work, "mem0-home")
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

        # --- DLL directory registration -----------------------------------
        if payload.get("platform") == "win32" and payload.get("has_add_dll_directory"):
            check("the DLL directory is registered on the first activation",
                  payload["dll_after_first"] == 1, payload["dll_after_first"])
            check("repeated activation does not register it again",
                  payload["dll_after_repeat"] == payload["dll_after_first"],
                  {"first": payload["dll_after_first"], "after": payload["dll_after_repeat"]})
            check("only one directory is tracked",
                  payload["dll_dirs_registered"] == 1, payload["dll_dirs_registered"])
            check("the registered directory is recorded by path",
                  payload["dll_dir_is_registered"] is True)
            check("handles expose .path, which is why .name never matched",
                  all("path" in attrs for attrs in payload["dll_handle_attrs"]),
                  payload["dll_handle_attrs"])
            check("a different directory is still registered",
                  payload["new_dir_added"] is True)
            check("and registering it twice is a no-op",
                  payload["new_dir_added_again"] is False)
        else:
            # Not skipped silently: state why, and assert nothing was faked.
            print("skip  DLL directory registration "
                  "(platform=%s, add_dll_directory=%s): Windows-only"
                  % (payload.get("platform"), payload.get("has_add_dll_directory")))
            check("no DLL state was produced off Windows",
                  "dll_after_first" not in payload)

        # The run must not change whether the real checkout has a pylibs
        # directory. It may legitimately exist (a normal install creates it),
        # so only the absence of change is asserted - never that it is missing.
        check("the real checkout's pylibs existence is unchanged by the run",
              os.path.isdir(os.path.join(ROOT, "pylibs")) == real_pylibs_before,
              {"before": real_pylibs_before,
               "after": os.path.isdir(os.path.join(ROOT, "pylibs"))})
    finally:
        shutil.rmtree(work, ignore_errors=True)

    print()
    print("failures:", len(FAILURES), FAILURES if FAILURES else "")
    return 1 if FAILURES else 0


if __name__ == "__main__":
    raise SystemExit(main())
