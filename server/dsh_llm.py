"""Reuse DeepSeek Harness's own LLM configuration for mem0.

DSH stores the active model in ``<DSH_HOME>/profiles/<profile>/cordis.patch.yml``
under two entries:

* ``agent-default-model``  -> ``config: { provider, model }``
* ``llm-pi-ai``            -> ``config.providers.<provider>: { baseURL, apiKeyEnv, api, models[] }``

The matching secret lives in ``<DSH_HOME>/.credentials.yaml`` under ``refs:``.

This module is dependency-free (no PyYAML, no third-party packages): it parses
the small, fixed YAML subset used by that file. Every value can be overridden by
an environment variable, so a user who wants a separate embedding endpoint or a
different model is never locked in.

Environment overrides (all optional):
    MEM0_LLM_PROVIDER   provider key in cordis.patch.yml (else agent-default-model)
    MEM0_LLM_MODEL      chat model id (else agent-default-model)
    MEM0_LLM_BASE_URL   chat base URL (else provider.baseURL)
    MEM0_LLM_API_KEY    chat API key (else provider.apiKeyEnv -> env/credentials)
    MEM0_EMBED_BASE_URL embedding base URL (else chat base URL)
    MEM0_EMBED_MODEL    embedding model id (default: bge-m3)
    MEM0_EMBED_API_KEY  embedding API key (else chat API key)
    MEM0_EMBED_DIMS     embedding dimensions (default: 1024)
"""

from __future__ import annotations

import os
import re
import json
import shutil
import sys


_DEFAULT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _dsh_home() -> str:
    return os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")


def resolve_data_dir(root: str = "") -> str:
    """Resolve writable data/state directory.

    Precedence:
      MEM0_STATE_DIR > MEM0_DATA_DIR > join(_dsh_home(), 'mem0', 'data')
    Note: callers that support legacy ``srv.ROOT`` test monkeypatching can
    fall back to ``join(root, 'data')`` before calling this when ``root``
    differs from ``_DEFAULT_ROOT`` and ``MEM0_STATE_DIR``/``MEM0_DATA_DIR``
    are unset.
    """
    state_dir = str(os.environ.get("MEM0_STATE_DIR") or "").strip()
    if state_dir:
        return os.path.abspath(state_dir)
    data_dir_env = str(os.environ.get("MEM0_DATA_DIR") or "").strip()
    if data_dir_env:
        return os.path.abspath(data_dir_env)
    if root and os.path.isdir(os.path.join(os.path.abspath(root), ".git")):
        return os.path.join(os.path.abspath(root), "data")
    return os.path.join(_dsh_home(), "mem0", "data")


def _has_populated_store(path: str) -> bool:
    """True when ``path`` already holds a non-empty wiki or qdrant store."""
    if not os.path.isdir(path):
        return False
    wiki_dir = os.path.join(path, "wiki")
    if os.path.isdir(wiki_dir):
        for _dp, _dn, files in os.walk(wiki_dir):
            if any(f.endswith(".md") or f == "index.db" for f in files):
                return True
    qdrant_dir = os.path.join(path, "qdrant")
    if os.path.isdir(qdrant_dir):
        try:
            if any(os.scandir(qdrant_dir)):
                return True
        except OSError:
            pass
    return False


