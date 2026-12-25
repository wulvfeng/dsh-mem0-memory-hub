"""Three-tier LLM Wiki layer for dsh-mem0 (reconcile, lint, topics/index/log, promote).

Layered cleanly on top of mem0_wiki.py without altering atomic fact isolation:
  - global/        : index.md + log.md + topics/*.md + atomic facts (strong overwrite)
  - project/<proj>/: index.md + log.md + topics/*.md + atomic facts (per-project mini wiki)
  - session/       : lightweight scratchpad with status=superseded + explicit promotion suggestions
"""

from __future__ import annotations

import json
import os
import re
import time
from concurrent.futures import ThreadPoolExecutor, as_completed

import mem0_wiki as wiki


def _scope_dir(scope: str, project: str = "") -> str:
    sc = str(scope or "").strip().lower()
    if sc == "global":
        return wiki._dir_for("global", "", "")
    return wiki._dir_for("project", str(project or "default"), "")


def _log_path(scope: str, project: str = "") -> str:
    return os.path.join(_scope_dir(scope, project), "log.md")


def _index_path(scope: str, project: str = "") -> str:
    return os.path.join(_scope_dir(scope, project), "index.md")


def append_log(scope: str, project: str, action: str, summary: str) -> str:
    """Append one auditable evolution entry to global/log.md or project/<proj>/log.md."""
    sc = "global" if str(scope or "") == "global" else "project"
    proj = "" if sc == "global" else str(project or "")
    if sc == "project" and not proj:
        return ""
    path = _log_path(sc, proj)
    ts = time.strftime("%Y-%m-%d %H:%M:%S")
    line = f"- `{ts}` **[{action}]** {str(summary or "").strip()}\n"
    os.makedirs(os.path.dirname(path), exist_ok=True)
    header = f"# {proj or "全局"} 记忆演进日志\n\n"
    with wiki._file_lock(path):
        existing = ""
        if os.path.isfile(path):
            try:
                with open(path, "r", encoding="utf-8") as fh:
                    existing = fh.read()
            except OSError:
                existing = ""
        content = (existing if existing.strip() else header) + line
        wiki._atomic_write(path, content)
    return path


def read_log(scope: str = "global", project: str = "", limit: int = 80) -> dict:
    sc = "global" if str(scope or "") == "global" else "project"
    proj = "" if sc == "global" else str(project or "")
    path = _log_path(sc, proj)
    if not os.path.isfile(path):
        return {"ok": True, "scope": sc, "project": proj, "path": path, "text": "", "lines": []}
    try:
        with open(path, "r", encoding="utf-8") as fh:
            raw = fh.read()
    except OSError as exc:
        return {"ok": False, "error": str(exc)}
    entries = [ln for ln in raw.splitlines() if ln.startswith("- ")]
    tail = entries[-max(1, int(limit or 80)):]
    return {"ok": True, "scope": sc, "project": proj, "path": path, "text": raw, "lines": list(reversed(tail))}


def read_index_md(scope: str = "global", project: str = "") -> str:
    sc = "global" if str(scope or "") == "global" else "project"
    proj = "" if sc == "global" else str(project or "")
    if sc == "project" and not proj:
        return ""
    path = _index_path(sc, proj)
    if not os.path.isfile(path):
        return ""
    try:
        with open(path, "r", encoding="utf-8") as fh:
            return fh.read().strip()
    except OSError:
        return ""


def _topic_titles_in_scope(scope: str, project: str = "") -> list[str]:
    wiki.sync_index()
    conn = wiki._connect()
    try:
        if scope == "global":
            rows = conn.execute(
                "SELECT title FROM memories WHERE scope = 'global' AND kind = 'topic' "
                "AND COALESCE(status, 'active') != 'superseded' AND title != '' ORDER BY updated_at DESC LIMIT 20"
            ).fetchall()
        else:
            rows = conn.execute(
                "SELECT title FROM memories WHERE scope = 'project' AND project = ? AND kind = 'topic' "
                "AND COALESCE(status, 'active') != 'superseded' AND title != '' ORDER BY updated_at DESC LIMIT 20",
                (str(project or ""),),
            ).fetchall()
        return [str(r["title"]) for r in rows if r["title"]]
    finally:
        conn.close()


# --------------------------------------------------------------------------
# 1. Write-time conflict reconciliation: ADD / UPDATE / SUPERSEDE / SKIP
# --------------------------------------------------------------------------

