"""mem0 long-term memory for DeepSeek Harness (MCP stdio server + CLI)."""

from __future__ import annotations

import contextlib
import importlib
import json
import os
import re
import subprocess
import sys
import threading
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
_DEFAULT_ROOT = os.path.dirname(HERE)
ROOT = _DEFAULT_ROOT
PYLIBS = os.path.join(ROOT, "pylibs")

# The embeddable Python ignores the script directory on sys.path (python312._pth
# replaces it), so the sibling modules must be reachable explicitly.
if HERE not in sys.path:
    sys.path.insert(0, HERE)

# Directories inside pylibs that have to be importable, in order. `win32` and
# `win32/lib` are where pywin32 lands its modules when installed with --target.
_PYLIBS_DIRS = (PYLIBS, os.path.join(PYLIBS, "win32"), os.path.join(PYLIBS, "win32", "lib"))
_PYLIBS_DLL_DIR = os.path.join(PYLIBS, "pywin32_system32")

# DLL directories already handed to the loader.
#
# os.add_dll_directory returns a `_AddedDllDirectory` whose only attribute is
# `.path` - reading `.name` (as earlier code did) always yielded None, so the
# duplicate check never matched and every activation appended another handle.
# Registration is therefore tracked by an explicit set of paths; the handles are
# kept referenced separately because dropping them removes the directory.
_DLL_HANDLES = []
_DLL_DIRS = set()


def _register_dll_dir(path: str) -> bool:
    """Register a DLL search directory once; returns True when newly added."""
    if not os.path.isdir(path) or not hasattr(os, "add_dll_directory"):
        return False
    key = os.path.normcase(os.path.abspath(path))
    if key in _DLL_DIRS:
        return False
    try:
        _DLL_HANDLES.append(os.add_dll_directory(path))
    except OSError:
        return False
    _DLL_DIRS.add(key)
    return True


def _activate_pylibs() -> None:
    """Make <root>/pylibs importable, now and after it is created.

    The plugin installs mem0's packages into pylibs while this process is
    already running. At startup the directory often does not exist yet (a
    global zstandard is enough to boot the wiki backend, so nothing is
    installed), and the old code only touched sys.path when the directory was
    present - so a later switch to mem0 hit ModuleNotFoundError on
    `from mem0 import Memory`.

    Adding the paths unconditionally is harmless when they do not exist yet
    (the finder simply skips them) and means a package installed later is
    importable without restarting the service. Idempotent: repeated calls add
    neither paths nor DLL handles.
    """
    # Insert in reverse so the final order is PYLIBS, win32, win32/lib - the
    # most specific package location last, which is what --target produces.
    for extra in reversed(_PYLIBS_DIRS):
        if extra in sys.path:
            continue
        # index 1 keeps `server/` first: its own modules must always win.
        sys.path.insert(1, extra)
    # pywin32 ships native DLLs that its extension modules load at import time.
    _register_dll_dir(_PYLIBS_DLL_DIR)
    # A package may have been installed while an earlier import failed; drop the
    # cached negative results so the next import re-scans the new paths.
    importlib.invalidate_caches()


_activate_pylibs()


def data_dir() -> str:
    """Unified writable data/state directory.

    Priority: MEM0_STATE_DIR > MEM0_DATA_DIR > (monkeypatched ROOT/data) > <DSH_HOME>/mem0/data.
    """
    state_dir = str(os.environ.get("MEM0_STATE_DIR") or "").strip()
    if state_dir:
        return os.path.abspath(state_dir)
    data_env = str(os.environ.get("MEM0_DATA_DIR") or "").strip()
    if data_env:
        return os.path.abspath(data_env)
    if os.path.abspath(ROOT) != os.path.abspath(_DEFAULT_ROOT):
        return os.path.join(os.path.abspath(ROOT), "data")
    import dsh_llm
    return dsh_llm.resolve_data_dir(ROOT)


os.environ.setdefault("MEM0_DIR", os.path.join(data_dir(), "home"))
os.environ.setdefault("MEM0_TELEMETRY", "False")

CONFIG_PATH = os.path.join(HERE, "mem0_config.json")

# ---------------------------------------------------------------------------
# Storage backend switch.
#
# "wiki" (default) keeps every memory as one Markdown file under data/wiki and
# retrieves with SQLite FTS5 trigram: no embedder, no vector store, no lock.
# "mem0" keeps the original Qdrant + embedding pipeline for anyone who wants
# semantic recall. The choice is a config field (or MEM0_BACKEND) so switching
# back is one line, and both backends answer through the same functions below.
# ---------------------------------------------------------------------------

_DEFAULT_SETTINGS_PATH = os.path.join(_DEFAULT_ROOT, "data", "storage.json")
_SETTINGS_PATH = _DEFAULT_SETTINGS_PATH
_SETTINGS_LOCK = threading.RLock()


def _settings_path() -> str:
    if _SETTINGS_PATH != _DEFAULT_SETTINGS_PATH:
        return _SETTINGS_PATH
    return os.path.join(data_dir(), "storage.json")


def _storage_settings() -> dict:
    try:
        with open(_settings_path(), "r", encoding="utf-8") as fh:
            doc = json.load(fh)
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def hybrid_vector_enabled() -> bool:
    env = str(os.environ.get("MEM0_HYBRID_VECTOR", "") or "").strip().lower()
    if env in ("1", "true", "yes", "on"):
        return True
    if env in ("0", "false", "no", "off"):
        return False
    return bool(_storage_settings().get("hybridVector", False))


def storage_backend() -> str:
    """Resolve the active backend: env > saved setting > config file > wiki."""
    env = str(os.environ.get("MEM0_BACKEND", "")).strip().lower()
    if env in ("wiki", "mem0"):
        return env
    saved = str(_storage_settings().get("backend") or "").strip().lower()
    if saved in ("wiki", "mem0"):
        return saved
    try:
        with open(CONFIG_PATH, "r", encoding="utf-8") as fh:
            cfg = json.load(fh)
        value = str((cfg.get("storage") or {}).get("backend") or "").strip().lower()
        if value in ("wiki", "mem0"):
            return value
    except (OSError, ValueError):
        pass
    return "wiki"


def save_storage_settings(backend: str | None = None, hybrid_vector: bool | None = None) -> dict:
    """Persist backend and/or hybridVector settings (no restart needed)."""
    clean_backend = None
    if backend is not None and str(backend).strip() != "":
        clean_backend = str(backend).strip().lower()
        if clean_backend not in ("wiki", "mem0"):
            return {"ok": False, "error": "backend must be wiki or mem0"}
    if clean_backend is None and hybrid_vector is None:
        return {"ok": False, "error": "backend must be wiki or mem0"}
    spath = _settings_path()
    try:
        with _SETTINGS_LOCK:
            os.makedirs(os.path.dirname(spath), exist_ok=True)
            current = _storage_settings()
            if clean_backend is not None:
                current["backend"] = clean_backend
            if hybrid_vector is not None:
                current["hybridVector"] = bool(hybrid_vector)
            tmp = f"{spath}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(current, fh, ensure_ascii=False, indent=1)
            os.replace(tmp, spath)
    except OSError as exc:
        return {"ok": False, "error": str(exc)}
    saved_backend = clean_backend if clean_backend is not None else str(_storage_settings().get("backend") or storage_backend())
    return {"ok": True, "backend": saved_backend, "hybridVector": hybrid_vector_enabled()}


def save_storage_backend(backend: str) -> dict:
    """Persist the backend choice for the next call (no restart needed)."""
    return save_storage_settings(backend=backend)


_SCHEMA_READY = {"done": False}


def _ensure_schema_once() -> None:
    """Write SCHEMA.md the first time the wiki backend is actually used."""
    if _SCHEMA_READY["done"]:
        return
    _SCHEMA_READY["done"] = True
    try:
        if storage_backend() == "wiki":
            _wiki().write_schema()
    except Exception:
        pass


def _wiki():
    """Lazy import: the mem0 backend must still work if this module is absent."""
    import mem0_wiki
    _ensure_schema_once()
    return mem0_wiki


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
    if not name:
        return ""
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

    cfg["history_db_path"] = os.path.join(data_dir(), "history.db")
    vs = cfg.get("vector_store", {}).get("config", {})
    if str(vs.get("path", "")).startswith("./"):
        rel = vs["path"][2:]
        if rel.startswith("data/") or rel.startswith("data\\"):
            vs["path"] = os.path.join(data_dir(), rel[5:])
        else:
            vs["path"] = os.path.join(ROOT, rel)
    return cfg


_STORE_LOCK = threading.RLock()
_PERSISTENT_MODE = os.environ.get("MEM0_HTTP_ONLY", "0") == "1" or os.environ.get("MEM0_PERSIST_STORE", "0") == "1"
_MEM_SINGLETON = None
_MEM_SIG = None
_MEM_LAST_USED = 0.0
_IDLE_RELEASE_SEC = float(os.environ.get("MEM0_IDLE_RELEASE_SEC", "300"))

# Short-lived query vector cache: (model, base_url, text) -> (expires_at, vector)
_EMBED_CACHE: dict[tuple[str, str, str], tuple[float, list]] = {}
_EMBED_CACHE_TTL = 60.0
_EMBED_CACHE_MAX = 128


def _config_signature() -> tuple:
    """Detect config/model/credential changes so a singleton refreshes seamlessly."""
    home = _dsh_home()
    profile = os.environ.get("DSH_PROFILE", "desktop")
    paths = (
        CONFIG_PATH,
        os.path.join(home, "profiles", profile, "cordis.patch.yml"),
        os.path.join(home, ".credentials.yaml"),
        os.path.join(data_dir(), "embed-route.json"),
        _embed_config_path(),
    )
    mtimes = []
    for item in paths:
        try:
            mtimes.append(os.path.getmtime(item))
        except OSError:
            mtimes.append(0.0)
    env_sig = tuple(
        os.environ.get(k, "")
        for k in ("MEM0_LLM_PROVIDER", "MEM0_LLM_MODEL", "MEM0_LLM_BASE_URL",
                  "MEM0_EMBED_MODEL", "MEM0_EMBED_BASE_URL", "MEM0_EMBED_PROVIDER")
    )
    return tuple(mtimes) + env_sig


def _close_mem(mem) -> None:
    if mem is None:
        return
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


def release_persistent_store() -> bool:
    """Release any held Qdrant handle so an external CLI/backfill can take the lock."""
    global _MEM_SINGLETON, _MEM_SIG
    with _STORE_LOCK:
        if _MEM_SINGLETON is None:
            return False
        _close_mem(_MEM_SINGLETON)
        _MEM_SINGLETON = None
        _MEM_SIG = None
        return True


def _ask_http_release_lock() -> None:
    try:
        import urllib.request
        port_file = os.path.join(data_dir(), "http-port.txt")
        with open(port_file, "r", encoding="utf-8") as fh:
            port = int(fh.read().strip())
        headers = {"content-type": "application/json"}
        token_file = os.path.join(data_dir(), "http-token.txt")
        try:
            with open(token_file, "r", encoding="utf-8") as tfh:
                tok = tfh.read().strip()
                if tok:
                    headers["X-Mem0-Token"] = tok
        except OSError:
            pass
        req = urllib.request.Request(
            f"http://127.0.0.1:{port}/admin/release",
            data=b"{}",
            headers=headers,
            method="POST",
        )
        with urllib.request.urlopen(req, timeout=1.5) as resp:
            resp.read()
    except Exception:
        pass


def _is_embed_route_error(exc: Exception) -> bool:
    name = type(exc).__name__
    msg = str(exc).lower()
    if name in ("PermissionDeniedError", "NotFoundError", "AuthenticationError",
                "APIConnectionError", "APITimeoutError", "InternalServerError"):
        return True
    # A chat-only gateway answers an embeddings call with 501 "not implemented"
    # (or 400/422 "unsupported"), so the route must be retried elsewhere too.
    tokens = (
        "403", "404", "501", "not implemented", "not_implemented",
        "not available", "model name is invalid", "does not exist",
        "does not support", "unsupported", "permission", "connection",
    )
    return any(tok in msg for tok in tokens)


def _wrap_embedder(mem) -> None:
    """Add a TTL vector cache + automatic cross-provider fallback."""
    emb = getattr(mem, "embedding_model", None)
    if emb is None or getattr(emb, "_dsh_wrapped", False):
        return
    orig_embed = emb.embed
    orig_batch = getattr(emb, "embed_batch", None)

    def _try_fallback(exc: Exception) -> bool:
        import dsh_llm
        from openai import OpenAI
        model = str(getattr(emb.config, "model", "") or "bge-m3")
        cur_base = str(getattr(emb.config, "openai_base_url", "") or "")
        attempts: list[str] = []
        for pkey, base_url, api_key in dsh_llm.embedder_candidates(model):
            if base_url == cur_base:
                continue
            attempts.append(pkey)
            try:
                probe = OpenAI(api_key=api_key, base_url=base_url)
                kwargs = {"input": ["ok"], "model": model, "encoding_format": "float"}
                if getattr(emb, "_pass_dimensions_to_api", False):
                    kwargs["dimensions"] = emb.config.embedding_dims
                probe.embeddings.create(**kwargs)
                emb.config.openai_base_url = base_url
                emb.config.api_key = api_key
                emb.client = probe
                dsh_llm.remember_embed_provider(model, pkey, base_url)
                return True
            except Exception:
                continue
        emb._dsh_last_attempts = attempts
        return False

    def cached_embed(text, memory_action=None):
        norm = str(text).replace("\n", " ")
        model = str(getattr(emb.config, "model", "") or "")
        base = str(getattr(emb.config, "openai_base_url", "") or "")
        key = (model, base, norm)
        now = time.monotonic()
        hit = _EMBED_CACHE.get(key)
        if hit and hit[0] > now:
            return hit[1]
        try:
            vec = orig_embed(text, memory_action)
        except Exception as exc:
            if not _is_embed_route_error(exc):
                raise
            if not _try_fallback(exc):
                tried = getattr(emb, "_dsh_last_attempts", [])
                hint = (" tried: " + ", ".join(tried)) if tried else \
                    " no alternative provider is configured; set MEM0_EMBED_BASE_URL and MEM0_EMBED_API_KEY to an embeddings-capable endpoint"
                raise RuntimeError("embeddings endpoint unusable (" + type(exc).__name__ + "): " + str(exc) + " |" + hint) from exc
            base = str(getattr(emb.config, "openai_base_url", "") or "")
            key = (model, base, norm)
            vec = emb.client.embeddings.create(
                input=[norm],
                model=emb.config.model,
                encoding_format="float",
                **({"dimensions": emb.config.embedding_dims} if getattr(emb, "_pass_dimensions_to_api", False) else {}),
            ).data[0].embedding
        if len(_EMBED_CACHE) >= _EMBED_CACHE_MAX:
            oldest = min(_EMBED_CACHE.items(), key=lambda kv: kv[1][0])[0]
            _EMBED_CACHE.pop(oldest, None)
        _EMBED_CACHE[key] = (now + _EMBED_CACHE_TTL, vec)
        return vec

    def wrapped_batch(texts, memory_action="add"):
        try:
            return orig_batch(texts, memory_action)
        except Exception as exc:
            if not _is_embed_route_error(exc):
                raise
            if not _try_fallback(exc):
                tried = getattr(emb, "_dsh_last_attempts", [])
                hint = (" tried: " + ", ".join(tried)) if tried else \
                    " no alternative provider is configured; set MEM0_EMBED_BASE_URL and MEM0_EMBED_API_KEY to an embeddings-capable endpoint"
                raise RuntimeError("embeddings endpoint unusable (" + type(exc).__name__ + "): " + str(exc) + " |" + hint) from exc
            clean = [str(t).replace("\n", " ") for t in texts]
            kwargs = {"input": clean, "model": emb.config.model, "encoding_format": "float"}
            if getattr(emb, "_pass_dimensions_to_api", False):
                kwargs["dimensions"] = emb.config.embedding_dims
            resp = emb.client.embeddings.create(**kwargs)
            return [item.embedding for item in sorted(resp.data, key=lambda x: x.index)]

    emb.embed = cached_embed
    if orig_batch is not None:
        emb.embed_batch = wrapped_batch
    emb._dsh_wrapped = True


