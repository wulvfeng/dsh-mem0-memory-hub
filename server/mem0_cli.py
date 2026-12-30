"""Command line front end for the mem0 memory store (used by the DSH skill)."""

from __future__ import annotations

import argparse
import json
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import mem0_mcp_server as mem  # noqa: E402

FETCH_LIMIT = 2000
_DIR_SIZE_CACHE = {"at": 0.0, "mb": 0.0}
_PANEL_MEM_CACHE = {"at": 0.0, "user": "", "payload": None}


def _wiki_backend() -> bool:
    try:
        return mem.storage_backend() == "wiki"
    except AttributeError:
        return False


def data_dir() -> str:
    return mem.data_dir()


def _wiki_fetch():
    """Every memory straight from the Markdown vault, already in row shape."""
    return mem._wiki().list_everything(limit=100000)


def _invalidate_panel_cache() -> None:
    _PANEL_MEM_CACHE["at"] = 0.0
    _PANEL_MEM_CACHE["payload"] = None


def _release_server_lock() -> None:
    """Ask any running loopback service to yield the Qdrant file lock."""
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
        with urllib.request.urlopen(req, timeout=2.0) as resp:
            resp.read()
    except Exception:
        pass


def _fetch(user_id: str, attempts: int | None = None):
    if _wiki_backend():
        return _wiki_fetch()
    kwargs = {"attempts": attempts} if attempts else {}
    with mem.memory_session(**kwargs) as m:
        res = m.get_all(filters={"user_id": user_id}, top_k=FETCH_LIMIT)
    return (res or {}).get("results") or []


def _meta(item):
    return item.get("metadata") or {}


def _stats_text(user, items=None) -> str:
    items = items if items is not None else _fetch(user)
    by_project, by_source, by_session, by_scope = {}, {}, {}, {}
    for item in items:
        md = _meta(item)
        by_project[md.get("project") or "<none>"] = by_project.get(md.get("project") or "<none>", 0) + 1
        by_source[md.get("source") or "<none>"] = by_source.get(md.get("source") or "<none>", 0) + 1
        by_session[md.get("session_id") or "<none>"] = by_session.get(md.get("session_id") or "<none>", 0) + 1
        by_scope[md.get("scope") or "<none>"] = by_scope.get(md.get("scope") or "<none>", 0) + 1
    created = sorted(str(item.get("created_at") or "") for item in items)
    return json.dumps({
        "ok": True,
        "backend": "wiki" if _wiki_backend() else "mem0",
        "total": len(items),
        "by_project": by_project,
        "by_source": by_source,
        "by_scope": by_scope,
        "sessions": len(by_session),
        "by_session": by_session,
        "oldest": created[0] if created else None,
        "newest": created[-1] if created else None,
        "store_mb": round(_dir_size(data_dir()) / 1048576, 1),
    }, ensure_ascii=False, indent=2)


def cmd_stats(args) -> int:
    print(_stats_text(args.user))
    return 0


def _dir_size(path: str) -> int:
    total = 0
    for root, _dirs, files in os.walk(path):
        for name in files:
            try:
                total += os.path.getsize(os.path.join(root, name))
            except OSError:
                pass
    return total


def _cached_store_mb() -> float:
    now = time.monotonic()
    if now - _DIR_SIZE_CACHE["at"] < 30.0 and _DIR_SIZE_CACHE["at"] > 0:
        return _DIR_SIZE_CACHE["mb"]
    mb = round(_dir_size(data_dir()) / 1048576, 1)
    _DIR_SIZE_CACHE["at"] = now
    _DIR_SIZE_CACHE["mb"] = mb
    return mb



def _rows(user, project="", scope="all", about="all", contains="", limit=1000, session="", attempts=None):
    if _wiki_backend():
        items = mem._wiki().list_everything(
            limit=100000,
            contains=contains,
            scope=scope,
            about=about,
            project=project,
            session=session,
        )
        # Wiki rows carry their attributes under `metadata`; flatten them the
        # same way the mem0 branch does so panel/list consumers can rely on
        # `session`, `project`, `scope`, `about` and `source` being present.
        out = []
        for item in items[:limit]:
            md = dict(item.get("metadata") or {})
            out.append({
                **item,
                "project": md.get("project"),
                "source": md.get("source"),
                "scope": md.get("scope") or "project",
                "about": md.get("about") or "user",
                "session": md.get("session_id") or md.get("session") or "",
                "kind": md.get("kind") or "fact",
                "status": md.get("status") or "active",
                "superseded_by": md.get("superseded_by") or "",
                "title": md.get("title") or "",
                "created_at": item.get("created_at"),
            })
        return out
    items = _fetch(user, attempts)
    hits = []
    for item in items:
        md = _meta(item)
        if project and (md.get("project") or "") != project:
            continue
        if scope and scope != "all" and (md.get("scope") or "") != scope:
            continue
        if about and about != "all" and (md.get("about") or "user") != about:
            continue
        if session and (md.get("session_id") or "") != session:
            continue
        if contains and contains.lower() not in str(item.get("memory") or "").lower():
            continue
        hits.append(item)
    hits.sort(key=lambda i: str(i.get("created_at") or ""), reverse=True)
    scope_rank = {"global": 0, "project": 1, "session": 2}
    hits.sort(key=lambda i: scope_rank.get(_meta(i).get("scope") or "project", 2))
    hits = hits[:limit]
    return [{
        "id": item.get("id"),
        "memory": item.get("memory"),
        "project": _meta(item).get("project"),
        "source": _meta(item).get("source"),
        "scope": _meta(item).get("scope") or "project",
        "about": _meta(item).get("about") or "user",
        "session": _meta(item).get("session_id") or "",
        "created_at": item.get("created_at"),
    } for item in hits]


def cmd_panel(args) -> int:
    try:
        return _build_panel(args)
    except RuntimeError as exc:
        # The store is busy (backfill/sweeper). Serve the last snapshot instead
        # of making the UI wait through the retry budget.
        if "already accessed" not in str(exc) and "unavailable" not in str(exc):
            raise
        try:
            with open(os.path.join(data_dir(), "panel-cache.json"), "r", encoding="utf-8") as fh:
                cached = json.load(fh)
            cached["degraded"] = True
            print(json.dumps(cached, ensure_ascii=False))
            return 0
        except (OSError, ValueError):
            raise


def panel_payload(user: str, attempts: int = 2) -> dict:
    now = time.monotonic()
    if _PANEL_MEM_CACHE["payload"] is not None and _PANEL_MEM_CACHE["user"] == user and now - _PANEL_MEM_CACHE["at"] < 5.0:
        return _PANEL_MEM_CACHE["payload"]
    rows = _rows(user, limit=5000, attempts=attempts)
    counts = {}
    projects = {}
    for row in rows:
        sid = row["session"]
        if not sid:
            continue
        counts[sid] = counts.get(sid, 0) + 1
        if row.get("project"):
            projects.setdefault(sid, row["project"])
    payload = {"ok": True, "results": rows}
    by_project, by_source, by_session, by_scope = {}, {}, {}, {}
    for row in rows:
        by_project[row.get("project") or "<none>"] = by_project.get(row.get("project") or "<none>", 0) + 1
        by_source[row.get("source") or "<none>"] = by_source.get(row.get("source") or "<none>", 0) + 1
        by_session[row.get("session") or "<none>"] = by_session.get(row.get("session") or "<none>", 0) + 1
        by_scope[row.get("scope") or "<none>"] = by_scope.get(row.get("scope") or "<none>", 0) + 1
    created = sorted(str(row.get("created_at") or "") for row in rows)
    payload["stats"] = {
        "ok": True,
        "total": len(rows),
        "by_project": by_project,
        "by_source": by_source,
        "by_scope": by_scope,
        "sessions": len(by_session),
        "by_session": by_session,
        "oldest": created[0] if created else None,
        "newest": created[-1] if created else None,
        "store_mb": _cached_store_mb(),
    }
    try:
        payload["sessions"] = _session_rows(counts, projects)
    except Exception:
        payload["sessions"] = []
    try:
        titles = _titles_map()
    except Exception:
        titles = {}
    # Fill the few sessions the durable cache does not know yet by reading only
    # the head of their log, so the panel never falls back to a raw id.
    missing = [row for row in payload.get("sessions", []) if row["id"] not in titles][:20]
    if missing:
        index = _session_index()
        resolved = {}
        for row in missing:
            info = index.get(row["id"])
            if not info:
                continue
            value = _fast_title(info["path"])
            if value:
                titles[row["id"]] = value
                resolved[row["id"]] = value
        if resolved:
            try:
                cache_file = os.path.join(data_dir(), "titles.json")
                existing = {}
                with open(cache_file, "r", encoding="utf-8") as fh:
                    existing = json.load(fh) or {}
                existing.update(resolved)
                tmp = cache_file + ".tmp"
                with open(tmp, "w", encoding="utf-8") as fh:
                    json.dump(existing, fh, ensure_ascii=False)
                os.replace(tmp, cache_file)
            except (OSError, ValueError):
                pass
    payload["titles"] = titles
    payload["at"] = int(time.time() * 1000)
    _PANEL_MEM_CACHE["at"] = time.monotonic()
    _PANEL_MEM_CACHE["user"] = user
    _PANEL_MEM_CACHE["payload"] = payload
    return payload


