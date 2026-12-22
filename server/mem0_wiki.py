"""Markdown-wiki storage backend for the dsh-mem0 memory tools.

One memory is one Markdown file with YAML-ish frontmatter. Retrieval uses
SQLite FTS5 with the trigram tokenizer, which makes Chinese search work
without any vectorizer, embedding endpoint, model download or external
service: the store is a directory the user can read and edit directly.

Layout under ``<root>/data/wiki``::

    wiki/
      session/<project>/<session>/<memory-id>.md
      project/<project>/<memory-id>.md
      global/<memory-id>.md
      index.db                     # FTS5 + wikilink edges (disposable)
      .lock                        # writer lock marker

The three scopes are also three directories, so a project directory can be
opened or deleted on its own and nothing ever leaks across projects: a read
filter is a path prefix plus a session equality, enforced here rather than
left to the caller.

Every file carries its source of truth in the frontmatter (scope, project,
session, about, timestamps). ``index.db`` is only a cache: delete it and the
next query rebuilds it from the Markdown files.
"""

from __future__ import annotations

import hashlib
import os
import re
import sqlite3
import threading
import time
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

SCOPES = ("session", "project", "global")
ABOUTS = ("user", "agent")

# Frontmatter keys written in a fixed order so a diff stays readable.
META_ORDER = ("id", "scope", "project", "session", "about", "created_at", "updated_at", "source", "tags")

_WRITE_LOCK = threading.RLock()


# --------------------------------------------------------------------------
# paths and ids
# --------------------------------------------------------------------------

def _root() -> str:
    """Vault directory; MEM0_WIKI_DIR wins so a test can use a temp vault."""
    value = os.environ.get("MEM0_WIKI_DIR", "")
    if value:
        return os.path.abspath(value)
    return os.path.join(ROOT, "data", "wiki")


def _safe_segment(value: str, fallback: str = "_") -> str:
    """Turn a project/session id into one directory name.

    Windows forbids \\ / : * ? " < > | in file names and DSH session ids are
    opaque, so everything unsafe collapses to '-'. The mapping does not need to
    be reversible: the true value is stored in each file's frontmatter.
    """
    text = str(value or "").strip()
    if not text:
        return fallback
    text = re.sub(r'[\\/:*?"<>|\x00-\x1f]+', "-", text)
    text = text.strip(" .-")
    if not text:
        return fallback
    return text[:80]


def _memory_id() -> str:
    return uuid.uuid4().hex[:20]


_ID_RE = re.compile(r"^[A-Za-z0-9_-]{4,64}$")


def _valid_id(memory_id: str) -> bool:
    return bool(memory_id) and bool(_ID_RE.match(str(memory_id)))


def _dir_for(scope: str, project: str, session: str) -> str:
    base = _root()
    if scope == "global":
        return os.path.join(base, "global")
    if scope == "project":
        return os.path.join(base, "project", _safe_segment(project, "default"))
    return os.path.join(base, "session", _safe_segment(project, "default"), _safe_segment(session, "orphan"))


def _find_path(memory_id: str) -> str:
    """Locate a memory file by id without knowing its scope."""
    if not _valid_id(memory_id):
        return ""
    base = _root()
    stem = str(memory_id) + ".md"
    for scope in SCOPES:
        if scope == "global":
            candidate = os.path.join(base, "global", stem)
            if os.path.isfile(candidate):
                return candidate
            continue
        top = os.path.join(base, scope)
        if not os.path.isdir(top):
            continue
        if scope == "project":
            try:
                buckets = os.listdir(top)
            except OSError:
                continue
            for bucket in buckets:
                candidate = os.path.join(top, bucket, stem)
                if os.path.isfile(candidate):
                    return candidate
            continue
        try:
            buckets = os.listdir(top)
        except OSError:
            continue
        for bucket in buckets:
            sub = os.path.join(top, bucket)
            try:
                sessions = os.listdir(sub)
            except OSError:
                continue
            for sess in sessions:
                candidate = os.path.join(sub, sess, stem)
                if os.path.isfile(candidate):
                    return candidate
    return ""


# --------------------------------------------------------------------------
# frontmatter
# --------------------------------------------------------------------------