@contextlib.contextmanager
def memory_session(attempts: int = 14):
    """Provide a Mem0 Memory handle, reusing a singleton in the long-lived server."""
    global _MEM_SINGLETON, _MEM_SIG, _MEM_LAST_USED
    # The plugin may have installed mem0 into pylibs after this process booted
    # (switching backends does that). Re-activate the paths before importing so
    # a package that appeared at runtime is found.
    _activate_pylibs()
    from mem0 import Memory

    with _STORE_LOCK:
        sig = _config_signature()
        if _PERSISTENT_MODE and _MEM_SINGLETON is not None:
            if sig == _MEM_SIG:
                _MEM_LAST_USED = time.monotonic()
                yield _MEM_SINGLETON
                _MEM_LAST_USED = time.monotonic()
                return
            _close_mem(_MEM_SINGLETON)
            _MEM_SINGLETON = None
            _MEM_SIG = None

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
                if not _PERSISTENT_MODE and attempt == 0:
                    _ask_http_release_lock()
                    time.sleep(0.05)
                    continue
                time.sleep(min(0.4 * (attempt + 1), 5.0))
        if mem is None:
            raise last if last else RuntimeError("mem0 store unavailable")
        _wrap_embedder(mem)

        if _PERSISTENT_MODE:
            _MEM_SINGLETON = mem
            _MEM_SIG = sig
            _MEM_LAST_USED = time.monotonic()
            yield mem
            _MEM_LAST_USED = time.monotonic()
            return

        try:
            yield mem
        finally:
            _close_mem(mem)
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
    # Session ids are opaque, but they are also used to build a file path:
    # never let a caller-supplied value escape the projcache directory.
    if any(ch in session_id for ch in "/\\\x00:") or ".." in session_id:
        return ""
    path = os.path.join(_dsh_home(), "storages", "session_projcache", "sessions", f"{session_id}.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            payload = json.load(fh) or {}
        record = payload.get("record") or {}
        return str((record.get("identity") or {}).get("cwd") or "")
    except (OSError, ValueError):
        return ""


def _cwd_for_session(session_id: str) -> str:
    """The workspace a session belongs to, from any available record.

    Three sources, in order of freshness: DSH's per-session projection cache,
    the live marker (only when it names this session), and finally the session
    log header - which is the only one that still knows a historical session.
    """
    cwd = _cwd_from_projcache(session_id)
    if cwd:
        return cwd
    live = _live_state()
    if str(live.get("session") or "") == str(session_id or ""):
        return str(live.get("cwd") or "")
    try:
        import mem0_cli
        index = mem0_cli._session_index()
        info = index.get(str(session_id))
        if info:
            return mem0_cli._header_cwd(info["path"])
    except Exception:
        pass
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
        # The session filter must NOT be added here: with it the result was
        # identical to "auto" and other sessions of the same project were
        # invisible, which contradicts the documented contract. A bare
        # {"project": proj} matches session-level rows too, because every
        # memory carries its project tag regardless of scope.
        filters = [{"scope": "global"}]
        if proj:
            filters.append({"project": proj})
        return filters
    if scope == "session":
        if not sid:
            return []
        session_filter = {"scope": "session", "session_id": sid}
        # A session memory belongs to one project; never let an explicit
        # session id from another project pull that project's rows in.
        if proj:
            session_filter["project"] = proj
        return [session_filter]
    if scope == "project":
        return [{"scope": "project", "project": proj}] if proj else []
    if scope == "global":
        return [{"scope": "global"}]
    filters = [{"scope": "global"}]
    if proj:
        filters.append({"scope": "project", "project": proj})
    if sid:
        session_filter = {"scope": "session", "session_id": sid}
        if proj:
            session_filter["project"] = proj
        filters.append(session_filter)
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


def _text_hash(text: str) -> str:
    import hashlib
    return hashlib.md5(str(text).encode("utf-8")).hexdigest()


def _find_existing(mem, user_id: str, text: str):
    """Return the memory already storing exactly this text, if any."""
    try:
        res = mem.get_all(filters={"user_id": user_id, "hash": _text_hash(text)}, top_k=5)
    except Exception:
        return None
    for row in (res or {}).get("results") or []:
        if str(row.get("memory") or "") == str(text):
            return row
    return None


_VOLATILE_META = {
    "data", "hash", "created_at", "updated_at", "text_lemmatized",
    "user_id", "agent_id", "actor_id", "role", "attributed_to",
    "expiration_date", "linked_memory_ids",
}


def _protected_snapshot(mem, user_id: str) -> dict:
    """Ids of curated (project/global) memories, captured before an inference write."""
    snapshot = {}
    for scope_name in ("project", "global"):
        try:
            res = mem.get_all(filters={"user_id": user_id, "scope": scope_name}, top_k=1000)
        except Exception:
            continue
        for row in (res or {}).get("results") or []:
            snapshot[str(row.get("id"))] = {
                "memory": str(row.get("memory") or ""),
                "metadata": {k: v for k, v in (row.get("metadata") or {}).items() if k not in _VOLATILE_META},
            }
    return snapshot


def _restore_protected(mem, user_id: str, before: dict) -> int:
    """Re-create curated memories an inference write removed, verbatim (no inference)."""
    if not before:
        return 0
    alive = set()
    for scope_name in ("project", "global"):
        try:
            res = mem.get_all(filters={"user_id": user_id, "scope": scope_name}, top_k=1000)
        except Exception:
            continue
        for row in (res or {}).get("results") or []:
            alive.add(str(row.get("id")))
    restored = 0
    for memory_id, entry in before.items():
        if memory_id in alive or not entry.get("memory"):
            continue
        meta = dict(entry.get("metadata") or {})
        try:
            mem.add(
                entry["memory"],
                user_id=user_id,
                run_id=str(meta.get("session_id") or "") or None,
                metadata=meta,
                infer=False,
            )
            restored += 1
        except Exception:
            pass
    return restored


def add(text, user_id: str = "", metadata: dict | None = None, session: str = "", project: str = "", scope: str = "", about: str = "", auto: bool = False) -> str:
    if storage_backend() == "wiki":
        return _wiki_add(text, metadata, session, project, scope, about, auto)
    try:
        # Same rule as the wiki backend, so a memory cannot land in a different
        # project depending on which store happens to be active.
        scope, proj, sid = resolve_write_scope(scope, project, session)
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
        # Shared cleanup: a global memory keeps no project, exactly as the wiki
        # backend enforces inside write_memory.
        meta = normalize_metadata(meta)
        if meta["scope"] == "global":
            proj = ""
        with memory_session() as mem:
            # Only the background distiller is allowed to rewrite or replace
            # existing memories. Everything a person writes is stored verbatim,
            # so promotion and hand-written facts can never be deleted by it.
            infer = auto and meta.get("about") != "agent"
            if not infer and isinstance(text, str):
                existing = _find_existing(mem, user_id or DEFAULT_USER, text)
                if existing is not None:
                    return _json({"ok": True, "deduplicated": True, "session_id": sid or None,
                                  "project": proj or None, "scope": scope,
                                  "result": {"results": [existing]}})
            res = mem.add(
                text,
                user_id=user_id or DEFAULT_USER,
                run_id=sid or None,
                metadata=meta,
                infer=infer,
            )
        return _json({"ok": True, "session_id": sid or None, "project": proj or None, "scope": scope, "result": res})
    except Exception as exc:
        return _error(exc)


def resolve_write_scope(scope: str, project: str, session: str) -> tuple[str, str, str]:
    """Decide (scope, project, session) for a write, identically for both backends.

    Rules, in the order a caller can express them:

    - ``session``: follow the session's own workspace. A caller-named project is
      ignored, because a session memory belongs to the session's project.
    - ``project``: honour an explicit project; fall back to the active project.
    - ``global``: no project at all, so the row cannot surface in per-project
      views.
    - scope omitted (""): when a session was *explicitly* supplied and no
      project was named, derive the project from that session. This is the
      historical case: writing into an old conversation must not be filed under
      whichever project happens to be active now.
    """
    sid = current_session(session)
    explicit_project = str(project or "").strip()
    proj = current_project(project)
    wanted = str(scope or "").strip()

    if wanted == "session":
        own = _project_name(_cwd_for_session(sid)) if sid else ""
        return "session", (own or proj), sid
    if wanted == "global":
        return "global", "", sid
    if wanted == "project":
        return "project", proj, sid
    # Scope omitted: a session id that the caller passed wins over the active
    # project, but only when no project was named explicitly.
    if session and sid and not explicit_project:
        own = _project_name(_cwd_for_session(sid))
        if own:
            return ("project" if own else "session"), own, sid
    return (("project" if proj else "session"), proj, sid)


def normalize_metadata(meta: dict) -> dict:
    """Final metadata cleanup shared by both backends.

    A global memory carries no project: keeping one makes it show up in
    per-project views that filter on the project field.
    """
    out = dict(meta or {})
    if str(out.get("scope") or "") == "global":
        out["project"] = ""
    return out


def _resolve_scope_patch(memory_id: str, patch: dict | None, existing_meta: dict | None = None) -> dict:
    """Normalise a metadata patch that moves a memory between scopes.

    Both backends must agree on where a promoted memory lands:
    * ``global`` memories carry no project (otherwise they leak back into the
      per-project listings);
    * a promotion to ``project`` needs a project tag, or the wiki backend
      silently downgrades the memory to ``session`` (and mem0 hides it under an
      empty project). Keep an existing tag, else use the session's own
      workspace, the active project, or the neutral ``default`` bucket.
    """
    out = dict(patch or {})
    existing = existing_meta or {}
    wanted = str(out.get("scope") or "").strip()
    if not wanted:
        return out
    if wanted not in ("session", "project", "global"):
        out.pop("scope", None)
        return out
    if "about" in out and str(out.get("about") or "") not in ("user", "agent"):
        out.pop("about", None)
    project = str(out.get("project") or "").strip() or str(existing.get("project") or "").strip()
    session = str(
        out.get("session_id") or out.get("session")
        or existing.get("session_id") or existing.get("session") or ""
    ).strip()
    if wanted == "global":
        out["project"] = ""
        return out
    if wanted == "project" and not project:
        own = _project_name(_cwd_for_session(session)) if session else ""
        out["project"] = own or current_project() or "default"
    elif wanted == "session" and not project:
        own = _project_name(_cwd_for_session(session)) if session else ""
        out["project"] = own or current_project() or ""
    return out


def _wiki_clear_project(wiki, stored: dict) -> dict:
    """Make sure a global wiki memory carries no project tag.

    ``mem0_wiki.update_memory`` skips empty patch values, so a scope change to
    ``global`` used to leave the old project in the frontmatter and index.
    Rewrite that one page (and refresh the index) when it still has a project.
    This is a no-op when update_memory already cleared it.
    """
    meta = dict(stored.get("meta") or {})
    if str(meta.get("scope") or "") != "global" or not str(meta.get("project") or ""):
        return stored
    path = str(stored.get("path") or "")
    if not path or not os.path.isfile(path):
        return stored
    meta["project"] = ""
    lock = getattr(wiki, "_WRITE_LOCK", None)
    cm = lock if lock is not None else contextlib.nullcontext()
    try:
        with cm:
            content = wiki.render_markdown(meta, stored.get("body") or "")
            writer = getattr(wiki, "_atomic_write", None)
            if callable(writer):
                writer(path, content)
            else:
                tmp = f"{path}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp"
                with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
                    fh.write(content)
                os.replace(tmp, path)
        try:
            wiki.sync_index(force=True)
        except Exception:
            pass
    except OSError:
        return stored
    refreshed = dict(stored)
    refreshed["meta"] = meta
    return refreshed


def _wiki_patch(memory_id: str, text: str | None = None, patch: dict | None = None):
    """Update a wiki memory, resolving scope changes consistently."""
    wiki = _wiki()
    current = wiki.read_memory(str(memory_id))
    if current is None:
        return None
    clean = _resolve_scope_patch(str(memory_id), patch, current.get("meta") or {})
    stored = wiki.update_memory(str(memory_id), text=text, patch=clean or None)
    if stored is None:
        return None
    return _wiki_clear_project(wiki, stored)


def _dsh_settings() -> dict:
    try:
        with open(os.path.join(_dsh_home(), "mem0", "settings.json"), "r", encoding="utf-8") as fh:
            doc = json.load(fh) or {}
        return doc if isinstance(doc, dict) else {}
    except (OSError, ValueError):
        return {}


def _wiki_distill_enabled() -> bool:
    env = str(os.environ.get("MEM0_WIKI_DISTILL", "") or "").strip().lower()
    if env in ("0", "false", "no", "off"):
        return False
    if env in ("1", "true", "yes", "on"):
        return True
    val = _dsh_settings().get("wikiDistill", True)
    return True if val is None else bool(val)


def _wiki_reconcile_enabled() -> bool:
    env = str(os.environ.get("MEM0_WIKI_RECONCILE", "") or "").strip().lower()
    if env in ("0", "false", "no", "off"):
        return False
    if env in ("1", "true", "yes", "on"):
        return True
    val = _dsh_settings().get("wikiReconcile", True)
    return True if val is None else bool(val)


def _wiki_topics():
    import wiki_topics
    return wiki_topics


def _parse_distill_json(text: str) -> dict | None:
    raw = str(text or "").strip()
    if not raw:
        return None
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw).strip()
    try:
        doc = json.loads(raw)
        return doc if isinstance(doc, dict) else None
    except ValueError:
        pass
    m = re.search(r"\{[\s\S]*\}", raw)
    if m:
        try:
            doc = json.loads(m.group(0))
            return doc if isinstance(doc, dict) else None
        except ValueError:
            return None
    return None