def _build_panel(args) -> int:
    payload = panel_payload(args.user, attempts=2)
    try:
        cache_path = os.path.join(data_dir(), "panel-cache.json")
        os.makedirs(os.path.dirname(cache_path), exist_ok=True)
        tmp = cache_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
        os.replace(tmp, cache_path)
    except OSError:
        pass
    print(json.dumps(payload, ensure_ascii=False))
    return 0


def list_payload(user: str, project: str = "", scope: str = "all", about: str = "all",
                 contains: str = "", limit: int = 200, session: str = "") -> dict:
    rows = _rows(user, project, scope, about, contains, limit, session, attempts=2)
    return {"ok": True, "count": len(rows), "results": rows}


def cmd_ls(args) -> int:
    rows = _rows(args.user, args.project, args.scope, getattr(args, "about", "all"), args.contains, args.limit,
                  getattr(args, "session", ""))
    print(json.dumps({"ok": True, "count": len(rows), "results": rows}, ensure_ascii=False, indent=2))
    return 0


def cmd_show(args) -> int:
    if _wiki_backend():
        wiki = mem._wiki()
        stored = wiki.read_memory(str(args.id))
        if stored is None:
            print(json.dumps({"ok": False, "error": "memory not found"}, ensure_ascii=False))
            return 1
        item = mem._wiki_item(stored)
        md = stored.get("meta") or {}
        item.update({
            "project": md.get("project"),
            "source": md.get("source"),
            "scope": md.get("scope") or "project",
            "about": md.get("about") or "user",
            "session": md.get("session") or "",
        })
        # The wiki keeps one file per memory and no edit history.
        print(json.dumps({"ok": True, "memory": item, "history": None},
                         ensure_ascii=False, indent=2, default=str))
        return 0
    with mem.memory_session() as m:
        item = None
        for candidate in (m.get_all(filters={"user_id": args.user}, top_k=FETCH_LIMIT) or {}).get("results") or []:
            if candidate.get("id") == args.id:
                item = candidate
                break
        history = None
        try:
            history = m.history(args.id)
        except Exception:
            history = None
    if not item:
        print(json.dumps({"ok": False, "error": "memory not found"}, ensure_ascii=False))
        return 1
    print(json.dumps({"ok": True, "memory": item, "history": history}, ensure_ascii=False, indent=2, default=str))
    return 0


def cmd_set(args) -> int:
    md = {}
    if args.project:
        md["project"] = args.project
    if args.source:
        md["source"] = args.source
    if args.scope:
        md["scope"] = args.scope
    if getattr(args, "about", ""):
        md["about"] = args.about
    if _wiki_backend():
        result = mem.wiki_update(str(args.id), text=args.text or None, patch=md or None)
        if not result.get("ok"):
            print(json.dumps(result, ensure_ascii=False))
            return 1
        items = (result.get("result") or {}).get("results") or [{}]
        rmeta = items[0].get("metadata") or {}
        patch = {k: rmeta.get(k) for k in ("scope", "project", "about", "source") if k in rmeta}
        if args.text:
            patch["memory"] = args.text
        if patch:
            _update_panel_cache({args.id: patch})
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0
    try:
        with mem.memory_session() as m:
            existing = m.get(str(args.id))
            if existing is None:
                print(json.dumps({"ok": False, "error": "memory not found"}, ensure_ascii=False))
                return 1
            md = mem._resolve_scope_patch(str(args.id), md, existing.get("metadata") or {})
            res = m.update(args.id, text=args.text or None, metadata=md or None)
        patch = dict(md)
        if args.text:
            patch["memory"] = args.text
        if patch:
            _update_panel_cache({args.id: patch})
        print(json.dumps({"ok": True, "result": res}, ensure_ascii=False, indent=2))
        return 0
    except Exception as exc:
        print(json.dumps({"ok": False, "error": f"{type(exc).__name__}: {exc}"}, ensure_ascii=False))
        return 1