def _yaml_quote(value: str) -> str:
    text = str(value)
    if not text:
        return '""'
    if re.search(r'[:#\n"\'\\]', text) or text != text.strip() or text.lower() in ("true", "false", "null"):
        return '"' + text.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n") + '"'
    return text


def _yaml_unquote(value: str) -> str:
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] == '"':
        body = text[1:-1]
        return body.replace("\\n", "\n").replace('\\"', '"').replace("\\\\", "\\")
    if len(text) >= 2 and text[0] == text[-1] == "'":
        return text[1:-1].replace("''", "'")
    return text


def parse_markdown(text: str) -> tuple[dict, str]:
    """Split a memory file into (metadata, body). Never raises on bad input."""
    meta: dict = {}
    body = text
    if text.startswith("---"):
        end = text.find("\n---", 3)
        if end != -1:
            block = text[3:end]
            body = text[end + 4:]
            if body.startswith("\n"):
                body = body[1:]
            for line in block.splitlines():
                line = line.rstrip()
                if not line or line.startswith("#") or ":" not in line:
                    continue
                key, _, raw = line.partition(":")
                key = key.strip()
                if key == "tags":
                    inner = raw.strip()
                    if inner.startswith("[") and inner.endswith("]"):
                        meta["tags"] = [
                            _yaml_unquote(part) for part in inner[1:-1].split(",") if part.strip()
                        ]
                    elif inner:
                        meta["tags"] = [_yaml_unquote(inner)]
                    continue
                meta[key] = _yaml_unquote(raw)
    return meta, body.strip("\n")


def render_markdown(meta: dict, body: str) -> str:
    lines = ["---"]
    written = set()
    for key in META_ORDER:
        if key not in meta:
            continue
        written.add(key)
        value = meta[key]
        if key == "tags":
            tags = [str(t) for t in (value or []) if str(t).strip()]
            lines.append("tags: [" + ", ".join(_yaml_quote(t) for t in tags) + "]")
        else:
            lines.append(key + ": " + _yaml_quote(value))
    for key, value in meta.items():
        if key in written or value in (None, ""):
            continue
        if isinstance(value, (dict, list)):
            continue
        lines.append(str(key) + ": " + _yaml_quote(value))
    lines.append("---")
    lines.append("")
    return "\n".join(lines) + str(body).strip("\n") + "\n"


# --------------------------------------------------------------------------
# index
# --------------------------------------------------------------------------

_DB_NAME = "index.db"


def _db_path() -> str:
    return os.path.join(_root(), _DB_NAME)


def _connect() -> sqlite3.Connection:
    os.makedirs(_root(), exist_ok=True)
    conn = sqlite3.connect(_db_path(), timeout=10.0)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    _ensure_schema(conn)
    return conn