def _distill_turn_to_facts(messages) -> list[dict] | None:
    """Extract up to 3 durable facts + tags from a turn via OpenAI chat completion.

    Returns None when disabled, unconfigured, or on error (caller falls back to raw turn);
    returns [] when the LLM determines the turn is pure chitchat / not worth storing.
    """
    if not _wiki_distill_enabled() or not isinstance(messages, list) or not messages:
        return None
    try:
        import dsh_llm
        cfg = (dsh_llm.llm_config() or {}).get("config") or {}
    except Exception:
        return None
    api_key = str(cfg.get("api_key") or "").strip()
    if not api_key:
        return None
    base_url = str(cfg.get("openai_base_url") or "").strip() or None
    model = str(cfg.get("model") or "gpt-4o-mini").strip()

    lines = []
    for msg in messages:
        if not isinstance(msg, dict):
            lines.append(str(msg))
            continue
        role = str(msg.get("role") or "user")
        content = msg.get("content")
        if isinstance(content, list):
            content = "\n".join(
                str(p.get("text") or "") for p in content
                if isinstance(p, dict) and p.get("type") == "text"
            )
        lines.append(f"{role}: {str(content or '').strip()}")
    turn_text = "\n\n".join(lines).strip()
    if not turn_text:
        return []

    sys_prompt = (
        "你是长期记忆提炼助手。从下面的一轮对话中提取最多 3 条值得长期记住的独立事实。\n"
        "规则：\n"
        "1. 全部用简体中文书写，保留专有名词、路径、命令的原始写法；每条只表达一个独立事实。\n"
        "2. 只记录用户本人信息、环境与工具链、明确决定与偏好、双方约定（about=\"user\"），"
        "或助手自己的重要工作笔记/结论（about=\"agent\"）。\n"
        "3. 忽略纯闲聊、寒暄、一次性指令（如'跑测试'）、通用知识讲解；若没有值得保存的内容，返回空数组 []。\n"
        "4. 每条附带 1-3 个简短中文或英文标签 tags。\n"
        "5. 严格输出 JSON：{\"facts\": [{\"text\": \"...\", \"tags\": [\"...\"], \"about\": \"user\"}]}"
    )
    try:
        # Keep max_tokens >= 4096 so thinking/reasoning models do not exhaust the budget before emitting JSON.
        eff_max_tokens = max(int(cfg.get("max_tokens") or 0), 4096)
        req_msgs = [
            {"role": "system", "content": sys_prompt},
            {"role": "user", "content": turn_text[:4500]},
        ]
        raw = _wiki().openai_chat_completion(
            base_url, api_key, model, req_msgs,
            temperature=0.1, max_tokens=eff_max_tokens, timeout=25.0, json_mode=True,
        ) or ""
    except Exception:
        return None

    parsed = _parse_distill_json(raw)
    if parsed is None or not isinstance(parsed.get("facts"), list):
        return None
    out: list[dict] = []
    for item in parsed["facts"][:3]:
        if not isinstance(item, dict):
            continue
        fact_text = str(item.get("text") or "").strip()
        if not fact_text:
            continue
        fact_about = str(item.get("about") or "user").strip().lower()
        if fact_about not in ("user", "agent"):
            fact_about = "user"
        raw_tags = item.get("tags") or []
        if isinstance(raw_tags, str):
            raw_tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
        tags = []
        if isinstance(raw_tags, list):
            for t in raw_tags:
                st = str(t or "").strip()[:32]
                if st and st not in tags:
                    tags.append(st)
                if len(tags) >= 3:
                    break
        out.append({"text": fact_text, "tags": tags, "about": fact_about})
    return out


def _wiki_add(text, metadata, session, project, scope, about, auto) -> str:
    """Store a memory as a Markdown page. Same contract as add()."""
    try:
        wiki = _wiki()
        # One shared rule for both backends (see resolve_write_scope):
        # session follows its session, project honours the caller, global has no
        # project, and an omitted scope derives from an explicitly named
        # session rather than from whichever project is active.
        resolved_scope, proj, sid = resolve_write_scope(scope, project, session)
        scope = resolved_scope
        meta = dict(metadata or {})
        base_tags = meta.get("tags")
        if isinstance(base_tags, str):
            base_tags = [t.strip() for t in base_tags.split(",") if t.strip()]
        elif isinstance(base_tags, list):
            base_tags = [str(t).strip() for t in base_tags if str(t).strip()]
        else:
            base_tags = []
        if auto and isinstance(text, list):
            distilled = _distill_turn_to_facts(text)
            if distilled is not None:
                if len(distilled) == 0:
                    return _json({
                        "ok": True, "distilled": True, "skipped": True,
                        "session_id": sid or None, "project": proj or None,
                        "scope": scope, "result": {"results": []},
                    })
                stored_items = []
                for fact in distilled:
                    f_text = fact["text"]
                    f_about = fact.get("about") if fact.get("about") in ("user", "agent") else (about if about in ("user", "agent") else "user")
                    existing = wiki.find_by_text(f_text, sid, proj, about=f_about)
                    if existing is not None:
                        stored_items.append(_wiki_item(existing))
                        continue
                    f_tags = list(dict.fromkeys([str(t).strip() for t in (fact.get("tags") or []) + base_tags if str(t).strip()]))
                    f_extra = {"source": str(meta.get("source") or "")}
                    if meta.get("turn") not in (None, ""):
                        f_extra["turn"] = str(meta.get("turn"))
                    if f_tags:
                        f_extra["tags"] = f_tags
                    rec = _wiki_topics().reconcile_and_write(
                        f_text,
                        scope=scope or ("project" if proj else "session"),
                        project=proj,
                        session=sid,
                        about=f_about,
                        source=str(meta.get("source") or ""),
                        tags=f_tags,
                        extra=f_extra,
                        enabled=_wiki_reconcile_enabled(),
                    )
                    if rec.get("stored") is not None:
                        stored_items.append(_wiki_item(rec["stored"]))
                # If an earlier timeout wrote a raw fallback snapshot for this same turn,
                # remove that temporary raw snapshot now that structured facts exist.
                if stored_items and (scope or "") == "session" and sid and meta.get("turn") not in (None, ""):
                    old_raw = wiki.find_by_turn_raw(sid, proj, str(meta.get("turn")))
                    if old_raw is not None:
                        wiki.delete_memory(str(old_raw["id"]))
                return _json({
                    "ok": True, "distilled": True,
                    "session_id": sid or None, "project": proj or None,
                    "scope": scope, "result": {"results": stored_items},
                })
        body = text
        # mem0 accepts a message list; the wiki stores the distilled sentence,
        # so flatten a conversation into readable 'user / assistant' lines.
        if isinstance(text, list):
            lines = []
            for message in text:
                if not isinstance(message, dict):
                    lines.append(str(message))
                    continue
                role = str(message.get("role") or "")
                content = message.get("content")
                if isinstance(content, list):
                    content = "\n".join(
                        str(part.get("text") or "")
                        for part in content
                        if isinstance(part, dict) and part.get("type") == "text"
                    )
                label = {"user": "用户", "assistant": "助手", "system": "系统"}.get(role, role or "消息")
                lines.append("**" + label + "**：" + str(content or "").strip())
            body = "\n\n".join(lines)
        extra = {"source": str(meta.get("source") or "")}
        if meta.get("turn") not in (None, ""):
            # Keep the source turn on the page so provenance survives even when
            # the transcript index is rebuilt from scratch.
            extra["turn"] = str(meta.get("turn"))
        if base_tags:
            extra["tags"] = base_tags
        # Always deduplicate exact-body writes (both manual and auto fallback) so a
        # retried or open turn never creates multiple identical Markdown files.
        existing = wiki.find_by_text(body, sid, proj, about=about)
        if existing is not None:
            return _json({"ok": True, "deduplicated": True, "session_id": sid or None,
                          "project": proj or None, "scope": existing["meta"].get("scope"),
                          "result": {"results": [_wiki_item(existing)]}})
        # For auto-captured raw turn snapshots in the same (session, turn), update
        # the previous open-turn snapshot in place instead of creating a second file.
        eff_scope = scope or ("project" if proj else "session")
        if auto and eff_scope == "session" and sid and meta.get("turn") not in (None, "") and str(body).lstrip().startswith("**用户**："):
            prev_raw = wiki.find_by_turn_raw(sid, proj, str(meta.get("turn")), about=about or "user")
            if prev_raw is not None:
                updated = wiki.update_memory(str(prev_raw["id"]), text=body, patch={"tags": base_tags} if base_tags else None)
                if updated is not None:
                    return _json({"ok": True, "updated": True, "session_id": sid or None,
                                  "project": proj or None, "scope": updated["meta"].get("scope"),
                                  "result": {"results": [_wiki_item(updated)]}})
        stored = wiki.write_memory(
            body,
            scope=eff_scope,
            project=proj,
            session=sid,
            about=about,
            source=str(meta.get("source") or ""),
            extra=extra,
        )
        return _json({"ok": True, "session_id": sid or None, "project": proj or None,
                      "scope": stored["meta"].get("scope"),
                      "result": {"results": [_wiki_item(stored)]}})
    except Exception as exc:
        return _error(exc)


def _wiki_item(stored: dict) -> dict:
    meta = stored.get("meta") or {}
    metadata = {
        "scope": meta.get("scope"),
        "project": meta.get("project") or "",
        "session_id": meta.get("session") or "",
        "about": meta.get("about") or "user",
        "source": meta.get("source") or "",
    }
    if meta.get("turn") not in (None, ""):
        metadata["turn"] = str(meta.get("turn"))
    tags = meta.get("tags")
    if isinstance(tags, list) and tags:
        metadata["tags"] = [str(t) for t in tags if str(t).strip()]
    return {
        "id": stored.get("id"),
        "memory": stored.get("body"),
        "created_at": meta.get("created_at"),
        "updated_at": meta.get("updated_at"),
        "path": stored.get("path"),
        "metadata": metadata,
    }


_DEFAULT_EMBED_CONFIG_PATH = os.path.join(_DEFAULT_ROOT, "data", "embed-config.json")
EMBED_CONFIG_PATH = _DEFAULT_EMBED_CONFIG_PATH


def _embed_config_path() -> str:
    if EMBED_CONFIG_PATH != _DEFAULT_EMBED_CONFIG_PATH:
        return EMBED_CONFIG_PATH
    return os.path.join(data_dir(), "embed-config.json")


def _mask_key(value: str) -> str:
    text = str(value or "")
    return "" if not text else ("***" + text[-4:] if len(text) > 4 else "***")


def _probe_embedding(base_url: str, api_key: str, model: str) -> dict:
    if not base_url:
        return {"ok": False, "error": "base URL is empty"}
    try:
        vecs = _wiki().openai_embeddings(base_url, api_key or "none", model, ["ok"], timeout=8.0)
        if not vecs or not vecs[0]:
            return {"ok": False, "error": "empty embedding vector"}
        return {"ok": True, "dims": len(vecs[0])}
    except Exception as exc:
        return {"ok": False, "error": (type(exc).__name__ + ": " + str(exc))[:220]}


def embed_status(force_probe: bool = False) -> dict:
    import dsh_llm
    saved = dsh_llm.saved_embed_config()
    model = str(saved.get("model") or os.environ.get("MEM0_EMBED_MODEL", "bge-m3"))
    saved_doc = {
        "baseUrl": str(saved.get("baseUrl") or ""),
        "model": str(saved.get("model") or ""),
        "apiKey": _mask_key(saved.get("apiKey") or ""),
    }
    backend = storage_backend()
    hybrid = hybrid_vector_enabled()
    if backend == "wiki" and not force_probe and not hybrid and not saved_doc["baseUrl"]:
        # Plain wiki without hybridVector and without a saved embedding config
        # stays silent on idle opens; explicit probes (?probe=1), hybridVector,
        # or any saved embedding endpoint trigger a real check.
        return {
            "ok": False,
            "skipped": True,
            "backend": "wiki",
            "hybridVector": False,
            "model": model,
            "saved": saved_doc,
            "chat": {"provider": "", "model": "", "providers": []},
            "candidates": [],
            "needsConfig": False,
        }
    chat_provider, chat_model, providers = dsh_llm.read_dsh_providers()
    try:
        candidates = dsh_llm.resolve_embed_route(model)
    except Exception:
        candidates = []
    rows = []
    for key, base, api_key in candidates:
        probe = _probe_embedding(base, api_key, model)
        rows.append({"provider": key, "baseUrl": base, **probe})
    working = [row for row in rows if row.get("ok")]
    return {
        "ok": bool(working),
        "skipped": False,
        "backend": backend,
        "hybridVector": hybrid,
        "model": model,
        "saved": saved_doc,
        "chat": {"provider": chat_provider, "model": chat_model, "providers": list(providers.keys())},
        "candidates": rows,
        "needsConfig": not working,
    }


