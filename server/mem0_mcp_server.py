"""mem0 long-term memory for DeepSeek Harness (MCP stdio server + CLI)."""

from __future__ import annotations

import contextlib
import json
import os
import re
import subprocess
import sys
import threading
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
PYLIBS = os.path.join(ROOT, "pylibs")

# The embeddable Python ignores the script directory on sys.path (python312._pth
# replaces it), so the sibling modules must be reachable explicitly.
if HERE not in sys.path:
    sys.path.insert(0, HERE)

for extra in (PYLIBS, os.path.join(PYLIBS, "win32"), os.path.join(PYLIBS, "win32", "lib")):
    if os.path.isdir(extra) and extra not in sys.path:
        sys.path.insert(0, extra)

_dll_dir = os.path.join(PYLIBS, "pywin32_system32")
if os.path.isdir(_dll_dir) and hasattr(os, "add_dll_directory"):
    os.add_dll_directory(_dll_dir)

os.environ.setdefault("MEM0_DIR", os.path.join(ROOT, "data", "home"))
os.environ.setdefault("MEM0_TELEMETRY", "False")

CONFIG_PATH = os.path.join(HERE, "mem0_config.json")


def _resolve_user_id() -> str:
    """Stable per-machine user id, resolved from environment / DSH home (no hard-coded name)."""
    value = os.environ.get("MEM0_USER_ID", "")
    if value:
        return value
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    try:
        with open(os.path.join(home, ".anonymous-user-id"), "r", encoding="utf-8") as fh:
            value = fh.read().strip()
        if value:
            return value
    except OSError:
        pass
    return "local"


DEFAULT_USER = _resolve_user_id()


def _credential(name: str) -> str:
    """Read a secret from the environment, falling back to the DSH credentials file."""
    value = os.environ.get(name)
    if value:
        return value
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, ".credentials.yaml")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        return ""
    match = re.search(rf"{re.escape(name)}\s*:\s*([^\s,}}]+)", text)
    return match.group(1) if match else ""


def _load_config() -> dict:
    import dsh_llm

    with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
        cfg = json.loads(fh.read())

    def substitute(value):
        if isinstance(value, str) and value.startswith("env:"):
            return _credential(value[4:])
        if isinstance(value, dict):
            return {k: substitute(v) for k, v in value.items()}
        if isinstance(value, list):
            return [substitute(v) for v in value]
        return value

    cfg = substitute(cfg)

    # Default to DSH's own model configuration so nothing has to be configured
    # twice. A value explicitly written in mem0_config.json always wins; the
    # "use_dsh" flag just asks us to fill in whatever is missing from DSH.
    for section, builder in (("llm", dsh_llm.llm_config), ("embedder", dsh_llm.embedder_config)):
        block = cfg.get(section) or {}
        explicit = dict(block.get("config") or {})
        # Drop placeholder keys that resolved to empty env values.
        explicit = {k: v for k, v in explicit.items() if v not in ("", None)}
        wants_dsh = block.get("use_dsh", True) or not explicit.get("api_key")
        if wants_dsh:
            try:
                derived = builder()
            except Exception:
                derived = {"provider": "openai", "config": {}}
            merged = dict(derived.get("config") or {})
            merged.update(explicit)
            new_block = {k: v for k, v in block.items() if k != "use_dsh"}
            new_block["provider"] = block.get("provider") or derived.get("provider", "openai")
            new_block["config"] = merged
            cfg[section] = new_block

    cfg["history_db_path"] = os.path.join(ROOT, "data", "history.db")
    vs = cfg.get("vector_store", {}).get("config", {})
    if str(vs.get("path", "")).startswith("./"):
        vs["path"] = os.path.join(ROOT, vs["path"][2:])
    return cfg


_STORE_LOCK = threading.RLock()