def _same_scope_candidates(text: str, scope: str, project: str, session: str, about: str, limit: int = 3) -> list[dict]:
    """Fetch up to `limit` active similar facts strictly inside the target scope."""
    wiki.sync_index()
    sc = str(scope or "session")
    if sc == "global":
        where = "scope = 'global' AND COALESCE(status, 'active') != 'superseded' AND COALESCE(kind, 'fact') != 'topic'"
        params: list = []
    elif sc == "project":
        where = "scope = 'project' AND project = ? AND COALESCE(status, 'active') != 'superseded' AND COALESCE(kind, 'fact') != 'topic'"
        params = [str(project or "")]
    else:
        where = "scope = 'session' AND project = ? AND session = ? AND COALESCE(status, 'active') != 'superseded' AND COALESCE(kind, 'fact') != 'topic'"
        params = [str(project or ""), str(session or "")]
    if about in wiki.ABOUTS:
        where += " AND about = ?"
        params.append(about)
    conn = wiki._connect()
    try:
        hits = wiki._keyword_hits(conn, text, where, params, max(limit * 2, 6))
    finally:
        conn.close()
    return hits[:limit]


def reconcile_and_write(text: str, scope: str, project: str, session: str, about: str,
                        source: str = "", tags: list[str] | None = None,
                        extra: dict | None = None, enabled: bool = True) -> dict:
    """Reconcile a new fact against same-scope active facts before writing.

    Returns ``{"action": "ADD"|"UPDATE"|"SUPERSEDE"|"SKIP", "stored": dict|None, "target_id": str}``.
    Silently falls back to plain ADD when disabled, no candidates exist, or LLM is unavailable.
    """
    body = str(text or "").strip()
    clean_tags = wiki._normalize_tags(tags or (extra or {}).get("tags"))
    merged_extra = dict(extra or {})
    if clean_tags:
        merged_extra["tags"] = clean_tags

    def _plain_add(final_text: str | None = None, final_tags: list[str] | None = None) -> dict:
        ex = dict(merged_extra)
        if final_tags is not None:
            ex["tags"] = wiki._normalize_tags(final_tags)
        stored = wiki.write_memory(
            final_text or body, scope=scope, project=project, session=session,
            about=about, source=source, extra=ex,
        )
        return {"action": "ADD", "stored": stored, "target_id": ""}

    if not enabled or not body:
        return _plain_add()

    candidates = _same_scope_candidates(body, scope, project, session, about, limit=3)
    topic_titles = _topic_titles_in_scope("global" if scope == "global" else "project", project)
    if not candidates:
        return _plain_add()

    cand_payload = [
        {"id": str(c["id"]), "text": str(c.get("memory") or "")[:400], "updated_at": str(c.get("updated_at") or "")}
        for c in candidates
    ]
    default_conflict_action = "SUPERSEDE" if scope == "session" else "UPDATE"
    sys_prompt = (
        "你是长期记忆冲突协调器。比较【新事实】与同作用域下最相似的【已有记忆】，决定唯一动作：\n"
        "- SKIP: 新事实与某条已有记忆语义等价、没有新增信息，跳过写入。\n"
        "- UPDATE: 新事实更新/修正/补充了某条已有记忆（例如版本号升级、状态变化、结论变更），给出 target_id 和合并后的最新 text。\n"
        "- SUPERSEDE: 新事实是同一主题的新阶段进度，替代旧的阶段记录（保留旧条作历史但标为过时），给出 target_id 和最新 text。\n"
        "- ADD: 新事实是独立的新知识点，与已有记忆不冲突。\n"
        f"提示：当前作用域为 {scope}，当发生状态/版本/结论覆盖时优先选择 {default_conflict_action}。\n"
        "若提供了可选主题列表，可在 text 中自然插入 1 个最相关的 [[主题名]] 双链（不要生硬堆砌）。\n"
        "严格输出 JSON：{\"action\": \"ADD|UPDATE|SUPERSEDE|SKIP\", \"target_id\": \"\", \"text\": \"...\", \"tags\": []}"
    )
    user_prompt = json.dumps({
        "scope": scope,
        "new_fact": body,
        "new_tags": clean_tags,
        "existing": cand_payload,
        "available_topics": topic_titles[:12],
    }, ensure_ascii=False)

    decision = wiki._call_llm_json(sys_prompt, user_prompt, max_tokens=4096, timeout=25.0)
    if not isinstance(decision, dict):
        return _plain_add()

    action = str(decision.get("action") or "ADD").strip().upper()
    target_id = str(decision.get("target_id") or "").strip()
    valid_ids = {str(c["id"]) for c in candidates}
    new_text = str(decision.get("text") or "").strip() or body
    dec_tags = wiki._normalize_tags(decision.get("tags"))
    final_tags = list(dict.fromkeys(clean_tags + dec_tags))[:5]

    if action == "SKIP" and (not target_id or target_id in valid_ids):
        existing = wiki.read_memory(target_id) if target_id in valid_ids else wiki.read_memory(candidates[0]["id"])
        return {"action": "SKIP", "stored": existing, "target_id": str((existing or {}).get("id") or "")}

    if action == "UPDATE" and target_id in valid_ids:
        patch = {"status": "active"}
        if final_tags:
            patch["tags"] = final_tags
        updated = wiki.update_memory(target_id, text=new_text, patch=patch)
        if updated is not None:
            if scope in ("global", "project"):
                append_log(scope, project, "UPDATE", f"更新 `{target_id}`：{new_text[:90]}")
            return {"action": "UPDATE", "stored": updated, "target_id": target_id}

    if action == "SUPERSEDE" and target_id in valid_ids:
        ex = dict(merged_extra)
        if final_tags:
            ex["tags"] = final_tags
        stored = wiki.write_memory(
            new_text, scope=scope, project=project, session=session,
            about=about, source=source, extra=ex,
        )
        wiki.update_memory(target_id, patch={"status": "superseded", "superseded_by": stored["id"]})
        if scope in ("global", "project"):
            append_log(scope, project, "SUPERSEDE", f"`{stored["id"]}` 替代旧条 `{target_id}`：{new_text[:80]}")
        return {"action": "SUPERSEDE", "stored": stored, "target_id": target_id}

    return _plain_add(final_text=new_text, final_tags=final_tags)