def save_embed_config(base_url: str, model: str, api_key: str) -> dict:
    import dsh_llm
    base_url = str(base_url or "").rstrip("/")
    model = str(model or "").strip() or "bge-m3"
    if not base_url:
        return {"ok": False, "error": "接口地址不能为空"}
    saved = dsh_llm.saved_embed_config()
    key = str(api_key or "").strip()
    if not key:
        for prov in dsh_llm.read_dsh_providers()[2].values():
            if isinstance(prov, dict) and str(prov.get("baseURL") or "").rstrip("/") == base_url:
                key = dsh_llm.credential(str(prov.get("apiKeyEnv") or ""))
                break
    probe = _probe_embedding(base_url, key, model)
    if not probe.get("ok"):
        detail = probe.get("error") or "该端点未通过向量化检测"
        if not key and any(tok in detail for tok in ("401", "403", "api key", "unauthorized")):
            detail += "（该端点需要 API Key，请填写后再保存）"
        return {"ok": False, "error": detail, "probe": probe}
    expected = int((_load_config().get("embedder", {}).get("config", {}) or {}).get("embedding_dims") or 0)
    actual = int(probe.get("dims") or 0)
    if expected and actual and expected != actual:
        return {"ok": False, "error": f"该模型输出 {actual} 维，而现有记忆库是 {expected} 维，直接使用会写不进去；请换用 {expected} 维的向量模型"}
    payload = {"baseUrl": base_url, "model": model, "dims": probe.get("dims")}
    # The key is only stored when the person typed one; a key inherited from a
    # DSH provider is resolved again from .credentials.yaml at load time.
    if str(api_key or "").strip():
        payload["apiKey"] = str(api_key).strip()
    epath = _embed_config_path()
    try:
        os.makedirs(os.path.dirname(epath), exist_ok=True)
        tmp = epath + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            import json as _json
            _json.dump(payload, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, epath)
    except OSError as exc:
        return {"ok": False, "error": "写入配置失败: " + str(exc)}
    release_persistent_store()
    return {"ok": True, "saved": {"baseUrl": base_url, "model": model, "dims": probe.get("dims"), "apiKey": _mask_key(key)}}

def add_auto(text, user_id: str = "", metadata: dict | None = None, session: str = "", project: str = "", scope: str = "", about: str = "") -> str:
    """Distiller write: may merge/rewrite, but curated memories are put back."""
    if storage_backend() == "wiki":
        # The wiki store never rewrites an existing memory during an inference
        # write (each turn gets its own page), so there is nothing to snapshot
        # or restore - and touching mem0 here would fail when it is not
        # installed, which is the whole point of the wiki backend.
        return _wiki_add(text, metadata, session, project, scope, about, auto=True)
    try:
        uid = user_id or DEFAULT_USER
        before = {}
        with memory_session() as mem:
            before = _protected_snapshot(mem, uid)
        result = add(text, user_id, metadata, session, project, scope, about, auto=True)
        if before:
            with memory_session() as mem:
                restored = _restore_protected(mem, uid, before)
            if restored:
                try:
                    doc = _json.loads(result)
                    doc["restored"] = restored
                    result = _json(doc)
                except ValueError:
                    pass
        return result
    except Exception as exc:
        return _error(exc)


def _combined_filter(filters_list: list[dict], user_id: str, about: str) -> dict:
    filters: dict = {"user_id": user_id or DEFAULT_USER}
    if about in ("user", "agent"):
        filters["about"] = about
    if len(filters_list) == 1:
        filters.update(filters_list[0])
    elif len(filters_list) > 1:
        filters["OR"] = filters_list
    return filters


def search(query: str, user_id: str = "", limit: int = 5, scope: str = "auto", session: str = "", project: str = "", about: str = "") -> str:
    def _is_foreign(proj_arg: str, sess_arg: str) -> bool:
        if not proj_arg:
            return False
        if sess_arg:
            own = _project_name(_cwd_for_session(sess_arg))
            if own:
                return proj_arg != own
            # Trusted host-scoped call (session + project supplied together): do
            # not compare against another window's _live_state().
            return False
        return proj_arg != current_project()

    if storage_backend() == "wiki":
        try:
            wiki = _wiki()
            sid = current_session(session)
            proj = current_project(project)
            foreign = _is_foreign(project, session)
            rows = wiki.search(query, scope, proj, sid, limit=limit, about=about, foreign_project=foreign)
            return _json({"ok": True, "scope": scope, "backend": "wiki",
                          "result": {"results": rows}})
        except Exception as exc:
            return _error(exc)
    try:
        filters_list = _scopes_for(scope, project, session)
        if not filters_list:
            return _json({"ok": True, "scope": scope, "result": {"results": []}})
        filters = _combined_filter(filters_list, user_id, about)
        with memory_session() as mem:
            res = mem.search(query=query, filters=filters, limit=limit)
        rows = _merge((res or {}).get("results") or [], limit)
        return _json({"ok": True, "scope": scope, "result": {"results": rows}})
    except Exception as exc:
        return _error(exc)


def list_all(user_id: str = "", limit: int = 50, scope: str = "auto", session: str = "", project: str = "", about: str = "") -> str:
    if storage_backend() == "wiki":
        try:
            wiki = _wiki()
            sid = current_session(session)
            proj = current_project(project)
            own = _project_name(_cwd_for_session(session)) if session else ""
            foreign = bool(project) and (project != own if own else (False if session else project != current_project()))
            rows = wiki.list_recent(scope, proj, sid, limit=limit, about=about, foreign_project=foreign)
            return _json({"ok": True, "scope": scope, "backend": "wiki",
                          "result": {"results": rows}})
        except Exception as exc:
            return _error(exc)
    try:
        filters_list = _scopes_for(scope, project, session)
        if not filters_list:
            return _json({"ok": True, "scope": scope, "result": {"results": []}})
        filters = _combined_filter(filters_list, user_id, about)
        fetch_top = min(max(limit * 3, 200), 1000)
        with memory_session() as mem:
            res = mem.get_all(filters=filters, top_k=fetch_top)
        collected = list((res or {}).get("results") or [])
        collected.sort(key=lambda i: str(i.get("created_at") or ""), reverse=True)
        return _json({"ok": True, "scope": scope, "result": {"results": collected[:limit]}})
    except Exception as exc:
        return _error(exc)

def delete(memory_id: str) -> str:
    if storage_backend() == "wiki":
        try:
            removed = _wiki().delete_memory(str(memory_id))
            if not removed:
                return _json({"ok": False, "error": "memory not found"})
            return _json({"ok": True, "deleted": memory_id})
        except Exception as exc:
            return _error(exc)
    try:
        with memory_session() as mem:
            mem.delete(memory_id)
        return _json({"ok": True, "deleted": memory_id})
    except Exception as exc:
        return _error(exc)


# ---------------------------------------------------------------------------
# One-way mem0 -> wiki migration.
#
# Runs automatically the first time the wiki backend answers with an empty
# vault, so a user who upgrades never has to think about it; the outcome is
# recorded in data/storage.json so a failed or partial run is not retried in a
# loop, and an explicit `mem0.cmd migrate --force` can always redo it.
# ---------------------------------------------------------------------------

_MIGRATION_LOCK = threading.Lock()


def _mark_migration(state: dict) -> None:
    spath = _settings_path()
    try:
        with _SETTINGS_LOCK:
            os.makedirs(os.path.dirname(spath), exist_ok=True)
            current = _storage_settings()
            current["migration"] = state
            tmp = f"{spath}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(current, fh, ensure_ascii=False, indent=1)
            os.replace(tmp, spath)
    except OSError:
        pass


def migrate_mem0_to_wiki(force: bool = False) -> dict:
    """Copy every mem0 memory into the Markdown vault, once."""
    with _MIGRATION_LOCK:
        wiki = _wiki()
        previous = _storage_settings().get("migration") or {}
        # "running" only blocks while it plausibly is: a crash mid-migration
        # would otherwise wedge every later attempt forever.
        stuck_running = (previous.get("state") == "running"
                         and int(time.time()) - int(previous.get("at") or 0) > 600)
        if (not force and previous.get("state") in ("done", "skipped", "running")
                and not stuck_running):
            return {"ok": True, "skipped": True, "reason": previous.get("state"),
                    "migrated": previous.get("migrated", 0)}
        _mark_migration({"state": "running", "at": int(time.time())})
        items = []
        error = ""
        try:
            # Read mem0 directly: storage_backend() now says "wiki", so the
            # public readers would recurse into the migration itself.
            with memory_session(attempts=3) as mem:
                res = mem.get_all(filters={"user_id": DEFAULT_USER}, top_k=5000)
            items = list((res or {}).get("results") or [])
        except Exception as exc:
            error = type(exc).__name__ + ": " + str(exc)[:200]
        if not items:
            # "failed" is a transient condition (store busy, credentials not
            # ready, ...). Mark it retryable so the caller keeps trying; only a
            # clean "nothing to migrate" is final.
            retryable = bool(error)
            state = {"state": "skipped" if not error else "failed", "at": int(time.time()),
                     "migrated": 0, "error": error, "retryable": retryable}
            _mark_migration(state)
            payload = {"ok": not error, **state}
            if retryable:
                payload["retryable"] = True
            return payload
        migrated = 0
        skipped = 0
        failed = 0
        first_error = ""
        for item in items:
            body = str(item.get("memory") or (item.get("data") if isinstance(item.get("data"), str) else "") or "").strip()
            if not body:
                skipped += 1
                continue
            meta = item.get("metadata") or {}
            scope = str(meta.get("scope") or "project")
            project = str(meta.get("project") or "")
            session = str(meta.get("session_id") or "")
            about = str(meta.get("about") or "user")
            if wiki.find_by_text(body, session, project, about=about) is not None:
                skipped += 1
                continue
            try:
                extra = {"created_at": str(item.get("created_at") or "")}
                if meta.get("turn") not in (None, ""):
                    extra["turn"] = str(meta.get("turn"))
                tags = meta.get("tags")
                if isinstance(tags, str):
                    tags = [t.strip() for t in tags.split(",") if t.strip()]
                if isinstance(tags, list) and tags:
                    extra["tags"] = [str(t) for t in tags if str(t).strip()]
                wiki.write_memory(
                    body,
                    scope=scope,
                    project=project,
                    session=session,
                    about=about,
                    source=str(meta.get("source") or "migrated"),
                    extra=extra,
                )
                migrated += 1
            except Exception as exc:
                # A write failure must not be recorded as a harmless duplicate:
                # mark the run retryable so the remaining rows are attempted again.
                failed += 1
                if not first_error:
                    first_error = type(exc).__name__ + ": " + str(exc)[:160]
        if failed:
            state = {"state": "failed", "at": int(time.time()), "migrated": migrated,
                     "skipped": skipped, "failed": failed, "total": len(items),
                     "retryable": True, "error": first_error}
            _mark_migration(state)
            return {"ok": False, **state}
        state = {"state": "done", "at": int(time.time()), "migrated": migrated,
                 "skipped": skipped, "total": len(items)}
        _mark_migration(state)
        return {"ok": True, **state}


def ensure_wiki_migrated() -> dict:
    """Migrate only when the wiki vault is still empty and mem0 may hold data.

    A failure caused by mem0 simply not being installed is not recorded as a
    final outcome: the plugin can install it while this process keeps running,
    and the caller retries until then.
    """
    wiki = _wiki()
    previous = _storage_settings().get("migration") or {}
    # A partially migrated vault is not "done": keep retrying while the
    # recorded outcome is a retryable failure. Rows already copied are skipped
    # by find_by_text, so a retry only fills in what is missing.
    retry_partial = previous.get("state") == "failed" and bool(previous.get("retryable"))
    if wiki.stats().get("total", 0) > 0 and not retry_partial:
        return {"ok": True, "skipped": True, "retryable": False, "reason": "wiki not empty"}
    try:
        # mem0 may have been installed into pylibs while this process ran; the
        # migration must see it rather than conclude "not installed".
        _activate_pylibs()
        import mem0  # noqa: F401
    except Exception:
        return {"ok": True, "skipped": True, "retryable": True, "reason": "mem0 not installed"}
    return migrate_mem0_to_wiki()


# --- wiki-native capabilities exposed to the tools and the panel ------------

def wiki_graph(memory_id: str) -> dict:
    return _wiki().graph(str(memory_id))


DEFAULT_GRAPH_CONFIG = {
    "layout": "force",
    "limit": 120,
    "hops": 2,
    "showOrphans": True,
    "theme": "auto",
    "edges": {
        "links": True,
        "tags": True,
        "hierarchy": True,
        "similar": False,
    },
}


def _normalize_graph_config(raw: dict | None) -> dict:
    src = raw if isinstance(raw, dict) else {}
    edges_src = src.get("edges") if isinstance(src.get("edges"), dict) else {}
    layout = str(src.get("layout") or DEFAULT_GRAPH_CONFIG["layout"]).strip()
    if layout not in ("force", "cluster"):
        layout = DEFAULT_GRAPH_CONFIG["layout"]
    try:
        limit = max(20, min(int(src.get("limit") or DEFAULT_GRAPH_CONFIG["limit"]), 500))
    except (TypeError, ValueError):
        limit = DEFAULT_GRAPH_CONFIG["limit"]
    try:
        hops = max(1, min(int(src.get("hops") or DEFAULT_GRAPH_CONFIG["hops"]), 3))
    except (TypeError, ValueError):
        hops = DEFAULT_GRAPH_CONFIG["hops"]
    theme = str(src.get("theme") or DEFAULT_GRAPH_CONFIG["theme"]).strip().lower()
    if theme not in ("auto", "light", "dark"):
        theme = DEFAULT_GRAPH_CONFIG["theme"]
    return {
        "layout": layout,
        "limit": limit,
        "hops": hops,
        "showOrphans": bool(src.get("showOrphans", DEFAULT_GRAPH_CONFIG["showOrphans"])),
        "theme": theme,
        "edges": {
            "links": bool(edges_src.get("links", DEFAULT_GRAPH_CONFIG["edges"]["links"])),
            "tags": bool(edges_src.get("tags", DEFAULT_GRAPH_CONFIG["edges"]["tags"])),
            "hierarchy": bool(edges_src.get("hierarchy", DEFAULT_GRAPH_CONFIG["edges"]["hierarchy"])),
            "similar": bool(edges_src.get("similar", DEFAULT_GRAPH_CONFIG["edges"]["similar"])),
        },
    }