def migrate_legacy_data_dir(root: str = "", target_dir: str = "") -> dict:
    """Safely copy ``<root>/data`` to the resolved external data directory once.

    Only copies when the target has neither wiki nor qdrant data yet and the
    legacy ``<root>/data`` directory actually holds data. Never deletes the
    source directory and never runs at module import time.
    """
    base_root = os.path.abspath(root or _DEFAULT_ROOT)
    legacy = os.path.join(base_root, "data")
    dest = os.path.abspath(target_dir or resolve_data_dir(base_root))
    if os.path.normcase(legacy) == os.path.normcase(dest):
        return {"ok": True, "skipped": True, "reason": "same directory"}
    if not os.path.isdir(legacy):
        return {"ok": True, "skipped": True, "reason": "no legacy data"}
    if not (_has_populated_store(legacy) or os.path.isfile(os.path.join(legacy, "storage.json"))):
        return {"ok": True, "skipped": True, "reason": "legacy data empty"}
    marker = os.path.join(dest, ".migrated-from-legacy")
    node_marker = os.path.join(dest, ".migrated-from-root")
    if os.path.isfile(marker) or os.path.isfile(node_marker) or _has_populated_store(dest):
        return {"ok": True, "skipped": True, "reason": "target already initialized"}

    skip_names = {"http-port.txt", "http-token.txt"}
    copied = 0
    os.makedirs(dest, exist_ok=True)
    for dirpath, dirnames, filenames in os.walk(legacy):
        rel = os.path.relpath(dirpath, legacy)
        dst_dir = dest if rel == "." else os.path.join(dest, rel)
        os.makedirs(dst_dir, exist_ok=True)
        dirnames[:] = [d for d in dirnames if not d.endswith(".tmp")]
        for name in filenames:
            if name in skip_names or name.endswith(".tmp") or name.endswith(".lock"):
                continue
            src_file = os.path.join(dirpath, name)
            dst_file = os.path.join(dst_dir, name)
            if os.path.exists(dst_file):
                continue
            try:
                shutil.copy2(src_file, dst_file)
                copied += 1
            except OSError:
                pass
    try:
        with open(marker, "w", encoding="utf-8") as fh:
            fh.write(legacy + "\n")
    except OSError:
        pass
    return {"ok": True, "migrated": True, "from": legacy, "to": dest, "copied": copied}


def _yaml_scalar(value: str):
    s = value.strip()
    if len(s) >= 2 and s[0] == s[-1] and s[0] in ("'", '"'):
        return s[1:-1]
    if s.lower() in ("null", "~"):
        return None
    if s.lower() == "true":
        return True
    if s.lower() == "false":
        return False
    try:
        return int(s)
    except ValueError:
        pass
    try:
        return float(s)
    except ValueError:
        pass
    return s


def parse_yaml_subset(text: str):
    """Parse the maps/lists/scalars subset used by DSH's cordis.patch.yml.

    Deliberately small: it handles indentation-based maps, ``- item`` lists and
    scalar values, which is all the plugin configuration uses. It is not a
    general YAML parser and that is intentional (zero dependencies).
    """
    rows = []
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#"):
            continue
        if " #" in line:
            line = line.split(" #", 1)[0].rstrip()
        rows.append((len(raw) - len(raw.lstrip(" ")), line))
    if not rows:
        return None
    pos = [0]

    def parse(indent: int):
        if pos[0] >= len(rows):
            return None
        is_seq = rows[pos[0]][1].startswith("-")
        node = [] if is_seq else {}
        while pos[0] < len(rows):
            ind, line = rows[pos[0]]
            if ind < indent:
                break
            if ind > indent:
                pos[0] += 1
                continue
            if is_seq:
                if not line.startswith("-"):
                    break
                rest = line[1:].strip()
                pos[0] += 1
                if not rest:
                    node.append(parse(rows[pos[0]][0]) if pos[0] < len(rows) and rows[pos[0]][0] > indent else None)
                elif ":" in rest and rest[0] not in ("'", '"'):
                    entry = {}
                    key, val = rest.split(":", 1)
                    key, val = key.strip(), val.strip()
                    child_indent = indent + 2
                    if val:
                        entry[key] = _yaml_scalar(val)
                    else:
                        entry[key] = parse(rows[pos[0]][0]) if pos[0] < len(rows) and rows[pos[0]][0] > child_indent else None
                    while pos[0] < len(rows) and rows[pos[0]][0] == child_indent and not rows[pos[0]][1].startswith("-"):
                        k2, v2 = rows[pos[0]][1].split(":", 1)
                        k2, v2 = k2.strip(), v2.strip()
                        pos[0] += 1
                        if v2:
                            entry[k2] = _yaml_scalar(v2)
                        else:
                            entry[k2] = parse(rows[pos[0]][0]) if pos[0] < len(rows) and rows[pos[0]][0] > child_indent else None
                    node.append(entry)
                else:
                    node.append(_yaml_scalar(rest))
            else:
                if line.startswith("-") or ":" not in line:
                    pos[0] += 1
                    continue
                key, val = line.split(":", 1)
                key, val = key.strip(), val.strip()
                pos[0] += 1
                if val:
                    node[key] = _yaml_scalar(val)
                else:
                    node[key] = parse(rows[pos[0]][0]) if pos[0] < len(rows) and rows[pos[0]][0] > indent else None
        return node

    return parse(rows[0][0])


