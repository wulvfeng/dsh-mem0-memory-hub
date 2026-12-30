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

import array
import contextlib
import hashlib
import json
import math
import os
import re
import sqlite3
import sys
import threading
import time
import urllib.error
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
_DEFAULT_ROOT = os.path.dirname(HERE)
ROOT = _DEFAULT_ROOT

SCOPES = ("session", "project", "global")
ABOUTS = ("user", "agent")

# Frontmatter keys written in a fixed order so a diff stays readable.
META_ORDER = ("id", "scope", "project", "session", "about", "turn", "created_at", "updated_at", "source", "tags")


_WRITE_LOCK = threading.RLock()
_FILE_LOCK_LOCAL = threading.local()


# --------------------------------------------------------------------------
# paths and ids
# --------------------------------------------------------------------------

def data_dir() -> str:
    """Unified writable state/data directory (respects env and ROOT overrides)."""
    state_dir = str(os.environ.get("MEM0_STATE_DIR") or "").strip()
    if state_dir:
        return os.path.abspath(state_dir)
    data_env = str(os.environ.get("MEM0_DATA_DIR") or "").strip()
    if data_env:
        return os.path.abspath(data_env)
    if os.path.abspath(ROOT) != os.path.abspath(_DEFAULT_ROOT):
        return os.path.join(os.path.abspath(ROOT), "data")
    srv = sys.modules.get("mem0_mcp_server")
    if srv is not None and callable(getattr(srv, "data_dir", None)):
        return srv.data_dir()
    import dsh_llm
    return dsh_llm.resolve_data_dir(ROOT)


def _root() -> str:
    """Vault directory; MEM0_WIKI_DIR wins so a test can use a temp vault."""
    value = os.environ.get("MEM0_WIKI_DIR", "")
    if value:
        return os.path.abspath(value)
    return os.path.join(data_dir(), "wiki")


@contextlib.contextmanager
def _file_lock(path: str, timeout: float = 10.0):
    """Cross-process advisory file lock via msvcrt.locking (Windows) / fcntl.flock (POSIX)."""
    lock_path = os.path.abspath(str(path) + ".lock")
    key = os.path.normcase(lock_path)
    held = getattr(_FILE_LOCK_LOCAL, "held", None)
    if held is None:
        held = set()
        _FILE_LOCK_LOCAL.held = held
    if key in held:
        yield
        return
    parent = os.path.dirname(lock_path)
    if parent:
        os.makedirs(parent, exist_ok=True)
    fh = open(lock_path, "a+b")
    locked = False
    held.add(key)
    try:
        deadline = time.monotonic() + max(0.1, float(timeout))
        while True:
            try:
                if os.name == "nt":
                    import msvcrt
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_NBLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fh.fileno(), fcntl.LOCK_EX | fcntl.LOCK_NB)
                locked = True
                break
            except OSError:
                if time.monotonic() >= deadline:
                    raise TimeoutError("file lock timeout: " + lock_path)
                time.sleep(0.02)
        yield
    finally:
        held.discard(key)
        if locked:
            try:
                if os.name == "nt":
                    import msvcrt
                    fh.seek(0)
                    msvcrt.locking(fh.fileno(), msvcrt.LK_UNLCK, 1)
                else:
                    import fcntl
                    fcntl.flock(fh.fileno(), fcntl.LOCK_UN)
            except OSError:
                pass
        try:
            fh.close()
        except OSError:
            pass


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
    # Windows device names (CON, NUL, COM1, ...) cannot be directory names.
    if text.split(".", 1)[0].upper() in _WIN_RESERVED:
        text = "_" + text
    return text[:80]


def _memory_id() -> str:
    return uuid.uuid4().hex[:20]


_WIN_RESERVED = {
    "CON", "PRN", "AUX", "NUL",
    *(f"COM{i}" for i in range(1, 10)),
    *(f"LPT{i}" for i in range(1, 10)),
}


def _normalize_tags(value) -> list[str]:
    """Return a clean list of tag strings (frontmatter and index agree)."""
    if value is None:
        return []
    if isinstance(value, str):
        return [part.strip() for part in value.split(",") if part.strip()]
    if isinstance(value, (list, tuple, set)):
        out = []
        for item in value:
            if item is None:
                continue
            text = str(item).strip()
            if text:
                out.append(text)
        return out
    text = str(value).strip()
    return [text] if text else []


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
            for sub in ("", "topics"):
                candidate = os.path.join(base, "global", sub, stem) if sub else os.path.join(base, "global", stem)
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
                for sub in ("", "topics"):
                    candidate = os.path.join(top, bucket, sub, stem) if sub else os.path.join(top, bucket, stem)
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
    if (re.search(r'[:#\n\r\t"\'\\,\[\]]', text) or text != text.strip()
            or text.lower() in ("true", "false", "null")
            or text[0] in "-?&*!|>%@`"):
        escaped = (text.replace("\\", "\\\\").replace('"', '\\"')
                       .replace("\n", "\\n").replace("\r", "\\r").replace("\t", "\\t"))
        return '"' + escaped + '"'
    return text


def _yaml_unquote(value: str) -> str:
    text = value.strip()
    if len(text) >= 2 and text[0] == text[-1] == '"':
        body = text[1:-1]
        # Unescape in one pass. Replacing \\n before \\\\ corrupts a literal
        # Windows path such as C:\\new: its doubled backslash was unescaped
        # first, and the remaining backslash + n was then read as a newline.
        out = []
        i = 0
        mapping = {"n": "\n", "r": "\r", "t": "\t", '"': '"', "\\": "\\"}
        while i < len(body):
            ch = body[i]
            if ch == "\\" and i + 1 < len(body) and body[i + 1] in mapping:
                out.append(mapping[body[i + 1]])
                i += 2
                continue
            out.append(ch)
            i += 1
        return "".join(out)
    if len(text) >= 2 and text[0] == text[-1] == "'":
        return text[1:-1].replace("''", "'")
    return text


def _parse_tag_list(inner: str) -> list[str]:
    """Parse `[a, "b,c"]` while respecting quoted commas/escapes."""
    content = inner[1:-1]
    parts: list[str] = []
    buf: list[str] = []
    quote = ""
    i = 0
    while i < len(content):
        ch = content[i]
        if quote:
            if ch == "\\" and quote == '"' and i + 1 < len(content):
                buf.append(ch)
                buf.append(content[i + 1])
                i += 2
                continue
            buf.append(ch)
            if ch == quote:
                quote = ""
            i += 1
            continue
        if ch in ('"', "'"):
            quote = ch
            buf.append(ch)
            i += 1
            continue
        if ch == ",":
            part = "".join(buf).strip()
            if part:
                parts.append(_yaml_unquote(part))
            buf = []
            i += 1
            continue
        buf.append(ch)
        i += 1
    part = "".join(buf).strip()
    if part:
        parts.append(_yaml_unquote(part))
    return parts


def parse_markdown(text: str) -> tuple[dict, str]:
    """Split a memory file into (metadata, body). Never raises on bad input."""
    text = str(text or "").replace("\r\n", "\n").replace("\r", "\n")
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
                        meta["tags"] = _parse_tag_list(inner)
                    elif inner:
                        meta["tags"] = [_yaml_unquote(inner)]
                    else:
                        meta["tags"] = []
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
            tags = _normalize_tags(value)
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
    # Keep SQLite temp sort tables in RAM: Windows Low-IL sandboxed Python
    # processes cannot create temp files in Medium-IL %TEMP%, which made large
    # ORDER BY queries fail with 'unable to open database file'.
    conn.execute("PRAGMA temp_store=MEMORY")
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
            last_hit    REAL NOT NULL DEFAULT 0,
            turn        TEXT NOT NULL DEFAULT '',
            tags        TEXT NOT NULL DEFAULT '',
            kind        TEXT NOT NULL DEFAULT 'fact',
            status      TEXT NOT NULL DEFAULT 'active',
            superseded_by TEXT NOT NULL DEFAULT '',
            title       TEXT NOT NULL DEFAULT ''
        )
        """
    )
    # Older vaults grew the index before these columns existed. Adding them in
    # place keeps the index usable, but ALTER fills the new columns with '' and
    # sync_index only re-reads files whose mtime changed - so an existing vault
    # would keep losing turn/tags forever. The backfill below repairs that.
    added = False
    for column, default_sql in (
        ("turn", "''"),
        ("tags", "''"),
        ("kind", "'fact'"),
        ("status", "'active'"),
        ("superseded_by", "''"),
        ("title", "''"),
    ):
        try:
            conn.execute(f"ALTER TABLE memories ADD COLUMN {column} TEXT NOT NULL DEFAULT {default_sql}")
            added = True
        except sqlite3.OperationalError:
            pass
    if added:
        # The ALTER filled every existing row with ''. Re-read the Markdown so
        # the columns come back from frontmatter; doing it here means a plain
        # read (not just an explicit rebuild) repairs an upgraded vault.
        backfill_frontmatter_columns(conn)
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
    # Edges are resolved once at index time: `resolved` holds the target memory
    # id when the link could be matched, and is NULL when it dangles. Storing
    # the resolution (instead of guessing per query) keeps recall deterministic
    # and makes `health` report real dead links rather than heuristics.
    conn.execute(
        "CREATE TABLE IF NOT EXISTS links ("
        " src TEXT NOT NULL, dst TEXT NOT NULL, target TEXT,"
        " PRIMARY KEY (src, dst))"
    )
    conn.execute("CREATE INDEX IF NOT EXISTS links_dst ON links(dst)")
    conn.execute("CREATE INDEX IF NOT EXISTS links_target ON links(target)")
    # Raw conversation turns, indexed beside the memories they produced.
    # The transcripts themselves stay in DSH's own session logs; this table is
    # the searchable projection, so a memory can be traced back to the exact
    # turn it came from without storing the conversation twice.
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS turns (
            session     TEXT NOT NULL,
            project     TEXT NOT NULL DEFAULT '',
            turn        INTEGER NOT NULL DEFAULT 0,
            start_seq   INTEGER NOT NULL DEFAULT 0,
            end_seq     INTEGER NOT NULL DEFAULT 0,
            user_text   TEXT NOT NULL DEFAULT '',
            assistant   TEXT NOT NULL DEFAULT '',
            source      TEXT NOT NULL DEFAULT '',
            created_at  TEXT NOT NULL DEFAULT '',
            PRIMARY KEY (session, turn)
        )
        """
    )
    try:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5("
            "user_text, assistant, tokenize='trigram')"
        )
    except sqlite3.OperationalError:
        conn.execute(
            "CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5("
            "user_text, assistant, tokenize='unicode61 remove_diacritics 2')"
        )
    conn.execute("CREATE INDEX IF NOT EXISTS turns_session ON turns(session)")
    conn.execute("CREATE INDEX IF NOT EXISTS turns_created ON turns(created_at)")
    conn.execute("CREATE INDEX IF NOT EXISTS memories_scope_created ON memories(scope, created_at DESC)")
    conn.execute(
        """
        CREATE TABLE IF NOT EXISTS vectors (
            id    TEXT PRIMARY KEY,
            model TEXT NOT NULL DEFAULT '',
            dims  INTEGER NOT NULL DEFAULT 0,
            vec   BLOB NOT NULL
        )
        """
    )
    conn.commit()


_LINK_RE = re.compile(r"\[\[([^\[\]|#]{1,120})(?:[|#][^\[\]]*)?\]\]")

# Shortest link text allowed to resolve by prefix; anything shorter must match
# a memory id or a whole body exactly, otherwise it stays a dead link.
_MIN_PREFIX_LINK = 6


def extract_links(body: str) -> list[str]:
    return sorted({m.strip() for m in _LINK_RE.findall(body or "") if m.strip()})


def _source_visibility(conn: sqlite3.Connection, source_id: str) -> tuple[str, list, str]:
    """SQL predicate + params limiting link targets to what the source can see."""
    if not source_id:
        return "", [], ""
    row = conn.execute(
        "SELECT scope, project, session FROM memories WHERE id = ?", (source_id,)
    ).fetchone()
    if row is None:
        return "", [], ""
    scope = str(row["scope"] or "project")
    project = str(row["project"] or "")
    session = str(row["session"] or "")
    if scope == "global":
        return "scope = 'global'", [], scope
    if scope == "project":
        if not project:
            return "scope = 'global'", [], scope
        return "(scope = 'global' OR (scope = 'project' AND project = ?))", [project], scope
    clauses = ["scope = 'global'"]
    params: list = []
    if project:
        clauses.append("(scope = 'project' AND project = ?)")
        params.append(project)
    if session:
        clauses.append("(scope = 'session' AND project = ? AND session = ?)")
        params.extend([project, session])
    return "(" + " OR ".join(clauses) + ")", params, scope


def _resolve_target(conn: sqlite3.Connection, target: str, self_id: str = "",
                    source_id: str = "") -> str:
    """Map a [[link]] to a memory id: exact id, exact body, then a unique prefix.

    Returns "" when nothing matches. The prefix rule only applies when exactly
    one memory starts with the link text: a shared prefix is ambiguous, and
    guessing there would silently connect a link to an unrelated memory, which
    is worse than showing it as a dead link.
    """
    target = str(target or "").strip()
    if not target:
        return ""
    exclude = source_id or self_id
    visible, vis_params, source_scope = _source_visibility(conn, source_id)
    vis_sql = (" AND " + visible) if visible else ""

    def _best(rows):
        # Prefer the closest bucket when two identical texts are both visible.
        if source_scope == "session":
            order = {"session": 0, "project": 1, "global": 2}
        elif source_scope == "project":
            order = {"project": 0, "global": 1}
        else:
            order = {"global": 0}
        ordered = sorted(rows, key=lambda r: order.get(str(r["scope"]), 9))
        return str(ordered[0]["id"]) if ordered else ""

    if _valid_id(target):
        params = [target] + list(vis_params)
        sql = "SELECT id, scope FROM memories WHERE id = ?" + vis_sql
        if exclude:
            sql += " AND id != ?"
            params.append(exclude)
        row = conn.execute(sql, params).fetchone()
        if row is not None:
            return str(row["id"])
    # Match topic page titles exactly so [[主题标题]] always resolves cleanly.
    t_params = [target] + list(vis_params)
    t_sql = "SELECT id, scope FROM memories WHERE title = ? AND title != '' AND COALESCE(status, 'active') != 'superseded'" + vis_sql
    if exclude:
        t_sql += " AND id != ?"
        t_params.append(exclude)
    t_rows = conn.execute(t_sql, t_params).fetchall()
    if t_rows:
        return _best(t_rows)
    params = [target] + vis_params
    sql = "SELECT id, scope FROM memories WHERE body = ?" + vis_sql
    if exclude:
        sql += " AND id != ?"
        params.append(exclude)
    rows = conn.execute(sql, params).fetchall()
    if rows:
        return _best(rows)
    # Prefix matching is a convenience for "link by the start of the sentence",
    # not a search engine: a two-character link would match almost anything, so
    # require enough text before trusting a prefix.
    if len(target) < _MIN_PREFIX_LINK:
        return ""
    # Escape LIKE wildcards so a memory containing '%' cannot match everything.
    prefix = target.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    params = [prefix + "%"] + vis_params
    sql = "SELECT id, scope FROM memories WHERE body LIKE ? ESCAPE '\\'" + vis_sql
    if exclude:
        sql += " AND id != ?"
        params.append(exclude)
    rows = conn.execute(sql + " LIMIT 2", params).fetchall()
    if len(rows) == 1:
        return str(rows[0]["id"])
    return ""