# --------------------------------------------------------------------------
# 2. Vault Health / Conflict Lint (scan + confirm-apply)
# --------------------------------------------------------------------------

def lint_memories(project: str = "", scope: str = "", limit: int = 120,
                  progress_cb=None, cancel_event=None) -> dict:
    """Scan active facts grouped by (scope, project, primary_tag) to detect duplicates & contradictions."""
    wiki.sync_index()
    conn = wiki._connect()
    try:
        clauses = ["COALESCE(status, 'active') != 'superseded'", "COALESCE(kind, 'fact') != 'topic'"]
        params: list = []
        if project:
            clauses.append("project = ?")
            params.append(str(project))
        if scope in wiki.SCOPES:
            clauses.append("scope = ?")
            params.append(str(scope))
        rows = conn.execute(
            "SELECT id, scope, project, session, about, body, tags, created_at, updated_at "
            "FROM memories WHERE " + " AND ".join(clauses) + " ORDER BY updated_at DESC, created_at DESC LIMIT ?",
            params + [max(10, min(int(limit or 120), 600))],
        ).fetchall()
    finally:
        conn.close()

    # Group strictly inside same (scope, project, about, primary_tag) so projects never cross.
    groups: dict[tuple[str, str, str, str], list[dict]] = {}
    for r in rows:
        raw_tags = [t.strip() for t in str(r["tags"] or "").split(",") if t.strip()]
        primary = raw_tags[0].lower() if raw_tags else "_untagged"
        key = (str(r["scope"]), str(r["project"] or ""), str(r["about"] or "user"), primary)
        groups.setdefault(key, []).append({
            "id": str(r["id"]),
            "scope": str(r["scope"]),
            "project": str(r["project"] or ""),
            "session": str(r["session"] or ""),
            "body": str(r["body"] or "")[:360],
            "updated_at": str(r["updated_at"] or r["created_at"] or ""),
        })

    work_chunks: list[tuple[tuple[str, str, str, str], list[dict]]] = []
    for key, items in groups.items():
        if len(items) < 2:
            continue
        for i in range(0, len(items), 12):
            chunk = items[i:i + 12]
            if len(chunk) >= 2:
                work_chunks.append((key, chunk))

    sys_prompt = (
        "你是长期记忆体检助手（Wiki Lint）。分析下面同一主题下的多条记忆，找出其中：\n"
        "1. 明显过时/被更新版本替代的旧记录（例如旧版本号、已被推翻的旧状态）；\n"
        "2. 语义高度重复的冗余记录（保留信息更完整/更新的一条，其余标为过时）。\n"
        "只报告确定有问题的情况；如果不确定或彼此独立，不要硬凑。\n"
        "严格返回 JSON：{\"issues\": [{\"kind\": \"outdated|duplicate\", \"obsolete_id\": \"...\", \"keep_id\": \"...\", \"reason\": \"一句话原因\"}]}"
    )

    issues: list[dict] = []
    seen_obsolete: set[str] = set()
    scanned_groups = 0
    total_groups = len(work_chunks)
    by_id_all = {str(r["id"]): dict(r) for r in rows}

    def _scan_one(item_pair):
        if cancel_event is not None and cancel_event.is_set():
            return []
        _key, chunk = item_pair
        valid = {x["id"] for x in chunk}
        data = wiki._call_llm_json(sys_prompt, json.dumps(chunk, ensure_ascii=False), max_tokens=4096, timeout=35.0)
        if not isinstance(data, dict) or not isinstance(data.get("issues"), list):
            return []
        found = []
        for iss in data["issues"]:
            if not isinstance(iss, dict):
                continue
            obs = str(iss.get("obsolete_id") or "").strip()
            keep = str(iss.get("keep_id") or "").strip()
            if obs not in valid or keep not in valid or obs == keep:
                continue
            obs_row = by_id_all.get(obs) or {}
            keep_row = by_id_all.get(keep) or {}
            found.append({
                "kind": str(iss.get("kind") or "outdated"),
                "obsolete_id": obs,
                "keep_id": keep,
                "scope": str(obs_row.get("scope") or ""),
                "project": str(obs_row.get("project") or ""),
                "obsolete_preview": str(obs_row.get("body") or "")[:100],
                "keep_preview": str(keep_row.get("body") or "")[:100],
                "reason": str(iss.get("reason") or "").strip()[:160],
            })
        return found

    def _emit():
        if callable(progress_cb):
            try:
                progress_cb({
                    "total_groups": total_groups,
                    "scanned_groups": scanned_groups,
                    "issues_count": len(issues),
                })
            except Exception:
                pass

    _emit()
    if total_groups > 0:
        with ThreadPoolExecutor(max_workers=min(3, total_groups)) as pool:
            futs = [pool.submit(_scan_one, pair) for pair in work_chunks]
            for fut in as_completed(futs):
                scanned_groups += 1
                try:
                    chunk_issues = fut.result()
                except Exception:
                    chunk_issues = []
                for iss in chunk_issues:
                    if iss["obsolete_id"] not in seen_obsolete:
                        seen_obsolete.add(iss["obsolete_id"])
                        issues.append(iss)
                _emit()

    return {
        "ok": True,
        "scanned_memories": len(rows),
        "scanned_groups": scanned_groups,
        "issues": issues,
    }