def _purge_panel_cache(deleted_ids):
    _invalidate_panel_cache()
    try:
        cache_path = os.path.join(data_dir(), "panel-cache.json")
        if not os.path.exists(cache_path):
            return
        with open(cache_path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
        if doc and isinstance(doc.get("results"), list):
            s = set(deleted_ids)
            doc["results"] = [r for r in doc["results"] if r.get("id") not in s]
            if isinstance(doc.get("stats"), dict) and "total" in doc["stats"]:
                doc["stats"]["total"] = len(doc["results"])
            tmp = cache_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(doc, fh, ensure_ascii=False)
            os.replace(tmp, cache_path)
    except Exception:
        pass


def _update_panel_cache(patches_map: dict):
    _invalidate_panel_cache()
    try:
        cache_path = os.path.join(data_dir(), "panel-cache.json")
        if not os.path.exists(cache_path):
            return
        with open(cache_path, "r", encoding="utf-8") as fh:
            doc = json.load(fh)
        if doc and isinstance(doc.get("results"), list):
            for row in doc["results"]:
                rid = row.get("id")
                if rid in patches_map:
                    row.update(patches_map[rid])
            tmp = cache_path + ".tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(doc, fh, ensure_ascii=False)
            os.replace(tmp, cache_path)
    except Exception:
        pass


def _delete_ids(target_ids):
    """Delete by id through whichever backend is active; returns the count."""
    deleted = 0
    if _wiki_backend():
        wiki = mem._wiki()
        for tid in target_ids:
            try:
                if wiki.delete_memory(str(tid)):
                    deleted += 1
            except Exception:
                pass
        _purge_panel_cache(target_ids)
        return deleted
    with mem.memory_session() as m:
        for tid in target_ids:
            try:
                m.delete(tid)
                deleted += 1
            except Exception:
                pass
    _purge_panel_cache(target_ids)
    return deleted


def cmd_rm(args) -> int:
    target_ids = list(dict.fromkeys((getattr(args, "ids", []) or []) + (getattr(args, "id", []) or [])))
    if target_ids:
        if not args.yes:
            preview = [{"id": tid} for tid in target_ids[:10]]
            print(json.dumps({"ok": True, "dry_run": True, "matched": len(target_ids), "sample": preview,
                              "hint": "re-run with --yes to delete"}, ensure_ascii=False, indent=2))
            return 0
        deleted = _delete_ids(target_ids)
        print(json.dumps({"ok": True, "deleted": deleted}, ensure_ascii=False, indent=2))
        return 0

    items = _fetch(args.user)
    targets = []
    for item in items:
        md = _meta(item)
        if args.project and (md.get("project") or "") != args.project:
            continue
        if args.source and (md.get("source") or "") != args.source:
            continue
        if args.session and (md.get("session_id") or "") != args.session:
            continue
        if args.contains and args.contains.lower() not in str(item.get("memory") or "").lower():
            continue
        if not (args.project or args.source or args.session or args.contains):
            continue
        targets.append(item)
    if not targets:
        print(json.dumps({"ok": True, "matched": 0, "message": "nothing matched"}, ensure_ascii=False))
        return 0
    if not args.yes:
        preview = [{"id": t.get("id"), "memory": str(t.get("memory"))[:60]} for t in targets[:10]]
        print(json.dumps({"ok": True, "dry_run": True, "matched": len(targets), "sample": preview,
                          "hint": "re-run with --yes to delete"}, ensure_ascii=False, indent=2))
        return 0
    deleted = _delete_ids([t["id"] for t in targets])
    print(json.dumps({"ok": True, "deleted": deleted}, ensure_ascii=False, indent=2))
    return 0


EXPORT_FIELDS = ("scope", "project", "session_id", "about", "source", "turn", "tags")


def cmd_export(args) -> int:
    items = _fetch(args.user)
    rows = []
    for item in items:
        meta = _meta(item)
        row = {
            "memory": item.get("memory"),
            "created_at": item.get("created_at"),
            "metadata": meta,
        }
        # Flatten the identity fields so an import does not have to guess
        # which of them the destination store would otherwise recompute.
        for key in EXPORT_FIELDS:
            if meta.get(key) is not None:
                row[key] = meta.get(key)
        rows.append(row)
    with open(args.path, "w", encoding="utf-8") as fh:
        json.dump({"user_id": args.user, "count": len(rows), "memories": rows},
                  fh, ensure_ascii=False, indent=1)
    print(json.dumps({"ok": True, "exported": len(rows), "path": args.path}, ensure_ascii=False))
    return 0


def cmd_import(args) -> int:
    """Recreate memories with their original identity and timestamps.

    A plain add() lets the store recompute scope/project/session/about from
    whatever is active right now, and drops created_at - so a backup restored
    later would silently change ownership and lose its history. The import
    therefore writes the recorded fields explicitly.
    """
    with open(args.path, "r", encoding="utf-8") as fh:
        doc = json.load(fh)
    imported = 0
    skipped = 0
    failed = 0
    lost_timestamps = [0]
    wiki = mem._wiki() if _wiki_backend() else None
    for row in doc.get("memories") or []:
        text = str(row.get("memory") or "").strip()
        if not text:
            skipped += 1
            continue
        meta = dict(row.get("metadata") or {})
        for key in EXPORT_FIELDS:
            if row.get(key) is not None:
                meta[key] = row.get(key)
        scope = str(meta.get("scope") or "project")
        project = str(meta.get("project") or "")
        session = str(meta.get("session_id") or "")
        about = str(meta.get("about") or "user")
        source = str(meta.get("source") or "")
        created_at = row.get("created_at") or meta.get("created_at") or ""
        tags = meta.get("tags") or []
        if isinstance(tags, str):
            tags = [t for t in tags.split(",") if t]
        try:
            if wiki is not None:
                extra = {"source": source}
                if created_at:
                    extra["created_at"] = str(created_at)
                if meta.get("turn") not in (None, ""):
                    extra["turn"] = str(meta.get("turn"))
                if tags:
                    extra["tags"] = list(tags)
                wiki.write_memory(text, scope=scope, project=project, session=session,
                                  about=about, source=source, extra=extra)
                imported += 1
                continue
            # mem0 assigns created_at itself on write and exposes no field to
            # override it, so a restore through this branch keeps identity and
            # tags but gets a fresh timestamp. The wiki backend preserves it.
            metadata = dict(meta, scope=scope, project=project, session_id=session,
                            about=about, source=source)
            if tags:
                metadata["tags"] = list(tags)
            out = mem.add(str(text), user_id=args.user, metadata=metadata,
                          session=session, project=project, scope=scope, about=about)
            if '"ok": true' in out:
                imported += 1
                if created_at:
                    lost_timestamps[0] += 1
            else:
                failed += 1
        except Exception:
            failed += 1
    if wiki is not None:
        _purge_panel_cache([])
    payload = {"ok": failed == 0, "imported": imported, "skipped": skipped,
               "timestampsPreserved": wiki is not None}
    if wiki is None and lost_timestamps[0]:
        payload["timestampsPreserved"] = False
        payload["warning"] = ("the mem0 backend cannot restore created_at; "
                              + str(lost_timestamps[0]) + " memories were imported with a new timestamp")
    if failed:
        payload["failed"] = failed
    print(json.dumps(payload, ensure_ascii=False))
    return 0 if failed == 0 else 1



def _projcache_titles() -> dict:
    """Session titles exactly as the sidebar shows them. DSH keeps one projection
    file per session under storages/session_projcache/sessions/ and the title row
    there is the sidebar's source of truth; the monolithic session_projcache.json
    is a legacy copy that stops updating.
    """
    titles = {}
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    folder = os.path.join(home, "storages", "session_projcache", "sessions")
    try:
        names = os.listdir(folder)
    except OSError:
        return titles
    for name in names:
        if not name.endswith(".json"):
            continue
        try:
            with open(os.path.join(folder, name), "r", encoding="utf-8") as fh:
                doc = json.load(fh)
            value = ((doc.get("record") or {}).get("rows") or {}).get("title", {}).get("val")
        except (OSError, ValueError):
            continue
        if isinstance(value, str) and value.strip():
            titles[name[:-5]] = value.strip()
    return titles


def _titles_map() -> dict:
    titles = _projcache_titles()
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    try:
        with open(os.path.join(home, "storages", "session_projcache.json"), "r", encoding="utf-8") as fh:
            doc = json.load(fh)
        for sid, entry in ((doc.get("tables") or {}).get("sessions") or {}).items():
            if sid in titles:
                continue
            value = ((entry or {}).get("rows") or {}).get("title", {}).get("val")
            if isinstance(value, str) and value.strip():
                titles[sid] = value.strip()
    except (OSError, ValueError):
        pass
    try:
        with open(os.path.join(data_dir(), "titles.json"), "r", encoding="utf-8") as fh:
            for sid, value in (json.load(fh) or {}).items():
                if sid not in titles and isinstance(value, str) and value.strip():
                    titles[sid] = value.strip()
    except (OSError, ValueError):
        pass
    return titles



def _fast_title(path: str) -> str:
    """Read only the first few zstd chunks to find the session/title event."""
    try:
        import io
        import zstandard as zstd
    except ImportError:
        return ""
    try:
        with open(path, "rb") as fh:
            reader = zstd.ZstdDecompressor().stream_reader(fh, read_across_frames=True)
            buffer = b""
            latest = ""
            for _ in range(40):
                chunk = reader.read(65536)
                if not chunk:
                    break
                buffer += chunk
                while b"\n" in buffer:
                    line, buffer = buffer.split(b"\n", 1)
                    if b"session/title" not in line:
                        continue
                    try:
                        event = json.loads(line.decode("utf-8", "replace"))
                    except ValueError:
                        continue
                    value = (event.get("data") or {}).get("title")
                    if isinstance(value, str) and value.strip():
                        latest = value.strip()
            return latest
    except Exception:
        return ""
    return ""


def cmd_titles(args) -> int:
    wanted = [item for item in (args.ids or "").split(",") if item]
    if not wanted:
        print(json.dumps({"ok": True, "titles": {}}))
        return 0
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    base = os.path.join(home, "sessions")
    index = {}
    try:
        for project_dir in os.listdir(base):
            project_path = os.path.join(base, project_dir)
            if not os.path.isdir(project_path):
                continue
            for session in os.listdir(project_path):
                index[session] = os.path.join(project_path, session, "session.v4.jsonl.zstd")
    except OSError:
        print(json.dumps({"ok": True, "titles": {}}))
        return 0
    import mem0_autosave as auto
    titles = {}
    for session_id in wanted:
        path = index.get(session_id)
        if not path or not os.path.isfile(path):
            continue
        title = _fast_title(path)
        if title:
            titles[session_id] = title
            continue
        try:
            events = auto.read_events(path)
        except Exception:
            continue
        for event in events:
            if event.get("type") == "session/title":
                value = (event.get("data") or {}).get("title")
                if isinstance(value, str) and value.strip():
                    title = value.strip()
        if title:
            titles[session_id] = title
    print(json.dumps({"ok": True, "titles": titles}, ensure_ascii=False))
    return 0



def _session_index():
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    base = os.path.join(home, "sessions")
    index = {}
    try:
        for project_dir in os.listdir(base):
            project_path = os.path.join(base, project_dir)
            if not os.path.isdir(project_path):
                continue
            for session in os.listdir(project_path):
                path = os.path.join(project_path, session, "session.v4.jsonl.zstd")
                if os.path.isfile(path):
                    index[session] = {"path": path, "project_dir": project_dir}
    except OSError:
        pass
    return index


def _header_cwd(path: str) -> str:
    """The workspace a session was opened in, from its log header.

    The header is not necessarily the first line (a session event is preceded
    by other records), and a tiny read can stop mid-frame, so decompress a
    bounded prefix with the streaming reader and scan lines until one names the
    cwd. Returns "" rather than raising when the log is unreadable.
    """
    try:
        import io
        import zstandard as zstd
    except ImportError:
        return ""
    try:
        with open(path, "rb") as fh:
            raw = fh.read(262144)
        reader = zstd.ZstdDecompressor().stream_reader(io.BytesIO(raw), read_across_frames=True)
        head = reader.read().decode("utf-8", "replace")
    except Exception:
        return ""
    for line in head.split("\n"):
        line = line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            event = json.loads(line)
        except ValueError:
            continue
        data = event.get("data") if isinstance(event.get("data"), dict) else {}
        cwd = (data or {}).get("cwd") or event.get("cwd")
        if isinstance(cwd, str) and cwd.strip():
            return cwd
    return ""


def _session_rows(counts, projects=None) -> list:
    index = _session_index()
    projects = projects or {}
    out = []
    for sid, info in index.items():
        try:
            size = os.path.getsize(info["path"])
            modified = os.path.getmtime(info["path"])
        except OSError:
            continue
        cwd = _header_cwd(info["path"])
        project = os.path.basename(cwd.rstrip("\\/")) if cwd else info["project_dir"].strip("-").split("-")[-1]
        out.append({
            "id": sid,
            "project": project,
            "cwd": cwd,
            "count": counts.get(sid, 0),
            "modified": int(modified),
            "size_mb": round(size / 1048576, 2),
        })
    archived = _archived_sessions()
    out = [row for row in out if row["id"] not in archived]
    out.sort(key=lambda row: (row["modified"], row["count"]), reverse=True)
    return out


def cmd_sessions(args) -> int:
    items = _fetch(args.user)
    counts = {}
    projects = {}
    for item in items:
        meta = _meta(item)
        sid = meta.get("session_id") or ""
        counts[sid] = counts.get(sid, 0) + 1
        if meta.get("project"):
            projects.setdefault(sid, meta["project"])
    out = _session_rows(counts, projects)
    print(json.dumps({"ok": True, "count": len(out), "sessions": out}, ensure_ascii=False))
    return 0


def _project_from_log(path: str) -> tuple[str, str]:
    """The (cwd, project) a session log belongs to, read from its own header.

    Ingest and backfill replay sessions that are usually NOT the one running
    now, so the active project must never be used for them: the store would
    otherwise file one project's history under another project's memories.
    """
    try:
        events = _read_header_events(path)
    except Exception:
        return "", ""
    for event in events:
        if event.get("type") == "session":
            data = event.get("data") or event
            cwd = str(data.get("cwd") or "")
            if cwd:
                return cwd, os.path.basename(cwd.rstrip("\\/"))
    return "", ""


def _read_header_events(path: str) -> list:
    """Just the events needed to find the session header (first few KB)."""
    try:
        import io
        import zstandard as zstd
        with open(path, "rb") as fh:
            raw = fh.read(65536)
        reader = zstd.ZstdDecompressor().stream_reader(io.BytesIO(raw), read_across_frames=True)
        text = reader.read().decode("utf-8", "replace")
    except Exception:
        return []
    events = []
    for line in text.split("\n"):
        line = line.strip()
        if not line:
            continue
        try:
            events.append(json.loads(line))
        except ValueError:
            continue
    return events


def _write_turn_index(session_id: str, project: str, turn: dict,
                      user: str, assistant: str, source: str) -> None:
    """Project a successfully distilled turn into the transcript index."""
    try:
        if not _wiki_backend():
            return
        mem._wiki().record_turn(
            session_id, project, turn.get("turn"), user, assistant,
            start_seq=int(turn.get("start") or 0),
            end_seq=int(turn.get("end") or 0),
            source=source,
        )
    except Exception:
        pass


def cmd_ingest(args) -> int:
    session_id = args.session
    if not session_id:
        print(json.dumps({"ok": False, "error": "session required"}))
        return 1
    import mem0_autosave as auto
    index = _session_index()
    info = index.get(session_id)
    if not info:
        print(json.dumps({"ok": False, "error": "session log not found"}))
        return 1
    state = auto.load_state()
    cursor = int(state.get(session_id, {}).get("last_end", -1))
    events = auto.read_events(info["path"])
    turns = auto.extract_turns(events, cursor)
    # The session's own project, never the one that happens to be active now.
    _cwd, project = _project_from_log(info["path"])
    limit = max(1, int(args.max_turns or 8))
    done = 0
    skipped = 0
    failed = 0
    for turn in turns[:limit]:
        user = "\n".join(turn["user"])[:auto.USER_MAX]
        assistant = "\n".join(turn["assistant"])[:auto.ASSISTANT_MAX]
        if not auto.is_capturable_turn(turn, user, assistant):
            # Nothing worth storing: safe to move past this turn.
            state.setdefault(session_id, {})["last_end"] = turn["end"]
            auto.save_state(state)
            skipped += 1
            continue
        messages = []
        if user:
            messages.append({"role": "user", "content": user})
        if assistant:
            messages.append({"role": "assistant", "content": assistant})
        result = mem.add(messages, user_id=_effective_user(args), session=session_id,
                         project=project, scope="session",
                         metadata={"source": "ingest", "turn": turn.get("turn")})
        auto._log("ingest " + session_id[:20] + " turn " + str(turn.get("turn")) + " -> " + result[:80])
        if '"ok": true' not in result:
            # Do NOT advance the cursor: this turn must be retried, otherwise a
            # transient model/embedding failure loses it forever.
            failed += 1
            break
        _write_turn_index(session_id, project, turn, user, assistant, "ingest")
        state.setdefault(session_id, {})["last_end"] = turn["end"]
        auto.save_state(state)
        done += 1
    payload = {
        "ok": failed == 0,
        "session": session_id,
        "project": project,
        "turns": len(turns),
        "processed": done,
        "skipped": skipped,
    }
    if failed:
        payload["failed"] = failed
        payload["error"] = "a turn failed to store; the cursor was left before it so it will be retried"
    print(json.dumps(payload, ensure_ascii=False))
    return 0 if failed == 0 else 1



def cmd_known(args) -> int:
    """Known sessions and their workspaces, read from DSH's session logs.

    The panel lists sessions straight from disk, so validating a persona write
    against only the *active* agents rejects every archived-conversation or
    older workspace the user legitimately wants to edit. This exposes the same
    disk-derived view so the host can validate against it - without ever
    trusting a caller-supplied path.
    """
    index = _session_index()
    sessions = {}
    workspaces = set()
    for sid, info in index.items():
        cwd = _header_cwd(info["path"]) or ""
        sessions[sid] = {"cwd": cwd, "project": os.path.basename(cwd.rstrip("\\/")) if cwd else ""}
        if cwd:
            workspaces.add(cwd.replace("\\", "/").rstrip("/"))
    print(json.dumps({
        "ok": True,
        "sessions": sessions,
        "workspaces": sorted(workspaces),
    }, ensure_ascii=False))
    return 0


def _write_status(path, payload):
    try:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(payload, fh, ensure_ascii=False)
    except OSError:
        pass


def _effective_user(args) -> str:
    """The user a write should land under.

    The panel spawns backfill detached with MEM0_USER_ID in the environment,
    so an empty --user must fall back to that rather than to DEFAULT_USER.
    """
    value = str(getattr(args, "user", "") or "").strip()
    if value:
        return value
    return str(os.environ.get("MEM0_USER_ID", "") or "").strip()


def cmd_backfill(args) -> int:
    import time as _time
    import mem0_autosave as auto

    sdir = auto._state_dir()
    status_path = os.path.join(sdir, "backfill.json")
    stop_path = os.path.join(sdir, "backfill.stop")
    try:
        os.remove(stop_path)
    except OSError:
        pass

    index = _session_index()
    sessions = []
    for sid, info in index.items():
        try:
            size = os.path.getsize(info["path"])
            modified = os.path.getmtime(info["path"])
        except OSError:
            continue
        if size < 128:
            continue
        if args.days and (_time.time() - modified) > int(args.days) * 86400:
            continue
        sessions.append((modified, sid, info["path"]))
    sessions.sort(reverse=True)

    state = auto.load_state()
    status = {
        "state": "running",
        "sessions": len(sessions),
        "doneSessions": 0,
        "current": "",
        "turns": 0,
        "startedAt": int(_time.time()),
        "updatedAt": int(_time.time()),
    }
    _write_status(status_path, status)
    max_turns = int(args.max_turns or 0)
    processed = 0

    for modified, sid, path in sessions:
        if max_turns and processed >= max_turns:
            break
        if os.path.exists(stop_path):
            status["state"] = "stopped"
            break
        cursor = int(state.get(sid, {}).get("last_end", -1))
        try:
            turns = auto.extract_turns(auto.read_events(path), cursor)
        except Exception:
            status["doneSessions"] += 1
            continue
        # Each session is filed under the project it was opened in. Using the
        # active project here would move a whole project's history into a
        # different project's memory space.
        _cwd, project = _project_from_log(path)
        status["current"] = sid
        for turn in turns:
            if max_turns and processed >= max_turns:
                break
            if os.path.exists(stop_path):
                status["state"] = "stopped"
                break
            user = "\n".join(turn["user"])[:auto.USER_MAX]
            assistant = "\n".join(turn["assistant"])[:auto.ASSISTANT_MAX]
            if not auto.is_capturable_turn(turn, user, assistant):
                # Filtered out by the same threshold sweep uses: advance.
                state.setdefault(sid, {})["last_end"] = turn["end"]
                auto.save_state(state)
                status["updatedAt"] = int(_time.time())
                _write_status(status_path, status)
                continue
            messages = []
            if user:
                messages.append({"role": "user", "content": user})
            if assistant:
                messages.append({"role": "assistant", "content": assistant})
            result = mem.add(messages, user_id=_effective_user(args), session=sid,
                             project=project, scope="session",
                             metadata={"source": "backfill", "turn": turn.get("turn")})
            auto._log("backfill " + sid[:20] + " turn " + str(turn.get("turn")) + " -> " + result[:60])
            if '"ok": true' not in result:
                # Leave the cursor untouched so this turn is retried later.
                status["state"] = "error"
                status["error"] = "turn " + str(turn.get("turn")) + " failed to store; it will be retried"
                _write_status(status_path, status)
                return 1
            _write_turn_index(sid, project, turn, user, assistant, "backfill")
            state.setdefault(sid, {})["last_end"] = turn["end"]
            auto.save_state(state)
            processed += 1
            status["turns"] = processed
            status["updatedAt"] = int(_time.time())
            _write_status(status_path, status)
        status["doneSessions"] += 1
        status["updatedAt"] = int(_time.time())
        _write_status(status_path, status)
        if status["state"] != "running":
            break

    if status["state"] == "running":
        status["state"] = "done"
    status["updatedAt"] = int(_time.time())
    _write_status(status_path, status)
    print(json.dumps({"ok": True, "turns": processed, "state": status["state"]}, ensure_ascii=False))
    return 0



def _select(items, args):
    out = []
    for item in items:
        md = _meta(item)
        if getattr(args, "id", None) and item.get("id") not in args.id:
            continue
        if getattr(args, "project", None) and (md.get("project") or "") != args.project:
            continue
        if getattr(args, "session", None) and (md.get("session_id") or "") != args.session:
            continue
        if getattr(args, "source", None) and (md.get("source") or "") != args.source:
            continue
        out.append(item)
    return out


def cmd_promote(args) -> int:
    try:
        items = _fetch(args.user)
    except RuntimeError:
        _busy_message()
        return 2
    targets = _select(items, args)
    targets = [t for t in targets if (_meta(t).get("scope") or "project") != args.to]
    if not targets:
        print(json.dumps({"ok": True, "matched": 0}))
        return 0
    if not args.yes:
        print(json.dumps({"ok": True, "dry_run": True, "matched": len(targets),
                          "sample": [str(t.get("memory"))[:50] for t in targets[:5]]}, ensure_ascii=False))
        return 0
    done = 0
    patches = {}
    if _wiki_backend():
        for item in targets:
            try:
                stored = mem._wiki_patch(str(item["id"]), patch={"scope": args.to})
                if stored is not None:
                    done += 1
                    smeta = stored.get("meta") or {}
                    patches[str(item["id"])] = {
                        "scope": smeta.get("scope") or args.to,
                        "project": smeta.get("project") or "",
                    }
            except Exception:
                pass
        if patches:
            _update_panel_cache(patches)
        print(json.dumps({"ok": True, "promoted": done, "to": args.to}, ensure_ascii=False))
        return 0
    with mem.memory_session() as m:
        for item in targets:
            md = dict(_meta(item))
            md["scope"] = args.to
            md = mem._resolve_scope_patch(str(item["id"]), md, _meta(item))
            try:
                m.update(item["id"], metadata=md)
                done += 1
                patches[str(item["id"])] = {k: md[k] for k in ("scope", "project") if k in md}
            except Exception:
                pass
    if patches:
        _update_panel_cache(patches)
    print(json.dumps({"ok": True, "promoted": done, "to": args.to}, ensure_ascii=False))
    return 0


def cmd_expire(args) -> int:
    import datetime
    try:
        items = _fetch(args.user)
    except RuntimeError:
        _busy_message()
        return 2
    targets = _select(items, args)
    if args.scope:
        targets = [t for t in targets if (_meta(t).get("scope") or "project") == args.scope]
    if not targets:
        print(json.dumps({"ok": True, "matched": 0}))
        return 0
    when = (datetime.date.today() + datetime.timedelta(days=int(args.days))).isoformat()
    if not args.yes:
        print(json.dumps({"ok": True, "dry_run": True, "matched": len(targets), "expire_on": when}, ensure_ascii=False))
        return 0
    done = 0
    if _wiki_backend():
        print(json.dumps({"ok": False, "error": "expiration dates need the mem0 backend; the wiki backend has no TTL"},
                         ensure_ascii=False))
        return 1
    with mem.memory_session() as m:
        for item in targets:
            try:
                m.update(item["id"], expiration_date=when)
                done += 1
            except Exception:
                pass
    print(json.dumps({"ok": True, "expiring": done, "on": when}, ensure_ascii=False))
    return 0


def cmd_dedupe(args) -> int:
    if _wiki_backend():
        return _wiki_dedupe(args)
    try:
        import numpy as np
        from qdrant_client import QdrantClient
    except ImportError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}))
        return 1
    cfg = mem._load_config()
    path = cfg["vector_store"]["config"]["path"]
    collection = cfg["vector_store"]["config"]["collection_name"]
    client = QdrantClient(path=path)
    try:
        points = []
        offset = None
        while True:
            batch, offset = client.scroll(collection_name=collection, limit=256, with_payload=True,
                                          with_vectors=True, offset=offset)
            points.extend(batch)
            if offset is None:
                break
    finally:
        try:
            client.close()
        except Exception:
            pass
    vectors = []
    for p in points:
        vec = p.vector
        if isinstance(vec, dict):
            vec = next(iter(vec.values()))
        vectors.append(np.array(vec, dtype="float32"))
    ids = [str(p.id) for p in points]
    payloads = [p.payload or {} for p in points]
    norms = np.linalg.norm(np.stack(vectors), axis=1)
    matrix = np.stack(vectors) / np.maximum(norms[:, None], 1e-9)
    sims = matrix @ matrix.T
    threshold = float(args.threshold)
    parent = list(range(len(ids)))

    def find(x):
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def union(a, b):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[rb] = ra

    for i in range(len(ids)):
        for j in range(i + 1, len(ids)):
            if sims[i][j] >= threshold:
                union(i, j)
    groups = {}
    for index in range(len(ids)):
        groups.setdefault(find(index), []).append(index)
    dupes = []
    for members in groups.values():
        if len(members) < 2:
            continue
        members.sort(key=lambda i: str(payloads[i].get("created_at") or ""))
        dupes.append([ids[i] for i in members[1:]])
    total = sum(len(g) for g in dupes)
    if not args.yes:
        sample = [{"keep": payloads[0].get("data") or payloads[0].get("memory"), "drop": len(g)} for g in [dupes[0]]] if dupes else []
        print(json.dumps({"ok": True, "dry_run": True, "groups": len(dupes), "duplicates": total, "sample": sample}, ensure_ascii=False))
        return 0
    deleted = 0
    with mem.memory_session() as m:
        for group in dupes:
            for memory_id in group:
                try:
                    m.delete(memory_id)
                    deleted += 1
                except Exception:
                    pass
    print(json.dumps({"ok": True, "groups": len(dupes), "deleted": deleted}, ensure_ascii=False))
    return 0