def graph_config() -> dict:
    """Persisted default configuration for the wiki graph view."""
    return _normalize_graph_config(_storage_settings().get("graph"))


def save_graph_config(patch: dict | None) -> dict:
    if patch is not None and not isinstance(patch, dict):
        return {"ok": False, "error": "config object required"}
    cfg = _normalize_graph_config(patch)
    spath = _settings_path()
    try:
        with _SETTINGS_LOCK:
            os.makedirs(os.path.dirname(spath), exist_ok=True)
            current = _storage_settings()
            current["graph"] = cfg
            tmp = f"{spath}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(current, fh, ensure_ascii=False, indent=1)
            os.replace(tmp, spath)
    except OSError as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "config": cfg}


def wiki_graph_all(project: str = "", scope: str = "all", about: str = "all",
                   focus_id: str = "", hops: int | None = None, limit: int | None = None,
                   links: bool | None = None, tags: bool | None = None,
                   hierarchy: bool | None = None, similar: bool | None = None,
                   orphans: bool | None = None) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown wiki 后端支持知识图谱", "config": graph_config()}
    cfg = graph_config()
    edges_cfg = cfg["edges"]
    out = _wiki().graph_overview(
        project=project,
        scope=scope or "all",
        about=about or "all",
        focus_id=focus_id,
        hops=cfg["hops"] if hops is None else hops,
        limit=cfg["limit"] if limit is None else limit,
        include_links=edges_cfg["links"] if links is None else links,
        include_tags=edges_cfg["tags"] if tags is None else tags,
        include_hierarchy=edges_cfg["hierarchy"] if hierarchy is None else hierarchy,
        include_similar=edges_cfg["similar"] if similar is None else similar,
        include_orphans=cfg["showOrphans"] if orphans is None else orphans,
    )
    out["config"] = cfg
    return out


def wiki_health() -> dict:
    return _wiki().health()


def wiki_page(memory_id: str) -> dict:
    stored = _wiki().read_memory(str(memory_id))
    if stored is None:
        return {"ok": False, "error": "memory not found"}
    return {"ok": True, "page": _wiki_item(stored), "path": stored.get("path"),
            "markdown": _wiki().render_markdown(stored["meta"], stored["body"])}


def wiki_update(memory_id: str, text: str | None = None, patch: dict | None = None) -> dict:
    try:
        stored = _wiki_patch(str(memory_id), text=text, patch=patch)
    except Exception as exc:
        return {"ok": False, "error": type(exc).__name__ + ": " + str(exc)}
    if stored is None:
        return {"ok": False, "error": "memory not found"}
    return {"ok": True, "result": {"results": [_wiki_item(stored)]}}


def recall_context(query: str, token_budget: int = 800, scope: str = "auto",
                   about: str = "", session: str = "", project: str = "") -> str:
    """Retrieve and assemble a context block that fits the given budget."""
    wiki = _wiki()
    sid = current_session(session)
    proj = current_project(project)
    own = _project_name(_cwd_for_session(session)) if session else ""
    foreign = bool(project) and (project != own if own else (False if session else project != current_project()))
    if storage_backend() == "wiki":
        rows = wiki.search(query, scope, proj, sid, limit=12, about=about, foreign_project=foreign)
    else:
        res_doc = json.loads(search(query, limit=12, scope=scope, session=sid, project=proj, about=about))
        rows = (res_doc.get("result") or {}).get("results") or []
    block = wiki.assemble(rows, token_budget=token_budget)
    return block or "（没有找到相关记忆）"


_DETAILS_BLOCK_RE = re.compile(r"<details\b[^>]*>[\s\S]*?</details>", re.IGNORECASE)
_GENERIC_QUERY_EXACT = {
    "继续", "好的", "收到", "明白", "谢谢", "感谢", "开始", "开始吧", "可以", "没问题", "行", "嗯",
    "ok", "okay", "yes", "no", "thanks", "continue", "go ahead", "sure", "done",
}
_GENERIC_QUERY_STRIP_RE = re.compile(
    r"(现在的代码|当前代码|目前代码|这个项目|还有什么|有什么|怎么样|怎么看|评价一下|你觉得|建议吗|建议|可以吗|吗|呢|吧|啊|的|了|呢|嘛|[\s\.,!?;:'\"()（）【】\[\]，。！？、：；—\-])"
)


def _strip_details_for_recall(text: str) -> str:
    raw = _DETAILS_BLOCK_RE.sub("", str(text or ""))
    return " ".join(raw.split()).strip()


def _is_generic_recall_query(query: str) -> bool:
    q = str(query or "").strip()
    if not q:
        return True
    low = q.lower().strip(" .,!?;:，。！？；：")
    if low in _GENERIC_QUERY_EXACT:
        return True
    # Strip generic conversational filler; if almost nothing concrete remains, skip auto recall.
    rem = _GENERIC_QUERY_STRIP_RE.sub("", low)
    return len(rem) < 2


def _is_recent_own_session_log(item: dict, sid: str, max_age_sec: float = 600.0) -> bool:
    if not sid:
        return False
    meta = item.get("metadata") or {}
    item_sid = str(meta.get("session_id") or meta.get("session") or "")
    if str(meta.get("scope") or "") != "session" or item_sid != sid:
        return False
    src = str(meta.get("source") or "")
    if src not in ("autosave", "sweep", "backfill"):
        return False
    body = str(item.get("memory") or "").lstrip()
    # Raw turn logs from the active session within the recent window are already in LLM context.
    ts_raw = str(
        item.get("updated_at") or item.get("created_at")
        or meta.get("updated_at") or meta.get("created_at") or ""
    ).strip()
    if ts_raw:
        for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%dT%H:%M:%S"):
            try:
                ts = time.mktime(time.strptime(ts_raw[:19], fmt))
                if abs(time.time() - ts) <= max_age_sec:
                    return True
                break
            except (ValueError, OverflowError):
                continue
    return body.startswith("**用户**：") and len(body) > 240


def _format_capped_block(header: str, items: list[dict], max_chars: int, max_item_chars: int = 0) -> tuple[str, list[str]]:
    if not items:
        return "", []
    lines: list[str] = []
    ids: list[str] = []
    cur_len = len(header)
    for item in items:
        mid = str(item.get("id") or "")
        meta = item.get("metadata") or {}
        sc = str(meta.get("scope") or "")
        sc_label = {"global": "全局", "project": "项目", "session": "本会话"}.get(sc, sc or "记忆")
        body = _strip_details_for_recall(item.get("memory") or "")
        if not body:
            continue
        if max_item_chars > 0 and len(body) > max_item_chars:
            body = body[:max_item_chars - 1].rstrip() + "…"
        line = f"- [{sc_label}] {body}"
        sep = 1 if lines else 0
        if cur_len + sep + len(line) > max_chars:
            avail = max_chars - cur_len - sep - 1
            if (not lines and avail >= 12) or (lines and avail >= 40):
                lines.append(line[:avail].rstrip() + "…")
                if mid:
                    ids.append(mid)
            break
        lines.append(line)
        if mid:
            ids.append(mid)
        cur_len += sep + len(line)
    if not lines:
        return "", []
    return header + "\n".join(lines), ids


def snapshot_context(session: str = "", project: str = "") -> dict:
    """Session-start snapshot: prefers compiled global/project index.md when present, else top facts (<=900 chars)."""
    _sid = current_session(session)
    proj = current_project(project)
    if storage_backend() == "wiki":
        wt = _wiki_topics()
        g_idx = wt.read_index_md("global", "")
        p_idx = wt.read_index_md("project", proj) if proj else ""
        idx_parts = []
        if g_idx:
            idx_parts.append(g_idx)
        if p_idx:
            idx_parts.append(p_idx)
        if idx_parts:
            combined_idx = "\n\n".join(idx_parts)
            header = "[memory snapshot]\n"
            max_body = 900 - len(header)
            if len(combined_idx) > max_body:
                combined_idx = combined_idx[:max_body - 1].rstrip() + "…"
            # Return topic ids so pre-step recall avoids immediately duplicating the same index items.
            t_ids = [t["id"] for t in (wt.list_topics(scope="global").get("topics") or [])]
            if proj:
                t_ids += [t["id"] for t in (wt.list_topics(scope="project", project=proj).get("topics") or [])]
            return {"ok": True, "text": header + combined_idx, "ids": t_ids, "source": "index_md"}
        rows = _wiki().top_snapshot(project=proj, global_limit=8, project_limit=6)
    else:
        g_doc = json.loads(list_all(limit=8, scope="global", session=_sid, project=""))
        g_rows = (g_doc.get("result") or {}).get("results") or []
        p_rows = []
        if proj:
            p_doc = json.loads(list_all(limit=6, scope="project", session=_sid, project=proj))
            p_rows = (p_doc.get("result") or {}).get("results") or []
        rows = g_rows[:8] + p_rows[:6]
    text, ids = _format_capped_block("[memory snapshot]\n", rows, 900, max_item_chars=140)
    return {"ok": True, "text": text, "ids": ids}


def _is_low_recall_score(item: dict, top_score: float) -> bool:
    score = float(item.get("score") or 0.0)
    if score <= 0:
        return True
    via = item.get("via") or []
    if top_score <= 0.15:
        if score < 0.012:
            return True
        if len(via) <= 1 and top_score >= 0.03 and score < top_score * 0.25:
            return True
        return False
    if "keyword" in via and score < 0.15:
        return True
    if via == ["temporal"] and score < 1.5:
        return True
    if "semantic" in via and score < 0.25:
        return True
    return False


def recall_step_context(query: str, session: str = "", project: str = "",
                        exclude_ids: list[str] | None = None, limit: int = 4) -> dict:
    """Pre-step lightweight recall: scope=auto, remember=False, 600-char hard cap."""
    q = str(query or "").strip()
    if not q or _is_generic_recall_query(q):
        return {"ok": True, "text": "", "ids": []}
    sid = current_session(session)
    proj = current_project(project)
    own = _project_name(_cwd_for_session(session)) if session else ""
    foreign = bool(project) and (project != own if own else (False if session else project != current_project()))
    exclude = {str(x) for x in (exclude_ids or []) if x}
    req_limit = max(1, min(int(limit or 4), 10))
    fetch_n = max(req_limit + len(exclude), 12)
    if storage_backend() == "wiki":
        rows = _wiki().search(q, "auto", proj, sid, limit=fetch_n, about="", foreign_project=foreign, remember=False)
    else:
        res_doc = json.loads(search(q, limit=fetch_n, scope="auto", session=sid, project=proj))
        rows = (res_doc.get("result") or {}).get("results") or []
    top_score = max((float(r.get("score") or 0.0) for r in rows), default=0.0)
    filtered = []
    for r in rows:
        rid = str(r.get("id") or "")
        if rid and rid in exclude:
            continue
        if _is_recent_own_session_log(r, sid):
            continue
        if _is_low_recall_score(r, top_score):
            continue
        filtered.append(r)
        if len(filtered) >= req_limit:
            break
    text, ids = _format_capped_block("[recalled memories]\n", filtered, 600, max_item_chars=160)
    return {"ok": True, "text": text, "ids": ids}


def wiki_enrich(project: str = "", limit: int = 50, yes: bool = False, batch_size: int = 6, workers: int = 3) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown wiki 后端支持 enrich"}
    return _wiki().enrich_memories(project=project, limit=limit, yes=yes, batch_size=batch_size, workers=workers)


_ENRICH_LOCK = threading.Lock()
_ENRICH_CANCEL = threading.Event()
_ENRICH_STATE: dict = {
    "running": False,
    "done": False,
    "stopped": False,
    "total": 0,
    "total_candidates": 0,
    "processed": 0,
    "updated": 0,
    "skipped": 0,
    "error": "",
    "started_at": 0.0,
    "finished_at": 0.0,
}


def enrich_job_status() -> dict:
    with _ENRICH_LOCK:
        return {"ok": True, **dict(_ENRICH_STATE)}


def stop_enrich_job() -> dict:
    _ENRICH_CANCEL.set()
    with _ENRICH_LOCK:
        return {"ok": True, "stopping": bool(_ENRICH_STATE.get("running")), **dict(_ENRICH_STATE)}


def start_enrich_job(project: str = "", limit: int = 0, batch_size: int = 6, workers: int = 3, on_done=None) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown wiki 后端支持 enrich"}
    with _ENRICH_LOCK:
        if _ENRICH_STATE.get("running"):
            return {"ok": True, "already_running": True, **dict(_ENRICH_STATE)}
        _ENRICH_CANCEL.clear()
        _ENRICH_STATE.update({
            "running": True,
            "done": False,
            "stopped": False,
            "total": 0,
            "total_candidates": 0,
            "processed": 0,
            "updated": 0,
            "skipped": 0,
            "error": "",
            "started_at": time.time(),
            "finished_at": 0.0,
        })
        snap = dict(_ENRICH_STATE)

    def _on_progress(prog: dict) -> None:
        with _ENRICH_LOCK:
            for k in ("total", "total_candidates", "processed", "updated", "skipped"):
                if k in prog:
                    _ENRICH_STATE[k] = int(prog[k])

    def _runner() -> None:
        try:
            res = _wiki().enrich_memories(
                project=project,
                limit=limit,
                yes=True,
                batch_size=batch_size,
                workers=workers,
                progress_cb=_on_progress,
                cancel_event=_ENRICH_CANCEL,
            )
            with _ENRICH_LOCK:
                _ENRICH_STATE.update({
                    "running": False,
                    "done": not bool(res.get("stopped")),
                    "stopped": bool(res.get("stopped")),
                    "total_candidates": int(res.get("total_candidates") or _ENRICH_STATE.get("total_candidates") or 0),
                    "processed": int(res.get("processed") or 0),
                    "updated": int(res.get("updated") or 0),
                    "skipped": int(res.get("skipped") or 0),
                    "error": "" if res.get("ok") else str(res.get("error") or "enrich failed"),
                    "finished_at": time.time(),
                })
            if callable(on_done):
                try:
                    on_done()
                except Exception:
                    pass
        except Exception as exc:
            with _ENRICH_LOCK:
                _ENRICH_STATE.update({
                    "running": False,
                    "done": False,
                    "error": type(exc).__name__ + ": " + str(exc),
                    "finished_at": time.time(),
                })

    threading.Thread(target=_runner, daemon=True, name="mem0-wiki-enrich").start()
    return {"ok": True, **snap}