def _write_links(conn: sqlite3.Connection, memory_id: str, body: str) -> int:
    """Replace this memory's outgoing edges, resolving each target now."""
    conn.execute("DELETE FROM links WHERE src = ?", (memory_id,))
    resolved = 0
    for dst in extract_links(body):
        target = _resolve_target(conn, dst, memory_id, memory_id)
        if target == memory_id:
            target = ""  # self-links are useless in a graph
        conn.execute(
            "INSERT OR IGNORE INTO links (src, dst, target) VALUES (?, ?, ?)",
            (memory_id, dst, target or None),
        )
        if target:
            resolved += 1
    return resolved


def relink_all(conn: sqlite3.Connection | None = None) -> int:
    """Re-resolve dangling links; a newly written memory can satisfy old links.

    Cheap because only rows with target IS NULL are retried, and it is skipped
    entirely when nothing dangles.
    """
    own = conn is None
    conn = _connect() if own else conn
    try:
        rows = conn.execute("SELECT src, dst FROM links WHERE target IS NULL").fetchall()
        fixed = 0
        for row in rows:
            target = _resolve_target(conn, str(row["dst"]), str(row["src"]), str(row["src"]))
            if target and target != row["src"]:
                conn.execute("UPDATE links SET target = ? WHERE src = ? AND dst = ?",
                             (target, row["src"], row["dst"]))
                fixed += 1
        if fixed and own:
            conn.commit()
        return fixed
    finally:
        if own:
            conn.close()


def backfill_frontmatter_columns(conn: sqlite3.Connection) -> int:
    """Re-read every indexed file and refresh turn/tags from its frontmatter.

    Called right after a column is added: the files themselves were never
    modified, so the mtime-based sync would skip them and the new columns would
    stay empty forever.
    """
    rows = conn.execute("SELECT id, path FROM memories").fetchall()
    updated = 0
    for row in rows:
        path = str(row["path"] or "")
        if not path or not os.path.isfile(path):
            continue
        try:
            with open(path, "r", encoding="utf-8") as fh:
                meta, _body = parse_markdown(fh.read())
        except OSError:
            continue
        tags = _normalize_tags(meta.get("tags"))
        tag_text = ",".join(tags)
        turn = str(meta.get("turn") or "")
        kind = str(meta.get("kind") or ("topic" if (os.sep + "topics" + os.sep) in path else "fact"))
        status = str(meta.get("status") or "active")
        superseded_by = str(meta.get("superseded_by") or "")
        title = str(meta.get("title") or "")
        conn.execute(
            "UPDATE memories SET turn = ?, tags = ?, kind = ?, status = ?, superseded_by = ?, title = ? WHERE id = ?",
            (turn, tag_text, kind, status, superseded_by, title, str(row["id"])),
        )
        updated += 1
    if updated:
        conn.commit()
    return updated


def _upsert(conn: sqlite3.Connection, meta: dict, body: str, path: str, mtime: float) -> None:
    memory_id = str(meta.get("id") or "")
    if not memory_id:
        return
    scope = str(meta.get("scope") or "project")
    tags = _normalize_tags(meta.get("tags"))
    tag_text = ",".join(tags)
    previous = conn.execute(
        "SELECT scope, project, session, body FROM memories WHERE id = ?", (memory_id,)
    ).fetchone()
    conn.execute(
        """
        INSERT INTO memories (id, path, scope, project, session, about, body, source,
                              created_at, updated_at, mtime, turn, tags,
                              kind, status, superseded_by, title)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
            path=excluded.path, scope=excluded.scope, project=excluded.project,
            session=excluded.session, about=excluded.about, body=excluded.body,
            source=excluded.source, created_at=excluded.created_at,
            updated_at=excluded.updated_at, mtime=excluded.mtime,
            turn=excluded.turn, tags=excluded.tags,
            kind=excluded.kind, status=excluded.status,
            superseded_by=excluded.superseded_by, title=excluded.title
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
            str(meta.get("turn") or ""),
            tag_text,
            str(meta.get("kind") or ("topic" if (os.sep + "topics" + os.sep) in path else "fact")),
            str(meta.get("status") or "active"),
            str(meta.get("superseded_by") or ""),
            str(meta.get("title") or ""),
        ),
    )
    # If a memory changed bucket/project, incoming links may no longer be
    # visible to their source; turn them dangling so relink_all re-resolves
    # them under the new ownership instead of keeping a cross-project edge.
    if previous is not None:
        old_identity = (str(previous["scope"] or ""), str(previous["project"] or ""),
                        str(previous["session"] or ""))
        new_identity = (scope, str(meta.get("project") or ""), str(meta.get("session") or ""))
        if old_identity != new_identity:
            conn.execute("UPDATE links SET target = NULL WHERE target = ?", (memory_id,))
        if str(previous["body"] or "") != body:
            conn.execute("DELETE FROM vectors WHERE id = ?", (memory_id,))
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
    _write_links(conn, memory_id, body)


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
            low_name = name.lower()
            if low_name in ("index.md", "log.md", "schema.md"):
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


# Re-entry guard for sync_index. It must be per thread: the HTTP server runs
# handlers on separate threads, and a process-wide flag made thread B get
# "unchanged" (and therefore a stale index) whenever thread A was mid-sync.
_SYNC_LOCAL = threading.local()


def _sync_busy() -> bool:
    return bool(getattr(_SYNC_LOCAL, "busy", False))


def _set_sync_busy(value: bool) -> None:
    _SYNC_LOCAL.busy = value


def sync_index(force: bool = False) -> dict:
    """Bring index.db in line with the Markdown files. Cheap when unchanged."""
    # Guard against re-entry: several helpers called from inside a sync
    # (write_schema, stats) would otherwise call straight back into it.
    if _sync_busy():
        return {"ok": True, "changed": 0, "unchanged": True, "reentrant": True}
    _set_sync_busy(True)
    try:
        return _sync_index_inner(force)
    finally:
        _set_sync_busy(False)


def _sync_index_inner(force: bool = False) -> dict:
    with _WRITE_LOCK, _file_lock(_db_path()):
        conn = _connect()
        try:

            if not force and not _index_stale(conn):
                return {"ok": True, "changed": 0, "unchanged": True}
            current = {}
            scopes: dict[str, str] = {}
            for path, file_scope, mtime in _all_files():
                current[path] = mtime
                scopes[path] = file_scope
            rows_by_path: dict[str, list] = {}
            for row in conn.execute("SELECT id, path, mtime FROM memories"):
                rows_by_path.setdefault(str(row["path"]), []).append(row)
            removed_paths = [p for p in rows_by_path if p not in current]
            removed = 0
            for path in removed_paths:
                for row in rows_by_path[path]:
                    memory_id = str(row["id"])
                    conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
                    conn.execute("DELETE FROM links WHERE src = ?", (memory_id,))
                    conn.execute("DELETE FROM vectors WHERE id = ?", (memory_id,))
                    # Edges pointing at the removed memory become dead links again,
                    # exactly as if delete_memory() had been used.
                    conn.execute("UPDATE links SET target = NULL WHERE target = ?", (memory_id,))
                    removed += 1
            changed = 0
            for path, mtime in current.items():
                candidates = rows_by_path.get(path, [])
                if (not force and len(candidates) == 1
                        and abs(float(candidates[0]["mtime"]) - mtime) <= 1e-6):
                    continue
                try:
                    with open(path, "r", encoding="utf-8") as fh:
                        text = fh.read()
                except OSError:
                    continue
                meta, body = parse_markdown(text)
                file_id = str(meta.get("id") or "").strip() or os.path.splitext(os.path.basename(path))[0]
                meta["id"] = file_id
                # A file edited by hand can carry anything: normalise the scope
                # from the directory it actually lives in, and skip empty pages
                # so a half-written file cannot become an empty memory.
                meta["scope"] = scopes.get(path, "project")
                # A hand edit that changes the id in one file used to leave the
                # old id in the index forever (both rows pointed at this path).
                for row in candidates:
                    old_id = str(row["id"])
                    if old_id != file_id:
                        conn.execute("DELETE FROM memories WHERE id = ?", (old_id,))
                        conn.execute("DELETE FROM links WHERE src = ?", (old_id,))
                        conn.execute("DELETE FROM vectors WHERE id = ?", (old_id,))
                        conn.execute("UPDATE links SET target = NULL WHERE target = ?", (old_id,))
                if not str(body).strip():
                    conn.execute("DELETE FROM memories WHERE id = ?", (file_id,))
                    conn.execute("DELETE FROM links WHERE src = ?", (file_id,))
                    conn.execute("DELETE FROM vectors WHERE id = ?", (file_id,))
                    # Incoming edges must go back to being dangling too.
                    conn.execute("UPDATE links SET target = NULL WHERE target = ?", (file_id,))
                    continue
                _upsert(conn, meta, body, path, mtime)
                changed += 1
            # Drop FTS rows whose memory disappeared.
            conn.execute("DELETE FROM memories_fts WHERE rowid NOT IN (SELECT rowid FROM memories)")
            fixed = relink_all(conn)
            conn.commit()

            _invalidate_cache()
            result = {"ok": True, "changed": changed, "total": len(current),
                      "removed": removed, "relinked": fixed}
            # stats() calls sync_index(), so it must be read through the
            # non-reentrant path here - calling the public stats() would
            # recurse forever.
            try:
                write_schema(_stats_locked(conn))
            except Exception:
                pass
            return result
        finally:
            conn.close()


# --------------------------------------------------------------------------
# write path
# --------------------------------------------------------------------------

def _now() -> str:
    return time.strftime("%Y-%m-%d %H:%M:%S")


def _atomic_write(path: str, text: str) -> None:
    """Write one file atomically using a process-unique temp name.

    A fixed `.tmp` sibling collided when two processes updated the same page
    (or SCHEMA.md) at once; temp files never end in `.md`, so the vault scan
    ignores them even if a crash leaves one behind.
    """
    directory = os.path.dirname(path)
    if directory:
        os.makedirs(directory, exist_ok=True)
    with _file_lock(path):
        tmp = path + "." + str(os.getpid()) + "." + uuid.uuid4().hex[:8] + ".tmp"
        try:
            with open(tmp, "w", encoding="utf-8", newline="\n") as fh:
                fh.write(text)
            os.replace(tmp, path)
        except BaseException:
            try:
                os.remove(tmp)
            except OSError:
                pass
            raise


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
    project = str(project or "")
    session = str(session or "")
    about = about if about in ABOUTS else "user"
    meta = {
        "id": _memory_id(),
        "scope": _check_scope(scope, project, session),
        "project": project,
        "session": session,
        "about": about,
        "created_at": _now(),
        "updated_at": _now(),
        "source": str(source or ""),
        "tags": _normalize_tags((extra or {}).get("tags")),
    }
    if extra:
        for key, value in extra.items():
            if key == "created_at":
                # A migrated memory keeps the timestamp it was first stored at.
                meta["created_at"] = str(value or meta["created_at"])
                continue
            if key == "tags":
                meta["tags"] = _normalize_tags(value)
                continue
            if key in ("turn", "source", "session", "project", "about"):
                if value not in (None, ""):
                    meta[key] = str(value)
                continue
            if key not in meta and value not in (None, ""):
                meta[key] = value
    # Identity fields may have been supplied through `extra`; normalise them
    # before choosing the directory so the path and the frontmatter can never
    # disagree about which project/session owns the page.
    project = str(meta.get("project") or "")
    session = str(meta.get("session") or "")
    about = str(meta.get("about") or "user")
    meta["project"] = project
    meta["session"] = session
    meta["about"] = about if about in ABOUTS else "user"
    meta["source"] = str(meta.get("source") or "")
    meta["tags"] = _normalize_tags(meta.get("tags"))
    scope = _check_scope(str(meta.get("scope") or "project"), project, session)
    meta["scope"] = scope
    # A global memory belongs to no project: keeping one would make it show up
    # in per-project views that filter on the project field.
    if scope == "global":
        meta["project"] = ""
    directory = _dir_for(scope, str(meta.get("project") or ""), session)
    if str(meta.get("kind") or "fact") == "topic" and scope in ("global", "project"):
        directory = os.path.join(directory, "topics")
    with _WRITE_LOCK, _file_lock(_db_path()):
        path = os.path.join(directory, meta["id"] + ".md")
        _atomic_write(path, render_markdown(meta, body))
        conn = _connect()
        try:
            _upsert(conn, meta, body, path, os.path.getmtime(path))
            relink_all(conn)
            if hybrid_vector_enabled():
                _maybe_store_vector(conn, meta["id"], body)
            conn.commit()
        finally:
            conn.close()
    _invalidate_cache()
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
    with _WRITE_LOCK, _file_lock(_db_path()):
        current = read_memory(memory_id)
        if current is None:
            return None
        meta = dict(current["meta"])
        body = current["body"] if text is None else str(text).strip()
        if not body:
            raise ValueError("empty memory text")
        patch = patch or {}
        requested_scope = str(patch.get("scope") or "").strip()
        if requested_scope and requested_scope not in SCOPES:
            raise ValueError("invalid scope: " + requested_scope)
        for key, value in patch.items():
            if key in ("status", "superseded_by", "kind", "title"):
                if value is None:
                    continue
                if key == "status":
                    st_val = str(value).strip().lower()
                    if st_val in ("active", "superseded"):
                        meta["status"] = st_val
                        if st_val == "active":
                            meta["superseded_by"] = ""
                elif key == "kind":
                    kd_val = str(value).strip().lower()
                    if kd_val in ("fact", "topic"):
                        meta["kind"] = kd_val
                else:
                    meta[key] = str(value)
                continue
            if value in (None, ""):
                continue
            if key == "tags":
                meta["tags"] = _normalize_tags(value)
            elif key == "about":
                if str(value) in ABOUTS:
                    meta["about"] = str(value)
            elif key in ("scope", "project", "session", "source"):
                meta[key] = str(value)
        project = str(meta.get("project") or "")
        session = str(meta.get("session") or "")
        # Do not silently downgrade an explicit promotion request to another
        # bucket: a global>`project` update without a project used to become a
        # session memory while callers were told the promotion succeeded.
        if requested_scope == "project" and not project:
            raise ValueError("project required when changing scope to project")
        if requested_scope == "session" and not session:
            raise ValueError("session required when changing scope to session")
        about = str(meta.get("about") or "user")
        meta["about"] = about if about in ABOUTS else "user"
        meta["project"] = project
        meta["session"] = session
        meta["source"] = str(meta.get("source") or "")
        meta["tags"] = _normalize_tags(meta.get("tags"))
        meta["scope"] = _check_scope(str(meta.get("scope") or "project"), project, session)
        if meta["scope"] == "global":
            meta["project"] = ""
        meta["updated_at"] = _now()
        target_dir = _dir_for(str(meta["scope"]), str(meta.get("project") or ""), session)
        if str(meta.get("kind") or "fact") == "topic" and str(meta["scope"]) in ("global", "project"):
            target_dir = os.path.join(target_dir, "topics")
        new_path = os.path.join(target_dir, str(meta["id"]) + ".md")
        moved = os.path.abspath(new_path) != os.path.abspath(current["path"])
        _atomic_write(new_path, render_markdown(meta, body))
        if moved:
            try:
                os.remove(current["path"])
            except OSError:
                pass
        conn = _connect()
        try:
            # _upsert updates the row in place, preserving strength/last_hit.
            _upsert(conn, meta, body, new_path, os.path.getmtime(new_path))
            relink_all(conn)
            if hybrid_vector_enabled() and text is not None:
                _maybe_store_vector(conn, str(meta["id"]), body)
            conn.commit()
        finally:
            conn.close()
    _invalidate_cache()
    return {"id": str(meta["id"]), "path": new_path, "meta": meta, "body": body}


def delete_memory(memory_id: str) -> bool:
    with _WRITE_LOCK, _file_lock(_db_path()):
        path = _find_path(memory_id)
        if not path:
            return False
        try:
            os.remove(path)
        except OSError:
            return False
        conn = _connect()
        try:
            conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
            conn.execute("DELETE FROM memories_fts WHERE rowid NOT IN (SELECT rowid FROM memories)")
            conn.execute("DELETE FROM links WHERE src = ?", (memory_id,))
            conn.execute("DELETE FROM vectors WHERE id = ?", (memory_id,))
            conn.execute("UPDATE links SET target = NULL WHERE target = ?", (memory_id,))
            conn.commit()
        finally:
            conn.close()
    _invalidate_cache()
    return True


def find_by_text(text: str, session: str, project: str, about: str = "") -> dict | None:
    """Exact-body match inside the caller's own buckets, for deduplication."""
    target = str(text or "").strip()
    if not target:
        return None
    sync_index()
    conn = _connect()
    try:
        sql = (
            "SELECT id, body FROM memories WHERE body = ? AND COALESCE(status, 'active') != 'superseded' AND ("
            " (scope = 'global') OR (scope = 'project' AND project = ?) OR"
            " (scope = 'session' AND project = ? AND session = ?))"
        )
        params: list = [target, project or "", project or "", session or ""]
        if about in ABOUTS:
            sql += " AND about = ?"
            params.append(about)
        rows = conn.execute(sql + " LIMIT 1", params).fetchall()
    finally:
        conn.close()
    if not rows:
        return None
    return read_memory(str(rows[0]["id"]))


def find_by_turn_raw(session: str, project: str, turn: str, about: str = "user") -> dict | None:
    """Find an existing auto-captured raw turn snapshot for (project, session, turn)."""
    sid = str(session or "").strip()
    trn = str(turn or "").strip()
    if not sid or not trn:
        return None
    sync_index()
    conn = _connect()
    try:
        sql = (
            "SELECT id, body FROM memories WHERE scope = 'session' AND project = ? AND session = ? "
            "AND turn = ? AND source IN ('sweep', 'autosave', 'backfill') "
            "AND COALESCE(status, 'active') != 'superseded' "
        )
        params: list = [project or "", sid, trn]
        if about in ABOUTS:
            sql += "AND about = ? "
            params.append(about)
        sql += "ORDER BY updated_at DESC, created_at DESC, mtime DESC"
        rows = conn.execute(sql, params).fetchall()
    finally:
        conn.close()
    for row in rows:
        if str(row["body"] or "").lstrip().startswith("**用户**："):
            return read_memory(str(row["id"]))
    return None


def dedupe_session_snapshots(yes: bool = False) -> dict:
    """Remove duplicate auto-captured session memories while keeping the newest/fullest copy.

    Targets two strictly safe classes inside scope=session (source in sweep/autosave):
      1. Multiple raw "**用户**：..." snapshots for the same (project, session, turn).
      2. Exact-body duplicates within the same (project, session, about).
    """
    sync_index()
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT id, project, session, about, turn, source, body, created_at, updated_at, mtime "
            "FROM memories WHERE scope = 'session' AND COALESCE(status, 'active') != 'superseded' "
            "AND source IN ('sweep', 'autosave')"
        ).fetchall()
    finally:
        conn.close()
    raw_by_turn: dict[tuple[str, str, str, str], list[dict]] = {}
    for r in rows:
        rec = dict(r)
        body = str(rec.get("body") or "").strip()
        trn = str(rec.get("turn") or "").strip()
        if trn and body.startswith("**用户**："):
            key = (str(rec.get("project") or ""), str(rec.get("session") or ""), str(rec.get("about") or "user"), trn)
            raw_by_turn.setdefault(key, []).append(rec)
    to_delete: dict[str, dict] = {}
    kept_ids: set[str] = set()
    for _key, group in raw_by_turn.items():
        if len(group) <= 1:
            continue
        # Keep the longest (most complete) snapshot, breaking ties by newest timestamp.
        group.sort(key=lambda x: (len(str(x.get("body") or "")), str(x.get("updated_at") or ""), str(x.get("created_at") or ""), float(x.get("mtime") or 0.0)), reverse=True)
        kept_ids.add(str(group[0]["id"]))
        for dup in group[1:]:
            to_delete[str(dup["id"])] = {"id": str(dup["id"]), "session": str(dup.get("session") or ""), "turn": str(dup.get("turn") or ""), "reason": "duplicate-turn-snapshot"}
    # Second pass: exact identical body duplicates inside the same session (catches legacy turn="" duplicates).
    by_exact: dict[tuple[str, str, str, str], list[dict]] = {}
    for r in rows:
        mid = str(r["id"])
        if mid in to_delete:
            continue
        body = str(r["body"] or "").strip()
        if not body:
            continue
        key = (str(r["project"] or ""), str(r["session"] or ""), str(r["about"] or "user"), body)
        by_exact.setdefault(key, []).append(dict(r))
    for _key, group in by_exact.items():
        if len(group) <= 1:
            continue
        group.sort(key=lambda x: (1 if str(x.get("id")) in kept_ids else 0, str(x.get("updated_at") or ""), str(x.get("created_at") or ""), float(x.get("mtime") or 0.0)), reverse=True)
        for dup in group[1:]:
            to_delete[str(dup["id"])] = {"id": str(dup["id"]), "session": str(dup.get("session") or ""), "turn": str(dup.get("turn") or ""), "reason": "exact-body-duplicate"}
    removed = 0
    if yes and to_delete:
        for mid in list(to_delete.keys()):
            if delete_memory(mid):
                removed += 1
    sessions_affected = sorted({d["session"] for d in to_delete.values() if d.get("session")})
    return {
        "ok": True,
        "dryRun": not bool(yes),
        "candidates": len(to_delete),
        "removed": removed,
        "sessions": sessions_affected,
    }