def apply_lint(items: list[dict]) -> dict:
    """Mark user-confirmed obsolete memories as status=superseded (non-destructive)."""
    applied = 0
    skipped = 0
    for item in (items or []):
        if not isinstance(item, dict):
            skipped += 1
            continue
        obs = str(item.get("obsolete_id") or "").strip()
        keep = str(item.get("keep_id") or "").strip()
        if not obs:
            skipped += 1
            continue
        existing = wiki.read_memory(obs)
        if existing is None:
            skipped += 1
            continue
        meta = existing.get("meta") or {}
        updated = wiki.update_memory(obs, patch={"status": "superseded", "superseded_by": keep})
        if updated is not None:
            applied += 1
            sc = str(meta.get("scope") or "project")
            proj = str(meta.get("project") or "")
            if sc in ("global", "project"):
                append_log(sc, proj, "LINT", f"标记 `{obs}` 为已过时（由 `{keep}` 替代）：{str(item.get("reason") or "")[:80]}")
        else:
            skipped += 1
    return {"ok": True, "applied": applied, "skipped": skipped}


# --------------------------------------------------------------------------
# 3. Per-scope Topic Wiki Compilation (topics/*.md + index.md + [[links]])
# --------------------------------------------------------------------------

def _rebuild_index_md(scope: str, project: str = "") -> str:
    """Regenerate global/index.md or project/<proj>/index.md from current active topic pages."""
    sc = "global" if str(scope or "") == "global" else "project"
    proj = "" if sc == "global" else str(project or "")
    if sc == "project" and not proj:
        return ""
    topics = list_topics(scope=sc, project=proj).get("topics") or []
    header_title = "全局知识百科目录" if sc == "global" else f"项目 `{proj}` 知识百科目录"
    lines = [f"# {header_title}", ""]
    if not topics:
        lines.append("（尚未编译主题页）")
    else:
        for tp in topics:
            t = str(tp.get("title") or tp.get("id"))
            summ = str(tp.get("summary") or "").strip()
            tags = tp.get("tags") or []
            tag_str = (" · " + " ".join("#" + x for x in tags[:3])) if tags else ""
            lines.append(f"- [[{t}]]：{summ}{tag_str}")
    lines.append("")
    lines.append(f"> 更新于 {time.strftime("%Y-%m-%d %H:%M")} · 共 {len(topics)} 篇主题页")
    content = "\n".join(lines) + "\n"
    path = _index_path(sc, proj)
    os.makedirs(os.path.dirname(path), exist_ok=True)
    wiki._atomic_write(path, content)
    return content