def _wiki_dedupe(args) -> int:
    """Dedupe exact bodies and repeated open-turn raw snapshots in wiki buckets."""
    wiki = mem._wiki()
    rows = wiki.list_everything(limit=1000000)
    turn_groups = {}
    for row in rows:
        body = str(row.get("memory") or "").strip()
        meta = row.get("metadata") or {}
        trn = str(meta.get("turn") or "").strip()
        src = str(meta.get("source") or "").strip()
        if (
            str(meta.get("scope") or "") == "session"
            and trn
            and src in ("sweep", "autosave")
            and body.startswith("**用户**：")
        ):
            tkey = (
                str(meta.get("project") or ""),
                str(meta.get("session_id") or ""),
                str(meta.get("about") or "user"),
                trn,
            )
            turn_groups.setdefault(tkey, []).append(row)
    dupes = []
    dropped_ids = set()
    for members in turn_groups.values():
        if len(members) < 2:
            continue
        # Keep the most complete (longest, then newest) snapshot for the same turn.
        members.sort(
            key=lambda r: (len(str(r.get("memory") or "")), str(r.get("updated_at") or ""), str(r.get("created_at") or ""), str(r.get("id") or "")),
            reverse=True,
        )
        drop_ids = [str(r["id"]) for r in members[1:]]
        dropped_ids.update(drop_ids)
        dupes.append((members[0], drop_ids))
    groups = {}
    for row in rows:
        if str(row.get("id") or "") in dropped_ids:
            continue
        body = str(row.get("memory") or "").strip()
        if not body:
            continue
        meta = row.get("metadata") or {}
        key = (
            str(meta.get("scope") or ""),
            str(meta.get("project") or ""),
            str(meta.get("session_id") or ""),
            str(meta.get("about") or "user"),
            body,
        )
        groups.setdefault(key, []).append(row)
    for members in groups.values():
        if len(members) < 2:
            continue
        members.sort(key=lambda r: (str(r.get("created_at") or ""), str(r.get("id") or "")))
        dupes.append((members[0], [str(r["id"]) for r in members[1:]]))
    total = sum(len(drop) for _keep, drop in dupes)
    if not args.yes:
        sample = [{"keep": str(keep.get("memory") or "")[:60], "drop": len(drop)}
                  for keep, drop in dupes[:5]]
        print(json.dumps({"ok": True, "dry_run": True, "groups": len(dupes),
                          "duplicates": total, "backend": "wiki",
                          "mode": "exact-body", "sample": sample}, ensure_ascii=False))
        return 0
    deleted_ids = []
    for _keep, drop in dupes:
        for mid in drop:
            if wiki.delete_memory(mid):
                deleted_ids.append(mid)
    if deleted_ids:
        _purge_panel_cache(deleted_ids)
    print(json.dumps({"ok": True, "groups": len(dupes), "deleted": len(deleted_ids),
                      "backend": "wiki", "mode": "exact-body"}, ensure_ascii=False))
    return 0