def _extract_chat_content(doc: dict) -> str:
    choices = doc.get("choices") or []
    if not choices:
        return ""
    msg = choices[0].get("message") or {}
    content = msg.get("content")
    if isinstance(content, list):
        parts = [str(p.get("text") or "") for p in content if isinstance(p, dict) and p.get("type") == "text"]
        return "\n".join(parts).strip()
    return str(content or "").strip()


def openai_chat_completion(
    base_url: str | None,
    api_key: str,
    model: str,
    messages: list[dict],
    *,
    temperature: float = 0.1,
    max_tokens: int = 4096,
    timeout: float = 35.0,
    json_mode: bool = False,
) -> str | None:
    """Zero-dependency OpenAI-compatible /chat/completions helper via urllib."""
    key = str(api_key or "").strip()
    if not key:
        return None
    # Honor in-memory test stubs injected into sys.modules["openai"] while keeping
    # production runs completely independent of the optional openai package.
    stub_mod = sys.modules.get("openai")
    if stub_mod is not None and getattr(stub_mod, "__file__", None) is None and hasattr(stub_mod, "OpenAI"):
        try:
            client = stub_mod.OpenAI(api_key=key, base_url=base_url, timeout=float(timeout or 35.0))
            if json_mode:
                try:
                    resp = client.chat.completions.create(
                        model=model, messages=messages, temperature=temperature,
                        max_tokens=max_tokens, response_format={"type": "json_object"},
                    )
                except Exception:
                    resp = client.chat.completions.create(
                        model=model, messages=messages, temperature=temperature, max_tokens=max_tokens,
                    )
            else:
                resp = client.chat.completions.create(
                    model=model, messages=messages, temperature=temperature, max_tokens=max_tokens,
                )
            return str((resp.choices[0].message.content if resp and resp.choices else "") or "").strip()
        except Exception:
            return None
    root_url = (str(base_url or "").strip() or "https://api.openai.com/v1").rstrip("/")
    endpoint = root_url if root_url.endswith("/chat/completions") else (root_url + "/chat/completions")
    headers = {
        "Content-Type": "application/json",
        "Authorization": "Bearer " + key,
    }
    attempts = [True, False] if json_mode else [False]
    for use_json in attempts:
        payload: dict = {
            "model": model,
            "messages": messages,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if use_json:
            payload["response_format"] = {"type": "json_object"}
        req = urllib.request.Request(
            endpoint,
            data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
            headers=headers,
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=float(timeout or 35.0)) as resp:
                raw = resp.read().decode("utf-8", "replace")
            doc = json.loads(raw)
            return _extract_chat_content(doc)
        except Exception:
            if use_json:
                continue
            return None
    return None


def openai_embeddings(
    base_url: str | None,
    api_key: str,
    model: str,
    inputs: list[str],
    *,
    timeout: float = 8.0,
) -> list[list[float]]:
    """Zero-dependency OpenAI-compatible /embeddings helper via urllib."""
    stub_mod = sys.modules.get("openai")
    if stub_mod is not None and getattr(stub_mod, "__file__", None) is None and hasattr(stub_mod, "OpenAI"):
        client = stub_mod.OpenAI(api_key=str(api_key or "").strip() or "none", base_url=base_url, timeout=float(timeout or 8.0))
        resp = client.embeddings.create(model=model, input=inputs, encoding_format="float")
        data = sorted(resp.data, key=lambda x: getattr(x, "index", 0))
        return [[float(v) for v in item.embedding] for item in data]
    root_url = (str(base_url or "").strip() or "https://api.openai.com/v1").rstrip("/")
    endpoint = root_url if root_url.endswith("/embeddings") else (root_url + "/embeddings")
    payload = {
        "model": model,
        "input": inputs,
        "encoding_format": "float",
    }
    req = urllib.request.Request(
        endpoint,
        data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + (str(api_key or "").strip() or "none"),
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=float(timeout or 8.0)) as resp:
            raw = resp.read().decode("utf-8", "replace")
    except urllib.error.HTTPError as exc:
        detail = ""
        try:
            detail = exc.read().decode("utf-8", "replace")[:180]
        except Exception:
            pass
        raise RuntimeError(f"HTTP {exc.code}: {detail or exc.reason}") from exc
    doc = json.loads(raw)
    data = doc.get("data") if isinstance(doc, dict) else None
    if not isinstance(data, list) or not data:
        raise RuntimeError("embedding response missing data")
    data = sorted(data, key=lambda item: int(item.get("index", 0)) if isinstance(item, dict) else 0)
    return [[float(v) for v in (item.get("embedding") or [])] for item in data if isinstance(item, dict)]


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
        # "all" covers every session of THIS project plus global, so it must
        # not narrow to the calling session - doing so silently made it equal
        # to "auto" and hid memories written by sibling sessions.
        out: list[tuple[str, str]] = [("global", "")]
        if project:
            out.append(("project", project))
            # Every session of the project: the marker value is ignored for
            # this kind, the project equality in the WHERE clause does the work.
            out.append(("project_sessions", project))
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
        elif kind == "project_sessions":
            # Every session memory belonging to this project, whoever wrote it.
            parts.append("(scope = 'session' AND project = ?)")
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
    keys = row.keys() if hasattr(row, "keys") else ()
    turn = str(row["turn"] or "") if "turn" in keys else ""
    tag_text = str(row["tags"] or "") if "tags" in keys else ""
    kind = str(row["kind"] or "fact") if "kind" in keys else "fact"
    status = str(row["status"] or "active") if "status" in keys else "active"
    superseded_by = str(row["superseded_by"] or "") if "superseded_by" in keys else ""
    title = str(row["title"] or "") if "title" in keys else ""
    metadata = {
        "scope": row["scope"],
        "project": row["project"],
        "session_id": row["session"],
        "about": row["about"],
        "source": row["source"],
        "kind": kind,
        "status": status,
    }
    if superseded_by:
        metadata["superseded_by"] = superseded_by
    if title:
        metadata["title"] = title
    # turn and tags live in the frontmatter; surfacing them here is what makes
    # an export/import round trip able to restore them.
    if turn:
        metadata["turn"] = turn
    if tag_text:
        metadata["tags"] = [t for t in tag_text.split(",") if t]
    item = {
        "id": row["id"],
        "memory": row["body"],
        "created_at": created,
        "updated_at": str(row["updated_at"] or ""),
        "metadata": metadata,
        "path": row["path"],
    }
    if score is not None:
        item["score"] = round(float(score), 4)
    return item


_QUERY_SPLIT_RE = re.compile(r"[\s,，。;；:：!！?？、\"'（）()\[\]{}]+")


def _query_terms(query: str) -> list[str]:
    """Terms long enough to be useful, punctuation/whitespace separated."""
    out = []
    for raw in _QUERY_SPLIT_RE.split(str(query or "")):
        tok = raw.strip()
        if len(tok) >= 2:
            out.append(tok)
    return out


def _fts_query(query: str) -> str:
    """Build a trigram-safe MATCH expression.

    The trigram tokenizer indexes 3-character windows, so a quoted phrase in
    double quotes is matched as a substring - which is exactly what Chinese
    natural-language queries need. OR the phrases so partial hits still count.
    """
    phrases = []
    for tok in _query_terms(query):
        clean = tok.replace('"', " ").strip()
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


def _like_pattern(token: str) -> str:
    """Escaped `%token%` substring pattern for a LIKE ... ESCAPE '\\' query."""
    safe = str(token or "").replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
    return "%" + safe + "%"


_CJK_RE = re.compile(r"[\u3400-\u9fff\u3040-\u30ff\uac00-\ud7af]")


def query_tokens(query: str) -> list[str]:
    """Split a query into matchable tokens, splitting CJK runs into bigrams.

    CJK has no word boundaries, so a run longer than two characters becomes
    overlapping bigrams ("知识图谱怎么用" -> 知识/识图/图谱/谱怎/怎么/么用).
    Those bigrams feed coverage scoring in the temporal and graph strategies;
    the FTS index itself stays on the trigram tokenizer, which handles exact
    substring matching for every language.
    """
    tokens: list[str] = []
    for tok in re.findall(r"\w+", str(query or "").lower()):
        if len(tok) > 2 and _CJK_RE.search(tok):
            tokens.extend(tok[i:i + 2] for i in range(len(tok) - 1))
        elif tok:
            tokens.append(tok)
    return tokens


def rrf_fusion(ranked_lists: list[list[dict]], k: int = 60) -> list[dict]:
    """Reciprocal Rank Fusion: score = sum(1 / (k + rank)) across lists."""
    scores: dict[str, float] = {}
    items: dict[str, dict] = {}
    via: dict[str, list[str]] = {}
    for name, results in ranked_lists:
        for rank, item in enumerate(results, start=1):
            key = str(item.get("id") or "")
            if not key:
                continue
            items.setdefault(key, item)
            scores[key] = scores.get(key, 0.0) + 1.0 / (k + rank)
            via.setdefault(key, []).append(name)
    fused = []
    for key, score in sorted(scores.items(), key=lambda kv: kv[1], reverse=True):
        merged = dict(items[key])
        merged["score"] = round(score, 4)
        merged["via"] = via.get(key, [])
        fused.append(merged)
    return fused


def _neighborhood(conn: sqlite3.Connection, memory_id: str, hops: int = 2) -> dict[str, float]:
    """Weighted BFS over resolved wikilink edges: forward 1.0, backlink 0.8, hop-2 0.5."""
    out: dict[str, float] = {}
    forward: list[str] = []
    for row in conn.execute(
        "SELECT target FROM links WHERE src = ? AND target IS NOT NULL", (memory_id,)
    ):
        dst = str(row["target"])
        if dst != memory_id:
            out[dst] = max(out.get(dst, 0.0), 1.0)
            forward.append(dst)
    for row in conn.execute(
        "SELECT src FROM links WHERE target = ?", (memory_id,)
    ):
        src = str(row["src"])
        if src != memory_id:
            out[src] = max(out.get(src, 0.0), 0.8)
    if hops >= 2:
        for hop1 in forward:
            for row in conn.execute(
                "SELECT target FROM links WHERE src = ? AND target IS NOT NULL", (hop1,)
            ):
                dst = str(row["target"])
                if dst != memory_id and dst not in out:
                    out[dst] = 0.5
    return out


_SYNONYM_GROUPS = (
    ("网关", "代理", "gateway", "endpoint", "proxy", "baseurl"),
    ("偏好", "习惯", "喜欢", "倾向", "preference", "prefer"),
    ("桌面", "desktop"),
    ("配置", "设置", "config", "settings", "setting"),
    ("构建", "打包", "编译", "build", "pack", "bundle"),
    ("发布", "发版", "上线", "部署", "release", "deploy"),
    ("测试", "单测", "回归", "自测", "test", "selftest", "unittest"),
    ("记忆", "笔记", "备忘", "memory", "memo", "note"),
    ("会话", "对话", "聊天", "session", "chat", "conversation"),
    ("项目", "工程", "仓库", "project", "repo"),
    ("存储", "数据库", "向量", "storage", "database", "vector", "qdrant"),
    ("模型", "大模型", "model", "llm"),
    ("插件", "扩展", "plugin", "extension"),
    ("目录", "路径", "文件夹", "directory", "path", "folder"),
    ("密钥", "凭证", "token", "key", "apikey", "credential"),
)


def _expand_query_terms(query: str) -> list[str]:
    """Expand query terms with bilingual (CN/EN) domain synonyms."""
    q_str = str(query or "").strip()
    q_low = q_str.lower()
    base = _query_terms(q_str)
    if not base and len(q_str) >= 2:
        base = [q_str]
    out: list[str] = []
    seen: set[str] = set()
    for tok in base:
        low = tok.lower()
        if low not in seen:
            seen.add(low)
            out.append(tok)
    for group in _SYNONYM_GROUPS:
        matched = False
        for alias in group:
            if _CJK_RE.search(alias):
                if alias in q_low:
                    matched = True
                    break
            else:
                if re.search(r"(?<![a-z0-9])" + re.escape(alias) + r"(?![a-z0-9])", q_low):
                    matched = True
                    break
        if matched:
            for alias in group:
                if alias not in seen:
                    seen.add(alias)
                    out.append(alias)
    return out


def hybrid_vector_enabled() -> bool:
    """True when optional wiki vector sidecar search is enabled."""
    env = str(os.environ.get("MEM0_HYBRID_VECTOR", "") or "").strip().lower()
    if env in ("1", "true", "yes", "on"):
        return True
    if env in ("0", "false", "no", "off"):
        return False
    srv = sys.modules.get("mem0_mcp_server")
    if srv is not None and callable(getattr(srv, "hybrid_vector_enabled", None)):
        try:
            return bool(srv.hybrid_vector_enabled())
        except Exception:
            pass
    try:
        with open(os.path.join(data_dir(), "storage.json"), "r", encoding="utf-8") as fh:
            doc = json.load(fh) or {}
        if isinstance(doc, dict):
            return bool(doc.get("hybridVector", False))
    except (OSError, ValueError):
        pass
    return False


def _ensure_pylibs() -> None:
    pylibs = os.path.join(_DEFAULT_ROOT, "pylibs")
    if pylibs not in sys.path:
        sys.path.insert(1, pylibs)


def _pack_vec(vec: list[float]) -> bytes:
    arr = array.array("f", [float(x) for x in vec])
    return arr.tobytes()


def _unpack_vec(blob: bytes) -> list[float]:
    arr = array.array("f")
    arr.frombytes(blob)
    return list(arr)


def _cosine_sim(a: list[float], b: list[float]) -> float:
    if not a or not b or len(a) != len(b):
        return 0.0
    dot = 0.0
    na = 0.0
    nb = 0.0
    for x, y in zip(a, b):
        dot += x * y
        na += x * x
        nb += y * y
    denom = math.sqrt(na) * math.sqrt(nb)
    return (dot / denom) if denom > 1e-12 else 0.0


def _embed_texts(texts: list[str]) -> tuple[str, list[list[float]]] | None:
    """Embed texts using configured DSH embedder candidates; returns None on any error."""
    clean = [str(t or "").replace("\n", " ").strip() for t in (texts or [])]
    if not clean or any(not t for t in clean):
        return None
    try:
        import dsh_llm
        saved = dsh_llm.saved_embed_config()
        model = str(saved.get("model") or os.environ.get("MEM0_EMBED_MODEL") or "bge-m3")
        candidates = dsh_llm.embedder_candidates(model)
        if not candidates:
            return None
    except Exception:
        return None
    for _pkey, base_url, api_key in candidates:
        if not base_url:
            continue
        try:
            vecs = openai_embeddings(base_url, api_key or "none", model, clean, timeout=6.0)
            if len(vecs) == len(clean) and all(len(v) > 0 for v in vecs):
                return model, vecs
        except Exception:
            continue
    return None


def _maybe_store_vector(conn: sqlite3.Connection, memory_id: str, body: str) -> bool:
    """Best-effort vector write into index.db; silently degrades on error."""
    try:
        res = _embed_texts([body])
        if res is None:
            return False
        model, vecs = res
        vec = vecs[0]
        conn.execute(
            "INSERT INTO vectors (id, model, dims, vec) VALUES (?, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET model=excluded.model, dims=excluded.dims, vec=excluded.vec",
            (str(memory_id), model, len(vec), _pack_vec(vec)),
        )
        return True
    except Exception:
        return False


def vector_stats() -> dict:
    """Return counts of total memories vs vectorized rows in index.db."""
    sync_index()
    conn = _connect()
    try:
        total = int(conn.execute("SELECT COUNT(*) FROM memories").fetchone()[0])
        vectorized = int(conn.execute(
            "SELECT COUNT(DISTINCT v.id) FROM vectors v JOIN memories m ON m.id = v.id"
        ).fetchone()[0])
        row = conn.execute("SELECT model FROM vectors LIMIT 1").fetchone()
        model = str(row["model"] or "") if row else ""
    finally:
        conn.close()
    return {
        "total": total,
        "vectorized": vectorized,
        "missing": max(0, total - vectorized),
        "model": model,
    }


def backfill_vectors(limit: int = 0, batch_size: int = 24, progress_cb=None, cancel_event=None) -> dict:
    """Explicitly backfill missing embeddings into the vectors sidecar table."""
    sync_index()
    try:
        import dsh_llm
        saved = dsh_llm.saved_embed_config()
        target_model = str(saved.get("model") or os.environ.get("MEM0_EMBED_MODEL") or "bge-m3")
    except Exception:
        target_model = str(os.environ.get("MEM0_EMBED_MODEL") or "bge-m3")

    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT m.id, m.body FROM memories m "
            "LEFT JOIN vectors v ON v.id = m.id AND v.model = ? "
            "WHERE v.id IS NULL ORDER BY m.updated_at DESC, m.created_at DESC",
            (target_model,),
        ).fetchall()
        items = [{"id": str(r["id"]), "body": str(r["body"] or "")} for r in rows if str(r["body"] or "").strip()]
    finally:
        conn.close()

    total_missing = len(items)
    if limit and int(limit) > 0:
        items = items[:int(limit)]
    bs = max(1, min(int(batch_size or 24), 64))
    processed = 0
    embedded = 0
    failed = 0
    used_model = target_model
    stopped = False

    for idx in range(0, len(items), bs):
        if cancel_event is not None and cancel_event.is_set():
            stopped = True
            break
        chunk = items[idx:idx + bs]
        res = _embed_texts([c["body"][:2000] for c in chunk])
        processed += len(chunk)
        if res is None:
            failed += len(chunk)
        else:
            b_model, b_vecs = res
            used_model = b_model
            if len(b_vecs) == len(chunk):
                with _WRITE_LOCK, _file_lock(_db_path()):
                    wconn = _connect()
                    try:
                        for c, vec in zip(chunk, b_vecs):
                            wconn.execute(
                                "INSERT INTO vectors (id, model, dims, vec) VALUES (?, ?, ?, ?) "
                                "ON CONFLICT(id) DO UPDATE SET model=excluded.model, dims=excluded.dims, vec=excluded.vec",
                                (c["id"], b_model, len(vec), _pack_vec(vec)),
                            )
                        wconn.commit()
                        embedded += len(chunk)
                    finally:
                        wconn.close()
            else:
                failed += len(chunk)
        if callable(progress_cb):
            try:
                progress_cb({
                    "total": len(items),
                    "total_missing": total_missing,
                    "processed": processed,
                    "embedded": embedded,
                    "failed": failed,
                    "model": used_model,
                })
            except Exception:
                pass

    return {
        "ok": True,
        "total_missing": total_missing,
        "processed": processed,
        "embedded": embedded,
        "failed": failed,
        "stopped": stopped,
        "model": used_model,
        "stats": vector_stats(),
    }