def _ensure_schema(conn: sqlite3.Connection) -> None:
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS memories (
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
    )
    # trigram keeps CJK substring search exact without any tokenizer model.
    try:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5("
            "body, project, session, tags, tokenize='trigram')"
        )
    except sqlite3.OperationalError:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5("
            "body, project, session, tags, tokenize='unicode61 remove_diacritics 2')"
        )
    conn.execute(
        "CREATE TABLE IF NOT EXISTS links (src TEXT NOT NULL, dst TEXT NOT NULL, PRIMARY KEY (src, dst))"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS links_dst ON links(dst)")
    conn.commit()


_LINK_RE = re.compile(r"\[\[([^\[\]|#]{1,120})(?:[|#][^\[\]]*)?\]\]")


def extract_links(body: str) -> list[str]:
    return sorted({m.strip() for m in _LINK_RE.findall(body or "") if m.strip()})


def _upsert(conn: sqlite3.Connection, meta: dict, body: str, path: str, mtime: float) -> None:
    memory_id = str(meta.get("id") or "")
    if not memory_id:
        return
    scope = str(meta.get("scope") or "project")
    conn.execute(
        """
        INSERT INTO memories (id, path, scope, project, session, about, body, source,
                              created_at, updated_at, mtime)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            path=excluded.path, scope=excluded.scope, project=excluded.project,
            session=excluded.session, about=excluded.about, body=excluded.body,
            source=excluded.source, created_at=excluded.created_at,
            updated_at=excluded.updated_at, mtime=excluded.mtime
        """,
        (
            memory_id,
            path,
            scope,
            str(meta.get("project") or ""),
            str(meta.get("session") or ""),
            str(meta.get("about") or "user"),
            body,
            str(meta.get("source") or ""),
            str(meta.get("created_at") or ""),
            str(meta.get("updated_at") or ""),
            mtime,
        ),
    )
    tags = meta.get("tags") or []
    if not isinstance(tags, list):
        tags = [str(tags)]
    conn.execute("DELETE FROM memories_fts WHERE rowid = (SELECT rowid FROM memories WHERE id = ?)", (memory_id,))
    conn.execute(
        "INSERT INTO memories_fts (rowid, body, project, session, tags) "
        "SELECT rowid, ?, ?, ?, ? FROM memories WHERE id = ?",
        (
            body,
            str(meta.get("project") or ""),
            str(meta.get("session") or ""),
            " ".join(str(t) for t in tags),
            memory_id,
        ),
    )
    conn.execute("DELETE FROM links WHERE src = ?", (memory_id,))
    for dst in extract_links(body):
        conn.execute("INSERT OR IGNORE INTO links (src, dst) VALUES (?, ?)", (memory_id, dst))


def _all_files() -> list[tuple[str, str, float]]:
    """(path, scope, mtime) for every memory file in the vault."""
    base = _root()
    out: list[tuple[str, str, float]] = []
    if not os.path.isdir(base):
        return out
    for dirpath, _dirnames, filenames in os.walk(base):
        for name in filenames:
            if not name.endswith(".md"):
                continue
            path = os.path.join(dirpath, name)
            rel = os.path.relpath(path, base)
            scope = rel.split(os.sep, 1)[0]
            if scope not in SCOPES:
                continue
            try:
                mtime = os.path.getmtime(path)
            except OSError:
                continue
            out.append((path, scope, mtime))
    return out


def _index_stale(conn: sqlite3.Connection) -> bool:
    """True when the vault changed since the last sync."""
    try:
        known = {row["path"]: row["mtime"] for row in conn.execute("SELECT path, mtime FROM memories")}
    except sqlite3.OperationalError:
        return True
    seen = set()
    for path, _scope, mtime in _all_files():
        seen.add(path)
        known_mtime = known.get(path)
        if known_mtime is None or abs(float(known_mtime) - mtime) > 1e-6:
            return True
    return len(seen) != len(known)


def sync_index(force: bool = False) -> dict:
    """Bring index.db in line with the Markdown files. Cheap when unchanged."""
    with _WRITE_LOCK:
        conn = _connect()
        try:
            if not force and not _index_stale(conn):
                return {"ok": True, "changed": 0, "unchanged": True}
            current = {}
            for path, _scope, mtime in _all_files():
                current[path] = mtime
            rows = {row["path"]: row for row in conn.execute("SELECT path, mtime FROM memories")}
            removed = [p for p in rows if p not in current]
            for path in removed:
                memory_id = rows[path]["id"]
                conn.execute("DELETE FROM memories WHERE path = ?", (path,))
                conn.execute("DELETE FROM links WHERE src = ?", (memory_id,))
            changed = 0
            for path, mtime in current.items():
                old = rows.get(path)
                if old is not None and abs(float(old["mtime"]) - mtime) <= 1e-6:
                    continue
                try:
                    with open(path, "r", encoding="utf-8") as fh:
                        text = fh.read()
                except OSError:
                    continue
                meta, body = parse_markdown(text)
                meta.setdefault("id", os.path.splitext(os.path.basename(path))[0])
                _upsert(conn, meta, body, path, mtime)
                changed += 1
            # Drop FTS rows whose memory disappeared.
            conn.execute("DELETE FROM memories_fts WHERE rowid NOT IN (SELECT rowid FROM memories)")
            conn.commit()
            return {"ok": True, "changed": changed, "total": len(current), "removed": len(removed)}
        finally:
            conn.close()


# --------------------------------------------------------------------------
# write path
# --------------------------------------------------------------------------

def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _check_scope(scope: str, project: str, session: str) -> str:
    """Downgrade an unsatisfiable scope so nothing lands in the wrong bucket."""
    if scope not in SCOPES:
        scope = "project" if project else "session"
    if scope == "project" and not project:
        return "session" if session else "global"
    if scope == "session" and not session:
        return "project" if project else "global"
    return scope


def write_memory(text: str, scope: str, project: str, session: str, about: str,
                 source: str = "", extra: dict | None = None) -> dict:
    """Create or overwrite one memory file and index it immediately."""
    body = str(text or "").strip()
    if not body:
        raise ValueError("empty memory text")
    scope = _check_scope(scope, project, session)
    about = about if about in ABOUTS else "user"
    meta = {
        "id": _memory_id(),
        "scope": scope,
        "project": project or "",
        "session": session or "",
        "about": about,
        "created_at": _now(),
        "updated_at": _now(),
        "source": source or "",
        "tags": list((extra or {}).get("tags") or []),
    }
    if extra:
        for key, value in extra.items():
            if key == "created_at":
                # A migrated memory keeps the timestamp it was first stored at.
                meta["created_at"] = str(value or meta["created_at"])
                continue
            if key not in meta and value not in (None, ""):
                meta[key] = value
    directory = _dir_for(scope, project, session)
    with _WRITE_LOCK:
        os.makedirs(directory, exist_ok=True)
        path = os.path.join(directory, meta["id"] + ".md")
        tmp = path + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(render_markdown(meta, body))
        os.replace(tmp, path)
        conn = _connect()
        try:
            _upsert(conn, meta, body, path, os.path.getmtime(path))
            conn.commit()
        finally:
            conn.close()
    return {"id": meta["id"], "path": path, "meta": meta, "body": body}


def read_memory(memory_id: str) -> dict | None:
    path = _find_path(memory_id)
    if not path:
        return None
    try:
        with open(path, "r", encoding="utf-8") as fh:
            text = fh.read()
    except OSError:
        return None
    meta, body = parse_markdown(text)
    meta.setdefault("id", memory_id)
    return {"id": str(meta["id"]), "path": path, "meta": meta, "body": body}


def update_memory(memory_id: str, text: str | None = None, patch: dict | None = None) -> dict | None:
    """Edit a memory in place. Changing scope moves the file between buckets."""
    current = read_memory(memory_id)
    if current is None:
        return None
    meta = dict(current["meta"])
    body = current["body"] if text is None else str(text).strip()
    if patch:
        for key, value in patch.items():
            if value in (None, ""):
                continue
            if key in ("scope", "project", "session", "about", "source", "tags"):
                meta[key] = value
    meta["scope"] = _check_scope(str(meta.get("scope") or "project"),
                                 str(meta.get("project") or ""),
                                 str(meta.get("session") or ""))
    meta["updated_at"] = _now()
    target_dir = _dir_for(str(meta["scope"]), str(meta.get("project") or ""), str(meta.get("session") or ""))
    with _WRITE_LOCK:
        os.makedirs(target_dir, exist_ok=True)
        new_path = os.path.join(target_dir, str(meta["id"]) + ".md")
        tmp = new_path + ".tmp"
        with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
            fh.write(render_markdown(meta, body))
        os.replace(tmp, new_path)
        if os.path.abspath(new_path) != os.path.abspath(current["path"]):
            try:
                os.remove(current["path"])
            except OSError:
                pass
        conn = _connect()
        try:
            if os.path.abspath(new_path) != os.path.abspath(current["path"]):
                conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
                conn.execute("DELETE FROM memories_fts WHERE rowid NOT IN (SELECT rowid FROM memories)")
            _upsert(conn, meta, body, new_path, os.path.getmtime(new_path))
            conn.commit()
        finally:
            conn.close()
    return {"id": str(meta["id"]), "path": new_path, "meta": meta, "body": body}


def delete_memory(memory_id: str) -> bool:
    path = _find_path(memory_id)
    if not path:
        return False
    with _WRITE_LOCK:
        try:
            os.remove(path)
        except OSError:
            return False
        conn = _connect()
        try:
            conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
            conn.execute("DELETE FROM memories_fts WHERE rowid NOT IN (SELECT rowid FROM memories)")
            conn.commit()
        finally:
            conn.close()
    return True


def find_by_text(text: str, session: str, project: str) -> dict | None:
    """Exact-body match inside the caller's own buckets, for deduplication."""
    target = str(text or "").strip()
    if not target:
        return None
    sync_index()
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT id, body FROM memories WHERE body = ? AND ("
            " (scope = 'global') OR (scope = 'project' AND project = ?) OR"
            " (scope = 'session' AND project = ? AND session = ?)) LIMIT 1",
            (target, project or "", project or "", session or ""),
        ).fetchall()
    finally:
        conn.close()
    if not rows:
        return None
    return read_memory(str(rows[0]["id"]))


# --------------------------------------------------------------------------
# read path
# --------------------------------------------------------------------------

def _filters_for(scope: str, project: str, session: str, foreign_project: bool) -> list[tuple[str, str]]:
    """Mirror of mem0_mcp_server._scopes_for as (kind, value) path predicates.

    A session filter carries its own project so that reading another project
    can never pick up this project's session memories through a shared id.
    """
    if foreign_project:
        session = ""
    if scope in ("all", "user"):
        out: list[tuple[str, str]] = [("global", "")]
        if project:
            out.append(("project", project))
        if session:
            out.append(("session", session))
        return out
    if scope == "session":
        return [("session", session)] if session else []
    if scope == "project":
        return [("project", project)] if project else []
    if scope == "global":
        return [("global", "")]
    out = [("global", "")]
    if project:
        out.append(("project", project))
    if session:
        out.append(("session", session))
    return out


def _build_where(filters: list[tuple[str, str]], about: str, project: str = "") -> tuple[str, list]:
    clauses = []
    params: list = []
    if not filters:
        return "0", []
    parts = []
    for kind, value in filters:
        if kind == "global":
            parts.append("scope = 'global'")
        elif kind == "project":
            parts.append("(scope = 'project' AND project = ?)")
            params.append(value)
        else:
            parts.append("(scope = 'session' AND session = ? AND project = ?)")
            params.append(value)
            params.append(project or "")
    clauses.append("(" + " OR ".join(parts) + ")")
    if about in ABOUTS:
        clauses.append("about = ?")
        params.append(about)
    return " AND ".join(clauses), params


def _row_to_result(row, score: float | None = None) -> dict:
    created = str(row["created_at"] or "")
    item = {
        "id": row["id"],
        "memory": row["body"],
        "created_at": created,
        "updated_at": str(row["updated_at"] or ""),
        "metadata": {
            "scope": row["scope"],
            "project": row["project"],
            "session_id": row["session"],
            "about": row["about"],
            "source": row["source"],
        },
        "path": row["path"],
    }
    if score is not None:
        item["score"] = round(float(score), 4)
    return item


def _fts_query(query: str) -> str:
    """Build a trigram-safe MATCH expression.

    The trigram tokenizer indexes 3-character windows, so a quoted phrase in
    double quotes is matched as a substring - which is exactly what Chinese
    natural-language queries need. OR the phrases so partial hits still count.
    """
    tokens = [tok for tok in re.split(r"[\s,，。;；:：!！?？、\"'（）()\[\]{}]+", str(query or "")) if tok]
    phrases = []
    for tok in tokens:
        clean = tok.replace('"', " ")
        if len(clean) < 2:
            continue
        phrases.append('"' + clean + '"')
    if not phrases:
        clean = str(query or "").replace('"', " ").strip()
        if len(clean) >= 2:
            phrases.append('"' + clean + '"')
    return " OR ".join(phrases)


def _word_tokens(query: str) -> list[str]:
    """CJK-free tokens that FTS5 can match without the trigram tokenizer."""
    tokens = []
    for raw in re.split(r"[\s,，。;；:：!！?？、\"'（）()\[\]{}]+", str(query or "")):
        token = raw.strip().lower()
        if len(token) < 2:
            continue
        if not re.search(r"[a-z0-9]", token):
            continue
        tokens.append(token)
    return tokens


def _pattern_for(token: str) -> str:
    safe = token.replace('"', "").replace("%", "").replace("_", "")
    if not safe or len(safe) < 2:
        return ""
    return safe + "%"


def search(query: str, scope: str, project: str, session: str, limit: int = 5,
           about: str = "", foreign_project: bool = False) -> list[dict]:
    sync_index()
    filters = _filters_for(scope, project, session, foreign_project)
    if not filters:
        return []
    where, params = _build_where(filters, about, project)
    conn = _connect()
    try:
        scores: dict[str, float] = {}
        rows_by_id: dict[str, object] = {}

        # 1. FTS5: exact substring matching for any language, trigram-indexed.
        match = _fts_query(query)
        if match:
            try:
                for row in conn.execute(
                    "SELECT m.*, bm25(memories_fts) AS rank FROM memories_fts "
                    "JOIN memories m ON m.rowid = memories_fts.rowid "
                    "WHERE memories_fts MATCH ? AND " + where + " LIMIT ?",
                    [match] + params + [max(limit * 8, 60)],
                ):
                    rows_by_id[row["id"]] = row
                    # bm25 is negative-better; map into a 0..1-ish score.
                    rank = float(row["rank"] or 0.0)
                    scores[row["id"]] = 1.0 / (1.0 + abs(rank))
            except sqlite3.OperationalError:
                pass

        # 2. Word tokens (pnpm, bge-m3, D:\\path). The trigram tokenizer splits
        #    on whitespace and punctuation, so a query token that ends up
        #    shorter than 3 characters contributes nothing to a phrase match;
        #    a prefix LIKE recovers exactly those cases.
        for token in _word_tokens(query):
            pattern = _pattern_for(token)
            if not pattern:
                continue
            for row in conn.execute(
                "SELECT * FROM memories WHERE lower(body) LIKE ? AND " + where + " LIMIT ?",
                [pattern] + params + [max(limit * 8, 60)],
            ):
                rows_by_id.setdefault(row["id"], row)
                scores[row["id"]] = max(scores.get(row["id"], 0.0), 0.55)

        # 3. Last resort: a one-character CJK query has no trigram at all.
        if not rows_by_id:
            needle = str(query or "").strip().replace("%", "").replace("_", "")
            if needle:
                for row in conn.execute(
                    "SELECT * FROM memories WHERE body LIKE ? AND " + where +
                    " ORDER BY updated_at DESC LIMIT ?",
                    ["%" + needle + "%"] + params + [max(limit * 4, 20)],
                ):
                    rows_by_id[row["id"]] = row
                    scores[row["id"]] = 0.3
    finally:
        conn.close()

    out = [_row_to_result(row, scores.get(row["id"], 0.0)) for row in rows_by_id.values()]
    out.sort(key=lambda item: (item["score"], str(item["updated_at"] or "")), reverse=True)
    return out[:limit]


def list_recent(scope: str, project: str, session: str, limit: int = 50,
                about: str = "", foreign_project: bool = False) -> list[dict]:
    sync_index()
    filters = _filters_for(scope, project, session, foreign_project)
    if not filters:
        return []
    where, params = _build_where(filters, about, project)
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT * FROM memories WHERE " + where + " ORDER BY updated_at DESC, created_at DESC LIMIT ?",
            params + [max(1, int(limit))],
        ).fetchall()
    finally:
        conn.close()
    return [_row_to_result(row) for row in rows]