def _live_sessions() -> set:
    """Sessions whose log still exists AND that the user has not archived.

    An archived session keeps its log file on disk, so testing the file alone
    made every archived session look alive and the gc skipped it forever -
    archived sessions are exactly what the delete/promote policies are for.
    """
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    base = os.path.join(home, "sessions")
    live = set()
    try:
        for project in os.listdir(base):
            pdir = os.path.join(base, project)
            if not os.path.isdir(pdir):
                continue
            for session in os.listdir(pdir):
                if os.path.isfile(os.path.join(pdir, session, "session.v4.jsonl.zstd")):
                    live.add(session)
    except OSError:
        pass
    return live - _archived_sessions()


def _archived_sessions() -> set:
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    path = os.path.join(home, "storages", "workspace.json")
    found = set()

    def walk(node):
        if isinstance(node, dict):
            for key, value in node.items():
                if key == "archivedSessionIds" and isinstance(value, list):
                    for item in value:
                        if isinstance(item, str):
                            found.add(item)
                else:
                    walk(value)
        elif isinstance(node, list):
            for item in node:
                walk(item)

    try:
        with open(path, "r", encoding="utf-8") as fh:
            walk(json.load(fh))
    except (OSError, ValueError):
        pass
    return found


def _mem0_settings() -> dict:
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    try:
        with open(os.path.join(home, "mem0", "settings.json"), "r", encoding="utf-8") as fh:
            return json.load(fh) or {}
    except (OSError, ValueError):
        return {}