def _semantic_hits(conn: sqlite3.Connection, query: str, where: str, params: list, limit: int) -> list[dict]:
    """4th retrieval stream: cosine similarity over pre-computed vectors table (never blocks query with backfill)."""
    try:
        has_any = conn.execute("SELECT 1 FROM vectors LIMIT 1").fetchone()
        if not has_any:
            return []
        res = _embed_texts([query])
        if res is None:
            return []
        model, q_vecs = res
        q_vec = q_vecs[0]
        q_dims = len(q_vec)
        scored = []
        for row in conn.execute(
            "SELECT m.*, v.vec FROM memories m JOIN vectors v ON v.id = m.id "
            "WHERE v.model = ? AND v.dims = ? AND " + where,
            [model, q_dims] + params,
        ):
            sim = _cosine_sim(q_vec, _unpack_vec(row["vec"]))
            if sim > 0.0:
                scored.append((sim, row))
        scored.sort(key=lambda pair: pair[0], reverse=True)
        return [_row_to_result(row, sim) for sim, row in scored[:limit]]
    except Exception:
        return []


def _keyword_hits(conn: sqlite3.Connection, query: str, where: str, params: list, limit: int) -> list[dict]:
    """FTS5 trigram first, expanded-term substring LIKE + tag weighting."""
    rows_by_id: dict[str, object] = {}
    scores: dict[str, float] = {}
    match = _fts_query(query)
    if match:
        try:
            for row in conn.execute(
                "SELECT m.*, bm25(memories_fts) AS rank FROM memories_fts "
                "JOIN memories m ON m.rowid = memories_fts.rowid "
                "WHERE memories_fts MATCH ? AND " + where + " LIMIT ?",
                [match] + params + [limit],
            ):
                rows_by_id[row["id"]] = row
                scores[row["id"]] = 1.0 / (1.0 + abs(float(row["rank"] or 0.0)))
        except sqlite3.OperationalError:
            pass
    # A trigram index cannot answer a two-character CJK term (or a short
    # Latin token), so punctuation/space-separated Chinese queries such as
    # "用户，偏好" returned nothing on memories older than the temporal window.
    # Run an escaped substring LIKE per expanded term and boost tag matches.
    orig_set = {t.lower() for t in _query_terms(query)}
    tag_boosted_orig: set[str] = set()
    tag_boosted_syn: set[str] = set()
    seen_terms = set()
    for raw in _expand_query_terms(query):
        token = raw.lower()
        if token in seen_terms:
            continue
        seen_terms.add(token)
        is_orig = (token in orig_set) or (not orig_set)
        body_score = 0.5 if is_orig else 0.35
        tag_bonus = 0.45 if is_orig else 0.25
        pattern = _like_pattern(token)
        for row in conn.execute(
            "SELECT * FROM memories WHERE lower(body) LIKE ? ESCAPE '\\' AND " + where + " LIMIT ?",
            [pattern] + params + [limit],
        ):
            rows_by_id.setdefault(row["id"], row)
            scores[row["id"]] = max(scores.get(row["id"], 0.0), body_score)
        for row in conn.execute(
            "SELECT * FROM memories WHERE lower(tags) LIKE ? ESCAPE '\\' AND " + where + " LIMIT ?",
            [pattern] + params + [limit],
        ):
            rid = row["id"]
            rows_by_id.setdefault(rid, row)
            if is_orig and rid not in tag_boosted_orig:
                tag_boosted_orig.add(rid)
                scores[rid] = scores.get(rid, 0.0) + tag_bonus
            elif not is_orig and rid not in tag_boosted_orig and rid not in tag_boosted_syn:
                tag_boosted_syn.add(rid)
                scores[rid] = scores.get(rid, 0.0) + tag_bonus
    if not rows_by_id:
        needle = str(query or "").strip()
        if needle:
            for row in conn.execute(
                "SELECT * FROM memories WHERE lower(body) LIKE ? ESCAPE '\\' AND " + where + " LIMIT ?",
                [_like_pattern(needle.lower())] + params + [limit],
            ):
                rows_by_id[row["id"]] = row
                scores[row["id"]] = 0.3
    out = [_row_to_result(row, scores.get(row["id"], 0.0)) for row in rows_by_id.values()]
    out.sort(key=lambda item: item["score"], reverse=True)
    return out