@contextlib.contextmanager
def memory_session(attempts: int = 14):
    """Open the store for one operation and release its file lock afterwards.

    Qdrant's on-disk mode allows a single process at a time, so short-lived
    sessions let the MCP server and the CLI share one data directory.
    """
    from mem0 import Memory

    # Qdrant's on-disk mode allows one holder per storage folder, and the
    # sweeper thread shares this process with tool calls: serialize here so
    # in-process callers queue instead of exhausting the retry budget.
    with _STORE_LOCK:
        last: Exception | None = None
        mem = None
        for attempt in range(attempts):
            try:
                mem = Memory.from_config(_load_config())
                break
            except RuntimeError as exc:
                last = exc
                if "already accessed" not in str(exc):
                    raise
                # A sweep can hold the store for the length of one LLM call
                # (15-30s), so back off for a while instead of giving up early.
                time.sleep(min(0.4 * (attempt + 1), 5.0))
        if mem is None:
            raise last if last else RuntimeError("mem0 store unavailable")
        try:
            yield mem
        finally:
            if mem is not None:
                try:
                    mem.close()
                except Exception:
                    pass
                if hasattr(mem, "vector_store"):
                    client = getattr(mem.vector_store, "client", None)
                    if client is not None and hasattr(client, "close"):
                        try:
                            client.close()
                        except Exception:
                            pass
            import gc
            gc.collect()


def _json(payload) -> str:
    return json.dumps(payload, ensure_ascii=False, indent=2)


def _error(exc: Exception) -> str:
    return _json({"ok": False, "error": f"{type(exc).__name__}: {exc}"})




def _live_state(max_age: float = 600.0) -> dict:
    """Newest live-session marker written by the dsh-mem0 plugin.

    The plugin mirrors {session, cwd} to <DSH_HOME>/mem0/live/<session>.json on
    every step, which is the only way this process learns which workspace a
    call belongs to: its own cwd is pinned to mem0-dsh by the profile.
    """
    live_dir = os.path.join(_dsh_home(), "mem0", "live")
    try:
        names = os.listdir(live_dir)
    except OSError:
        return {}
    now = time.time()
    best: dict = {}
    best_mtime = 0.0
    for name in names:
        if not name.endswith(".json"):
            continue
        path = os.path.join(live_dir, name)
        try:
            mtime = os.path.getmtime(path)
        except OSError:
            continue
        if now - mtime > max_age or mtime <= best_mtime:
            continue
        try:
            with open(path, "r", encoding="utf-8") as fh:
                payload = json.load(fh) or {}
        except (OSError, ValueError):
            continue
        if payload.get("session"):
            best, best_mtime = payload, mtime
    return best


def _bound_session() -> str:
    """The session that is executing right now.

    One MCP process serves every session in the profile, so this must never be
    cached: a cached value would pin every later session to whichever session
    happened to call memory first. The plugin rewrites the marker before each
    agent step, so the newest marker is the caller.
    """
    return str(_live_state(max_age=600.0).get("session") or "")


def current_session(explicit: str = "") -> str:
    if explicit:
        return explicit
    live = _bound_session()
    env = os.environ.get("DSH_SESSION_ID", "")
    # A per-process env id cannot follow the caller in a shared server, so it
    # only wins when it agrees with the freshest marker (or no marker exists).
    if env:
        return env if (not live or env == live) else live
    return live


def _dsh_home() -> str:
    return os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")