def _gc_state_path() -> str:
    """Bookkeeping location for gc's grace-period tracking.

    MEM0_STATE_DIR lets a test (or a portable install) keep this out of the
    real data directory.
    """
    return os.path.join(data_dir(), "gc.json")


def cmd_gc(args) -> int:
    policy = args.policy or _mem0_settings().get("onSessionDelete") or "delete"
    all_scopes = bool(args.all_scopes) or policy == "delete-all"
    live = _live_sessions()
    archived = _archived_sessions()
    state_path = _gc_state_path()
    try:
        with open(state_path, "r", encoding="utf-8") as fh:
            state = json.load(fh) or {}
    except (OSError, ValueError):
        state = {}
    first_missing = state.get("missing") or {}
    grace = 60 if args.grace is None else int(args.grace)
    now = time.time()

    items = _fetch(args.user)
    stale = {}
    for item in items:
        md = _meta(item)
        sid = md.get("session_id") or ""
        scope = md.get("scope") or "project"
        if not sid or sid in live:
            continue
        if scope != "session" and not all_scopes:
            continue
        stale.setdefault(sid, []).append(item)

    # A session can leave a transcript index behind with no memory rows left
    # (the memories were already deleted, or distillation never produced one).
    # Those sessions are still dead and must be collected, so the transcript
    # sessions join the same grace-period bookkeeping.
    transcript_only = set()
    try:
        if _wiki_backend():
            for row in mem._wiki().list_turn_sessions():
                sid = str(row)
                if sid and sid not in live and sid not in stale:
                    transcript_only.add(sid)
                    stale.setdefault(sid, [])
    except Exception:
        transcript_only = set()

    ready = {}
    for sid, rows in stale.items():
        seen = first_missing.get(sid)
        if not isinstance(seen, (int, float)):
            first_missing[sid] = now
            continue
        if sid in archived or now - seen >= grace:
            ready[sid] = rows

    for sid in list(first_missing):
        if sid in live:
            del first_missing[sid]

    state["missing"] = first_missing
    state["lastRun"] = int(now)
    try:
        os.makedirs(os.path.dirname(state_path), exist_ok=True)
        tmp = state_path + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(state, fh, ensure_ascii=False)
        os.replace(tmp, state_path)
    except OSError:
        pass

    total = sum(len(rows) for rows in ready.values())
    if policy == "keep" and not args.force:
        print(json.dumps({"ok": True, "policy": policy, "sessions": len(ready), "memories": total,
                          "actions": "none (keep policy)"}, ensure_ascii=False))
        return 0
    if not args.yes:
        print(json.dumps({
            "ok": True, "dry_run": True, "sessions": len(ready), "memories": total,
            "pending": len(first_missing), "archived": len(archived),
            "sample": [{"session": sid[:24], "memories": len(rows)} for sid, rows in list(ready.items())[:5]],
        }, ensure_ascii=False))
        return 0

    deleted = 0
    promoted = 0
    if _wiki_backend():
        wiki = mem._wiki()
        deleted_ids = []
        promoted_patches = {}
        for sid, rows in ready.items():
            for item in rows:
                try:
                    if policy == "promote":
                        stored = mem._wiki_patch(str(item["id"]), patch={"scope": "project"})
                        if stored is not None:
                            promoted += 1
                            smeta = stored.get("meta") or {}
                            promoted_patches[str(item["id"])] = {
                                "scope": smeta.get("scope") or "project",
                                "project": smeta.get("project") or "",
                            }
                    elif wiki.delete_memory(str(item["id"])):
                        deleted += 1
                        deleted_ids.append(str(item["id"]))
                except Exception:
                    pass
        # Only actually removed rows leave the panel cache; a promoted memory
        # is still there (with its new scope).
        if deleted_ids:
            _purge_panel_cache(deleted_ids)
        if promoted_patches:
            _update_panel_cache(promoted_patches)
        if policy != "promote" and ready:
            # Prune transcripts for the sessions this run actually collected -
            # never for sessions still inside the grace period. Using
            # _live_sessions() as the allow-list deleted the transcript of any
            # session that merely looked missing on its first sighting, before
            # its memories were touched.
            try:
                wiki.drop_turns_for_sessions(list(ready.keys()))
            except Exception:
                pass
        home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
        for sid in ready:
            for folder, ext in (("persona", ".md"), ("instructions", ".md")):
                try:
                    os.remove(os.path.join(home, "mem0", folder, sid + ext))
                except OSError:
                    pass
        print(json.dumps({"ok": True, "policy": policy, "sessions": len(ready),
                          "deleted": deleted, "promoted": promoted}, ensure_ascii=False))
        return 0
    with mem.memory_session() as m:
        deleted_ids = []
        promoted_patches = {}
        for sid, rows in ready.items():
            for item in rows:
                try:
                    if policy == "promote":
                        meta = dict(_meta(item))
                        meta["scope"] = "project"
                        meta = mem._resolve_scope_patch(str(item["id"]), meta, _meta(item))
                        m.update(item["id"], metadata=meta)
                        promoted += 1
                        promoted_patches[str(item["id"])] = {
                            k: meta[k] for k in ("scope", "project") if k in meta
                        }
                    else:
                        m.delete(item["id"])
                        deleted += 1
                        deleted_ids.append(str(item["id"]))
                except Exception:
                    pass
        if deleted_ids:
            _purge_panel_cache(deleted_ids)
        if promoted_patches:
            _update_panel_cache(promoted_patches)
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    for sid in ready:
        for folder, ext in (("persona", ".md"), ("instructions", ".md")):
            try:
                os.remove(os.path.join(home, "mem0", folder, sid + ext))
            except OSError:
                pass
    print(json.dumps({"ok": True, "policy": policy, "sessions": len(ready), "deleted": deleted, "promoted": promoted}, ensure_ascii=False))
    return 0