def credential(name: str) -> str:
    """Read a secret from the environment, then from DSH's .credentials.yaml refs."""
    if not name:
        # An empty key name must never fall through to the "any indented"
        # regex below and hand back an unrelated secret.
        return ""
    value = os.environ.get(name)
    if value:
        return value
    path = os.path.join(_dsh_home(), ".credentials.yaml")
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            text = fh.read()
    except OSError:
        return ""
    # DSH writes refs either as an inline flow map (`refs: { NAME: value }`)
    # or as an indented block; accept both forms.
    inline = re.search(r"refs\s*:\s*\{([^}]*)\}", text, re.S)
    if inline:
        for part in inline.group(1).split(","):
            if ":" not in part:
                continue
            key, value = part.split(":", 1)
            if key.strip() == name:
                return value.strip().strip("\"'")
    # Match the "refs:" block entry: two-space indent, NAME: value.
    match = re.search(rf"^\s{{2}}{re.escape(name)}\s*:\s*([^\s,}}]+)", text, re.M)
    return match.group(1) if match else ""


def _iter_patch_files():
    """Yield profile patch files, preferring the named/active profile."""
    profiles_dir = os.path.join(_dsh_home(), "profiles")
    preferred = os.environ.get("DSH_PROFILE", "")
    names = []
    if preferred:
        names.append(preferred)
    names += ["desktop", "web"]
    seen = set()
    for name in names:
        path = os.path.join(profiles_dir, name, "cordis.patch.yml")
        if path not in seen and os.path.isfile(path):
            seen.add(path)
            yield path
    # Fall back to any other profile that has a patch file.
    try:
        for name in os.listdir(profiles_dir):
            path = os.path.join(profiles_dir, name, "cordis.patch.yml")
            if path not in seen and os.path.isfile(path):
                seen.add(path)
                yield path
    except OSError:
        pass


def read_dsh_providers():
    """Return ``(active_key, active_model, providers_dict)`` from DSH patch files."""
    for path in _iter_patch_files():
        try:
            with open(path, "r", encoding="utf-8-sig") as fh:
                doc = parse_yaml_subset(fh.read()) or []
        except (OSError, ValueError):
            continue
        if not isinstance(doc, list):
            continue
        default_model, providers = {}, {}
        for entry in doc:
            if not isinstance(entry, dict):
                continue
            if entry.get("id") == "agent-default-model":
                value = entry.get("config") or {}
                default_model = value if isinstance(value, dict) else {}
            elif entry.get("id") == "llm-pi-ai":
                config = entry.get("config") or {}
                providers = config.get("providers") if isinstance(config, dict) else {}
                if not isinstance(providers, dict):
                    providers = {}
        if not providers:
            continue
        provider_key = str(default_model.get("provider") or "")
        if provider_key not in providers:
            provider_key = next(
                (k for k, v in providers.items() if isinstance(v, dict) and v.get("models")),
                "",
            )
        if not provider_key:
            continue
        model_id = str(default_model.get("model") or "")
        provider = providers.get(provider_key) or {}
        if not isinstance(provider, dict):
            continue
        models = provider.get("models") or []
        if not model_id and models and isinstance(models[0], dict):
            model_id = str(models[0].get("id") or "")
        if provider.get("baseURL"):
            return provider_key, model_id, providers
    return "", "", {}


def read_dsh_model():
    """Return (provider_key, provider_config, model_id) for the active model.

    Returns ``({}, {}, "")`` when DSH has no usable configuration.
    """
    key, model_id, providers = read_dsh_providers()
    if not key:
        return {}, {}, ""
    return key, (providers.get(key) or {}), model_id