_VEC_LOCK = threading.Lock()
_VEC_CANCEL = threading.Event()
_VEC_STATE: dict = {
    "running": False,
    "done": False,
    "stopped": False,
    "total": 0,
    "total_missing": 0,
    "processed": 0,
    "embedded": 0,
    "failed": 0,
    "model": "",
    "error": "",
    "started_at": 0.0,
    "finished_at": 0.0,
}


def vector_backfill_status() -> dict:
    stats = _wiki().vector_stats() if storage_backend() == "wiki" else {"total": 0, "vectorized": 0, "missing": 0, "model": ""}
    with _VEC_LOCK:
        return {"ok": True, "stats": stats, **dict(_VEC_STATE)}


def start_vector_backfill(limit: int = 0, batch_size: int = 24, sync: bool = False) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown wiki 后端支持向量补齐"}
    if sync:
        res = _wiki().backfill_vectors(limit=limit, batch_size=batch_size)
        return res
    with _VEC_LOCK:
        if _VEC_STATE.get("running"):
            return {"ok": True, "already_running": True, "stats": _wiki().vector_stats(), **dict(_VEC_STATE)}
        _VEC_CANCEL.clear()
        _VEC_STATE.update({
            "running": True,
            "done": False,
            "stopped": False,
            "total": 0,
            "total_missing": 0,
            "processed": 0,
            "embedded": 0,
            "failed": 0,
            "model": "",
            "error": "",
            "started_at": time.time(),
            "finished_at": 0.0,
        })
        snap = dict(_VEC_STATE)

    def _on_progress(prog: dict) -> None:
        with _VEC_LOCK:
            for k in ("total", "total_missing", "processed", "embedded", "failed"):
                if k in prog:
                    _VEC_STATE[k] = int(prog[k])
            if prog.get("model"):
                _VEC_STATE["model"] = str(prog["model"])

    def _runner() -> None:
        try:
            res = _wiki().backfill_vectors(
                limit=limit,
                batch_size=batch_size,
                progress_cb=_on_progress,
                cancel_event=_VEC_CANCEL,
            )
            with _VEC_LOCK:
                _VEC_STATE.update({
                    "running": False,
                    "done": not bool(res.get("stopped")),
                    "stopped": bool(res.get("stopped")),
                    "total_missing": int(res.get("total_missing") or 0),
                    "processed": int(res.get("processed") or 0),
                    "embedded": int(res.get("embedded") or 0),
                    "failed": int(res.get("failed") or 0),
                    "model": str(res.get("model") or ""),
                    "error": "" if res.get("ok") else str(res.get("error") or "backfill failed"),
                    "finished_at": time.time(),
                })
        except Exception as exc:
            with _VEC_LOCK:
                _VEC_STATE.update({
                    "running": False,
                    "done": False,
                    "error": type(exc).__name__ + ": " + str(exc),
                    "finished_at": time.time(),
                })

    threading.Thread(target=_runner, daemon=True, name="mem0-wiki-vec-backfill").start()
    return {"ok": True, "stats": _wiki().vector_stats(), **snap}


_LINT_LOCK = threading.Lock()
_LINT_CANCEL = threading.Event()
_LINT_STATE: dict = {
    "running": False,
    "done": False,
    "scanned_memories": 0,
    "total_groups": 0,
    "scanned_groups": 0,
    "issues_count": 0,
    "issues": [],
    "error": "",
    "started_at": 0.0,
    "finished_at": 0.0,
}


def lint_job_status() -> dict:
    with _LINT_LOCK:
        return {"ok": True, **dict(_LINT_STATE)}


def start_lint_job(project: str = "", scope: str = "", limit: int = 120, sync: bool = False) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持知识体检"}
    if sync:
        return _wiki_topics().lint_memories(project=project, scope=scope, limit=limit)
    with _LINT_LOCK:
        if _LINT_STATE.get("running"):
            return {"ok": True, "already_running": True, **dict(_LINT_STATE)}
        _LINT_CANCEL.clear()
        _LINT_STATE.update({
            "running": True,
            "done": False,
            "scanned_memories": 0,
            "total_groups": 0,
            "scanned_groups": 0,
            "issues_count": 0,
            "issues": [],
            "error": "",
            "started_at": time.time(),
            "finished_at": 0.0,
        })
        snap = dict(_LINT_STATE)

    def _on_prog(p: dict) -> None:
        with _LINT_LOCK:
            for k in ("total_groups", "scanned_groups", "issues_count"):
                if k in p:
                    _LINT_STATE[k] = int(p[k])

    def _runner() -> None:
        try:
            res = _wiki_topics().lint_memories(
                project=project, scope=scope, limit=limit,
                progress_cb=_on_prog, cancel_event=_LINT_CANCEL,
            )
            with _LINT_LOCK:
                _LINT_STATE.update({
                    "running": False,
                    "done": True,
                    "scanned_memories": int(res.get("scanned_memories") or 0),
                    "scanned_groups": int(res.get("scanned_groups") or 0),
                    "issues_count": len(res.get("issues") or []),
                    "issues": res.get("issues") or [],
                    "error": "" if res.get("ok") else str(res.get("error") or "lint failed"),
                    "finished_at": time.time(),
                })
        except Exception as exc:
            with _LINT_LOCK:
                _LINT_STATE.update({
                    "running": False,
                    "done": False,
                    "error": type(exc).__name__ + ": " + str(exc),
                    "finished_at": time.time(),
                })

    threading.Thread(target=_runner, daemon=True, name="mem0-wiki-lint").start()
    return {"ok": True, **snap}


_TOPIC_LOCK = threading.Lock()
_TOPIC_CANCEL = threading.Event()
_TOPIC_STATE: dict = {
    "running": False,
    "done": False,
    "scope": "",
    "project": "",
    "stage": "",
    "facts": 0,
    "compiled": 0,
    "total_topics": 0,
    "current": "",
    "topics": [],
    "error": "",
    "started_at": 0.0,
    "finished_at": 0.0,
}


def topic_compile_status() -> dict:
    with _TOPIC_LOCK:
        return {"ok": True, **dict(_TOPIC_STATE)}


def start_topic_compile(scope: str = "project", project: str = "", max_topics: int = 6,
                        sync: bool = False, on_done=None) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持主题百科编译"}
    if sync:
        res = _wiki_topics().compile_topics(scope=scope, project=project, max_topics=max_topics)
        if res.get("ok") and callable(on_done):
            try:
                on_done()
            except Exception:
                pass
        return res
    with _TOPIC_LOCK:
        if _TOPIC_STATE.get("running"):
            return {"ok": True, "already_running": True, **dict(_TOPIC_STATE)}
        _TOPIC_CANCEL.clear()
        _TOPIC_STATE.update({
            "running": True,
            "done": False,
            "scope": str(scope or "project"),
            "project": str(project or ""),
            "stage": "starting",
            "facts": 0,
            "compiled": 0,
            "total_topics": 0,
            "current": "",
            "topics": [],
            "error": "",
            "started_at": time.time(),
            "finished_at": 0.0,
        })
        snap = dict(_TOPIC_STATE)

    def _on_prog(p: dict) -> None:
        with _TOPIC_LOCK:
            for k in ("stage", "current"):
                if k in p:
                    _TOPIC_STATE[k] = str(p[k])
            for k in ("facts", "compiled", "total_topics"):
                if k in p:
                    _TOPIC_STATE[k] = int(p[k])

    def _runner() -> None:
        try:
            res = _wiki_topics().compile_topics(
                scope=scope, project=project, max_topics=max_topics,
                progress_cb=_on_prog, cancel_event=_TOPIC_CANCEL,
            )
            with _TOPIC_LOCK:
                _TOPIC_STATE.update({
                    "running": False,
                    "done": bool(res.get("ok")),
                    "stage": "done" if res.get("ok") else "error",
                    "compiled": int(res.get("compiled") or 0),
                    "topics": res.get("topics") or [],
                    "error": "" if res.get("ok") else str(res.get("error") or "compile failed"),
                    "finished_at": time.time(),
                })
            if res.get("ok") and callable(on_done):
                try:
                    on_done()
                except Exception:
                    pass
        except Exception as exc:
            with _TOPIC_LOCK:
                _TOPIC_STATE.update({
                    "running": False,
                    "done": False,
                    "stage": "error",
                    "error": type(exc).__name__ + ": " + str(exc),
                    "finished_at": time.time(),
                })

    threading.Thread(target=_runner, daemon=True, name="mem0-wiki-topics").start()
    return {"ok": True, **snap}


def wiki_compact(days: int = 30, yes: bool = False) -> dict:
    if storage_backend() != "wiki":
        return {"ok": False, "error": "仅 Markdown wiki 后端支持 compact"}
    return _wiki().compact_memories(days=days, yes=yes)


def search_transcript(query: str = "", session: str = "", project: str = "",
                      limit: int = 10, include_all: bool = False) -> dict:
    """Search raw conversation turns.

    The scope rule matches the memory tools: a call never crosses into another
    project unless that project is named explicitly.

    - no include_all: this session only.
    - include_all: every session of THIS project (or the named project).
    - an explicit `project` always wins, and is the only way to leave the
      caller's own project.
    """
    wiki = _wiki()
    sid = current_session(session)
    proj = current_project(project)
    if project:
        # Explicit project: search exactly that project.
        rows = wiki.search_turns(query, project=project, session="" if include_all else session, limit=limit)
    elif include_all:
        # Widen to the current project, never to the whole store.
        rows = wiki.search_turns(query, project=proj, limit=limit) if proj \
            else wiki.search_turns(query, session=sid, limit=limit)
    elif sid:
        rows = wiki.search_turns(query, session=sid, limit=limit)
    elif proj:
        rows = wiki.search_turns(query, project=proj, limit=limit)
    else:
        rows = []
    return {"ok": True, "count": len(rows), "results": rows}


def memory_provenance(memory_id: str) -> dict:
    """The conversation turn a memory was distilled from, if recorded."""
    wiki = _wiki()
    page = wiki.read_memory(str(memory_id))
    if page is None:
        return {"ok": False, "error": "memory not found"}
    turns = wiki.turns_for_memory(str(memory_id))
    return {"ok": True, "memory": _wiki_item(page), "turns": turns}


def save_query_page(question: str, answer: str, scope: str = "",
                    project: str = "", session: str = "", memory_ids=None) -> dict:
    """Persist a question/answer pair (and its sources) as a queries/ page."""
    try:
        wiki = _wiki()
        result = wiki.save_query(
            question,
            answer,
            scope=scope or "project",
            project=project or current_project(),
            session=session or current_session(),
            memory_ids=memory_ids or None,
        )
        return {"ok": True, **result}
    except Exception as exc:
        return {"ok": False, "error": type(exc).__name__ + ": " + str(exc)}


def list_query_pages(limit: int = 50) -> dict:
    return {"ok": True, "results": _wiki().list_queries(limit=limit)}


def ensure_schema() -> dict:
    """Create or refresh SCHEMA.md so the vault documents itself."""
    try:
        path = _wiki().write_schema()
        return {"ok": True, "path": path}
    except Exception as exc:
        return {"ok": False, "error": type(exc).__name__ + ": " + str(exc)}


def _int_param(params: dict, key: str, default: int) -> int:
    """Read an integer query parameter, falling back instead of raising."""
    try:
        value = int((params.get(key) or [str(default)])[0])
    except (TypeError, ValueError):
        return default
    return value if value > 0 else default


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

    @server.tool()
    def memory_graph(memory_id: str) -> str:
        """Follow the wiki links around one memory: outgoing [[links]] and backlinks.

        Args:
            memory_id: The id of the memory to inspect.
        """
        return _json(wiki_graph(memory_id))

    @server.tool()
    def memory_health() -> str:
        """Report dead wikilinks and orphan pages in the memory wiki."""
        return _json(wiki_health())

    @server.tool()
    def memory_recall(query: str, token_budget: int = 800, scope: str = "auto", about: str = "") -> str:
        """Recall memories as a ready-to-read context block within a token budget.

        Args:
            query: What the caller wants to remember, in natural language.
            token_budget: Maximum size of the returned block, in tokens.
            scope: "auto" (session + project + global), or a single bucket.
            about: "user", "agent", or empty for both.
        """
        return recall_context(query, token_budget=token_budget, scope=scope, about=about)

    @server.tool()
    def memory_transcript(query: str = "", limit: int = 10, include_all: bool = False) -> str:
        """Search the raw conversation turns behind the memories.

        Args:
            query: Keywords to look for; empty lists the newest turns.
            limit: Maximum turns to return.
            include_all: Search beyond this session (still limited to a project
                only when one is given explicitly).
        """
        return _json(search_transcript(query, limit=limit, include_all=include_all))

    @server.tool()
    def memory_provenance(memory_id: str) -> str:
        """Show the conversation turn a memory was distilled from.

        Args:
            memory_id: The id of the memory to trace.
        """
        return _json(globals()["memory_provenance"](memory_id))

    @server.tool()
    def memory_save_query(question: str, answer: str, memory_ids: list[str] | None = None) -> str:
        """Save a question and its answer as a page under queries/.

        Use it when an answer is worth keeping and would otherwise have to be
        rediscovered from scratch.

        Args:
            question: The question that was answered.
            answer: The answer, written as the reader will use it.
            memory_ids: Ids of the memories the answer was based on, for traceability.
        """
        return _json(save_query_page(question, answer, memory_ids=memory_ids))

    return server



# Identity of THIS service instance, echoed by /health.
#
# A pid is not an identity: py.exe and venv shims are launchers that exec a
# different interpreter, so the pid Node spawned is not the pid that serves
# requests. The plugin generates a fresh token per spawn and passes it here; the
# token travels with the process regardless of how many launcher layers sit
# between Node and the real interpreter.
INSTANCE_TOKEN = str(os.environ.get("MEM0_INSTANCE_TOKEN", "") or "").strip()


def _instance_token() -> str:
    """This instance's token, minted once if the launcher did not supply one."""
    global INSTANCE_TOKEN
    if not INSTANCE_TOKEN:
        import secrets
        INSTANCE_TOKEN = secrets.token_hex(16)
    return INSTANCE_TOKEN