def cmd_forget_all(args) -> int:
    if not args.yes:
        print(json.dumps({"ok": True, "dry_run": True, "hint": "re-run with --yes to delete every memory of this user"}, ensure_ascii=False))
        return 0
    if _wiki_backend():
        rows = mem._wiki().list_everything(limit=1000000)
        deleted = _delete_ids([row["id"] for row in rows])
        print(json.dumps({"ok": True, "deleted": deleted}, ensure_ascii=False, indent=2))
        return 0
    with mem.memory_session() as m:
        res = m.delete_all(user_id=args.user)
    print(json.dumps({"ok": True, "result": res}, ensure_ascii=False, indent=2))
    return 0


def cmd_migrate(args) -> int:
    """Copy the existing mem0 store into the Markdown wiki."""
    if mem.storage_backend() != "wiki":
        print(json.dumps({"ok": True, "skipped": True,
                          "reason": "the mem0 backend is active; set the backend to wiki first"},
                         ensure_ascii=False))
        return 0
    result = mem.migrate_mem0_to_wiki(force=bool(getattr(args, "force", False)))
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


def cmd_storage(args) -> int:
    """Show or switch the storage backend."""
    if getattr(args, "backend", ""):
        result = mem.save_storage_backend(args.backend)
        if result.get("ok") and args.backend == "wiki" and getattr(args, "migrate", False):
            result["migration"] = mem.ensure_wiki_migrated()
        result["active"] = mem.storage_backend()
        print(json.dumps(result, ensure_ascii=False, indent=2))
        return 0 if result.get("ok") else 1
    active = mem.storage_backend()
    payload = {
        "ok": True,
        "backend": active,
        "hybridVector": mem.hybrid_vector_enabled(),
        "settingsPath": mem._settings_path(),
    }
    if active == "wiki":
        payload["vault"] = mem._wiki()._root()
        payload["stats"] = mem._wiki().stats()
    payload["migration"] = mem._storage_settings().get("migration") or {}
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_wiki_health(args) -> int:
    print(json.dumps(mem.wiki_health(), ensure_ascii=False, indent=2))
    return 0


def cmd_transcript(args) -> int:
    query = " ".join(getattr(args, "query", []) or [])
    payload = mem.search_transcript(
        query,
        session=getattr(args, "session", "") or "",
        project=getattr(args, "project", "") or "",
        limit=int(getattr(args, "limit", 20) or 20),
        include_all=bool(getattr(args, "all", False) or getattr(args, "project", "")),
    )
    print(json.dumps(payload, ensure_ascii=False, indent=2))
    return 0


def cmd_queries(args) -> int:
    print(json.dumps(mem.list_query_pages(int(getattr(args, "limit", 50) or 50)),
                     ensure_ascii=False, indent=2))
    return 0


def cmd_save_query(args) -> int:
    question = " ".join(getattr(args, "question", []) or [])
    answer = getattr(args, "answer", "") or ""
    result = mem.save_query_page(question, answer,
                                 project=getattr(args, "project", "") or "",
                                 session=getattr(args, "session", "") or "")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


def cmd_schema(args) -> int:
    print(json.dumps(mem.ensure_schema(), ensure_ascii=False, indent=2))
    return 0


def cmd_enrich(args) -> int:
    result = mem.wiki_enrich(
        project=getattr(args, "project", "") or "",
        limit=int(getattr(args, "limit", 50) or 50),
        yes=bool(getattr(args, "yes", False)),
    )
    if result.get("ok") and result.get("updated"):
        _invalidate_panel_cache()
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


def cmd_compact(args) -> int:
    days = 30 if getattr(args, "days", None) is None else int(args.days)
    result = mem.wiki_compact(days=days, yes=bool(getattr(args, "yes", False)))
    if result.get("ok") and result.get("compacted"):
        _invalidate_panel_cache()
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0 if result.get("ok") else 1