def llm_config() -> dict:
    """Build a mem0 ``llm`` config block from DSH, with env overrides."""
    _, provider, model = read_dsh_model()
    base_url = os.environ.get("MEM0_LLM_BASE_URL") or str(provider.get("baseURL") or "")
    api_key = os.environ.get("MEM0_LLM_API_KEY") or credential(str(provider.get("apiKeyEnv") or ""))
    model = os.environ.get("MEM0_LLM_MODEL") or model
    config = {
        "model": model or "gpt-4o-mini",
        "temperature": 0.1,
        "max_tokens": 4096,
    }
    if base_url:
        config["openai_base_url"] = base_url
    if api_key:
        config["api_key"] = api_key
    return {"provider": "openai", "config": config}


_EMBED_ROUTE_CACHE: dict[str, tuple[str, str, str]] = {}


def _active_data_dir() -> str:
    srv = sys.modules.get("mem0_mcp_server")
    if srv is not None and callable(getattr(srv, "data_dir", None)):
        return srv.data_dir()
    return resolve_data_dir()


def _embed_route_file() -> str:
    return os.path.join(_active_data_dir(), "embed-route.json")


def saved_embed_config() -> dict:
    """Embedding settings chosen in the memory panel (highest precedence)."""
    srv = sys.modules.get("mem0_mcp_server")
    path = srv._embed_config_path() if (srv is not None and callable(getattr(srv, "_embed_config_path", None))) else os.path.join(_active_data_dir(), "embed-config.json")
    try:
        with open(path, "r", encoding="utf-8-sig") as fh:
            data = json.load(fh) or {}
    except (OSError, ValueError):
        return {}
    return data if isinstance(data, dict) else {}


def remember_embed_provider(model: str, provider_key: str, base_url: str) -> None:
    """Persist which provider successfully served ``model`` embeddings."""
    if not model or not base_url:
        return
    _EMBED_ROUTE_CACHE[model] = (provider_key, base_url, "")
    try:
        path = _embed_route_file()
        os.makedirs(os.path.dirname(path), exist_ok=True)
        data = {}
        try:
            with open(path, "r", encoding="utf-8-sig") as fh:
                import json as _json
                data = _json.load(fh) or {}
        except (OSError, ValueError):
            data = {}
        data[model] = {"provider": provider_key, "base_url": base_url}
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            import json as _json
            _json.dump(data, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, path)
    except OSError:
        pass


def _remembered_embed_provider(model: str) -> str:
    cached = _EMBED_ROUTE_CACHE.get(model)
    if cached and cached[0]:
        return cached[0]
    try:
        import json as _json
        with open(_embed_route_file(), "r", encoding="utf-8-sig") as fh:
            data = _json.load(fh) or {}
        entry = data.get(model) or {}
        return str(entry.get("provider") or "")
    except (OSError, ValueError):
        return ""


def _same_endpoint(left: str, right: str) -> bool:
    return left.rstrip("/").lower() == right.rstrip("/").lower()