def list_bucket(scope: str, project: str = "", session: str = "", limit: int = 2000,
                about: str = "") -> list[dict]:
    """Everything in ONE literal bucket - used by the panel, CLI and migration."""
    where, params = _build_where([(scope, project if scope != "session" else session)], about)
    if where == "0":
        return []
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT * FROM memories WHERE " + where + " ORDER BY created_at DESC LIMIT ?",
            params + [max(1, int(limit))],
        ).fetchall()
    finally:
        conn.close()
    return [_row_to_result(row) for row in rows]


def list_everything(limit: int = 5000, contains: str = "", scope: str = "", about: str = "",
                    project: str = "", session: str = "") -> list[dict]:
    """Flat listing for the panel and CLI: no scope inference, explicit filters."""
    sync_index()
    clauses, params = [], []
    if scope and scope != "all":
        clauses.append("scope = ?")
        params.append(scope)
    if about and about != "all":
        clauses.append("about = ?")
        params.append(about)
    if project:
        clauses.append("project = ?")
        params.append(project)
    if session:
        clauses.append("session = ?")
        params.append(session)
    if contains:
        clauses.append("body LIKE ?")
        params.append("%" + str(contains) + "%")
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT * FROM memories" + where + " ORDER BY created_at DESC LIMIT ?",
            params + [max(1, int(limit))],
        ).fetchall()
    finally:
        conn.close()
    return [_row_to_result(row) for row in rows]