def legacy(argv) -> int:
    parser = argparse.ArgumentParser(prog="mem0", description="mem0 long-term memory for DeepSeek Harness")
    sub = parser.add_subparsers(dest="cmd", required=True)

    p_add = sub.add_parser("add", help="store a memory")
    p_add.add_argument("text")
    p_add.add_argument("--user", default="")
    p_add.add_argument("--meta", action="append", default=[], metavar="K=V")
    p_add.add_argument("--session", default="", help="session id (defaults to $DSH_SESSION_ID)")
    p_add.add_argument("--project", default="", help="project tag (defaults to cwd name)")
    p_add.add_argument("--scope", choices=["session", "project", "global"], default="",
                       help="visibility (default: project when a project is known, else global)")
    p_add.add_argument("--about", choices=["user", "agent"], default="",
                       help="whose memory: user (default) or agent")

    p_search = sub.add_parser("search", help="search memories")
    p_search.add_argument("query")
    p_search.add_argument("--user", default="")
    p_search.add_argument("--limit", type=int, default=5)
    p_search.add_argument("--scope", choices=["auto", "session", "project", "global", "all", "user"], default="auto")
    p_search.add_argument("--session", default="")
    p_search.add_argument("--project", default="", help="only this project tag")
    p_search.add_argument("--about", choices=["user", "agent"], default="")

    p_list = sub.add_parser("list", help="list recent memories")
    p_list.add_argument("--user", default="")
    p_list.add_argument("--limit", type=int, default=50)
    p_list.add_argument("--scope", choices=["auto", "session", "project", "global", "all", "user"], default="auto")
    p_list.add_argument("--session", default="")
    p_list.add_argument("--project", default="", help="only this project tag")
    p_list.add_argument("--about", choices=["user", "agent"], default="")

    p_del = sub.add_parser("delete", help="delete a memory by id")
    p_del.add_argument("id")

    for name, fn, kwargs in (
        ("stats", cmd_stats, {}),
        ("ls", cmd_ls, {}),
        ("show", cmd_show, {}),
        ("set", cmd_set, {}),
        ("rm", cmd_rm, {}),
        ("export", cmd_export, {}),
        ("import", cmd_import, {}),
        ("forget-all", cmd_forget_all, {}),
        ("titles", cmd_titles, {}),
        ("sessions", cmd_sessions, {}),
        ("ingest", cmd_ingest, {}),
        ("backfill", cmd_backfill, {}),
        ("promote", cmd_promote, {}),
        ("expire", cmd_expire, {}),
        ("dedupe", cmd_dedupe, {}),
        ("panel", cmd_panel, {}),
        ("gc", cmd_gc, {}),
        ("migrate", cmd_migrate, {}),
        ("storage", cmd_storage, {}),
        ("health", cmd_wiki_health, {}),
        ("transcript", cmd_transcript, {}),
        ("queries", cmd_queries, {}),
        ("save-query", cmd_save_query, {}),
        ("schema", cmd_schema, {}),
        ("known", cmd_known, {}),
        ("enrich", cmd_enrich, {}),
        ("compact", cmd_compact, {}),
    ):
        sp = sub.add_parser(name, help=kwargs.get("help", name))
        sp.set_defaults(func=fn)

    for sp in (sub.choices["stats"], sub.choices["ls"], sub.choices["rm"], sub.choices["forget-all"],
               sub.choices["export"], sub.choices["import"], sub.choices["show"], sub.choices["set"],
               sub.choices["titles"], sub.choices["sessions"], sub.choices["ingest"],
               sub.choices["backfill"], sub.choices["promote"], sub.choices["expire"],
               sub.choices["dedupe"], sub.choices["panel"], sub.choices["gc"],
               sub.choices["migrate"], sub.choices["storage"], sub.choices["health"],
               sub.choices["transcript"], sub.choices["queries"], sub.choices["save-query"],
               sub.choices["schema"], sub.choices["known"], sub.choices["enrich"], sub.choices["compact"]):
        sp.add_argument("--user", default="")
    sub.choices["ls"].add_argument("--project", default="")
    sub.choices["ls"].add_argument("--source", default="")
    sub.choices["ls"].add_argument("--session", default="")
    sub.choices["ls"].add_argument("--contains", default="")
    sub.choices["ls"].add_argument("--limit", type=int, default=30)
    sub.choices["ls"].add_argument("--scope", choices=["all", "session", "project", "global"], default="all")
    sub.choices["ls"].add_argument("--about", choices=["all", "user", "agent"], default="all")
    sub.choices["rm"].add_argument("ids", nargs="*", default=[], help="memory ids to delete")
    sub.choices["rm"].add_argument("--id", nargs="*", default=[])
    sub.choices["rm"].add_argument("--project", default="")
    sub.choices["rm"].add_argument("--source", default="")
    sub.choices["rm"].add_argument("--session", default="")
    sub.choices["rm"].add_argument("--contains", default="")
    sub.choices["rm"].add_argument("--yes", action="store_true")
    sub.choices["show"].add_argument("id")
    sub.choices["set"].add_argument("id")
    sub.choices["set"].add_argument("--text", default="")
    sub.choices["set"].add_argument("--project", default="")
    sub.choices["set"].add_argument("--source", default="")
    sub.choices["set"].add_argument("--scope", choices=["session", "project", "global"], default="")
    sub.choices["set"].add_argument("--about", choices=["user", "agent"], default="")
    sub.choices["export"].add_argument("path")
    sub.choices["import"].add_argument("path")
    sub.choices["forget-all"].add_argument("--yes", action="store_true")
    sub.choices["titles"].add_argument("--ids", default="")
    sub.choices["ingest"].add_argument("--session", default="")
    sub.choices["ingest"].add_argument("--max-turns", dest="max_turns", type=int, default=8)
    sub.choices["backfill"].add_argument("--max-turns", dest="max_turns", type=int, default=0)
    sub.choices["backfill"].add_argument("--days", type=int, default=0, help="only sessions newer than N days")
    for name in ("promote", "expire"):
        sub.choices[name].add_argument("--project", default="")
        sub.choices[name].add_argument("--session", default="")
        sub.choices[name].add_argument("--source", default="")
        sub.choices[name].add_argument("--yes", action="store_true")
    sub.choices["promote"].add_argument("--id", nargs="*", default=[])
    sub.choices["promote"].add_argument("--to", choices=["project", "global"], default="project")
    sub.choices["expire"].add_argument("--days", type=int, default=30)
    sub.choices["expire"].add_argument("--scope", choices=["session", "project", "global"], default="")
    sub.choices["dedupe"].add_argument("--threshold", type=float, default=0.95)
    sub.choices["gc"].add_argument("--yes", action="store_true")
    sub.choices["gc"].add_argument("--grace", type=int, default=60)
    sub.choices["gc"].add_argument("--policy", choices=["delete", "delete-all", "promote", "keep"], default="")
    sub.choices["gc"].add_argument("--force", action="store_true")
    sub.choices["gc"].add_argument("--all-scopes", dest="all_scopes", action="store_true")
    sub.choices["dedupe"].add_argument("--yes", action="store_true")
    sub.choices["migrate"].add_argument("--force", action="store_true",
                                        help="re-run even when a previous migration finished")
    sub.choices["migrate"].add_argument("--to", choices=["wiki"], default="wiki")
    sub.choices["storage"].add_argument("--backend", choices=["wiki", "mem0"], default="",
                                        help="switch the storage backend")
    sub.choices["storage"].add_argument("--migrate", action="store_true",
                                        help="with --backend wiki, copy mem0 memories first")
    sub.choices["transcript"].add_argument("query", nargs="*", default=[])
    sub.choices["transcript"].add_argument("--session", default="")
    sub.choices["transcript"].add_argument("--project", default="")
    sub.choices["transcript"].add_argument("--limit", type=int, default=20)
    sub.choices["transcript"].add_argument("--all", action="store_true",
                                           help="search outside the current session")
    sub.choices["queries"].add_argument("--limit", type=int, default=50)
    sub.choices["save-query"].add_argument("question", nargs="*", default=[])
    sub.choices["save-query"].add_argument("--answer", default="")
    sub.choices["save-query"].add_argument("--project", default="")
    sub.choices["save-query"].add_argument("--session", default="")
    sub.choices["enrich"].add_argument("--project", default="")
    sub.choices["enrich"].add_argument("--limit", type=int, default=50)
    sub.choices["enrich"].add_argument("--yes", action="store_true")
    sub.choices["compact"].add_argument("--days", type=int, default=30)
    sub.choices["compact"].add_argument("--yes", action="store_true")

    args = parser.parse_args(argv)

    if args.cmd in ("stats", "ls", "show", "set", "rm", "export", "import", "forget-all", "titles", "sessions", "ingest", "backfill", "promote", "expire", "dedupe", "panel", "gc", "migrate", "storage", "health", "transcript", "queries", "save-query", "schema", "known", "enrich", "compact"):
        if not args.user:
            args.user = mem.DEFAULT_USER
        return args.func(args)

    meta = {}
    for item in getattr(args, "meta", []):
        key, _, value = item.partition("=")
        meta[key.strip()] = value.strip()

    if args.cmd == "add":
        out = mem.add(args.text, args.user, meta or None, args.session, args.project, args.scope, args.about)
    elif args.cmd == "search":
        out = mem.search(args.query, args.user, args.limit, args.scope, args.session, args.project, args.about)
    elif args.cmd == "list":
        out = mem.list_all(args.user, args.limit, args.scope, args.session, args.project, args.about)
    else:
        out = mem.delete(args.id)
    print(out)
    try:
        return 0 if json.loads(out).get("ok") else 1
    except ValueError:
        return 1


if __name__ == "__main__":
    raise SystemExit(legacy(sys.argv[1:]))