def _temporal_hits(conn: sqlite3.Connection, query: str, where: str, params: list,
                   limit: int, days_back: int = 7) -> list[dict]:
    """Recent memories scored by bigram coverage, then recency."""
    tokens = query_tokens(query)
    if not tokens:
        return []
    unique = set(tokens)
    cutoff = time.strftime("%Y-%m-%d %H:%M:%S", time.localtime(time.time() - days_back * 86400))
    scored = []
    for row in conn.execute(
        "SELECT * FROM memories WHERE " + where + " AND created_at >= ? LIMIT 400",
        params + [cutoff],
    ):
        body = str(row["body"] or "").lower()
        matched = [t for t in unique if t in body]
        if not matched:
            continue
        coverage = len(matched) / len(unique)
        hits_count = sum(body.count(t) for t in matched)
        age_days = 0.0
        try:
            age_days = max(0.0, (time.time() - time.mktime(
                time.strptime(str(row["created_at"]), "%Y-%m-%d %H:%M:%S"))) / 86400.0)
        except (ValueError, OverflowError):
            pass
        score = coverage * 10.0 + max(0.5, 5.0 - age_days * 0.5) + min(hits_count, 20) * 0.1
        scored.append((score, row))
    scored.sort(key=lambda pair: pair[0], reverse=True)
    return [_row_to_result(row, score) for score, row in scored[:limit]]


def _apply_strength(items: list[dict]) -> None:
    """Fill in live strength/score for a result list.

    Strength is deliberately not cached: it changes on every recall, so it is
    recomputed from the current rows on each call.

    ``strength`` is the recency-weighted value in [0.05, 1] - 1.0 means "just
    recalled (or never stored)", lower means fading. The score bonus uses the
    accumulated raw strength when the memory was actually recalled before, so
    a memory the agent keeps using really does outrank an equally relevant one
    it has never touched; a never-recalled memory gets no bonus at all.
    """
    ids = [str(item.get("id")) for item in items if item.get("id")]
    if not ids:
        return
    marks = ",".join("?" * len(ids))
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT id, strength, last_hit FROM memories WHERE id IN (" + marks + ")", ids
        ).fetchall()
    finally:
        conn.close()
    table = {row["id"]: (row["strength"], row["last_hit"]) for row in rows}
    for item in items:
        raw, last_hit = table.get(str(item["id"]), (1.0, 0.0))
        decayed = decay_strength(raw, last_hit)
        item["strength"] = round(decayed, 3)
        item["recalled"] = bool(last_hit)
        # Bonus is 0 for never-recalled memories and up to 1.5x for ones that
        # have been recalled repeatedly and recently.
        if last_hit:
            bonus = min(1.5, max(0.0, (float(raw or 1.0) - 1.0) * decayed))
            if bonus:
                item["score"] = round(float(item.get("score") or 0.0) * (1.0 + bonus), 4)


def search(query: str, scope: str, project: str, session: str, limit: int = 5,
           about: str = "", foreign_project: bool = False, remember: bool = True,
           include_superseded: bool = False) -> list[dict]:
    """Multi-strategy recall: keyword + wikilink graph + temporal, RRF-fused.

    Every result carries ``via`` (which strategies surfaced it) and
    ``strength`` (decayed recall strength, 1.0 when never recalled) so the
    ranking stays explainable.
    """
    sync_index()
    filters = _filters_for(scope, project, session, foreign_project)
    if not filters:
        return []
    use_hybrid = hybrid_vector_enabled()
    cache_key = ("search", str(query), scope, project or "", session or "", int(limit),
                 about or "", bool(foreign_project), bool(remember), use_hybrid, bool(include_superseded))
    cached = _SEARCH_CACHE.get(cache_key)
    if cached is not None:
        _CACHE_HITS["count"] += 1
        items = [dict(payload) for _id, payload in cached]
        # Re-rank every time: strength changes on each recall, and the cached
        # payload carries the unboosted score.
        _apply_strength(items)
        items.sort(key=lambda item: float(item.get("score") or 0.0), reverse=True)
        if remember and items:
            record_recall([item["id"] for item in items])
        return items
    _CACHE_MISSES["count"] += 1
    where, params = _build_where(filters, about, project)
    if not include_superseded:
        where = "(" + where + ") AND COALESCE(status, 'active') != 'superseded'"
    conn = _connect()
    try:
        pool = max(limit * 4, 20)
        keyword = _keyword_hits(conn, query, where, params, pool)

        graph: list[dict] = []
        if keyword:
            weights: dict[str, float] = {}
            seeds = {item["id"] for item in keyword}
            for seed in keyword[:5]:
                for neighbour, weight in _neighborhood(conn, str(seed["id"]), hops=2).items():
                    if neighbour in seeds:
                        continue
                    weights[neighbour] = max(weights.get(neighbour, 0.0), weight)
            allowed = {row["id"] for row in conn.execute("SELECT id FROM memories WHERE " + where, params)}
            for memory_id, weight in sorted(weights.items(), key=lambda kv: -kv[1]):
                if memory_id not in allowed:
                    continue
                row = conn.execute("SELECT * FROM memories WHERE id = ?", (memory_id,)).fetchone()
                if row is not None:
                    graph.append(_row_to_result(row, 3.0 * weight))

        temporal = _temporal_hits(conn, query, where, params, pool)
        semantic: list[dict] = _semantic_hits(conn, query, where, params, pool) if use_hybrid else []

        streams = [("keyword", keyword), ("graph", graph), ("temporal", temporal)]
        if semantic:
            streams.append(("semantic", semantic))
        if len([lst for _n, lst in streams if lst]) > 1:
            merged = rrf_fusion(streams)
        else:
            merged = []
            for name, lst in streams:
                for item in lst:
                    merged.append(dict(item, via=[name]))

        ranked = merged[:limit]
    finally:
        conn.close()
    # Only the stable part of the answer is cached: the ranked ids and their
    # snippets. Strength changes on every recall, so it is filled in from the
    # live row on each call - caching it would hand back a stale number. The
    # cache must keep the BASE score: _apply_strength multiplies it, so caching
    # the boosted score made every later cache hit multiply the bonus again.
    cache_items = [(item["id"], {k: v for k, v in item.items()
                                  if k not in ("strength", "recalled")})
                   for item in ranked]
    _SEARCH_CACHE.put(cache_key, cache_items)
    _apply_strength(ranked)
    # Topic wiki pages synthesize many facts; give them a modest authority lift over raw fragments.
    for item in ranked:
        if (item.get("metadata") or {}).get("kind") == "topic":
            item["score"] = round(float(item.get("score") or 0.0) * 1.25, 4)
    # Rank by the strength-adjusted score so a repeatedly used memory wins ties.
    ranked.sort(key=lambda item: float(item.get("score") or 0.0), reverse=True)
    if remember and ranked:
        record_recall([item["id"] for item in ranked])
    return ranked


def list_recent(scope: str, project: str, session: str, limit: int = 50,
                about: str = "", foreign_project: bool = False,
                include_superseded: bool = False) -> list[dict]:
    sync_index()
    filters = _filters_for(scope, project, session, foreign_project)
    if not filters:
        return []
    where, params = _build_where(filters, about, project)
    if not include_superseded:
        where = "(" + where + ") AND COALESCE(status, 'active') != 'superseded'"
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
    if scope not in SCOPES:
        return []
    sync_index()
    where, params = _build_where(
        [(scope, project if scope != "session" else session)], about, project
    )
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
        clauses.append("body LIKE ? ESCAPE '\\'")
        params.append(_like_pattern(str(contains)))
    where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT * FROM memories" + where + " ORDER BY CASE scope WHEN 'global' THEN 0 WHEN 'project' THEN 1 ELSE 2 END, created_at DESC LIMIT ?",
            params + [max(1, int(limit))],
        ).fetchall()
    finally:
        conn.close()
    return [_row_to_result(row) for row in rows]


# --------------------------------------------------------------------------
# wiki-native capabilities: links, pages, health
# --------------------------------------------------------------------------

def backlinks(memory_id: str) -> list[dict]:
    """Memories whose body links to this one."""
    sync_index()
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT m.* FROM links l JOIN memories m ON m.id = l.src WHERE l.target = ?",
            (str(memory_id),),
        ).fetchall()
    finally:
        conn.close()
    return [_row_to_result(r) for r in rows]


def outlinks(memory_id: str) -> list[dict]:
    """Memories this one links to, with the raw link text kept."""
    sync_index()
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT m.*, l.dst AS raw_link FROM links l JOIN memories m ON m.id = l.target "
            "WHERE l.src = ? AND l.target IS NOT NULL",
            (str(memory_id),),
        ).fetchall()
        dangling = [str(r["dst"]) for r in conn.execute(
            "SELECT dst FROM links WHERE src = ? AND target IS NULL", (str(memory_id),))]
    finally:
        conn.close()
    items = []
    for row in rows:
        item = _row_to_result(row)
        item["raw_link"] = str(row["raw_link"])
        items.append(item)
    return items, dangling


def graph(memory_id: str) -> dict:
    sync_index()
    current = read_memory(memory_id)
    if current is None:
        return {"ok": False, "error": "memory not found"}
    linked, dangling = outlinks(memory_id)
    return {
        "ok": True,
        "id": memory_id,
        "links": extract_links(current["body"]),
        "resolved": [{k: v for k, v in item.items() if k != "raw_link"} for item in linked],
        "deadLinks": dangling,
        "backlinks": backlinks(memory_id),
    }


def _short_label(text: str, limit: int = 26) -> str:
    s = " ".join(str(text or "").split())
    return s if len(s) <= limit else (s[:limit - 1] + "…")


def _similarity_tokens(text: str) -> set[str]:
    """Lightweight token set for optional soft-similarity edges."""
    low = str(text or "").lower()
    tokens: set[str] = set()
    for word in re.findall(r"[a-z0-9_]{2,}", low):
        tokens.add(word)
    for run in re.findall(r"[\u4e00-\u9fff]{2,}", low):
        for i in range(len(run) - 1):
            tokens.add(run[i:i + 2])
    return tokens