# --------------------------------------------------------------------------
# wiki-native capabilities: links, pages, health
# --------------------------------------------------------------------------

def backlinks(memory_id: str) -> list[dict]:
    """Memories whose body links to this one (by id or by title)."""
    sync_index()
    conn = _connect()
    try:
        targets = {str(memory_id)}
        row = conn.execute("SELECT body FROM memories WHERE id = ?", (memory_id,)).fetchone()
        if row is not None:
            targets |= set(extract_links(str(row["body"] or "")))
        res = []
        for target in targets:
            for link in conn.execute("SELECT src FROM links WHERE dst = ?", (target,)):
                res.append(str(link["src"]))
        if not res:
            return []
        marks = ",".join("?" * len(set(res)))
        rows = conn.execute("SELECT * FROM memories WHERE id IN (" + marks + ")", list(set(res))).fetchall()
    finally:
        conn.close()
    return [_row_to_result(r) for r in rows]


def graph(memory_id: str) -> dict:
    sync_index()
    current = read_memory(memory_id)
    if current is None:
        return {"ok": False, "error": "memory not found"}
    outgoing = extract_links(current["body"])
    return {
        "ok": True,
        "id": memory_id,
        "links": outgoing,
        "backlinks": backlinks(memory_id),
    }


def health() -> dict:
    """Dead wikilinks and orphan pages - the same checks a wiki needs."""
    sync_index()
    conn = _connect()
    try:
        total = conn.execute("SELECT COUNT(*) AS n FROM memories").fetchone()["n"]
        ids = {row["id"] for row in conn.execute("SELECT id FROM memories")}
        titles = {}
        for row in conn.execute("SELECT id, body FROM memories"):
            first = str(row["body"] or "").split("\n", 1)[0].strip("# ").strip()
            if first:
                titles[first] = row["id"]
        dead = []
        for row in conn.execute("SELECT src, dst FROM links"):
            dst = str(row["dst"])
            if dst in ids or dst in titles:
                continue
            if _find_path(dst):
                continue
            dead.append({"from": row["src"], "target": dst})
        linked = {row["src"] for row in conn.execute("SELECT DISTINCT src FROM links")}
        linked |= {row["dst"] for row in conn.execute("SELECT DISTINCT dst FROM links")}
        orphans = [i for i in ids if i not in linked and i not in titles.values()]
    finally:
        conn.close()
    return {"ok": True, "total": total, "deadLinks": dead[:50], "orphans": orphans[:50]}