def embedder_candidates(model: str = "") -> list[tuple[str, str, str]]:
    """Ordered ``(provider_key, base_url, api_key)`` candidates for embeddings.

    Precedence for the pinned endpoint: the panel value saved in
    ``data/embed-config.json`` wins, unless ``MEM0_EMBED_BASE_URL`` is set with
    its own key. The pinned endpoint is tried first and every discovered
    provider stays behind it, so a stale value cannot block writes forever.
    """
    saved = saved_embed_config()
    embed_model = model or saved.get("model") or os.environ.get("MEM0_EMBED_MODEL", "bge-m3")
    saved_base = str(saved.get("baseUrl") or "").rstrip("/")
    saved_key = str(saved.get("apiKey") or "")
    env_base = os.environ.get("MEM0_EMBED_BASE_URL", "").rstrip("/")
    env_key = os.environ.get("MEM0_EMBED_API_KEY", "")

    pinned_base, pinned_key, pinned_label = "", "", ""
    if saved_base:
        pinned_base, pinned_key, pinned_label = saved_base, saved_key, "saved"
    if env_base and (env_key or not saved_base):
        pinned_base, pinned_key, pinned_label = env_base, env_key, "explicit"
    if pinned_base and not pinned_key:
        _, _, pinned_providers = read_dsh_providers()
        for prov in pinned_providers.values():
            if isinstance(prov, dict) and _same_endpoint(str(prov.get("baseURL") or ""), pinned_base):
                pinned_key = credential(str(prov.get("apiKeyEnv") or ""))
                break

    active_key, _, providers = read_dsh_providers()
    if not providers:
        if pinned_base:
            return [(pinned_label or "explicit", pinned_base, pinned_key or "none")]
        return []

    preferred_key = os.environ.get("MEM0_EMBED_PROVIDER") or _remembered_embed_provider(embed_model)
    ordered_keys = []
    # 1. Explicit MEM0_EMBED_PROVIDER or previously proven provider
    if preferred_key and preferred_key in providers:
        ordered_keys.append(preferred_key)
    # 2. Any provider whose models list explicitly names embed_model
    for k, v in providers.items():
        if k in ordered_keys or not isinstance(v, dict):
            continue
        models = [str(m.get("id") or "") for m in (v.get("models") or []) if isinstance(m, dict)]
        if embed_model in models:
            ordered_keys.append(k)
    # 3. Active chat provider
    if active_key and active_key not in ordered_keys:
        ordered_keys.append(active_key)
    # 4. Remaining configured providers with usable credentials
    for k in providers:
        if k not in ordered_keys:
            ordered_keys.append(k)

    # When an endpoint is pinned, discovered providers keep their own base URL
    # so they remain usable as fallbacks.
    override_base = "" if pinned_base else env_base
    out = []
    for k in ordered_keys:
        prov = providers.get(k) or {}
        if not isinstance(prov, dict):
            continue
        base_url = override_base or str(prov.get("baseURL") or "")
        api_key = ("" if pinned_base else env_key) or credential(str(prov.get("apiKeyEnv") or ""))
        if base_url and api_key:
            out.append((k, base_url, api_key))

    if pinned_base:
        head = (pinned_label or "explicit", pinned_base, pinned_key or "none")
        out = [head] + [c for c in out if not _same_endpoint(c[1], pinned_base)]
    return out


def resolve_embed_route(model: str = "") -> list[tuple[str, str, str]]:
    """Alias kept for callers that probe every embedding route."""
    return embedder_candidates(model)

def embedder_config(preferred_provider: str = "") -> dict:
    """Build a mem0 ``embedder`` config block.

    Inherits DSH provider credentials while supporting dedicated
    MEM0_EMBED_* overrides and multi-provider fallback when the active chat
    gateway does not host the configured embedding model.
    """
    embed_model = os.environ.get("MEM0_EMBED_MODEL", "bge-m3")
    dims = os.environ.get("MEM0_EMBED_DIMS", "1024")
    try:
        dims = int(dims)
    except ValueError:
        dims = 1024
    config = {"model": embed_model, "embedding_dims": dims}

    candidates = embedder_candidates(embed_model)
    chosen = None
    if preferred_provider:
        for cand in candidates:
            if cand[0] == preferred_provider:
                chosen = cand
                break
    if chosen is None and candidates:
        chosen = candidates[0]

    if chosen:
        config["openai_base_url"] = chosen[1]
        config["api_key"] = chosen[2]
    else:
        _, provider, _ = read_dsh_model()
        chat_base = os.environ.get("MEM0_LLM_BASE_URL") or str(provider.get("baseURL") or "")
        chat_key = os.environ.get("MEM0_LLM_API_KEY") or credential(str(provider.get("apiKeyEnv") or ""))
        base_url = os.environ.get("MEM0_EMBED_BASE_URL") or chat_base
        api_key = os.environ.get("MEM0_EMBED_API_KEY") or chat_key
        if base_url:
            config["openai_base_url"] = base_url
        if api_key:
            config["api_key"] = api_key
    return {"provider": "openai", "config": config}


if __name__ == "__main__":
    import json
    key, provider, model = read_dsh_model()
    print("provider:", key or "<none>")
    print("model:", model or "<none>")
    print("baseURL:", provider.get("baseURL", "<none>"))
    print("apiKeyEnv:", provider.get("apiKeyEnv", "<none>"))
    print("embed candidates:", [c[0] for c in embedder_candidates()])
    cfg = embedder_config()
    cfg["config"]["api_key"] = "***" if cfg["config"].get("api_key") else None
    print("embedder:", json.dumps(cfg, ensure_ascii=False))