def _health_payload() -> dict:
    return {"ok": True, "pid": os.getpid(), "token": _instance_token(),
            "backend": storage_backend()}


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

        def _authorized(self) -> bool:
            import hmac
            supplied = str(self.headers.get("X-Mem0-Token") or "").strip()
            expected = _instance_token()
            return bool(supplied) and hmac.compare_digest(supplied, expected)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            params = parse_qs(parsed.query)
            user = (params.get("user") or [DEFAULT_USER])[0]
            try:
                if parsed.path == "/health":
                    return self._send(200, _health_payload())
                if not self._authorized():
                    return self._send(401, {"ok": False, "error": "unauthorized"})
                if parsed.path == "/storage":
                    return self._send(200, {
                        "ok": True,
                        "backend": storage_backend(),
                        "hybridVector": hybrid_vector_enabled(),
                        "vault": _wiki()._root() if storage_backend() == "wiki" else "",
                        "migration": _storage_settings().get("migration") or {},
                        "vectorStats": _wiki().vector_stats() if storage_backend() == "wiki" else {},
                    })
                if parsed.path == "/wiki/health":
                    return self._send(200, wiki_health())
                if parsed.path == "/wiki/enrich/status":
                    return self._send(200, enrich_job_status())
                if parsed.path == "/wiki/vectors/status":
                    return self._send(200, vector_backfill_status())
                if parsed.path == "/wiki/lint/status":
                    return self._send(200, lint_job_status())
                if parsed.path == "/wiki/topics":
                    if storage_backend() != "wiki":
                        return self._send(200, {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持主题百科"})
                    return self._send(200, _wiki_topics().list_topics(
                        scope=(params.get("scope") or [""])[0],
                        project=(params.get("project") or [""])[0],
                    ))
                if parsed.path == "/wiki/topics/status":
                    return self._send(200, topic_compile_status())
                if parsed.path == "/wiki/log":
                    if storage_backend() != "wiki":
                        return self._send(200, {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持演进日志"})
                    return self._send(200, _wiki_topics().read_log(
                        scope=(params.get("scope") or ["global"])[0],
                        project=(params.get("project") or [""])[0],
                        limit=_int_param(params, "limit", 80),
                    ))
                if parsed.path == "/wiki/page":
                    return self._send(200, wiki_page((params.get("id") or [""])[0]))
                if parsed.path == "/wiki/graph":
                    return self._send(200, wiki_graph((params.get("id") or [""])[0]))
                if parsed.path == "/wiki/graph/config":
                    return self._send(200, {"ok": True, "config": graph_config()})
                if parsed.path == "/wiki/graph/all":
                    def _opt_bool(name: str):
                        if name not in params:
                            return None
                        return (params[name][0] or "").lower() in ("1", "true", "yes")
                    return self._send(200, wiki_graph_all(
                        project=(params.get("project") or [""])[0],
                        scope=(params.get("scope") or ["all"])[0],
                        about=(params.get("about") or ["all"])[0],
                        focus_id=(params.get("focus") or [""])[0],
                        hops=_int_param(params, "hops", 0) or None,
                        limit=_int_param(params, "limit", 0) or None,
                        links=_opt_bool("links"),
                        tags=_opt_bool("tags"),
                        hierarchy=_opt_bool("hierarchy"),
                        similar=_opt_bool("similar"),
                        orphans=_opt_bool("orphans"),
                    ))
                if parsed.path == "/transcript":
                    return self._send(200, search_transcript(
                        (params.get("q") or [""])[0],
                        session=(params.get("session") or [""])[0],
                        project=(params.get("project") or [""])[0],
                        limit=_int_param(params, "limit", 20),
                        include_all=(params.get("all") or ["0"])[0] in ("1", "true"),
                    ))
                if parsed.path == "/provenance":
                    return self._send(200, memory_provenance((params.get("id") or [""])[0]))
                if parsed.path == "/queries":
                    return self._send(200, list_query_pages(_int_param(params, "limit", 50)))
                if parsed.path == "/schema":
                    return self._send(200, ensure_schema())
                if parsed.path == "/cache":
                    return self._send(200, dict(ok=True, **_wiki().cache_stats()))
                if parsed.path == "/embed/status":
                    force_probe = (params.get("probe") or params.get("force") or ["0"])[0] in ("1", "true", "yes")
                    return self._send(200, embed_status(force_probe=force_probe))
                if parsed.path == "/assistant/config":
                    import assistant_monitor as am
                    return self._send(200, {"ok": True, "config": am.get_config(), "models": am.available_models()})
                if parsed.path == "/assistant/reports":
                    import assistant_monitor as am
                    return self._send(200, am.list_reports(
                        project=(params.get("project") or [""])[0],
                        status=(params.get("status") or [""])[0],
                        unread_only=(params.get("unread") or ["0"])[0] in ("1", "true"),
                        limit=_int_param(params, "limit", 50),
                    ))
                if parsed.path == "/assistant/chat":
                    import assistant_monitor as am
                    return self._send(200, am.list_chat(limit=_int_param(params, "limit", 40)))
                if parsed.path == "/panel":
                    return self._send(200, cli.panel_payload(user))
                if parsed.path == "/list":
                    return self._send(200, cli.list_payload(
                        user,
                        (params.get("project") or [""])[0],
                        (params.get("scope") or ["all"])[0],
                        (params.get("about") or ["all"])[0],
                        (params.get("contains") or [""])[0],
                        _int_param(params, "limit", 200),
                        (params.get("session") or [""])[0],
                    ))
                if parsed.path.startswith("/tools/"):
                    return self._send(404, {"ok": False, "error": "tool endpoints are POST"})
                return self._send(404, {"ok": False, "error": "unknown endpoint"})
            except Exception as exc:
                return self._send(500, {"ok": False, "error": type(exc).__name__ + ": " + str(exc)})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            if not self._authorized():
                return self._send(401, {"ok": False, "error": "unauthorized"})
            try:
                length = int(self.headers.get("content-length", 0))
                body = self.rfile.read(length).decode("utf-8") if length > 0 else "{}"
                payload = _json.loads(body)
            except Exception:
                payload = {}
            try:
                if parsed.path == "/storage":
                    backend = str(payload.get("backend") or "")
                    has_hybrid = "hybridVector" in payload
                    hybrid_val = None
                    if has_hybrid:
                        raw_h = payload.get("hybridVector")
                        if isinstance(raw_h, str):
                            hybrid_val = raw_h.strip().lower() in ("1", "true", "yes", "on")
                        else:
                            hybrid_val = bool(raw_h)
                    if backend == "mem0" and storage_backend() != "mem0":
                        probe = embed_status(force_probe=True)
                        if not probe.get("ok"):
                            return self._send(200, {
                                "ok": False,
                                "code": "embedding_required",
                                "error": "切换到 mem0 向量库前，请先配置并检测通过可用的向量化（Embedding）接口。",
                                "embed": probe,
                            })
                    result = save_storage_settings(backend=backend or None, hybrid_vector=hybrid_val)
                    if result.get("ok"):
                        result["migration"] = _storage_settings().get("migration") or {}
                        active = result.get("backend") or storage_backend()
                        result["stats"] = (_wiki().stats() if active == "wiki" else {})
                        cli._invalidate_panel_cache()
                    return self._send(200, result)
                if parsed.path == "/migrate":
                    force = bool(payload.get("force"))
                    return self._send(200, migrate_mem0_to_wiki(force=force))
                if parsed.path == "/wiki/sync":
                    synced = _wiki().sync_index(force=True)
                    cli._invalidate_panel_cache()
                    return self._send(200, synced)
                if parsed.path == "/wiki/enrich":
                    raw_lim = payload.get("limit")
                    lim_val = 50 if raw_lim is None else int(raw_lim)
                    out = wiki_enrich(
                        project=str(payload.get("project") or ""),
                        limit=lim_val,
                        yes=bool(payload.get("yes")),
                        batch_size=int(payload.get("batch_size") or 6),
                        workers=int(payload.get("workers") or 3),
                    )
                    if out.get("ok") and out.get("updated"):
                        cli._invalidate_panel_cache()
                    return self._send(200, out)
                if parsed.path == "/wiki/enrich/start":
                    raw_lim = payload.get("limit")
                    lim_val = 0 if raw_lim is None else int(raw_lim)
                    out = start_enrich_job(
                        project=str(payload.get("project") or ""),
                        limit=lim_val,
                        batch_size=int(payload.get("batch_size") or 6),
                        workers=int(payload.get("workers") or 3),
                        on_done=cli._invalidate_panel_cache,
                    )
                    return self._send(200, out)
                if parsed.path == "/wiki/enrich/stop":
                    return self._send(200, stop_enrich_job())
                if parsed.path == "/wiki/vectors/backfill":
                    raw_lim = payload.get("limit")
                    lim_val = 0 if raw_lim is None else int(raw_lim)
                    out = start_vector_backfill(
                        limit=lim_val,
                        batch_size=int(payload.get("batch_size") or 24),
                        sync=bool(payload.get("sync")),
                    )
                    return self._send(200, out)
                if parsed.path == "/wiki/lint/start":
                    out = start_lint_job(
                        project=str(payload.get("project") or ""),
                        scope=str(payload.get("scope") or ""),
                        limit=int(payload.get("limit") or 120),
                        sync=bool(payload.get("sync")),
                    )
                    return self._send(200, out)
                if parsed.path == "/wiki/lint/apply":
                    if storage_backend() != "wiki":
                        return self._send(200, {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持知识体检"})
                    out = _wiki_topics().apply_lint(payload.get("items") or [])
                    if out.get("ok") and out.get("applied"):
                        cli._invalidate_panel_cache()
                    return self._send(200, out)
                if parsed.path == "/wiki/topics/compile":
                    out = start_topic_compile(
                        scope=str(payload.get("scope") or "project"),
                        project=str(payload.get("project") or ""),
                        max_topics=int(payload.get("max_topics") or 6),
                        sync=bool(payload.get("sync")),
                        on_done=cli._invalidate_panel_cache,
                    )
                    return self._send(200, out)
                if parsed.path == "/wiki/topics/save":
                    if storage_backend() != "wiki":
                        return self._send(200, {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持主题百科"})
                    out = _wiki_topics().save_topic_page(
                        str(payload.get("id") or ""),
                        title=payload.get("title"),
                        body=str(payload.get("body") or ""),
                        tags=payload.get("tags"),
                    )
                    if out.get("ok"):
                        cli._invalidate_panel_cache()
                    return self._send(200, out)
                if parsed.path == "/wiki/promote/suggest":
                    if storage_backend() != "wiki":
                        return self._send(200, {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持会话晋升建议"})
                    out = _wiki_topics().suggest_promotions(
                        project=str(payload.get("project") or ""),
                        session=str(payload.get("session") or ""),
                        limit=int(payload.get("limit") or 30),
                    )
                    return self._send(200, out)
                if parsed.path == "/wiki/promote/apply":
                    if storage_backend() != "wiki":
                        return self._send(200, {"ok": False, "error": "仅 Markdown LLM Wiki 后端支持会话晋升"})
                    out = _wiki_topics().apply_promotions(
                        payload.get("items") or [],
                        reconcile=_wiki_reconcile_enabled(),
                    )
                    if out.get("ok") and out.get("promoted"):
                        cli._invalidate_panel_cache()
                    return self._send(200, out)
                if parsed.path == "/wiki/compact":
                    days_val = 30 if payload.get("days") is None else int(payload.get("days"))
                    out = wiki_compact(
                        days=days_val,
                        yes=bool(payload.get("yes")),
                    )
                    if out.get("ok") and out.get("compacted"):
                        cli._invalidate_panel_cache()
                    return self._send(200, out)
                if parsed.path == "/wiki/graph/config":
                    cfg_patch = payload.get("config") if "config" in payload else payload
                    return self._send(200, save_graph_config(cfg_patch))
                if parsed.path == "/queries":
                    return self._send(200, save_query_page(
                        str(payload.get("question") or ""),
                        str(payload.get("answer") or ""),
                        scope=str(payload.get("scope") or ""),
                        project=str(payload.get("project") or ""),
                        session=str(payload.get("session") or ""),
                        memory_ids=payload.get("memoryIds") or None,
                    ))
                if parsed.path == "/wiki/update":
                    updated = wiki_update(
                        str(payload.get("id") or ""),
                        text=payload.get("text"),
                        patch=payload.get("patch") or None,
                    )
                    if not updated.get("ok"):
                        code = 404 if str(updated.get("error") or "") == "memory not found" else 400
                        return self._send(code, updated)
                    items = (updated.get("result") or {}).get("results") or [{}]
                    meta_doc = items[0].get("metadata") or {}
                    cache_patch = {k: meta_doc.get(k) for k in ("scope", "project", "about", "source", "kind", "status", "superseded_by", "title") if k in meta_doc}
                    if payload.get("text"):
                        cache_patch["memory"] = str(payload.get("text"))
                    if cache_patch:
                        cli._update_panel_cache({str(payload.get("id") or ""): cache_patch})
                    return self._send(200, updated)
                if parsed.path == "/delete":
                    ids = payload.get("ids") or []
                    if isinstance(ids, str):
                        ids = [ids]
                    deleted = 0
                    errors = []
                    if storage_backend() == "wiki":
                        wiki = _wiki()
                        for memory_id in ids:
                            try:
                                if wiki.delete_memory(str(memory_id)):
                                    deleted += 1
                            except Exception as exc:
                                errors.append(f"{memory_id}: {type(exc).__name__}: {exc}")
                        cli._purge_panel_cache(ids)
                        return self._send(200, {"ok": len(errors) == 0, "deleted": deleted, "errors": errors})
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
                    if storage_backend() == "wiki":
                        result = wiki_update(str(mid), text=text or None, patch=md or None)
                        if not result.get("ok"):
                            code = 404 if str(result.get("error") or "") == "memory not found" else 400
                            return self._send(code, result)
                        updated_items = (result.get("result") or {}).get("results") or [{}]
                        meta_doc = updated_items[0].get("metadata") or {}
                        patch = {k: meta_doc.get(k) for k in ("scope", "project", "about", "source") if k in meta_doc}
                        if text:
                            patch["memory"] = text
                        if patch:
                            cli._update_panel_cache({mid: patch})
                        return self._send(200, result)
                    with memory_session() as mem_inst:
                        existing = mem_inst.get(str(mid))
                        if existing is None:
                            return self._send(404, {"ok": False, "error": "memory not found"})
                        md = _resolve_scope_patch(str(mid), md, existing.get("metadata") or {})
                        res = mem_inst.update(mid, text=text or None, metadata=md or None)
                    patch = dict(md)
                    if text:
                        patch["memory"] = text
                    if patch:
                        cli._update_panel_cache({mid: patch})
                    return self._send(200, {"ok": True, "result": res})
                if parsed.path == "/embed/config":
                    result = save_embed_config(
                        str(payload.get("baseUrl") or ""),
                        str(payload.get("model") or ""),
                        str(payload.get("apiKey") or ""),
                    )
                    return self._send(200, result)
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
                if parsed.path == "/admin/release":
                    released = release_persistent_store()
                    return self._send(200, {"ok": True, "released": released})
                if parsed.path == "/tools/add":
                    raw_text = payload.get("text")
                    text_arg = raw_text if isinstance(raw_text, list) else str(raw_text or "")
                    meta_arg = dict(payload.get("metadata") or {}) if isinstance(payload.get("metadata"), dict) else {}
                    raw_tags = payload.get("tags")
                    if raw_tags is not None:
                        if isinstance(raw_tags, str):
                            add_tags = [t.strip() for t in raw_tags.split(",") if t.strip()]
                        elif isinstance(raw_tags, list):
                            add_tags = [str(t).strip() for t in raw_tags if str(t).strip()]
                        else:
                            add_tags = []
                        cur_tags = meta_arg.get("tags")
                        if isinstance(cur_tags, str):
                            cur_tags = [t.strip() for t in cur_tags.split(",") if t.strip()]
                        elif isinstance(cur_tags, list):
                            cur_tags = [str(t).strip() for t in cur_tags if str(t).strip()]
                        else:
                            cur_tags = []
                        merged_tags = list(dict.fromkeys(cur_tags + add_tags))
                        if merged_tags:
                            meta_arg["tags"] = merged_tags
                    res_doc = _json.loads(add(
                        text_arg,
                        str(payload.get("user_id") or ""),
                        meta_arg or None,
                        str(payload.get("session") or ""),
                        str(payload.get("project") or ""),
                        str(payload.get("scope") or ""),
                        str(payload.get("about") or ""),
                    ))
                    if res_doc.get("ok"):
                        cli._invalidate_panel_cache()
                    return self._send(200, res_doc)
                if parsed.path == "/tools/transcript":
                    return self._send(200, search_transcript(
                        str(payload.get("query") or ""),
                        session=str(payload.get("session") or ""),
                        project=str(payload.get("project") or ""),
                        limit=int(payload.get("limit") or 10),
                        include_all=bool(payload.get("include_all")),
                    ))
                if parsed.path == "/tools/recall":
                    ctx = recall_context(
                        str(payload.get("query") or ""),
                        token_budget=int(payload.get("token_budget") or 800),
                        scope=str(payload.get("scope") or "auto"),
                        about=str(payload.get("about") or ""),
                        session=str(payload.get("session") or ""),
                        project=str(payload.get("project") or ""),
                    )
                    return self._send(200, {"ok": True, "context": ctx})
                if parsed.path == "/tools/snapshot":
                    return self._send(200, snapshot_context(
                        session=str(payload.get("session") or ""),
                        project=str(payload.get("project") or ""),
                    ))
                if parsed.path == "/tools/recall_step":
                    excl = payload.get("exclude_ids")
                    if not isinstance(excl, list):
                        excl = []
                    return self._send(200, recall_step_context(
                        str(payload.get("query") or ""),
                        session=str(payload.get("session") or ""),
                        project=str(payload.get("project") or ""),
                        exclude_ids=[str(x) for x in excl if x],
                        limit=int(payload.get("limit") or 4),
                    ))
                if parsed.path == "/tools/delete":
                    mid = str(payload.get("memory_id") or "")
                    res_doc = _json.loads(delete(mid))
                    if res_doc.get("ok") and mid:
                        cli._purge_panel_cache([mid])
                    return self._send(200, res_doc)
                if parsed.path == "/assistant/config":
                    import assistant_monitor as am
                    cfg = am.save_config(payload if isinstance(payload, dict) else {})
                    return self._send(200, {"ok": True, "config": cfg, "models": am.available_models()})
                if parsed.path == "/assistant/scan":
                    import assistant_monitor as am
                    res_doc = am.scan_once(
                        force=bool(payload.get("force", True)),
                        project=str(payload.get("project") or ""),
                        session_id=str(payload.get("session") or payload.get("sessionId") or ""),
                        max_reports=int(payload.get("maxReports") or 3),
                    )
                    return self._send(200, res_doc)
                if parsed.path == "/assistant/reports/read":
                    import assistant_monitor as am
                    return self._send(200, am.mark_read(
                        report_id=str(payload.get("id") or ""),
                        all_read=bool(payload.get("all")),
                    ))
                if parsed.path == "/assistant/reports/delete":
                    import assistant_monitor as am
                    return self._send(200, am.delete_reports(
                        report_id=str(payload.get("id") or ""),
                        clear_read=bool(payload.get("clearRead")),
                    ))
                if parsed.path == "/assistant/reports/promote":
                    import assistant_monitor as am
                    rid = str(payload.get("id") or "")
                    rep = am.get_report(rid) if rid else None
                    if not rep:
                        return self._send(404, {"ok": False, "error": "report not found"})
                    target_scope = str(payload.get("scope") or "project").strip().lower()
                    if target_scope not in ("project", "global"):
                        target_scope = "project"
                    proj = str(rep.get("project") or "")
                    if target_scope == "project" and not proj:
                        target_scope = "global"
                    pieces = [str(rep.get("headline") or "").strip(), str(rep.get("summary") or "").strip()]
                    hl = [str(x).strip() for x in (rep.get("highlights") or []) if str(x).strip()]
                    if hl:
                        pieces.append("关键要点：" + "；".join(hl))
                    mem_text = "\n".join([p for p in pieces if p])
                    add_res = _json.loads(add(
                        mem_text,
                        scope=target_scope,
                        project=proj if target_scope == "project" else "",
                        session=str(rep.get("sessionId") or ""),
                        about="agent",
                        metadata={"source": "assistant-report", "tags": ["progress", rep.get("status") or "completed"]},
                    ))
                    if add_res.get("ok"):
                        am.mark_saved_to_memory(rid)
                    return self._send(200 if add_res.get("ok") else 500, add_res)
                if parsed.path == "/assistant/chat":
                    import assistant_monitor as am
                    question = str(payload.get("question") or "").strip()
                    if not question:
                        return self._send(400, {"ok": False, "error": "question is required"})
                    mem_rows = []
                    try:
                        panel_doc = cli.panel_payload(user)
                        if isinstance(panel_doc, dict) and isinstance(panel_doc.get("rows"), list):
                            mem_rows = panel_doc["rows"]
                    except Exception:
                        mem_rows = []
                    res_doc = am.ask_assistant(
                        question=question,
                        project=str(payload.get("project") or ""),
                        memories=mem_rows,
                    )
                    return self._send(200 if res_doc.get("ok") else 400, res_doc)
                if parsed.path == "/assistant/chat/clear":
                    import assistant_monitor as am
                    return self._send(200, am.clear_chat())
                if parsed.path == "/assistant/chat/stream":
                    import assistant_monitor as am
                    question = str(payload.get("question") or "").strip()
                    if not question:
                        return self._send(400, {"ok": False, "error": "question is required"})
                    mem_rows = []
                    try:
                        panel_doc = cli.panel_payload(user)
                        if isinstance(panel_doc, dict) and isinstance(panel_doc.get("rows"), list):
                            mem_rows = panel_doc["rows"]
                    except Exception:
                        mem_rows = []
                    self.send_response(200)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("X-Accel-Buffering", "no")
                    self.send_header("Connection", "close")
                    self.end_headers()
                    try:
                        for ev in am.ask_assistant_stream(
                            question=question,
                            project=str(payload.get("project") or ""),
                            memories=mem_rows,
                        ):
                            chunk = ("data: " + _json.dumps(ev, ensure_ascii=False) + "\n\n").encode("utf-8")
                            self.wfile.write(chunk)
                            self.wfile.flush()
                    except (BrokenPipeError, ConnectionResetError):
                        pass
                    return
                if parsed.path == "/batch":
                    ids = payload.get("ids") or []
                    if isinstance(ids, str):
                        ids = [ids]
                    action = payload.get("action") or "project"
                    if action in ("global", "project"):
                        promoted = 0
                        patches = {}
                        if storage_backend() == "wiki":
                            for mid in ids:
                                try:
                                    stored = _wiki_patch(str(mid), patch={"scope": action})
                                    if stored is not None:
                                        promoted += 1
                                        stored_meta = stored.get("meta") or {}
                                        patches[str(mid)] = {
                                            "scope": stored_meta.get("scope") or action,
                                            "project": stored_meta.get("project") or "",
                                        }
                                except Exception:
                                    pass
                            if patches:
                                cli._update_panel_cache(patches)
                            return self._send(200, {"ok": True, "promoted": promoted, "to": action})
                        with memory_session() as mem_inst:
                            for mid in ids:
                                try:
                                    existing = mem_inst.get(str(mid))
                                    if existing is None:
                                        continue
                                    scope_patch = _resolve_scope_patch(
                                        str(mid), {"scope": action}, existing.get("metadata") or {})
                                    mem_inst.update(str(mid), metadata=scope_patch)
                                    promoted += 1
                                    patches[str(mid)] = scope_patch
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
            os.makedirs(data_dir(), exist_ok=True)
            with open(os.path.join(data_dir(), "http-port.txt"), "w", encoding="utf-8") as fh:
                fh.write(str(base + offset))
            with open(os.path.join(data_dir(), "http-token.txt"), "w", encoding="utf-8") as tfh:
                tfh.write(_instance_token())
        except OSError as exc:
            sys.stderr.write("dsh-mem0: failed to write http-port.txt: " + str(exc) + "\n")
        return base + offset
    return 0


def _sweeper_loop() -> None:
    """Distill finished turns in-process when running as the loopback service.

    Sharing this process means zero Python startup overhead and mutual exclusion
    via _STORE_LOCK instead of competing on Qdrant's file lock.
    """
    interval = int(os.environ.get("MEM0_SWEEP_INTERVAL", "45"))
    script = os.path.join(HERE, "mem0_autosave.py")
    while True:
        time.sleep(interval)
        if _PERSISTENT_MODE and _MEM_SINGLETON is not None and _IDLE_RELEASE_SEC > 0:
            if time.monotonic() - _MEM_LAST_USED > _IDLE_RELEASE_SEC:
                release_persistent_store()
        if _PERSISTENT_MODE:
            try:
                sys.modules.setdefault("mem0_mcp_server", sys.modules.get("__main__", sys.modules[__name__]))
                import mem0_autosave
                done = mem0_autosave.sweep_once(max_turns=3)
                mem0_autosave._log("sweep cycle done turns=" + str(done))
                mem0_autosave.maybe_collect_garbage()
                try:
                    import assistant_monitor as am
                    am.scan_once(force=False, max_reports=2)
                except Exception as exc_am:
                    mem0_autosave._log("assistant monitor failed: " + type(exc_am).__name__ + ": " + str(exc_am))
            except Exception as exc:
                try:
                    import mem0_autosave
                    mem0_autosave._log("sweep failed: " + type(exc).__name__ + ": " + str(exc))
                except Exception:
                    pass
            continue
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
        def _warmup():
            try:
                if (not os.environ.get("MEM0_STATE_DIR")
                        and not os.environ.get("MEM0_WIKI_DIR")
                        and os.path.abspath(ROOT) == os.path.abspath(_DEFAULT_ROOT)):
                    try:
                        import dsh_llm
                        dsh_llm.migrate_legacy_data_dir(ROOT, data_dir())
                    except Exception:
                        pass
                if storage_backend() == "wiki":
                    # Warm the Markdown index instead of mem0: paying for a
                    # Qdrant open here would stall startup for an unused store.
                    _wiki().sync_index()
                    # README promises a one-time background migration from an
                    # existing mem0 store the first time the wiki backend runs.
                    # It is idempotent (data/storage.json records the outcome)
                    # and only fires when the vault is still empty, so a normal
                    # start is a cheap no-op.
                    try:
                        ensure_wiki_migrated()
                    except Exception:
                        pass
                    return
                with memory_session():
                    pass
            except Exception:
                pass

        def _migration_retry_loop():
            """Keep trying the first-run migration while it can still succeed.

            Two things can make the single attempt in _warmup miss:
              - the plugin is still installing mem0's packages in the
                background, and
              - the backend is switched to an empty wiki at runtime, which the
                startup check never saw because it read "mem0" back then.
            So this loop is backend-agnostic and re-reads the backend each
            cycle. ensure_wiki_migrated() is a cheap no-op once the vault holds
            data or the outcome is recorded.
            """
            interval = float(os.environ.get("MEM0_MIGRATION_RETRY_SEC", "60"))
            if interval <= 0:
                return
            # Counts real migration attempts only. Time spent on the mem0
            # backend must not consume the budget: a user who stays on mem0 for
            # a day and then switches to an empty wiki still deserves a full
            # allowance of attempts.
            attempts = 0
            max_attempts = int(os.environ.get("MEM0_MIGRATION_MAX_ATTEMPTS", "240"))
            while True:
                time.sleep(interval)
                try:
                    if storage_backend() != "wiki":
                        # Nothing to migrate while mem0 is the active backend;
                        # this is not an attempt, so do not count it.
                        continue
                    attempts += 1
                    result = ensure_wiki_migrated()
                except Exception:
                    if attempts >= max_attempts:
                        return
                    continue
                # retryable is set while the migration can still succeed later
                # (dependencies missing, store busy). A finished or skipped
                # migration ends the loop.
                if not result.get("retryable"):
                    return
                if attempts >= max_attempts:
                    # Bounded: a permanently broken install must not poll for
                    # the lifetime of the process.
                    return

        threading.Thread(target=_warmup, daemon=True, name="mem0-warmup").start()
        threading.Thread(target=_migration_retry_loop, daemon=True, name="mem0-migrate-retry").start()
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