def stats() -> dict:
    sync_index()
    conn = _connect()
    try:
        by_scope = {row["scope"]: row["n"] for row in conn.execute("SELECT scope, COUNT(*) AS n FROM memories GROUP BY scope")}
        by_about = {row["about"]: row["n"] for row in conn.execute("SELECT about, COUNT(*) AS n FROM memories GROUP BY about")}
        by_project = {row["project"] or "<none>": row["n"] for row in conn.execute(
            "SELECT project, COUNT(*) AS n FROM memories GROUP BY project")}
        by_session = {row["session"] or "<none>": row["n"] for row in conn.execute(
            "SELECT session, COUNT(*) AS n FROM memories WHERE session != '' GROUP BY session")}
        oldest = conn.execute("SELECT MIN(created_at) AS v FROM memories").fetchone()["v"]
        newest = conn.execute("SELECT MAX(created_at) AS v FROM memories").fetchone()["v"]
        total = conn.execute("SELECT COUNT(*) AS n FROM memories").fetchone()["n"]
    finally:
        conn.close()
    return {
        "ok": True,
        "backend": "wiki",
        "total": total,
        "by_scope": by_scope,
        "by_about": by_about,
        "by_project": by_project,
        "by_session": by_session,
        "sessions": len([k for k in by_session if k != "<none>"]),
        "oldest": oldest,
        "newest": newest,
        "vault": _root(),
        "store_mb": round(_dir_size(_root()) / 1048576, 2),
    }


def _dir_size(path: str) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


def delete_bucket(scope: str, project: str = "", session: str = "") -> int:
    """Delete every memory in one bucket (used by gc and session policy)."""
    removed = 0
    for item in list_bucket(scope, project, session, limit=100000):
        if delete_memory(str(item["id"])):
            removed += 1
    return removed
