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


def _dsh_home() -> str:
    return os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")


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
    value = os.environ.get(name)
    if value:
        return value
    path = os.path.join(_dsh_home(), ".credentials.yaml")
    try:
        with open(path, "r", encoding="utf-8") as fh:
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


def read_dsh_model():
    """Return (provider_key, provider_config, model_id) for the active model.

    Returns ``({}, {}, "")`` when DSH has no usable configuration.
    """
    for path in _iter_patch_files():
        try:
            with open(path, "r", encoding="utf-8") as fh:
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
                default_model = entry.get("config") or {}
            elif entry.get("id") == "llm-pi-ai":
                providers = (entry.get("config") or {}).get("providers") or {}
        if not providers:
            continue
        provider_key = str(default_model.get("provider") or "")
        if provider_key not in providers:
            # First provider with at least one model is a reasonable fallback.
            provider_key = next(
                (k for k, v in providers.items() if isinstance(v, dict) and v.get("models")),
                "",
            )
        if not provider_key:
            continue
        provider = providers.get(provider_key) or {}
        models = provider.get("models") or []
        model_id = str(default_model.get("model") or "")
        if not model_id and models and isinstance(models[0], dict):
            model_id = str(models[0].get("id") or "")
        if provider.get("baseURL"):
            return provider_key, provider, model_id
    return {}, {}, ""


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


def embedder_config() -> dict:
    """Build a mem0 ``embedder`` config block.

    DSH rarely declares an embedding endpoint, so this inherits the chat base
    URL and key (many OpenAI-compatible gateways expose /embeddings too) and
    uses a configurable model id. Override any field via MEM0_EMBED_*.
    """
    _, provider, _ = read_dsh_model()
    chat_base = os.environ.get("MEM0_LLM_BASE_URL") or str(provider.get("baseURL") or "")
    chat_key = os.environ.get("MEM0_LLM_API_KEY") or credential(str(provider.get("apiKeyEnv") or ""))
    base_url = os.environ.get("MEM0_EMBED_BASE_URL") or chat_base
    api_key = os.environ.get("MEM0_EMBED_API_KEY") or chat_key
    dims = os.environ.get("MEM0_EMBED_DIMS", "1024")
    try:
        dims = int(dims)
    except ValueError:
        dims = 1024
    config = {
        "model": os.environ.get("MEM0_EMBED_MODEL", "bge-m3"),
        "embedding_dims": dims,
    }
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
    cfg = embedder_config()
    cfg["config"]["api_key"] = "***" if cfg["config"].get("api_key") else None
    print("embedder:", json.dumps(cfg, ensure_ascii=False))