def _first_summary_line(body: str) -> str:
    for ln in str(body or "").splitlines():
        s = ln.strip().lstrip("#").strip()
        if not s or s.startswith(">") or s.startswith("<!--"):
            continue
        return s[:120]
    return ""


def list_topics(scope: str = "", project: str = "") -> dict:
    """List compiled topic wiki pages plus index.md and available wiki scopes."""
    wiki.sync_index()
    conn = wiki._connect()
    try:
        clauses = ["kind = 'topic'", "COALESCE(status, 'active') != 'superseded'"]
        params: list = []
        if scope in ("global", "project"):
            clauses.append("scope = ?")
            params.append(scope)
        if project:
            clauses.append("project = ?")
            params.append(str(project))
        rows = conn.execute(
            "SELECT id, scope, project, title, body, tags, updated_at, created_at, path "
            "FROM memories WHERE " + " AND ".join(clauses) + " ORDER BY scope ASC, updated_at DESC",
            params,
        ).fetchall()
        proj_rows = conn.execute(
            "SELECT DISTINCT project FROM memories WHERE scope IN ('project', 'session') AND project != '' ORDER BY project"
        ).fetchall()
    finally:
        conn.close()
    topics = []
    for r in rows:
        raw_tags = str(r["tags"] or "").strip()
        tags = [t.strip() for t in raw_tags.split(",") if t.strip()] if raw_tags else []
        body = str(r["body"] or "")
        topics.append({
            "id": str(r["id"]),
            "scope": str(r["scope"]),
            "project": str(r["project"] or ""),
            "title": str(r["title"] or "") or _first_summary_line(body)[:30],
            "summary": _first_summary_line(body),
            "body": body,
            "tags": tags,
            "links": wiki.extract_links(body),
            "updated_at": str(r["updated_at"] or ""),
            "path": str(r["path"] or ""),
        })
    idx_scope = "global" if scope == "global" else ("project" if project else "global")
    idx_text = read_index_md(idx_scope, project if idx_scope == "project" else "")
    return {
        "ok": True,
        "scope": scope or "all",
        "project": project or "",
        "topics": topics,
        "index_md": idx_text,
        "projects": [str(r["project"]) for r in proj_rows if r["project"]],
    }


def save_topic_page(topic_id: str, title: str, body: str, tags: list[str] | None = None) -> dict:
    """Save manual edits to a topic page and refresh its scope index.md + log.md."""
    existing = wiki.read_memory(topic_id)
    if existing is None:
        return {"ok": False, "error": "topic not found"}
    meta = existing.get("meta") or {}
    patch: dict = {"kind": "topic"}
    if title is not None and str(title).strip():
        patch["title"] = str(title).strip()
    if tags is not None:
        patch["tags"] = wiki._normalize_tags(tags)
    stored = wiki.update_memory(topic_id, text=str(body or "").strip(), patch=patch)
    if stored is None:
        return {"ok": False, "error": "save failed"}
    sc = str(stored["meta"].get("scope") or "project")
    proj = str(stored["meta"].get("project") or "")
    _rebuild_index_md(sc, proj)
    append_log(sc, proj, "EDIT_TOPIC", f"人工编辑主题页 `[[{stored["meta"].get("title") or topic_id}]]`")
    return {"ok": True, "topic": stored}