def graph_overview(
    project: str = "",
    scope: str = "all",
    about: str = "all",
    focus_id: str = "",
    hops: int = 2,
    limit: int = 120,
    include_links: bool = True,
    include_tags: bool = True,
    include_hierarchy: bool = True,
    include_similar: bool = False,
    include_orphans: bool = True,
) -> dict:
    """Return a configurable node/edge graph over the wiki vault.

    All soft associations (shared tags and content similarity) stay strictly
    inside the same visibility bucket (same project, or global), so enabling
    them never bridges unrelated projects unless both link explicitly or share
    a global node.
    """
    sync_index()
    limit = max(10, min(int(limit or 120), 500))
    hops = max(1, min(int(hops or 2), 3))
    focus_id = str(focus_id or "").strip()
    conn = _connect()
    try:
        clauses: list[str] = ["COALESCE(status, 'active') != 'superseded'"]
        params: list = []
        if project:
            clauses.append("(project = ? OR scope = 'global')")
            params.append(project)
        if scope in SCOPES:
            clauses.append("scope = ?")
            params.append(scope)
        if about in ABOUTS:
            clauses.append("about = ?")
            params.append(about)
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        total = conn.execute("SELECT COUNT(*) AS n FROM memories " + where, params).fetchone()["n"]
        all_rows = conn.execute(
            "SELECT id, scope, project, session, about, body, source, tags, strength, created_at, updated_at, kind, title "
            "FROM memories " + where + " ORDER BY CASE WHEN kind = 'topic' THEN 0 ELSE 1 END, strength DESC, updated_at DESC",
            params,
        ).fetchall()
        link_rows = conn.execute(
            "SELECT src, dst, target FROM links WHERE target IS NOT NULL AND target != ''"
        ).fetchall()
        dead_rows = conn.execute(
            "SELECT src, COUNT(*) AS n FROM links WHERE target IS NULL OR target = '' GROUP BY src"
        ).fetchall()
    finally:
        conn.close()

    dead_counts = {str(r["src"]): int(r["n"]) for r in dead_rows}
    by_id = {str(r["id"]): r for r in all_rows}
    if focus_id and focus_id not in by_id:
        return {"ok": False, "error": "focus memory not found"}

    if focus_id:
        selected_ids: list[str] = [focus_id]
        seen = {focus_id}
        frontier = {focus_id}
        adj: dict[str, set[str]] = {}
        if include_links:
            for lr in link_rows:
                s, t = str(lr["src"]), str(lr["target"])
                if s in by_id and t in by_id:
                    adj.setdefault(s, set()).add(t)
                    adj.setdefault(t, set()).add(s)
        if include_tags:
            tag_groups: dict[tuple[str, str], list[str]] = {}
            for mid, row in by_id.items():
                bkt = "" if row["scope"] == "global" else str(row["project"] or "")
                raw_tags = str(row["tags"] or "")
                for tag in (_parse_tag_list("[" + raw_tags + "]") if raw_tags else []):
                    tag_groups.setdefault((bkt, tag.lower()), []).append(mid)
            for group in tag_groups.values():
                if len(group) < 2:
                    continue
                for i, mid in enumerate(group):
                    for peer in group[i + 1:i + 4]:
                        adj.setdefault(mid, set()).add(peer)
                        adj.setdefault(peer, set()).add(mid)
        for _ in range(hops):
            nxt: set[str] = set()
            for mid in frontier:
                for nb in sorted(adj.get(mid, ())):
                    if nb not in seen:
                        seen.add(nb)
                        selected_ids.append(nb)
                        nxt.add(nb)
                        if len(selected_ids) >= limit:
                            break
                if len(selected_ids) >= limit:
                    break
            frontier = nxt
            if not frontier or len(selected_ids) >= limit:
                break
        if include_hierarchy and len(selected_ids) < min(limit, 24):
            frow = by_id[focus_id]
            for mid, row in by_id.items():
                if mid in seen:
                    continue
                same_sess = bool(frow["session"]) and row["session"] == frow["session"] and row["project"] == frow["project"]
                same_proj = bool(frow["project"]) and row["project"] == frow["project"]
                if same_sess or (row["scope"] == "global") or same_proj:
                    seen.add(mid)
                    selected_ids.append(mid)
                    if len(selected_ids) >= min(limit, 36):
                        break
        selected_rows = [by_id[mid] for mid in selected_ids]
        truncated = len(all_rows) > len(selected_rows)
    else:
        selected_rows = list(all_rows[:limit])
        truncated = len(all_rows) > len(selected_rows)

    selected_set = {str(r["id"]) for r in selected_rows}
    edges: list[dict] = []
    seen_edges: set[tuple[str, str, str]] = set()

    def _add_edge(src: str, dst: str, kind: str, label: str = "") -> None:
        if not src or not dst or src == dst:
            return
        if kind in ("tag", "similar") and src > dst:
            src, dst = dst, src
        key = (src, dst, kind)
        if key in seen_edges:
            return
        seen_edges.add(key)
        edges.append({"source": src, "target": dst, "kind": kind, "label": label})

    if include_links:
        for lr in link_rows:
            s, t = str(lr["src"]), str(lr["target"])
            if s in selected_set and t in selected_set:
                _add_edge(s, t, "link", str(lr["dst"] or ""))

    if include_tags:
        tag_buckets: dict[tuple[str, str], list[str]] = {}
        for row in selected_rows:
            mid = str(row["id"])
            raw_tags = str(row["tags"] or "").strip()
            if not raw_tags:
                continue
            tags = _parse_tag_list("[" + raw_tags + "]")
            bkt = "" if row["scope"] == "global" else str(row["project"] or "")
            for tag in tags:
                tag_buckets.setdefault((bkt, tag), []).append(mid)
        for (_bkt, tag), mids in tag_buckets.items():
            if len(mids) < 2:
                continue
            for i, mid in enumerate(mids):
                for peer in mids[i + 1:i + 3]:
                    _add_edge(mid, peer, "tag", tag)

    if include_similar and len(selected_rows) >= 2:
        by_bucket: dict[str, list[tuple[str, set[str]]]] = {}
        for row in selected_rows:
            bkt = "" if row["scope"] == "global" else str(row["project"] or "")
            toks = _similarity_tokens(str(row["body"] or ""))
            if len(toks) >= 2:
                by_bucket.setdefault(bkt, []).append((str(row["id"]), toks))
        for items in by_bucket.values():
            for i, (id_a, tok_a) in enumerate(items):
                scored: list[tuple[float, str]] = []
                for j in range(i + 1, len(items)):
                    id_b, tok_b = items[j]
                    inter = len(tok_a & tok_b)
                    if inter < 2:
                        continue
                    union = len(tok_a | tok_b)
                    score = inter / union if union else 0.0
                    if score >= 0.22:
                        scored.append((score, id_b))
                scored.sort(reverse=True)
                for _score, id_b in scored[:2]:
                    _add_edge(id_a, id_b, "similar", "相似")

    group_nodes: dict[str, dict] = {}
    if include_hierarchy:
        for row in selected_rows:
            mid = str(row["id"])
            sc = str(row["scope"] or "project")
            pr = str(row["project"] or "")
            ss = str(row["session"] or "")
            if sc == "global":
                gid = "grp:global"
                group_nodes.setdefault(gid, {
                    "id": gid, "kind": "group", "scope": "global",
                    "project": "", "session": "", "label": "全局",
                })
                _add_edge(gid, mid, "hierarchy", "")
                continue
            p_label = pr or "未命名项目"
            pgid = "grp:proj:" + p_label
            group_nodes.setdefault(pgid, {
                "id": pgid, "kind": "group", "scope": "project",
                "project": pr, "session": "", "label": p_label,
            })
            if sc == "session" and ss:
                sgid = "grp:sess:" + p_label + ":" + ss
                short_s = ss.replace("session-", "")[:8]
                group_nodes.setdefault(sgid, {
                    "id": sgid, "kind": "group", "scope": "session",
                    "project": pr, "session": ss, "label": "会话 " + short_s,
                })
                _add_edge(pgid, sgid, "hierarchy", "")
                _add_edge(sgid, mid, "hierarchy", "")
            else:
                _add_edge(pgid, mid, "hierarchy", "")

    degree: dict[str, int] = {}
    for e in edges:
        degree[e["source"]] = degree.get(e["source"], 0) + 1
        degree[e["target"]] = degree.get(e["target"], 0) + 1
    if not include_orphans:
        keep = {mid for mid in selected_set if degree.get(mid, 0) > 0}
        if focus_id:
            keep.add(focus_id)
        selected_rows = [r for r in selected_rows if str(r["id"]) in keep]
        selected_set = {str(r["id"]) for r in selected_rows}
        valid_nodes = selected_set | set(group_nodes.keys())
        edges = [e for e in edges if e["source"] in valid_nodes and e["target"] in valid_nodes]
        if group_nodes:
            linked_groups = {e["source"] for e in edges} | {e["target"] for e in edges}
            group_nodes = {k: v for k, v in group_nodes.items() if k in linked_groups}

    nodes: list[dict] = list(group_nodes.values())
    for row in selected_rows:
        mid = str(row["id"])
        raw_tags = str(row["tags"] or "").strip()
        tags = _parse_tag_list("[" + raw_tags + "]") if raw_tags else []
        body = str(row["body"] or "")
        is_topic = str(row["kind"] or "fact") == "topic"
        row_title = str(row["title"] or "").strip()
        nodes.append({
            "id": mid,
            "kind": "memory",
            "isTopic": is_topic,
            "title": row_title,
            "label": (row_title if is_topic and row_title else _short_label(body)),
            "memory": body,
            "scope": str(row["scope"] or "project"),
            "project": str(row["project"] or ""),
            "session": str(row["session"] or ""),
            "about": str(row["about"] or "user"),
            "tags": tags,
            "strength": round(float(row["strength"] or 1.0), 3),
            "created_at": str(row["created_at"] or ""),
            "deadLinks": dead_counts.get(mid, 0),
            "degree": degree.get(mid, 0),
        })
    return {
        "ok": True,
        "total": int(total),
        "shown": len(selected_rows),
        "truncated": truncated,
        "focus": focus_id,
        "nodes": nodes,
        "edges": edges,
    }


def health() -> dict:
    """Dead wikilinks and orphan pages, from the pre-resolved edge table."""
    sync_index()
    conn = _connect()
    try:
        total = conn.execute("SELECT COUNT(*) AS n FROM memories").fetchone()["n"]
        ids = {row["id"] for row in conn.execute("SELECT id FROM memories")}
        dead = [{"from": row["src"], "target": row["dst"]} for row in conn.execute(
            "SELECT src, dst FROM links WHERE target IS NULL OR target = ''")]
        linked = {row["id"] for row in conn.execute(
            "SELECT target AS id FROM links WHERE target IS NOT NULL")}
        linked |= {row["src"] for row in conn.execute("SELECT src FROM links")}
        orphans = [i for i in ids if i not in linked]
        resolved = conn.execute(
            "SELECT COUNT(*) AS n FROM links WHERE target IS NOT NULL").fetchone()["n"]
    finally:
        conn.close()
    return {"ok": True, "total": total, "edges": resolved, "deadLinks": dead[:50],
            "orphans": orphans[:50]}


def _stats_locked(conn: sqlite3.Connection) -> dict:
    """Aggregate counters on an existing connection; never triggers a sync."""
    by_scope = {row["scope"]: row["n"] for row in conn.execute("SELECT scope, COUNT(*) AS n FROM memories GROUP BY scope")}
    by_about = {row["about"]: row["n"] for row in conn.execute("SELECT about, COUNT(*) AS n FROM memories GROUP BY about")}
    by_project = {row["project"] or "<none>": row["n"] for row in conn.execute(
        "SELECT project, COUNT(*) AS n FROM memories GROUP BY project")}
    by_session = {row["session"] or "<none>": row["n"] for row in conn.execute(
        "SELECT session, COUNT(*) AS n FROM memories WHERE session != '' GROUP BY session")}
    oldest = conn.execute("SELECT MIN(created_at) AS v FROM memories").fetchone()["v"]
    newest = conn.execute("SELECT MAX(created_at) AS v FROM memories").fetchone()["v"]
    total = conn.execute("SELECT COUNT(*) AS n FROM memories").fetchone()["n"]
    turns_total = conn.execute("SELECT COUNT(*) AS n FROM turns").fetchone()["n"]
    turn_sessions = conn.execute("SELECT COUNT(DISTINCT session) AS n FROM turns").fetchone()["n"]
    turn_newest = conn.execute("SELECT MAX(created_at) AS v FROM turns").fetchone()["v"]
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
        "transcript": {"turns": turns_total, "sessions": turn_sessions, "newest": turn_newest},
    }


def stats() -> dict:
    """Counters for the panel and CLI; syncs the index first."""
    sync_index()
    conn = _connect()
    try:
        return _stats_locked(conn)
    finally:
        conn.close()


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


# --------------------------------------------------------------------------
# conversation transcript index
# --------------------------------------------------------------------------

def record_turn(session: str, project: str, turn: int, user_text: str, assistant: str,
                start_seq: int = 0, end_seq: int = 0, source: str = "") -> bool:
    """Index one finished conversation turn so it can be searched and traced.

    Only the searchable text is copied - the conversation itself already lives
    in DSH's session log, which stays the source of truth.
    """
    if not session:
        return False
    user_text = str(user_text or "")
    assistant = str(assistant or "")
    if not user_text and not assistant:
        return False
    key_turn = int(turn or 0)
    with _WRITE_LOCK, _file_lock(_db_path()):
        conn = _connect()
        try:
            conn.execute(
                """
                INSERT INTO turns (session, project, turn, start_seq, end_seq,
                                   user_text, assistant, source, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                ON CONFLICT(session, turn) DO UPDATE SET
                    project=excluded.project, start_seq=excluded.start_seq,
                    end_seq=excluded.end_seq, user_text=excluded.user_text,
                    assistant=excluded.assistant, source=excluded.source
                """,
                (session, project or "", key_turn, int(start_seq or 0), int(end_seq or 0),
                 user_text, assistant, source or "", _now()),
            )
            conn.execute("DELETE FROM turns_fts WHERE rowid = "
                         "(SELECT rowid FROM turns WHERE session = ? AND turn = ?)",
                         (session, key_turn))
            conn.execute(
                "INSERT INTO turns_fts (rowid, user_text, assistant) "
                "SELECT rowid, user_text, assistant FROM turns WHERE session = ? AND turn = ?",
                (session, key_turn),
            )
            conn.commit()
            return True
        finally:
            conn.close()


def _turn_row(row) -> dict:
    return {
        "id": str(row["session"]) + "-" + str(row["turn"]),
        "session": row["session"],
        "project": row["project"],
        "turn": row["turn"],
        "user": row["user_text"],
        "assistant": row["assistant"],
        "source": row["source"],
        "created_at": row["created_at"],
    }


def search_turns(query: str, session: str = "", project: str = "", limit: int = 10) -> list[dict]:
    """Search indexed turns; an empty query lists the newest ones."""
    conn = _connect()
    try:
        clauses, params = [], []
        if session:
            clauses.append("session = ?")
            params.append(session)
        if project:
            clauses.append("project = ?")
            params.append(project)
        where = (" WHERE " + " AND ".join(clauses)) if clauses else ""
        needle = str(query or "").strip()
        rows = []
        limit_n = max(1, int(limit))
        if needle:
            found: dict = {}
            match = _fts_query(needle)
            if match:
                try:
                    for row in conn.execute(
                        "SELECT t.* FROM turns_fts f JOIN turns t ON t.rowid = f.rowid "
                        "WHERE turns_fts MATCH ?" + where +
                        " ORDER BY t.created_at DESC, t.turn DESC LIMIT ?",
                        [match] + params + [limit_n],
                    ):
                        found[(row["session"], row["turn"])] = row
                except sqlite3.OperationalError:
                    pass
            # The trigram index cannot match two-character CJK terms, and FTS
            # OR semantics must also cover those terms when other terms hit.
            like_parts, like_params = [], []
            for raw in (_query_terms(needle) or [needle]):
                pattern = _like_pattern(raw.lower())
                like_parts.append("(lower(user_text) LIKE ? ESCAPE '\\' OR lower(assistant) LIKE ? ESCAPE '\\')")
                like_params.extend([pattern, pattern])
            if like_parts:
                like_where = " WHERE (" + " OR ".join(like_parts) + ")"
                if clauses:
                    like_where += " AND " + " AND ".join(clauses)
                for row in conn.execute(
                    "SELECT * FROM turns" + like_where +
                    " ORDER BY created_at DESC, turn DESC LIMIT ?",
                    like_params + params + [limit_n],
                ):
                    found.setdefault((row["session"], row["turn"]), row)
            rows = sorted(found.values(),
                          key=lambda r: (str(r["created_at"] or ""), int(r["turn"] or 0)),
                          reverse=True)[:limit_n]
        else:
            rows = conn.execute(
                "SELECT * FROM turns" + where + " ORDER BY created_at DESC, turn DESC LIMIT ?",
                params + [limit_n],
            ).fetchall()
    finally:
        conn.close()
    return [_turn_row(row) for row in rows]