def _cwd_from_projcache(session_id: str) -> str:
    """Read the workspace a DSH session was opened in.

    The MCP server's own cwd is fixed by the profile config (mem0-dsh), so the
    process directory says nothing about the user's project. DSH records the
    real cwd per session in storages/session_projcache; prefer that.
    """
    if not session_id:
        return ""
    path = os.path.join(_dsh_home(), "storages", "session_projcache", "sessions", f"{session_id}.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            payload = json.load(fh) or {}
        record = payload.get("record") or {}
        return str((record.get("identity") or {}).get("cwd") or "")
    except (OSError, ValueError):
        return ""


def _project_name(cwd: str) -> str:
    return os.path.basename(cwd.rstrip("\\/")) if cwd else ""


def current_project(explicit: str = "") -> str:
    if explicit:
        return explicit
    env = os.environ.get("MEM0_PROJECT", "")
    if env:
        return env
    live = _live_state()
    project = str(live.get("project") or "")
    if project:
        return project
    project = _project_name(str(live.get("cwd") or ""))
    if project:
        return project
    project = _project_name(_cwd_from_projcache(current_session()))
    if project:
        return project
    # No last-resort guesses: picking "the most recently touched session" or the
    # server's own cwd would silently attribute reads to another project. An
    # unknown project means global + session scope only.
    here = os.path.abspath(os.getcwd())
    if here.lower() != os.path.abspath(ROOT).lower():
        return _project_name(here)
    return ""


def _scopes_for(scope: str, project: str, session: str):
    """Resolve a scope request into the payload filters a read must union.

    A read never crosses project boundaries: the session layer belongs to the
    current project, so it is dropped when the caller names another project.
    """
    sid = current_session(session)
    proj = current_project(project)
    foreign_project = bool(project) and project != current_project()
    if foreign_project:
        sid = ""
    if scope in ("all", "user"):
        # "all" means every session of THIS project plus global. Another
        # project's memories are only reachable by naming that project.
        filters = [{"scope": "global"}]
        if proj:
            filters.append({"project": proj})
        if sid:
            filters.append({"session_id": sid})
        return filters
    if scope == "session":
        return [{"scope": "session", "session_id": sid}] if sid else []
    if scope == "project":
        return [{"scope": "project", "project": proj}] if proj else []
    if scope == "global":
        return [{"scope": "global"}]
    filters = [{"scope": "global"}]
    if proj:
        filters.append({"scope": "project", "project": proj})
    if sid:
        filters.append({"scope": "session", "session_id": sid})
    return filters


def _merge(results, limit: int):
    seen = set()
    merged = []
    for item in results:
        key = item.get("id")
        if key in seen:
            continue
        seen.add(key)
        merged.append(item)
    merged.sort(key=lambda i: float(i.get("score") or 0.0), reverse=True)
    return merged[:limit]


def add(text, user_id: str = "", metadata: dict | None = None, session: str = "", project: str = "", scope: str = "", about: str = "") -> str:
    try:
        sid = current_session(session)
        proj = current_project(project)
        if session and not project:
            # Tag with the project the named session actually belongs to, not
            # with whatever project is active right now.
            own = _project_name(_cwd_from_projcache(sid))
            if own:
                proj = own
        meta = dict(metadata or {})
        if sid:
            meta.setdefault("session_id", sid)
        if proj:
            meta.setdefault("project", proj)
        if scope not in ("session", "project", "global"):
            # Without a resolved project a project-scoped memory would leak into
            # every project through the global bucket, so fall back to session.
            scope = "project" if proj else "session"
        meta["scope"] = scope
        meta["about"] = about if about in ("user", "agent") else "user"
        with memory_session() as mem:
            res = mem.add(
                text,
                user_id=user_id or DEFAULT_USER,
                run_id=sid or None,
                metadata=meta,
                # Agent notes are authored text: store verbatim instead of letting the
                # extractor rewrite them as "the user wants...".
                infer=meta.get("about") != "agent",
            )
        return _json({"ok": True, "session_id": sid or None, "project": proj or None, "scope": scope, "result": res})
    except Exception as exc:
        return _error(exc)


def search(query: str, user_id: str = "", limit: int = 5, scope: str = "auto", session: str = "", project: str = "", about: str = "") -> str:
    try:
        filters_list = _scopes_for(scope, project, session)
        if not filters_list:
            return _json({"ok": True, "scope": scope, "result": {"results": []}})
        collected = []
        with memory_session() as mem:
            for extra in filters_list:
                filters = {"user_id": user_id or DEFAULT_USER}
                filters.update(extra)
                if about in ("user", "agent"):
                    filters["about"] = about
                res = mem.search(query=query, filters=filters, limit=limit)
                collected.extend((res or {}).get("results") or [])
        return _json({"ok": True, "scope": scope, "result": {"results": _merge(collected, limit)}})
    except Exception as exc:
        return _error(exc)


def list_all(user_id: str = "", limit: int = 50, scope: str = "auto", session: str = "", project: str = "", about: str = "") -> str:
    try:
        filters_list = _scopes_for(scope, project, session)
        if not filters_list:
            return _json({"ok": True, "scope": scope, "result": {"results": []}})
        collected = []
        with memory_session() as mem:
            for extra in filters_list:
                filters = {"user_id": user_id or DEFAULT_USER}
                filters.update(extra)
                if about in ("user", "agent"):
                    filters["about"] = about
                res = mem.get_all(filters=filters, top_k=limit)
                collected.extend((res or {}).get("results") or [])
        collected.sort(key=lambda i: str(i.get("created_at") or ""), reverse=True)
        return _json({"ok": True, "scope": scope, "result": {"results": collected[:limit]}})
    except Exception as exc:
        return _error(exc)


def delete(memory_id: str) -> str:
    try:
        with memory_session() as mem:
            mem.delete(memory_id)
        return _json({"ok": True, "deleted": memory_id})
    except Exception as exc:
        return _error(exc)


def build_server():
    from mcp.server.mcpserver import MCPServer

    server = MCPServer(
        name="mem0",
        instructions=(
            "Long-term memory backed by mem0. Call memory_search before answering questions "
            "about the user, memory_add to store durable facts, memory_list to audit, and "
            "memory_delete to forget. Reuse the same user_id for the same person."
        ),
    )

    @server.tool()
    def memory_add(text: str, user_id: str = "", metadata: dict | None = None, session: str = "", project: str = "", scope: str = "", about: str = "") -> str:
        """Store a durable fact or preference about a user in long-term memory.

        Args:
            text: The fact to remember, written as a self-contained sentence.
            user_id: Owner of the memory; defaults to the configured user.
            metadata: Optional flat key/value tags stored next to the memory.
            session: Session id to tag the memory with; defaults to $DSH_SESSION_ID.
            project: Project tag; defaults to $MEM0_PROJECT or the current directory name.
            scope: Visibility. "global" for every project, "project" (default when a project is
                known) for every session of that project, "session" for this conversation only.
            about: Whose memory this is. "user" (default) for facts about the user, "agent" for the
                assistant's own notes, decisions, and working state.
        """
        return add(text, user_id, metadata, session, project, scope, about)

    @server.tool()
    def memory_search(query: str, user_id: str = "", limit: int = 5, scope: str = "auto", session: str = "", project: str = "", about: str = "") -> str:
        """Search stored memories relevant to a query.

        Args:
            query: Natural-language question or keywords.
            user_id: Owner of the memories; defaults to the configured user.
            limit: Maximum number of memories to return.
            scope: "auto" (default) reads this session + this project + global memories.
                "session", "project", "global" read one bucket; "all" means every session of
                THIS project plus global, never another project. To read another project,
                name it in `project`.
            session: Session id used by session-scoped reads; defaults to $DSH_SESSION_ID.
            project: Restrict to one project tag; omit to use the current project.
        """
        return search(query, user_id, limit, scope, session, project, about)

    @server.tool()
    def memory_list(user_id: str = "", limit: int = 50, scope: str = "auto", session: str = "", project: str = "", about: str = "") -> str:
        """List the most recent memories stored for a user.

        Args:
            user_id: Owner of the memories; defaults to the configured user.
            limit: Maximum number of memories to return.
            scope: "auto" (default) lists this session + this project + global memories.
                "session", "project", "global" list one bucket; "all" means every session of
                THIS project plus global, never another project. To read another project,
                name it in `project`.
            session: Session id used by session-scoped reads; defaults to $DSH_SESSION_ID.
            project: Restrict to one project tag; omit to use the current project.
            about: Filter by whose memory it is: "user" for facts about the user, "agent"
                for the assistant's own notes. Omit to list both.
        """
        return list_all(user_id, limit, scope, session, project, about)

    @server.tool()
    def memory_delete(memory_id: str) -> str:
        """Delete one memory by its id, as returned by memory_list or memory_search.

        Args:
            memory_id: The id of the memory to delete.
        """
        return delete(memory_id)

    return server



def _start_http_api() -> int:
    """Serve panel/list snapshots over loopback so the plugin never spawns a CLI.

    Runs inside this long-lived process: mem0 is already imported, the store
    lock is shared with tool calls, and there is no per-request interpreter
    start-up. Returns the bound port, or 0 when it could not bind.
    """
    import json as _json
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from urllib.parse import parse_qs, urlparse

    sys.modules.setdefault("mem0_mcp_server", sys.modules.get("__main__", sys.modules[__name__]))
    import mem0_cli as cli

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, fmt, *args):  # keep the MCP stdio channel clean
            return

        def _send(self, code: int, payload: dict) -> None:
            body = _json.dumps(payload, ensure_ascii=False).encode("utf-8")
            self.send_response(code)
            self.send_header("content-type", "application/json; charset=utf-8")
            self.send_header("content-length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            params = parse_qs(parsed.query)
            user = (params.get("user") or [DEFAULT_USER])[0]
            try:
                if parsed.path == "/health":
                    return self._send(200, {"ok": True, "pid": os.getpid()})
                if parsed.path == "/panel":
                    return self._send(200, cli.panel_payload(user))
                if parsed.path == "/list":
                    return self._send(200, cli.list_payload(
                        user,
                        (params.get("project") or [""])[0],
                        (params.get("scope") or ["all"])[0],
                        (params.get("about") or ["all"])[0],
                        (params.get("contains") or [""])[0],
                        int((params.get("limit") or ["200"])[0]),
                        (params.get("session") or [""])[0],
                    ))
                if parsed.path.startswith("/tools/"):
                    return self._send(404, {"ok": False, "error": "tool endpoints are POST"})
                return self._send(404, {"ok": False, "error": "unknown endpoint"})
            except Exception as exc:
                return self._send(500, {"ok": False, "error": type(exc).__name__ + ": " + str(exc)})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            try:
                length = int(self.headers.get("content-length", 0))
                body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
                payload = _json.loads(body)
            except Exception:
                payload = {}
            try:
                if parsed.path == "/delete":
                    ids = payload.get("ids") or []
                    if isinstance(ids, str):
                        ids = [ids]
                    deleted = 0
                    errors = []
                    with memory_session() as mem_inst:
                        for memory_id in ids:
                            try:
                                mem_inst.delete(memory_id)
                                deleted += 1
                            except ValueError:
                                # Already deleted or not found, idempotent success
                                deleted += 1
                            except Exception as exc:
                                errors.append(f"{memory_id}: {type(exc).__name__}: {exc}")
                    cli._purge_panel_cache(ids)
                    return self._send(200, {"ok": len(errors) == 0, "deleted": deleted, "errors": errors})
                if parsed.path == "/set":
                    mid = payload.get("id")
                    if not mid:
                        return self._send(400, {"ok": False, "error": "id required"})
                    md = {}
                    for k in ("project", "source", "scope", "about"):
                        if payload.get(k):
                            md[k] = payload[k]
                    text = payload.get("text")
                    with memory_session() as mem_inst:
                        res = mem_inst.update(mid, text=text or None, metadata=md or None)
                    patch = dict(md)
                    if text:
                        patch["memory"] = text
                    if patch:
                        cli._update_panel_cache({mid: patch})
                    return self._send(200, {"ok": True, "result": res})
                if parsed.path == "/tools/search":
                    return self._send(200, _json.loads(search(
                        str(payload.get("query") or ""),
                        str(payload.get("user_id") or ""),
                        int(payload.get("limit") or 5),
                        str(payload.get("scope") or "auto"),
                        str(payload.get("session") or ""),
                        str(payload.get("project") or ""),
                        str(payload.get("about") or ""),
                    )))
                if parsed.path == "/tools/list":
                    return self._send(200, _json.loads(list_all(
                        str(payload.get("user_id") or ""),
                        int(payload.get("limit") or 50),
                        str(payload.get("scope") or "auto"),
                        str(payload.get("session") or ""),
                        str(payload.get("project") or ""),
                        str(payload.get("about") or ""),
                    )))
                if parsed.path == "/tools/add":
                    return self._send(200, _json.loads(add(
                        str(payload.get("text") or ""),
                        str(payload.get("user_id") or ""),
                        payload.get("metadata") or None,
                        str(payload.get("session") or ""),
                        str(payload.get("project") or ""),
                        str(payload.get("scope") or ""),
                        str(payload.get("about") or ""),
                    )))
                if parsed.path == "/tools/delete":
                    return self._send(200, _json.loads(delete(str(payload.get("memory_id") or ""))))
                if parsed.path == "/batch":
                    ids = payload.get("ids") or []
                    if isinstance(ids, str):
                        ids = [ids]
                    action = payload.get("action") or "project"
                    if action in ("global", "project"):
                        promoted = 0
                        patches = {}
                        with memory_session() as mem_inst:
                            for mid in ids:
                                try:
                                    mem_inst.update(mid, metadata={"scope": action})
                                    promoted += 1
                                    patches[mid] = {"scope": action}
                                except Exception:
                                    pass
                        if patches:
                            cli._update_panel_cache(patches)
                        return self._send(200, {"ok": True, "promoted": promoted, "to": action})
                    return self._send(400, {"ok": False, "error": f"unsupported batch action: {action}"})
                return self._send(404, {"ok": False, "error": "unknown endpoint"})
            except Exception as exc:
                return self._send(500, {"ok": False, "error": type(exc).__name__ + ": " + str(exc)})

    base = int(os.environ.get("MEM0_HTTP_PORT", "8799"))
    for offset in range(0, 20):
        try:
            server = ThreadingHTTPServer(("127.0.0.1", base + offset), Handler)
        except OSError:
            continue
        threading.Thread(target=server.serve_forever, daemon=True, name="mem0-http").start()
        try:
            with open(os.path.join(ROOT, "data", "http-port.txt"), "w", encoding="utf-8") as fh:
                fh.write(str(base + offset))
        except OSError:
            pass
        return base + offset
    return 0


def _sweeper_loop() -> None:
    """Distill finished turns from recent sessions in a short-lived child process.

    Keeping the sweep out of this process means a stuck LLM call or a leaked
    Qdrant handle dies with the child instead of poisoning the server.
    """
    interval = int(os.environ.get("MEM0_SWEEP_INTERVAL", "45"))
    script = os.path.join(HERE, "mem0_autosave.py")
    while True:
        time.sleep(interval)
        try:
            subprocess.run(
                [sys.executable, script, "sweep", "--limit", "3"],
                cwd=ROOT,
                stdin=subprocess.DEVNULL,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                timeout=180,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
        except Exception:
            pass


if __name__ == "__main__":
    if os.environ.get("MEM0_HTTP", "1") != "0":
        try:
            _start_http_api()
        except Exception:
            pass
    if os.environ.get("MEM0_SWEEP", "1") != "0":
        threading.Thread(target=_sweeper_loop, daemon=True, name="mem0-sweeper").start()
    if os.environ.get("MEM0_HTTP_ONLY", "0") == "1":
        # Spawned by the plugin to serve tools + panel over loopback only.
        while True:
            time.sleep(3600)
    srv = build_server()
    transport = os.environ.get("MEM0_MCP_TRANSPORT", "stdio")
    if transport == "stdio":
        srv.run("stdio")
    else:
        srv.run(
            transport,
            host=os.environ.get("MEM0_MCP_HOST", "127.0.0.1"),
            port=int(os.environ.get("MEM0_MCP_PORT", "8799")),
        )