def compile_topics(scope: str = "project", project: str = "", max_topics: int = 6,
                   progress_cb=None, cancel_event=None) -> dict:
    """Compile active facts in ONE scope (global or one project) into readable topic wiki pages + index.md."""
    sc = "global" if str(scope or "") == "global" else "project"
    proj = "" if sc == "global" else str(project or "").strip()
    if sc == "project" and not proj:
        return {"ok": False, "error": "project is required when scope=project"}

    wiki.sync_index()
    conn = wiki._connect()
    try:
        if sc == "global":
            fact_rows = conn.execute(
                "SELECT id, body, tags, about, updated_at, created_at FROM memories "
                "WHERE scope = 'global' AND COALESCE(kind, 'fact') != 'topic' "
                "AND COALESCE(status, 'active') != 'superseded' ORDER BY updated_at DESC LIMIT 120"
            ).fetchall()
            existing_topics = conn.execute(
                "SELECT id, title, body, tags FROM memories "
                "WHERE scope = 'global' AND kind = 'topic' AND COALESCE(status, 'active') != 'superseded'"
            ).fetchall()
        else:
            fact_rows = conn.execute(
                "SELECT id, body, tags, about, updated_at, created_at FROM memories "
                "WHERE scope = 'project' AND project = ? AND COALESCE(kind, 'fact') != 'topic' "
                "AND COALESCE(status, 'active') != 'superseded' ORDER BY updated_at DESC LIMIT 160",
                (proj,),
            ).fetchall()
            existing_topics = conn.execute(
                "SELECT id, title, body, tags FROM memories "
                "WHERE scope = 'project' AND project = ? AND kind = 'topic' AND COALESCE(status, 'active') != 'superseded'",
                (proj,),
            ).fetchall()
    finally:
        conn.close()

    if not fact_rows:
        idx = _rebuild_index_md(sc, proj)
        return {"ok": True, "scope": sc, "project": proj, "compiled": 0, "topics": [], "index_md": idx}

    if callable(progress_cb):
        progress_cb({"stage": "planning", "facts": len(fact_rows), "compiled": 0, "total_topics": 0})

    existing_by_title = {str(r["title"] or "").strip(): str(r["id"]) for r in existing_topics if r["title"]}
    compact_facts = [{
        "id": str(r["id"]),
        "tags": [t.strip() for t in str(r["tags"] or "").split(",") if t.strip()][:3],
        "text": str(r["body"] or "").split("<details")[0].strip()[:140],
        "updated_at": str(r["updated_at"] or r["created_at"] or "")[:19],
    } for r in fact_rows]

    cap = max(1, min(int(max_topics or 6), 10))
    plan_sys = (
        "你是 LLM Wiki 总编辑。把下面的原子记忆聚合成若干篇清晰、互不重叠的中文【主题百科页】计划。\n"
        f"规则：最多规划 {cap} 篇主题页（全局库一般 2-4 篇，项目库一般 3-6 篇）；每篇给出简短中文 title（4-12字）、tags（2-4个）和归属的 fact_ids。\n"
        "如果已有同名或同义旧主题标题，尽量沿用原 title 以便增量更新。\n"
        "严格返回 JSON：{\"topics\": [{\"title\": \"...\", \"tags\": [\"...\"], \"fact_ids\": [\"...\"]}]}"
    )
    plan_data = wiki._call_llm_json(
        plan_sys,
        json.dumps({"scope": sc, "project": proj, "existing_titles": list(existing_by_title.keys()), "facts": compact_facts}, ensure_ascii=False),
        max_tokens=8192,
        timeout=90.0,
    )
    if not isinstance(plan_data, dict) or not isinstance(plan_data.get("topics"), list):
        return {"ok": False, "error": "LLM 规划主题失败（请检查模型配置或稍后重试）"}

    fact_map = {f["id"]: f for f in compact_facts}
    planned = []
    for item in plan_data["topics"][:cap]:
        if not isinstance(item, dict):
            continue
        title = str(item.get("title") or "").strip()
        fids = [str(x) for x in (item.get("fact_ids") or []) if str(x) in fact_map]
        if not title or not fids:
            continue
        planned.append({"title": title, "tags": wiki._normalize_tags(item.get("tags"))[:4], "fact_ids": fids})

    all_titles = [p["title"] for p in planned]
    compiled_items = []
    write_sys = (
        "你是 LLM Wiki 撰稿助手。请根据给定的【来源事实列表】，编写一篇简洁、结构清晰、人机共读的简体中文 Markdown 主题百科页。\n"
        "规则：\n"
        "1. 第一段用 1-2 句话概括本主题的核心结论与当前最新状态（若来源中存在新旧版本冲突，只采信最新结论）。\n"
        "2. 正文用分点列出关键决定、路径、命令、约束与踩坑经验，保留专有名词和绝对路径原文。\n"
        "3. 在正文或末尾的「相关主题」中，用 [[其他主题标题]] 链接 1-3 篇最相关的同域主题页（从 sibling_topics 里选）。\n"
        "4. 文末附一行「参考来源：」列出引用的关键事实 [[fact_id]]（最多 6 个）。\n"
        "5. 总长度控制在 300-900 字，拒绝空话套话。\n"
        "严格返回 JSON：{\"body\": \"Markdown 正文\", \"tags\": [\"...\"]}"
    )

    for idx_i, p in enumerate(planned):
        if cancel_event is not None and cancel_event.is_set():
            break
        if callable(progress_cb):
            progress_cb({"stage": "compiling", "facts": len(fact_rows), "compiled": idx_i, "total_topics": len(planned), "current": p["title"]})
        src_facts = [fact_map[fid] for fid in p["fact_ids"][:25]]
        siblings = [t for t in all_titles if t != p["title"]]
        doc = wiki._call_llm_json(
            write_sys,
            json.dumps({"scope": sc, "project": proj, "title": p["title"], "sibling_topics": siblings, "facts": src_facts}, ensure_ascii=False),
            max_tokens=6144,
            timeout=75.0,
        )
        if not isinstance(doc, dict) or not str(doc.get("body") or "").strip():
            continue
        topic_body = str(doc["body"]).strip()
        topic_tags = list(dict.fromkeys(p["tags"] + wiki._normalize_tags(doc.get("tags"))))[:5]
        old_id = existing_by_title.get(p["title"])
        if old_id:
            stored = wiki.update_memory(old_id, text=topic_body, patch={"kind": "topic", "title": p["title"], "tags": topic_tags, "status": "active"})
        else:
            stored = wiki.write_memory(
                topic_body, scope=sc, project=proj, session="", about="user", source="wiki_compile",
                extra={"kind": "topic", "title": p["title"], "tags": topic_tags, "status": "active"},
            )
        if stored is not None:
            compiled_items.append({"id": stored["id"], "title": p["title"], "tags": topic_tags})

    idx_md = _rebuild_index_md(sc, proj)
    if compiled_items:
        names = "、".join(f"[[{x["title"]}]]" for x in compiled_items)
        append_log(sc, proj, "COMPILE", f"编译/更新 {len(compiled_items)} 篇主题页：{names}")
    if callable(progress_cb):
        progress_cb({"stage": "done", "facts": len(fact_rows), "compiled": len(compiled_items), "total_topics": len(planned)})
    return {
        "ok": True,
        "scope": sc,
        "project": proj,
        "compiled": len(compiled_items),
        "topics": compiled_items,
        "index_md": idx_md,
    }