def turns_for_memory(memory_id: str) -> list[dict]:
    """The conversation turn that produced a memory (via its session + turn tag)."""
    stored = read_memory(memory_id)
    if stored is None:
        return []
    meta = stored.get("meta") or {}
    session = str(meta.get("session") or "")
    turn = str(meta.get("turn") or "")
    if not session or not turn.isdigit():
        return []
    conn = _connect()
    try:
        row = conn.execute("SELECT * FROM turns WHERE session = ? AND turn = ?",
                           (session, int(turn))).fetchone()
    finally:
        conn.close()
    return [_turn_row(row)] if row is not None else []


def transcript_stats() -> dict:
    conn = _connect()
    try:
        total = conn.execute("SELECT COUNT(*) AS n FROM turns").fetchone()["n"]
        sessions = conn.execute("SELECT COUNT(DISTINCT session) AS n FROM turns").fetchone()["n"]
        newest = conn.execute("SELECT MAX(created_at) AS v FROM turns").fetchone()["v"]
    finally:
        conn.close()
    return {"turns": total, "sessions": sessions, "newest": newest}


def list_turn_sessions() -> list[str]:
    """Sessions that still have rows in the transcript index."""
    conn = _connect()
    try:
        return [str(row["session"]) for row in conn.execute(
            "SELECT DISTINCT session FROM turns WHERE session != ''")]
    finally:
        conn.close()


def drop_turns_for_sessions(sessions: list[str]) -> int:
    """Delete transcript rows for exactly these sessions.

    gc calls this only with the sessions it has just collected, so a session
    that merely looks missing (still inside the grace period) keeps its raw
    conversation until its memories are actually handled.
    """
    ids = [str(s) for s in (sessions or []) if s]
    if not ids:
        return 0
    marks = ",".join("?" * len(ids))
    with _WRITE_LOCK, _file_lock(_db_path()):
        conn = _connect()
        try:
            removed = conn.execute(
                "SELECT COUNT(*) AS n FROM turns WHERE session IN (" + marks + ")", ids
            ).fetchone()["n"]
            conn.execute("DELETE FROM turns WHERE session IN (" + marks + ")", ids)
            conn.execute("DELETE FROM turns_fts WHERE rowid NOT IN (SELECT rowid FROM turns)")
            conn.commit()
            return int(removed)
        finally:
            conn.close()


def prune_turns(keep_sessions: set | None = None, before: str = "") -> int:
    """Drop transcript rows for deleted sessions or older than a date."""
    with _WRITE_LOCK, _file_lock(_db_path()):
        conn = _connect()
        try:
            removed = 0
            if keep_sessions is not None:
                for row in conn.execute("SELECT DISTINCT session FROM turns").fetchall():
                    if row["session"] not in keep_sessions:
                        cur = conn.execute("DELETE FROM turns WHERE session = ?", (row["session"],))
                        removed += max(0, int(cur.rowcount or 0))
            if before:
                cur = conn.execute("DELETE FROM turns WHERE created_at < ?", (before,))
                removed += max(0, int(cur.rowcount or 0))
            conn.execute("DELETE FROM turns_fts WHERE rowid NOT IN (SELECT rowid FROM turns)")
            conn.commit()
            return removed
        finally:
            conn.close()


# --------------------------------------------------------------------------
# memory strength (forgetting curve)
# --------------------------------------------------------------------------

DECAY_BASE_DAYS = 7.0


# --------------------------------------------------------------------------
# result cache
# --------------------------------------------------------------------------

class _TTLCache:
    """Small thread-safe LRU with a TTL - repeated identical queries are free.

    Invalidated on every write so a cached answer can never outlive the data
    it was computed from; the TTL only bounds how long an untouched entry
    stays around when the vault is edited outside this process.
    """

    def __init__(self, maxsize: int = 128, ttl: float = 120.0):
        self.maxsize = maxsize
        self.ttl = ttl
        self._data: dict = {}
        self._lock = threading.Lock()

    def get(self, key):
        now = time.monotonic()
        with self._lock:
            hit = self._data.get(key)
            if hit is None:
                return None
            expires, value = hit
            if expires <= now:
                self._data.pop(key, None)
                return None
            self._data[key] = (expires, value)
            return value

    def put(self, key, value) -> None:
        now = time.monotonic()
        with self._lock:
            self._data[key] = (now + self.ttl, value)
            while len(self._data) > self.maxsize:
                oldest = min(self._data.items(), key=lambda kv: kv[1][0])[0]
                self._data.pop(oldest, None)

    def clear(self) -> None:
        with self._lock:
            self._data.clear()

    def stats(self) -> dict:
        with self._lock:
            return {"size": len(self._data), "maxsize": self.maxsize, "ttl": self.ttl}


_SEARCH_CACHE = _TTLCache(maxsize=128, ttl=120.0)
_CACHE_HITS = {"count": 0}
_CACHE_MISSES = {"count": 0}


def _invalidate_cache() -> None:
    _SEARCH_CACHE.clear()


def cache_stats() -> dict:
    hits, misses = _CACHE_HITS["count"], _CACHE_MISSES["count"]
    total = hits + misses
    return dict(_SEARCH_CACHE.stats(), hits=hits, misses=misses,
                hitRate=round(hits / total, 3) if total else 0.0)


# --------------------------------------------------------------------------
# vault documentation: SCHEMA.md
# --------------------------------------------------------------------------

SCHEMA_NAME = "SCHEMA.md"


def write_schema(stats_doc: dict | None = None) -> str:
    """Maintain a README for the vault so any agent (or person) understands it.

    Written on index sync, and only rewritten when the content changes, so it
    does not churn the mtime on every scan. Callers inside sync_index must pass
    ``stats_doc`` - the fallback below calls stats(), which syncs.
    """
    doc = stats_doc
    if doc is None:
        sync_index()
        conn = _connect()
        try:
            doc = _stats_locked(conn)
        finally:
            conn.close()
    by_scope = doc.get("by_scope") or {}
    transcript = doc.get("transcript") or {}
    lines = [
        "# 记忆库说明",
        "",
        "这个目录是 dsh-mem0 的 Markdown 记忆库。每条记忆是一个独立的 `.md` 文件，",
        "可以直接用编辑器打开、用 git 管理；`index.db` 只是检索索引，删掉会自动重建。",
        "",
        "## 目录结构",
        "",
        "```",
        "global/                 # 全局记忆：所有项目可见",
        "project/<项目>/         # 项目级记忆：该项目下所有会话可见",
        "session/<项目>/<会话>/  # 会话级记忆：仅该会话可见",
        "queries/                # 保存下来的提问与回答",
        "index.db                # FTS5 全文索引 + 双链边表 + 原始对话索引（可删）",
        "SCHEMA.md               # 本文件，自动生成",
        "```",
        "",
        "## 文件格式",
        "",
        "```markdown",
        "---",
        "id: 195948a63558412ba283     # 记忆 id，同时是文件名",
        "scope: project               # session | project | global",
        "project: my-project          # 项目名",
        'session: ""                 # 会话 id，仅 scope=session 时有值',
        "about: user                  # user 关于用户 | agent 助手自己的笔记",
        "turn: 12                     # 诞生自哪一轮对话（自动提炼的记忆才有）",
        "created_at: 2026-12-22 21:32:04",
        "updated_at: 2026-12-22 21:32:04",
        "source: sweep                # manual | sweep | autosave | backfill | migrated",
        "tags: []",
        "---",
        "记忆正文，一条只表达一个事实。",
        "```",
        "",
        "## 链接",
        "",
        "在正文里写 `[[目标]]` 就能连到另一条记忆。目标是记忆 id 或它的正文开头；",
        "链接在建立索引时解析一次，解析不到的就是断链，用 `mem0.cmd health` 查看。",
        "",
        "## 当前统计",
        "",
        "| 范围 | 数量 |",
        "|---|---|",
        "| 全局 | " + str(by_scope.get("global", 0)) + " |",
        "| 项目 | " + str(by_scope.get("project", 0)) + " |",
        "| 会话 | " + str(by_scope.get("session", 0)) + " |",
        "| **合计** | **" + str(doc.get("total", 0)) + "** |",
        "",
        "原始对话轮次：" + str(transcript.get("turns", 0)) + " 条，来自 "
        + str(transcript.get("sessions", 0)) + " 个会话。",
        "",
        "> 本文件由 dsh-mem0 自动维护，手改会在下次索引同步时被覆盖。",
        "",
    ]
    text = "\n".join(lines)
    path = os.path.join(_root(), SCHEMA_NAME)
    try:
        try:
            with open(path, "r", encoding="utf-8") as fh:
                if fh.read() == text:
                    return path
        except OSError:
            pass
        _atomic_write(path, text)
    except OSError:
        pass
    return path


# --------------------------------------------------------------------------
# saved questions: queries/
# --------------------------------------------------------------------------

QUERIES_DIR = "queries"


def _safe_page_name(title: str) -> str:
    text = re.sub(r'[\\/:*?"<>|#\[\]\x00-\x1f]+', "-", str(title or "")).strip(" .-")
    text = re.sub(r"\s+", "-", text)
    return (text or "query")[:60]


def save_query(question: str, answer: str, scope: str = "project", project: str = "",
               session: str = "", memory_ids: list[str] | None = None) -> dict:
    """Store a question and its answer as a page under queries/.

    The page keeps the sources it was derived from, so an answer stays
    traceable even after the underlying memories change.
    """
    question = str(question or "").strip()
    if not question:
        raise ValueError("empty question")
    answer = str(answer or "").strip()
    source_scope = _check_scope(scope, project, session)
    day = time.strftime("%Y-%m-%d")
    slug = _safe_page_name(question[:40])
    name = day + "-" + slug + "-" + uuid.uuid4().hex[:6]
    body_lines = ["# " + question, "", "## 回答", "", answer or "（没有记录回答）"]
    if memory_ids:
        body_lines += ["", "## 依据的记忆", ""]
        for memory_id in memory_ids:
            body_lines.append("- [[" + str(memory_id) + "]]")
    meta = {
        "id": name,
        "scope": "global" if source_scope == "global" else source_scope,
        "project": "" if source_scope == "global" else (project or ""),
        "session": session or "",
        "about": "user",
        "created_at": _now(),
        "updated_at": _now(),
        "source": "query",
    }
    directory = os.path.join(_root(), QUERIES_DIR)
    with _WRITE_LOCK:
        path = os.path.join(directory, name + ".md")
        _atomic_write(path, render_markdown(meta, "\n".join(body_lines)))
    _invalidate_cache()
    return {"id": name, "path": path, "question": question}


def list_queries(limit: int = 50) -> list[dict]:
    directory = os.path.join(_root(), QUERIES_DIR)
    try:
        names = [n for n in os.listdir(directory) if n.endswith(".md")]
    except OSError:
        return []
    names.sort(reverse=True)
    try:
        limit = max(0, int(limit))
    except (TypeError, ValueError):
        limit = 50
    out = []
    for name in names[:limit]:
        path = os.path.join(directory, name)
        try:
            with open(path, "r", encoding="utf-8") as fh:
                meta, body = parse_markdown(fh.read())
        except OSError:
            continue
        out.append({
            "id": os.path.splitext(name)[0],
            "path": path,
            "question": body.split("\n", 1)[0].lstrip("# ").strip(),
            "created_at": str(meta.get("created_at") or ""),
            "project": str(meta.get("project") or ""),
        })
    return out


def record_recall(ids: list[str]) -> int:
    """Stamp that these memories were just recalled into a context."""
    ids = [str(i) for i in ids if i]
    if not ids:
        return 0
    now = time.time()
    with _WRITE_LOCK, _file_lock(_db_path()):
        conn = _connect()
        try:
            for memory_id in ids:
                conn.execute(
                    "UPDATE memories SET strength = MIN(3.0, strength + 0.35), last_hit = ? WHERE id = ?",
                    (now, memory_id),
                )
            conn.commit()
        finally:
            conn.close()
    return len(ids)


def decay_strength(strength: float, last_hit: float, now: float | None = None) -> float:
    """Ebbinghaus-style decay; never-recalled memories stay neutral (1.0)."""
    try:
        strength = float(strength if strength is not None else 1.0)
        last_hit = float(last_hit or 0.0)
    except (TypeError, ValueError):
        return 1.0
    if last_hit <= 0:
        return 1.0
    now = time.time() if now is None else now
    days = max(0.0, (now - last_hit) / 86400.0)
    horizon = DECAY_BASE_DAYS * (1.0 + math.log(max(1.0, strength)))
    return max(0.05, min(1.0, math.exp(-days / horizon)))


# --------------------------------------------------------------------------
# token-budgeted context assembly
# --------------------------------------------------------------------------