# --------------------------------------------------------------------------
# 4. Session -> Project/Global Promotion Suggestions (preview + confirm-apply)
# --------------------------------------------------------------------------

def suggest_promotions(project: str = "", session: str = "", limit: int = 30) -> dict:
    """Scan active session facts and return a reviewable promotion suggestion list."""
    wiki.sync_index()
    conn = wiki._connect()
    try:
        clauses = ["scope = 'session'", "COALESCE(status, 'active') != 'superseded'", "COALESCE(kind, 'fact') != 'topic'"]
        params: list = []
        if project:
            clauses.append("project = ?")
            params.append(str(project))
        if session:
            clauses.append("session = ?")
            params.append(str(session))
        rows = conn.execute(
            "SELECT id, project, session, about, body, tags, created_at, updated_at FROM memories "
            "WHERE " + " AND ".join(clauses) + " ORDER BY updated_at DESC, created_at DESC LIMIT ?",
            params + [max(5, min(int(limit or 30), 80))],
        ).fetchall()
    finally:
        conn.close()

    if not rows:
        return {"ok": True, "scanned": 0, "suggestions": []}

    by_id = {str(r["id"]): dict(r) for r in rows}
    items = [{
        "id": str(r["id"]),
        "project": str(r["project"] or ""),
        "about": str(r["about"] or "user"),
        "tags": [t.strip() for t in str(r["tags"] or "").split(",") if t.strip()][:3],
        "text": str(r["body"] or "").split("<details")[0].strip()[:320],
    } for r in rows]

    sys_prompt = (
        "你是长期记忆晋升审核助手。从下面的【会话级】临时记忆中，挑选真正值得跨会话长期复用的高价值知识：\n"
        "- target_scope=\"project\": 项目架构决定、环境坑点、固定命令、业务约定（归属该项目长期记住）。\n"
        "- target_scope=\"global\": 用户通用偏好、个人习惯、跨项目机器环境。\n"
        "忽略一次性调试过程、单次问答流水、已经过时的中间步骤。最多挑选 10 条。\n"
        "严格输出 JSON：{\"suggestions\": [{\"id\": \"...\", \"target_scope\": \"project|global\", \"suggested_text\": \"精炼后的简体中文陈述\", \"tags\": [\"...\"], \"reason\": \"一句话理由\"}]}"
    )
    data = wiki._call_llm_json(sys_prompt, json.dumps(items, ensure_ascii=False), max_tokens=4096, timeout=40.0)
    if not isinstance(data, dict) or not isinstance(data.get("suggestions"), list):
        return {"ok": False, "error": "LLM 生成晋升建议失败（请检查模型配置或稍后重试）"}

    out = []
    for s in data["suggestions"][:12]:
        if not isinstance(s, dict):
            continue
        mid = str(s.get("id") or "").strip()
        if mid not in by_id:
            continue
        src = by_id[mid]
        tscope = str(s.get("target_scope") or "project").strip().lower()
        if tscope not in ("project", "global"):
            tscope = "project"
        if tscope == "project" and not src.get("project"):
            tscope = "global"
        out.append({
            "id": mid,
            "project": str(src.get("project") or ""),
            "session": str(src.get("session") or ""),
            "about": str(src.get("about") or "user"),
            "target_scope": tscope,
            "original_preview": str(src.get("body") or "").split("<details")[0].strip()[:120],
            "suggested_text": str(s.get("suggested_text") or "").strip() or str(src.get("body") or "").split("<details")[0].strip()[:240],
            "tags": wiki._normalize_tags(s.get("tags"))[:4],
            "reason": str(s.get("reason") or "").strip()[:140],
        })
    return {"ok": True, "scanned": len(rows), "suggestions": out}