def estimate_tokens(text: str) -> int:
    """Rough token count that stays honest for Chinese.

    ``len/3`` (the usual English heuristic) under-counts CJK by about 2x,
    which would blow a budget the caller set deliberately. Count CJK and
    non-CJK runs separately: ~1 token per CJK char, ~1 per 4 latin chars.
    """
    if not text:
        return 0
    text = str(text)
    cjk = len(_CJK_RE.findall(text))
    other = len(_CJK_RE.sub("", text))
    return max(1, cjk + (other + 3) // 4)


def assemble(results: list[dict], token_budget: int = 800) -> str:
    """Build one markdown block of memories that fits a token budget."""
    if not results:
        return ""
    header = "## 相关记忆\n\n"
    footer = "\n---\n*来自本地记忆库*"
    available = max(64, int(token_budget) - estimate_tokens(header) - estimate_tokens(footer))
    lines: list[str] = []
    used = 0
    for item in results:
        scope = (item.get("metadata") or {}).get("scope") or ""
        label = {"global": "全局", "project": "项目", "session": "本会话"}.get(scope, scope)
        about = (item.get("metadata") or {}).get("about")
        tag = "笔记" if about == "agent" else "事实"
        body = str(item.get("memory") or "").strip()
        chunk = "- [" + label + "·" + tag + "] " + body
        cost = estimate_tokens(chunk)
        if used + cost > available:
            remaining = available - used
            if remaining < 24:
                break
            keep = max(8, remaining - 8)
            lines.append(chunk[:keep] + "…")
            used = available
            break
        lines.append(chunk)
        used += cost
    if not lines:
        return ""
    return header + "\n".join(lines) + footer.replace("*来自本地记忆库*", "*来自本地记忆库，约 " + str(used) + " tokens*")


def top_snapshot(project: str = "", global_limit: int = 8, project_limit: int = 6) -> list[dict]:
    """Strongest global + current project memories for session-start snapshot."""
    sync_index()
    conn = _connect()
    try:
        g_rows = conn.execute(
            "SELECT * FROM memories WHERE scope = 'global' AND COALESCE(status, 'active') != 'superseded' "
            "ORDER BY CASE WHEN kind = 'topic' THEN 0 ELSE 1 END, strength DESC, updated_at DESC, created_at DESC LIMIT ?",
            (max(0, int(global_limit)),),
        ).fetchall()
        p_rows = []
        if project:
            p_rows = conn.execute(
                "SELECT * FROM memories WHERE scope = 'project' AND project = ? AND COALESCE(status, 'active') != 'superseded' "
                "ORDER BY CASE WHEN kind = 'topic' THEN 0 ELSE 1 END, strength DESC, updated_at DESC, created_at DESC LIMIT ?",
                (str(project), max(0, int(project_limit))),
            ).fetchall()
    finally:
        conn.close()
    return [_row_to_result(r) for r in list(g_rows) + list(p_rows)]


# --------------------------------------------------------------------------
# maintenance: enrich & compact
# --------------------------------------------------------------------------

_AUTO_LOG_SOURCES = ("autosave", "sweep", "backfill")


def _parse_json_obj(text: str) -> dict | None:
    raw = str(text or "").strip()
    if not raw:
        return None
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw).strip()
    try:
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except ValueError:
        pass
    m = re.search(r"\{[\s\S]*\}", raw)
    if m:
        try:
            obj = json.loads(m.group(0))
            return obj if isinstance(obj, dict) else None
        except ValueError:
            return None
    return None


def _call_llm_json(system_prompt: str, user_prompt: str, max_tokens: int = 4096, timeout: float = 35.0) -> dict | None:
    try:
        import dsh_llm
        cfg = (dsh_llm.llm_config() or {}).get("config") or {}
        api_key = str(cfg.get("api_key") or "").strip()
        if not api_key:
            return None
        base_url = str(cfg.get("openai_base_url") or "").strip() or None
        model = str(cfg.get("model") or "gpt-4o-mini").strip()
        # Reasoning/thinking models (e.g. gemini-4-neon, DeepSeek-R1, o1/o3) spend max_tokens
        # on internal reasoning before emitting content; a low cap causes finish_reason='length'
        # with content=None. Keep a safe floor >= 4096.
        eff_max_tokens = max(int(max_tokens or 0), int(cfg.get("max_tokens") or 0), 4096)
        msgs = [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt},
        ]
        content = openai_chat_completion(
            base_url, api_key, model, msgs,
            temperature=0.1, max_tokens=eff_max_tokens,
            timeout=float(timeout or 35.0), json_mode=True,
        ) or ""
        return _parse_json_obj(content)
    except Exception:
        return None


def enrich_memories(project: str = "", limit: int = 50, yes: bool = False,
                    batch_size: int = 6, workers: int = 3,
                    progress_cb=None, cancel_event=None) -> dict:
    """Backfill missing tags (and summarize over-long auto-capture logs) with batched concurrent LLM calls."""
    sync_index()
    raw_limit = 50 if limit is None else int(limit)
    limit_n = raw_limit if raw_limit > 0 else 0  # 0 means all matching candidates
    conn = _connect()
    try:
        clauses, params = [], []
        if project:
            clauses.append("project = ?")
            params.append(str(project))
        where = ("WHERE " + " AND ".join(clauses)) if clauses else ""
        rows = conn.execute(
            "SELECT id, scope, project, session, about, body, source, tags, updated_at, created_at "
            "FROM memories " + where + " ORDER BY updated_at DESC, created_at DESC",
            params,
        ).fetchall()
    finally:
        conn.close()

    all_candidates = []
    for r in rows:
        tags = [t for t in str(r["tags"] or "").split(",") if t.strip()]
        body = str(r["body"] or "")
        source = str(r["source"] or "")
        needs_tags = len(tags) == 0
        can_summarize = (source in _AUTO_LOG_SOURCES and len(body) > 300 and "<details><summary>原文</summary>" not in body)
        if needs_tags or can_summarize:
            all_candidates.append({
                "id": str(r["id"]),
                "project": str(r["project"] or ""),
                "source": source,
                "body": body,
                "tags": tags,
                "needs_tags": needs_tags,
                "can_summarize": can_summarize,
            })

    total_candidates = len(all_candidates)
    candidates = all_candidates[:limit_n] if limit_n > 0 else all_candidates

    sample = [{
        "id": c["id"],
        "project": c["project"],
        "source": c["source"],
        "needs_tags": c["needs_tags"],
        "can_summarize": c["can_summarize"],
        "preview": c["body"][:80],
    } for c in candidates[:5]]

    if not yes:
        return {
            "ok": True,
            "total_candidates": total_candidates,
            "processed": len(candidates),
            "updated": 0,
            "skipped": 0,
            "dry_run": True,
            "sample": sample,
        }

    single_sys_prompt = (
        "你是记忆库整理助手。为输入的单条记忆提取 1-3 个简短中文或英文标签（tags）。"
        "仅当请求明确要求摘要时，才在 summary 字段给出 1-2 句简体中文精炼摘要；否则 summary 留空字符串。"
        "严格返回 JSON：{\"tags\": [\"...\"], \"summary\": \"\"}"
    )
    batch_sys_prompt = (
        "你是记忆库整理助手。下面以 JSON 数组提供多条待整理记忆，请为每一条提取 1-3 个简短中文或英文主题标签（tags）。"
        "仅当该条 need_summary 为 true 时，在 summary 字段给出 1-2 句简体中文精炼摘要（保留关键技术名/路径/结论）；"
        "当 need_summary 为 false 时，summary 必须留空字符串。"
        "严格返回 JSON：{\"items\": [{\"id\": \"...\", \"tags\": [\"...\"], \"summary\": \"\"}]}"
    )

    def _enrich_single(c: dict) -> dict | None:
        user_prompt = (
            f"是否需要摘要: {'是' if c['can_summarize'] else '否'}\n"
            f"记忆内容:\n{c['body'][:2000]}"
        )
        data = _call_llm_json(single_sys_prompt, user_prompt, max_tokens=4096, timeout=30.0)
        if not isinstance(data, dict):
            return None
        return {"tags": data.get("tags"), "summary": data.get("summary")}

    def _process_chunk(chunk: list[dict]) -> list[tuple[dict, dict | None]]:
        if cancel_event is not None and cancel_event.is_set():
            return []
        if len(chunk) == 1:
            return [(chunk[0], _enrich_single(chunk[0]))]
        payload = [{
            "id": c["id"],
            "need_summary": bool(c["can_summarize"]),
            "text": c["body"][:1400],
        } for c in chunk]
        batch_prompt = json.dumps(payload, ensure_ascii=False)
        max_tok = max(4096, min(8192, len(chunk) * 600))
        data = _call_llm_json(batch_sys_prompt, batch_prompt, max_tokens=max_tok, timeout=50.0)
        by_id: dict[str, dict] = {}
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            for item in data["items"]:
                if isinstance(item, dict) and item.get("id"):
                    by_id[str(item["id"])] = item
        results: list[tuple[dict, dict | None]] = []
        for c in chunk:
            if cancel_event is not None and cancel_event.is_set():
                break
            entry = by_id.get(c["id"])
            if entry is None:
                # Graceful fallback to single-item call if batch missed an item or returned legacy single schema.
                entry = _enrich_single(c)
            results.append((c, entry))
        return results

    def _apply_one(c: dict, data: dict | None) -> bool:
        if not isinstance(data, dict):
            return False
        new_tags = _normalize_tags(data.get("tags"))[:3]
        summary = str(data.get("summary") or "").strip() if c["can_summarize"] else ""
        patch: dict = {}
        if c["needs_tags"] and new_tags:
            patch["tags"] = new_tags
        new_text = None
        if c["can_summarize"] and summary and len(summary) < len(c["body"]):
            new_text = summary + "\n\n<details><summary>原文</summary>\n\n" + c["body"] + "\n\n</details>"
        if not patch and new_text is None:
            return False
        try:
            stored = update_memory(c["id"], text=new_text, patch=patch or None)
            return stored is not None
        except Exception:
            return False

    bs = max(1, min(int(batch_size or 6), 12))
    wk = max(1, min(int(workers or 3), 6))
    chunks = [candidates[i:i + bs] for i in range(0, len(candidates), bs)]
    updated = 0
    skipped = 0
    done_count = 0
    stopped = False

    def _emit_progress():
        if callable(progress_cb):
            try:
                progress_cb({
                    "total": len(candidates),
                    "total_candidates": total_candidates,
                    "processed": done_count,
                    "updated": updated,
                    "skipped": skipped,
                })
            except Exception:
                pass

    _emit_progress()
    if wk == 1 or len(chunks) <= 1:
        for chunk in chunks:
            if cancel_event is not None and cancel_event.is_set():
                stopped = True
                break
            for c, entry in _process_chunk(chunk):
                done_count += 1
                if _apply_one(c, entry):
                    updated += 1
                else:
                    skipped += 1
            _emit_progress()
    else:
        from concurrent.futures import ThreadPoolExecutor, as_completed
        # Submit in bounded waves so cancel_event takes effect quickly without queuing hundreds of chunks.
        wave_size = wk * 2
        for w_start in range(0, len(chunks), wave_size):
            if cancel_event is not None and cancel_event.is_set():
                stopped = True
                break
            wave = chunks[w_start:w_start + wave_size]
            with ThreadPoolExecutor(max_workers=wk) as pool:
                futs = [pool.submit(_process_chunk, ch) for ch in wave]
                for fut in as_completed(futs):
                    try:
                        pairs = fut.result()
                    except Exception:
                        pairs = []
                    for c, entry in pairs:
                        done_count += 1
                        if _apply_one(c, entry):
                            updated += 1
                        else:
                            skipped += 1
                    _emit_progress()
            if cancel_event is not None and cancel_event.is_set():
                stopped = True
                break

    return {
        "ok": True,
        "total_candidates": total_candidates,
        "processed": done_count,
        "updated": updated,
        "skipped": skipped,
        "stopped": stopped,
        "dry_run": False,
        "sample": sample,
    }


def _parse_ts(ts_str: str) -> float | None:
    text = str(ts_str or "").strip()
    if not text:
        return None
    for fmt in ("%Y-%m-%d %H:%M:%S", "%Y-%m-%d"):
        try:
            return time.mktime(time.strptime(text[:19], fmt))
        except (ValueError, OverflowError):
            continue
    return None


def compact_memories(days: int = 30, yes: bool = False) -> dict:
    """Merge old, low-strength, unlinked scope=session logs into 1 summary per session."""
    sync_index()
    days_n = max(0, int(days if days is not None else 30))
    cutoff = time.time() - days_n * 86400.0
    conn = _connect()
    try:
        rows = conn.execute(
            "SELECT id, scope, project, session, about, body, source, tags, created_at, updated_at, strength, last_hit "
            "FROM memories WHERE scope = 'session' AND about = 'user' "
            "ORDER BY project, session, created_at ASC"
        ).fetchall()
        linked_ids: set[str] = set()
        for lr in conn.execute("SELECT src, target FROM links"):
            if lr["src"]:
                linked_ids.add(str(lr["src"]))
            if lr["target"]:
                linked_ids.add(str(lr["target"]))
    finally:
        conn.close()

    groups: dict[tuple[str, str], list[dict]] = {}
    for r in rows:
        mid = str(r["id"])
        source = str(r["source"] or "")
        if source not in _AUTO_LOG_SOURCES:
            continue
        if mid in linked_ids or extract_links(str(r["body"] or "")):
            continue
        ts = _parse_ts(str(r["created_at"] or "")) or _parse_ts(str(r["updated_at"] or ""))
        if ts is None or ts > cutoff:
            continue
        last_hit = float(r["last_hit"] or 0.0)
        strength = float(r["strength"] if r["strength"] is not None else 1.0)
        if last_hit > 0:
            if decay_strength(strength, last_hit) >= 0.6:
                continue
        elif strength > 1.0:
            continue
        proj = str(r["project"] or "")
        sess = str(r["session"] or "")
        if not sess:
            continue
        tags = [t for t in str(r["tags"] or "").split(",") if t.strip()]
        groups.setdefault((proj, sess), []).append({
            "id": mid,
            "project": proj,
            "session": sess,
            "body": str(r["body"] or "").strip(),
            "tags": tags,
            "created_at": str(r["created_at"] or ""),
        })

    mergeable = {k: v for k, v in groups.items() if len(v) >= 2}
    matched = sum(len(v) for v in mergeable.values())
    sample = [{
        "project": proj,
        "session": sess,
        "count": len(items),
        "preview": items[0]["body"][:60],
    } for (proj, sess), items in list(mergeable.items())[:5]]

    if not yes or not mergeable:
        return {
            "ok": True,
            "matched": matched,
            "compacted": 0,
            "dry_run": not bool(yes),
            "sample": sample,
        }

    compacted = 0
    archived_ids: list[str] = []
    sys_prompt = (
        "你是记忆归档助手。把同一会话的多条历史记录合并成 1 条简明扼要的简体中文会话总结，"
        "保留关键事实、决定、路径和命令。严格返回 JSON：{\"summary\": \"...\"}"
    )
    for (proj, sess), items in mergeable.items():
        joined = "\n".join(f"- {it['body'][:300]}" for it in items[:20])
        data = _call_llm_json(sys_prompt, joined, max_tokens=400)
        summary = str((data or {}).get("summary") or "").strip()
        if not summary:
            summary = f"会话归档总结（合并 {len(items)} 条记录）：\n" + "\n".join(
                f"- {it['body'][:120]}" for it in items[:10]
            )
        merged_tags = list(dict.fromkeys(t for it in items for t in it["tags"]))[:5]
        stored = write_memory(
            summary,
            scope="session",
            project=proj,
            session=sess,
            about="user",
            source="compact",
            extra={"tags": merged_tags} if merged_tags else None,
        )
        archived_ids.append(stored["id"])
        for it in items:
            if delete_memory(it["id"]):
                compacted += 1
    return {
        "ok": True,
        "matched": matched,
        "compacted": compacted,
        "archived_id": archived_ids[0] if archived_ids else None,
        "dry_run": False,
        "sample": sample,
    }