def apply_promotions(items: list[dict], reconcile: bool = True) -> dict:
    """Promote user-approved session memories into project/global scope with optional conflict reconciliation."""
    promoted = 0
    skipped = 0
    results = []
    for item in (items or []):
        if not isinstance(item, dict):
            skipped += 1
            continue
        mid = str(item.get("id") or "").strip()
        tscope = str(item.get("target_scope") or "project").strip().lower()
        if tscope not in ("project", "global"):
            skipped += 1
            continue
        src = wiki.read_memory(mid) if mid else None
        src_meta = (src or {}).get("meta") or {}
        proj = "" if tscope == "global" else str(item.get("project") or src_meta.get("project") or "")
        if tscope == "project" and not proj:
            skipped += 1
            continue
        about = str(item.get("about") or src_meta.get("about") or "user")
        text = str(item.get("suggested_text") or (src or {}).get("body") or "").strip()
        if not text:
            skipped += 1
            continue
        tags = wiki._normalize_tags(item.get("tags") or src_meta.get("tags"))
        rec = reconcile_and_write(
            text=text, scope=tscope, project=proj, session="", about=about,
            source="promoted", tags=tags, enabled=reconcile,
        )
        new_id = str((rec.get("stored") or {}).get("id") or "")
        if mid and src is not None and new_id and new_id != mid:
            wiki.update_memory(mid, patch={"status": "superseded", "superseded_by": new_id})
        append_log(tscope, proj, "PROMOTE", f"会话记忆 `{mid}` 晋升({rec.get("action")}) -> `{new_id}`：{text[:80]}")
        promoted += 1
        results.append({"source_id": mid, "new_id": new_id, "action": rec.get("action"), "target_scope": tscope})
    return {"ok": True, "promoted": promoted, "skipped": skipped, "results": results}
