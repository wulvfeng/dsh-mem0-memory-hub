"""Global assistant progress monitor: reads DSH session logs and produces
structured project completion & progress reports.

Runs both on-demand (POST /assistant/scan) and periodically inside the
background sweeper loop when mode == "realtime". Pure standard library plus
reused zstd session-log decoding from mem0_autosave and provider routing from
dsh_llm.
"""

from __future__ import annotations

import json
import os
import re
import threading
import time
import urllib.error
import urllib.request
import uuid

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)

import dsh_llm  # noqa: E402

_SCAN_LOCK = threading.Lock()
_FILE_LOCK = threading.Lock()

DEFAULT_CONFIG: dict = {
    "enabled": True,
    "mode": "realtime",          # "off" | "manual" | "realtime"
    "scopeMode": "all",          # "all" | "include" | "exclude"
    "projects": [],
    "minTurns": 2,
    "idleSeconds": 90,
    "detailLevel": "standard",   # "brief" | "standard"
    "toastNotify": True,
    "provider": "",
    "model": "",
}

_COMPLETION_RE = re.compile(
    r"(已完成|全部通过|测试通过|0\s*failures|已推送|发布完成|部署完成|修复完成|已合并|已解决|顺利完成|all\s+tests\s+passed|pushed\s+origin|v\d+\.\d+\.\d+)",
    re.IGNORECASE,
)
_BLOCKED_RE = re.compile(
    r"(受阻|阻塞|无法继续|缺少权限|鉴权失败|报错无法|blocked|failed\s+to\s+connect|permission\s+denied)",
    re.IGNORECASE,
)


def _dsh_home() -> str:
    return os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")


def _data_dir() -> str:
    return dsh_llm.resolve_data_dir(ROOT)


def _config_path() -> str:
    return os.path.join(_data_dir(), "assistant-monitor.json")


def _reports_path() -> str:
    return os.path.join(_data_dir(), "assistant-reports.json")


def _state_path() -> str:
    return os.path.join(_data_dir(), "assistant-monitor-state.json")


def _chat_path() -> str:
    return os.path.join(_data_dir(), "assistant-chat.json")


def _read_json(path: str, default):
    try:
        with open(path, "r", encoding="utf-8") as fh:
            data = json.load(fh)
            return data if data is not None else default
    except (OSError, ValueError):
        return default


def _write_json(path: str, data) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    tmp = path + "." + str(os.getpid()) + "." + uuid.uuid4().hex[:6] + ".tmp"
    with open(tmp, "w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, indent=2)
    os.replace(tmp, path)


def normalize_config(raw: dict | None) -> dict:
    src = raw if isinstance(raw, dict) else {}
    cfg = dict(DEFAULT_CONFIG)
    if "enabled" in src:
        cfg["enabled"] = bool(src["enabled"])
    mode = str(src.get("mode") or cfg["mode"]).strip().lower()
    cfg["mode"] = mode if mode in ("off", "manual", "realtime") else DEFAULT_CONFIG["mode"]
    if cfg["mode"] == "off":
        cfg["enabled"] = False
    elif not cfg["enabled"] and "mode" in src and mode in ("manual", "realtime"):
        cfg["enabled"] = True
    scope_mode = str(src.get("scopeMode") or cfg["scopeMode"]).strip().lower()
    cfg["scopeMode"] = scope_mode if scope_mode in ("all", "include", "exclude") else "all"
    raw_projects = src.get("projects")
    if isinstance(raw_projects, list):
        seen: set[str] = set()
        cleaned: list[str] = []
        for item in raw_projects:
            name = str(item or "").strip()
            if name and name not in seen:
                seen.add(name)
                cleaned.append(name)
        cfg["projects"] = cleaned
    try:
        min_turns = int(src.get("minTurns", cfg["minTurns"]))
    except (TypeError, ValueError):
        min_turns = DEFAULT_CONFIG["minTurns"]
    cfg["minTurns"] = max(1, min(20, min_turns))
    try:
        idle_sec = int(src.get("idleSeconds", cfg["idleSeconds"]))
    except (TypeError, ValueError):
        idle_sec = DEFAULT_CONFIG["idleSeconds"]
    cfg["idleSeconds"] = max(15, min(3600, idle_sec))
    detail = str(src.get("detailLevel") or cfg["detailLevel"]).strip().lower()
    cfg["detailLevel"] = detail if detail in ("brief", "standard") else "standard"
    if "toastNotify" in src:
        cfg["toastNotify"] = bool(src["toastNotify"])
    cfg["provider"] = str(src.get("provider") or "").strip()
    cfg["model"] = str(src.get("model") or "").strip()
    return cfg


def get_config() -> dict:
    return normalize_config(_read_json(_config_path(), {}))


def save_config(patch: dict | None) -> dict:
    with _FILE_LOCK:
        merged = dict(get_config())
        if isinstance(patch, dict):
            merged.update(patch)
        cfg = normalize_config(merged)
        _write_json(_config_path(), cfg)
        return cfg


def available_models() -> dict:
    """List chat providers and models configured in DSH cordis.patch.yml."""
    try:
        active_prov, active_model, providers = dsh_llm.read_dsh_providers()
    except Exception:
        active_prov, active_model, providers = "", "", {}
    out = []
    for key, info in (providers or {}).items():
        if not isinstance(info, dict):
            continue
        models = []
        for m in (info.get("models") or []):
            if isinstance(m, dict) and m.get("id"):
                models.append({"id": str(m["id"]), "name": str(m.get("name") or m["id"])})
        out.append({
            "id": str(key),
            "displayName": str(info.get("displayName") or key),
            "models": models,
        })
    return {
        "activeProvider": str(active_prov or ""),
        "activeModel": str(active_model or ""),
        "providers": out,
    }


def _project_allowed(project: str, cfg: dict) -> bool:
    mode = cfg.get("scopeMode", "all")
    listed = set(cfg.get("projects") or [])
    if mode == "include":
        return bool(project) and project in listed
    if mode == "exclude":
        return project not in listed
    return True


def _read_projcache(session_id: str) -> dict:
    path = os.path.join(_dsh_home(), "storages", "session_projcache", "sessions", session_id + ".json")
    doc = _read_json(path, {})
    rec = doc.get("record") if isinstance(doc, dict) else None
    if not isinstance(rec, dict):
        return {}
    ident = rec.get("identity") or {}
    rows = rec.get("rows") or {}
    title_row = rows.get("title") or {}
    title = str(title_row.get("val") or "").strip() if isinstance(title_row, dict) else ""
    cwd = str(ident.get("cwd") or "").strip()
    project = os.path.basename(cwd.rstrip("/\\")) if cwd else ""
    approval = rows.get("approvalState") or {}
    app_val = approval.get("val") if isinstance(approval, dict) else {}
    turn_open = bool(app_val.get("turnOpen")) if isinstance(app_val, dict) else False
    tb = rows.get("turnBoundary") or {}
    tb_val = tb.get("val") if isinstance(tb, dict) else {}
    if isinstance(tb_val, dict):
        if tb_val.get("openTurnStartSeq") is not None:
            turn_open = True
        last_b = tb_val.get("lastStepBoundary") or {}
        if isinstance(last_b, dict) and last_b.get("kind") == "end":
            turn_open = False
    goal_row = rows.get("goal") or {}
    goal_val = goal_row.get("val") if isinstance(goal_row, dict) else {}
    goal_phase = str(goal_val.get("phase") or "") if isinstance(goal_val, dict) else ""
    goal_obj = str(goal_val.get("objective") or "") if isinstance(goal_val, dict) else ""
    return {
        "title": title,
        "cwd": cwd,
        "project": project,
        "turnOpen": turn_open,
        "goalPhase": goal_phase,
        "goalObjective": goal_obj,
    }


def _iter_recent_session_logs(max_age_sec: float = 86400.0, target_session: str = "") -> list[tuple[str, str, float, str]]:
    """Return [(session_id, log_path, mtime, stem_project)] sorted by newest mtime."""
    sessions_root = os.path.join(_dsh_home(), "sessions")
    if not os.path.isdir(sessions_root):
        return []
    now = time.time()
    out: list[tuple[str, str, float, str]] = []
    try:
        stems = os.listdir(sessions_root)
    except OSError:
        return []
    for stem in stems:
        stem_dir = os.path.join(sessions_root, stem)
        if not os.path.isdir(stem_dir):
            continue
        stem_clean = stem.strip("-")
        stem_proj = stem_clean.split("-")[-1] if stem_clean else ""
        try:
            sids = os.listdir(stem_dir)
        except OSError:
            continue
        for sid in sids:
            if target_session and sid != target_session:
                continue
            log_path = os.path.join(stem_dir, sid, "session.v4.jsonl.zstd")
            if not os.path.isfile(log_path):
                continue
            try:
                mtime = os.path.getmtime(log_path)
            except OSError:
                continue
            if not target_session and max_age_sec > 0 and (now - mtime) > max_age_sec:
                continue
            out.append((sid, log_path, mtime, stem_proj))
    out.sort(key=lambda item: item[2], reverse=True)
    return out


def _has_completion_signal(turns: list[dict], proj_meta: dict) -> bool:
    if proj_meta.get("goalPhase") == "complete":
        return True
    if not turns:
        return False
    tail = turns[-1]
    text = " ".join(tail.get("assistant") or [])
    return bool(_COMPLETION_RE.search(text))


def _project_from_events(events: list[dict]) -> str:
    for ev in events[:5]:
        if not isinstance(ev, dict):
            continue
        cwd = str(ev.get("cwd") or (ev.get("data") or {}).get("cwd") or "").strip()
        if cwd:
            return os.path.basename(cwd.rstrip("/\\"))
    return ""


def _resolve_chat_endpoint(cfg: dict) -> tuple[str, str, str]:
    """Return (base_url, api_key, model) honoring cfg.provider/model overrides."""
    want_prov = str(cfg.get("provider") or "").strip()
    want_model = str(cfg.get("model") or "").strip()
    try:
        active_prov, active_model, providers = dsh_llm.read_dsh_providers()
    except Exception:
        active_prov, active_model, providers = "", "", {}
    prov_key = want_prov or os.environ.get("MEM0_LLM_PROVIDER") or active_prov
    prov = (providers or {}).get(prov_key) if prov_key else None
    if not isinstance(prov, dict) and providers:
        prov = next((v for v in providers.values() if isinstance(v, dict)), {})
    prov = prov or {}
    base_url = str(prov.get("baseURL") or os.environ.get("MEM0_LLM_BASE_URL") or "").rstrip("/")
    api_key = dsh_llm.credential(str(prov.get("apiKeyEnv") or "")) or os.environ.get("MEM0_LLM_API_KEY") or ""
    model = want_model or os.environ.get("MEM0_LLM_MODEL") or active_model
    if not model and isinstance(prov.get("models"), list) and prov["models"]:
        first = prov["models"][0]
        if isinstance(first, dict):
            model = str(first.get("id") or "")
    return base_url, api_key, model


def _parse_json_obj(text: str) -> dict | None:
    raw = str(text or "").strip()
    if not raw:
        return None
    if raw.startswith("```"):
        raw = re.sub(r"^```[a-zA-Z0-9_-]*\s*", "", raw)
        raw = re.sub(r"\s*```$", "", raw)
    try:
        val = json.loads(raw)
        return val if isinstance(val, dict) else None
    except ValueError:
        pass
    m = re.search(r"\{[\s\S]*\}", raw)
    if m:
        try:
            val = json.loads(m.group(0))
            return val if isinstance(val, dict) else None
        except ValueError:
            return None
    return None


def _call_llm_summary(prompt_user: str, cfg: dict) -> dict | None:
    base_url, api_key, model = _resolve_chat_endpoint(cfg)
    if not base_url or not api_key or not model:
        return None
    brief = cfg.get("detailLevel") == "brief"
    system_prompt = (
        "你是用户的全局研发幕僚，负责阅读某会话最近一段对话，提炼面向用户的项目进展汇报。\n"
        "仅输出一个合法 JSON 对象，字段如下：\n"
        "- status: 只能是 completed（阶段/任务已完成）、in_progress（推进中）或 blocked（遇阻待处理）\n"
        "- headline: 18~36字中文标题，直接说清完成或推进了什么\n"
        "- summary: " + ("1句简洁中文总结（<=70字）" if brief else "2~3句中文总结，交代结果、改动与验证情况（<=180字）") + "\n"
        "- highlights: 字符串数组，列出" + ("最多2条" if brief else "2~4条") + "关键过程或关键决定\n"
        "- nextSteps: 字符串数组，列出0~2条待办或后续建议（无则空数组）\n"
        "禁止编造未发生的改动，使用简体中文，不要输出多余说明。"
    )
    body = json.dumps({
        "model": model,
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": prompt_user},
        ],
        "temperature": 0.2,
        "max_tokens": 2048,
    }, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + api_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=30.0) as resp:
            doc = json.loads(resp.read().decode("utf-8", "replace"))
        choices = doc.get("choices") or []
        if not choices:
            return None
        content = ((choices[0].get("message") or {}).get("content") or "").strip()
        return _parse_json_obj(content)
    except Exception:
        return None


def _clean_snippet(text: str, limit: int = 120) -> str:
    cleaned = re.sub(r"\s+", " ", str(text or "")).strip()
    cleaned = re.sub(r"^\[(project|global|session)\s+persona\][\s\S]*?$", "", cleaned).strip()
    return cleaned[:limit] + ("…" if len(cleaned) > limit else "")


def _fallback_summary(turns: list[dict], session_title: str, project: str, proj_meta: dict) -> dict:
    last_turn = turns[-1] if turns else {}
    user_txt = _clean_snippet(" ".join(last_turn.get("user") or []), 90)
    asst_txt = _clean_snippet(" ".join(last_turn.get("assistant") or []), 160)
    combined = user_txt + " " + asst_txt
    if _has_completion_signal(turns, proj_meta):
        status = "completed"
    elif _BLOCKED_RE.search(combined):
        status = "blocked"
    else:
        status = "in_progress"
    title = session_title or project or "当前会话"
    prefix = "已完成：" if status == "completed" else ("遇阻：" if status == "blocked" else "推进中：")
    headline = (prefix + title)[:42]
    summary = asst_txt or user_txt or ("本阶段共进行了 " + str(len(turns)) + " 轮对话。")
    highlights = []
    for t in turns[-3:]:
        u = _clean_snippet(" ".join(t.get("user") or []), 60)
        if u:
            highlights.append("需求/操作：" + u)
    return {
        "status": status,
        "headline": headline,
        "summary": summary,
        "highlights": highlights[:3],
        "nextSteps": [],
    }


def _normalize_summary(raw: dict | None, fallback: dict) -> dict:
    src = raw if isinstance(raw, dict) else {}
    status = str(src.get("status") or fallback["status"]).strip().lower()
    if status not in ("completed", "in_progress", "blocked"):
        status = fallback["status"]
    headline = str(src.get("headline") or fallback["headline"]).strip()[:80]
    summary = str(src.get("summary") or fallback["summary"]).strip()[:400]
    raw_hl = src.get("highlights")
    highlights = [str(x).strip()[:120] for x in (raw_hl if isinstance(raw_hl, list) else fallback["highlights"]) if str(x).strip()][:5]
    raw_ns = src.get("nextSteps")
    next_steps = [str(x).strip()[:120] for x in (raw_ns if isinstance(raw_ns, list) else fallback["nextSteps"]) if str(x).strip()][:3]
    return {
        "status": status,
        "headline": headline or fallback["headline"],
        "summary": summary or fallback["summary"],
        "highlights": highlights,
        "nextSteps": next_steps,
    }


def _load_reports_unlocked() -> list[dict]:
    data = _read_json(_reports_path(), [])
    return data if isinstance(data, list) else []


def _save_reports_unlocked(reports: list[dict]) -> None:
    _write_json(_reports_path(), reports[:120])


def list_reports(project: str = "", status: str = "", unread_only: bool = False, limit: int = 50) -> dict:
    with _FILE_LOCK:
        all_reports = _load_reports_unlocked()
    unread_count = sum(1 for r in all_reports if not r.get("read"))
    project_summary: dict[str, dict] = {}
    for r in all_reports:
        proj = str(r.get("project") or "未命名项目")
        if proj not in project_summary:
            project_summary[proj] = {
                "project": proj,
                "status": r.get("status") or "in_progress",
                "headline": r.get("headline") or "",
                "updatedAt": r.get("createdAt") or 0,
                "unread": 0,
                "count": 0,
            }
        project_summary[proj]["count"] += 1
        if not r.get("read"):
            project_summary[proj]["unread"] += 1
    filtered = []
    for r in all_reports:
        if project and str(r.get("project") or "") != project:
            continue
        if status and str(r.get("status") or "") != status:
            continue
        if unread_only and r.get("read"):
            continue
        filtered.append(r)
    lim = max(1, min(200, int(limit or 50)))
    return {
        "ok": True,
        "reports": filtered[:lim],
        "total": len(all_reports),
        "unreadCount": unread_count,
        "projectSummary": sorted(project_summary.values(), key=lambda x: x["updatedAt"], reverse=True),
        "config": get_config(),
    }


def mark_read(report_id: str = "", all_read: bool = False) -> dict:
    with _FILE_LOCK:
        reports = _load_reports_unlocked()
        updated = 0
        for r in reports:
            if all_read or (report_id and str(r.get("id")) == report_id):
                if not r.get("read"):
                    r["read"] = True
                    updated += 1
        if updated:
            _save_reports_unlocked(reports)
        unread = sum(1 for r in reports if not r.get("read"))
    return {"ok": True, "updated": updated, "unreadCount": unread}


def delete_reports(report_id: str = "", clear_read: bool = False) -> dict:
    with _FILE_LOCK:
        reports = _load_reports_unlocked()
        before = len(reports)
        if clear_read:
            reports = [r for r in reports if not r.get("read")]
        elif report_id:
            reports = [r for r in reports if str(r.get("id")) != report_id]
        deleted = before - len(reports)
        if deleted:
            _save_reports_unlocked(reports)
        unread = sum(1 for r in reports if not r.get("read"))
    return {"ok": True, "deleted": deleted, "unreadCount": unread}


def get_report(report_id: str) -> dict | None:
    with _FILE_LOCK:
        for r in _load_reports_unlocked():
            if str(r.get("id")) == report_id:
                return dict(r)
    return None


def mark_saved_to_memory(report_id: str) -> bool:
    with _FILE_LOCK:
        reports = _load_reports_unlocked()
        changed = False
        for r in reports:
            if str(r.get("id")) == report_id:
                r["savedToMemory"] = True
                r["read"] = True
                changed = True
                break
        if changed:
            _save_reports_unlocked(reports)
        return changed


def _format_turns_for_prompt(turns: list[dict], session_title: str, project: str, proj_meta: dict) -> str:
    parts = [
        f"项目：{project or '未命名项目'}",
        f"会话标题：{session_title or '未命名会话'}",
    ]
    if proj_meta.get("goalObjective"):
        parts.append(f"会话目标（{proj_meta.get('goalPhase', '')}）：{proj_meta['goalObjective'][:200]}")
    parts.append("--- 最近对话轮次 ---")
    for idx, t in enumerate(turns[-6:], 1):
        u = _clean_snippet(" ".join(t.get("user") or []), 360)
        a = _clean_snippet(" ".join(t.get("assistant") or []), 700)
        parts.append(f"[第{idx}轮] 用户：{u}\n助手：{a}")
    return "\n".join(parts)


def scan_once(
    force: bool = False,
    project: str = "",
    session_id: str = "",
    max_reports: int = 3,
    llm_fn=None,
) -> dict:
    """Scan recent DSH session logs and create new progress reports."""
    cfg = get_config()
    if not force and (not cfg.get("enabled") or cfg.get("mode") != "realtime"):
        return {"ok": True, "skipped": True, "reason": "monitor not in realtime mode", "created": []}
    if not _SCAN_LOCK.acquire(blocking=False):
        return {"ok": True, "skipped": True, "reason": "scan already running", "created": []}
    try:
        import mem0_autosave  # lazy import to avoid circular module load

        state = _read_json(_state_path(), {})
        if not isinstance(state, dict):
            state = {}
        sess_state = state.get("sessions") if isinstance(state.get("sessions"), dict) else {}
        state["sessions"] = sess_state
        with _FILE_LOCK:
            existing_report_sessions = {str(r.get("sessionId") or "") for r in _load_reports_unlocked()}

        now = time.time()
        idle_sec = int(cfg.get("idleSeconds", 90))
        min_turns = int(cfg.get("minTurns", 2))
        logs = _iter_recent_session_logs(max_age_sec=86400.0 * (7 if force else 1), target_session=session_id)
        created: list[dict] = []
        scanned = 0

        for sid, log_path, mtime, stem_proj in logs:
            if len(created) >= max(1, int(max_reports or 3)):
                break
            proj_meta = _read_projcache(sid)
            proj = proj_meta.get("project") or stem_proj or ""
            if project and proj != project:
                continue
            if not session_id and not _project_allowed(proj, cfg):
                continue
            cur_entry = sess_state.get(sid) if isinstance(sess_state.get(sid), dict) else {}
            last_seq = int(cur_entry.get("lastSeq") or 0)
            last_report_at = float(cur_entry.get("lastReportAt") or 0.0)
            if not force and (now - last_report_at) < 60.0:
                continue
            if not force and proj_meta.get("turnOpen") and (now - mtime) < idle_sec:
                continue

            scanned += 1
            try:
                events = mem0_autosave.read_events(log_path)
            except Exception:
                continue
            if not events:
                continue
            if not proj_meta.get("project"):
                ev_proj = _project_from_events(events)
                if ev_proj:
                    proj = ev_proj
                    if project and proj != project:
                        continue
                    if not session_id and not _project_allowed(proj, cfg):
                        continue

            include_open = force or (now - mtime) >= idle_sec or not proj_meta.get("turnOpen")
            effective_after = 0 if (force and sid not in existing_report_sessions) else last_seq
            raw_turns = mem0_autosave.extract_turns(events, after_seq=effective_after, include_open=include_open)
            if effective_after == 0 and len(raw_turns) > 4:
                raw_turns = raw_turns[-4:]
            valid_turns = [
                t for t in raw_turns
                if mem0_autosave.is_capturable_turn(t)
                and (
                    len(" ".join(t.get("user") or "").strip()) >= 4
                    or len(" ".join(t.get("assistant") or "").strip()) >= 60
                )
            ]
            if not valid_turns:
                continue

            has_done_sig = _has_completion_signal(valid_turns, proj_meta)
            if not force:
                enough = len(valid_turns) >= min_turns or (has_done_sig and len(valid_turns) >= 1)
                settled = (not proj_meta.get("turnOpen")) or ((now - mtime) >= idle_sec)
                if not (enough and settled):
                    continue

            session_title = proj_meta.get("title") or sid
            fallback = _fallback_summary(valid_turns, session_title, proj, proj_meta)
            prompt_user = _format_turns_for_prompt(valid_turns, session_title, proj, proj_meta)
            summarizer = llm_fn if callable(llm_fn) else _call_llm_summary
            try:
                llm_doc = summarizer(prompt_user, cfg)
            except Exception:
                llm_doc = None
            summary_doc = _normalize_summary(llm_doc, fallback)
            from_seq = int(valid_turns[0].get("start") or last_seq)
            to_seq = int(valid_turns[-1].get("end") or valid_turns[-1].get("start") or last_seq)
            report = {
                "id": "rep-" + uuid.uuid4().hex[:12],
                "sessionId": sid,
                "sessionTitle": session_title,
                "project": proj,
                "status": summary_doc["status"],
                "headline": summary_doc["headline"],
                "summary": summary_doc["summary"],
                "highlights": summary_doc["highlights"],
                "nextSteps": summary_doc["nextSteps"],
                "turnsCovered": len(valid_turns),
                "fromSeq": from_seq,
                "toSeq": to_seq,
                "createdAt": int(now),
                "read": False,
                "savedToMemory": False,
                "usedLlm": bool(llm_doc),
            }
            with _FILE_LOCK:
                reports = _load_reports_unlocked()
                reports.insert(0, report)
                _save_reports_unlocked(reports)
            sess_state[sid] = {"lastSeq": to_seq, "lastReportAt": now}
            created.append(report)

        if created:
            _write_json(_state_path(), state)
        return {
            "ok": True,
            "scanned": scanned,
            "created": created,
            "createdCount": len(created),
        }
    finally:
        _SCAN_LOCK.release()


def _load_chat_unlocked() -> list[dict]:
    raw = _read_json(_chat_path(), [])
    return raw if isinstance(raw, list) else []


def _save_chat_unlocked(messages: list[dict]) -> None:
    _write_json(_chat_path(), messages[-60:])


def list_chat(limit: int = 40) -> dict:
    with _FILE_LOCK:
        msgs = _load_chat_unlocked()
    lim = max(1, min(60, int(limit or 40)))
    return {"ok": True, "messages": msgs[-lim:], "total": len(msgs)}


def clear_chat() -> dict:
    with _FILE_LOCK:
        _save_chat_unlocked([])
    return {"ok": True, "messages": []}


def _read_global_style() -> tuple[str, str]:
    home = _dsh_home()
    persona = ""
    instructions = ""
    try:
        with open(os.path.join(home, "mem0", "persona.global.md"), "r", encoding="utf-8") as fh:
            persona = fh.read().strip()[:1200]
    except OSError:
        pass
    try:
        with open(os.path.join(home, "mem0", "instructions.global.md"), "r", encoding="utf-8") as fh:
            instructions = fh.read().strip()[:1200]
    except OSError:
        pass
    return persona, instructions


def _gather_dot_context(question: str, project: str = "", memories: list[dict] | None = None) -> tuple[str, dict]:
    cfg = get_config()
    with _FILE_LOCK:
        all_reports = _load_reports_unlocked()
    reports = [
        r for r in all_reports
        if (not project or str(r.get("project") or "") == project)
        and (project or _project_allowed(str(r.get("project") or ""), cfg))
    ][:15]

    # Recent active sessions snapshot (last 7 days, capped at 8 sessions)
    sessions_snap: list[dict] = []
    try:
        import mem0_autosave
        logs = _iter_recent_session_logs(max_age_sec=86400.0 * 7)[:16]
        for sid, log_path, mtime, stem_proj in logs:
            if len(sessions_snap) >= 8:
                break
            meta = _read_projcache(sid)
            proj = meta.get("project") or stem_proj or ""
            if project and proj != project:
                continue
            if not project and not _project_allowed(proj, cfg):
                continue
            last_snippet = ""
            try:
                events = mem0_autosave.read_events(log_path)
                if not meta.get("project"):
                    ev_proj = _project_from_events(events)
                    if ev_proj:
                        proj = ev_proj
                turns = [
                    t for t in mem0_autosave.extract_turns(events, after_seq=0, include_open=True)
                    if mem0_autosave.is_capturable_turn(t)
                ]
                if turns:
                    t_last = turns[-1]
                    u_txt = _clean_snippet(" ".join(t_last.get("user") or []), 120)
                    a_txt = _clean_snippet(" ".join(t_last.get("assistant") or []), 220)
                    last_snippet = f"用户: {u_txt} | 助手: {a_txt}"
            except Exception:
                pass
            sessions_snap.append({
                "sessionId": sid,
                "project": proj or "未命名项目",
                "title": meta.get("title") or sid,
                "turnOpen": bool(meta.get("turnOpen")),
                "goalPhase": meta.get("goalPhase") or "",
                "mtime": int(mtime),
                "lastSnippet": last_snippet,
            })
    except Exception:
        pass

    # Relevant memories (keyword-scored + most recent)
    mem_rows = [m for m in (memories or []) if isinstance(m, dict)]
    if project:
        mem_rows = [m for m in mem_rows if str(m.get("project") or "") in (project, "")]
    q_tokens = [w for w in re.split(r"[\s,，。？！?!、:：;；]+", str(question or "").lower()) if len(w) >= 2]
    def _mem_score(row: dict) -> tuple[int, str]:
        txt = (str(row.get("memory") or "") + " " + str(row.get("title") or "") + " " + str(row.get("project") or "")).lower()
        hits = sum(1 for tok in q_tokens if tok in txt)
        return (hits, str(row.get("updated_at") or row.get("created_at") or ""))
    mem_rows.sort(key=_mem_score, reverse=True)
    top_mems = mem_rows[:14]

    lines: list[str] = []
    if project:
        lines.append(f"当前聚焦项目：{project}")
    else:
        lines.append("当前视角：全部关注项目")
    if reports:
        lines.append("\n=== 近期项目进展汇报 ===")
        status_zh = {"completed": "已完成", "blocked": "有阻塞", "in_progress": "进行中"}
        for r in reports:
            st = status_zh.get(str(r.get("status") or ""), "进行中")
            proj_name = r.get("project") or "未命名项目"
            ts_str = time.strftime("%m-%d %H:%M", time.localtime(int(r.get("createdAt") or 0))) if r.get("createdAt") else ""
            line = f"- [{proj_name}][{st}][{ts_str}] {r.get("headline", "")}：{r.get("summary", "")}"
            if r.get("nextSteps"):
                line += " | 待办：" + "；".join(str(x) for x in r["nextSteps"][:3])
            lines.append(line)
    if sessions_snap:
        lines.append("\n=== 近期活跃会话快照 ===")
        for s in sessions_snap:
            ts_str = time.strftime("%m-%d %H:%M", time.localtime(s["mtime"])) if s.get("mtime") else ""
            state_txt = "对话进行中" if s.get("turnOpen") else "空闲"
            lines.append(f"- [{s["project"]}][{ts_str}][{state_txt}] 《{s["title"]}》 {s["lastSnippet"]}")
    if top_mems:
        lines.append("\n=== 相关长期记忆 ===")
        for m in top_mems:
            sc = m.get("project") or ("全局" if m.get("scope") == "global" else "会话")
            lines.append(f"- [{sc}] {_clean_snippet(m.get("memory") or m.get("title") or "", 200)}")

    context_text = "\n".join(lines)[:12000]
    return context_text, {"reports": reports, "sessions": sessions_snap, "memories": top_mems}


def _call_llm_chat(messages: list[dict], cfg: dict) -> str | None:
    base_url, api_key, model = _resolve_chat_endpoint(cfg)
    if not base_url or not api_key or not model:
        return None
    body = json.dumps({
        "model": model,
        "messages": messages,
        "temperature": 0.35,
        "max_tokens": 1800,
    }, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Authorization": "Bearer " + api_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=45.0) as resp:
            doc = json.loads(resp.read().decode("utf-8", "replace"))
        choices = doc.get("choices") or []
        if not choices:
            return None
        return ((choices[0].get("message") or {}).get("content") or "").strip() or None
    except Exception:
        return None


def _fallback_chat_reply(question: str, project: str, bundle: dict) -> str:
    reports = bundle.get("reports") or []
    sessions = bundle.get("sessions") or []
    status_zh = {"completed": "已完成", "blocked": "有阻塞", "in_progress": "进行中"}
    parts: list[str] = []
    scope_label = f"项目 **{project}**" if project else "你关注的全部项目"
    parts.append(f"以下是基于本地记录整理的{scope_label}近况（当前未连上模型，使用本地摘要兜底）：")
    if reports:
        for r in reports[:5]:
            st = status_zh.get(str(r.get("status") or ""), "进行中")
            proj_name = r.get("project") or "未命名项目"
            parts.append(f"- **【{proj_name} · {st}】** {r.get("headline", "")}：{r.get("summary", "")}")
            if r.get("nextSteps"):
                parts.append("  - 待办：" + "；".join(str(x) for x in r["nextSteps"][:2]))
    elif sessions:
        for s in sessions[:5]:
            parts.append(f"- **【{s["project"]}】** 《{s["title"]}》：{s.get("lastSnippet") or "近期有活动"}")
    else:
        parts.append("- 暂未检测到近期项目汇报或活跃会话，可以点右上角「刷新」先扫描一次对话。")
    return "\n".join(parts)


def ask_assistant(
    question: str,
    project: str = "",
    memories: list[dict] | None = None,
    llm_fn=None,
) -> dict:
    q = str(question or "").strip()
    if not q:
        return {"ok": False, "error": "question is required"}
    cfg = get_config()
    now = int(time.time())
    user_msg = {
        "id": "msg-" + uuid.uuid4().hex[:10],
        "role": "user",
        "text": q[:2000],
        "project": project or "",
        "createdAt": now,
    }
    with _FILE_LOCK:
        history = _load_chat_unlocked()
        recent_history = history[-6:]
        history.append(user_msg)
        _save_chat_unlocked(history)

    context_text, bundle = _gather_dot_context(q, project=project, memories=memories)
    persona, instructions = _read_global_style()
    sys_parts = [
        "你是用户的专属全局项目助理 Dot，随时掌握用户的全部项目进展、活跃会话与长期记忆。",
        "请像一位聪明、直奔主题的个人幕僚一样用简体中文直接回答或汇报：",
        "1) 先给结论，再按【项目名】分条说明关键成果、卡点或待办；",
        "2) 严格基于下方提供的本地记录作答，不要编造未发生的代码改动或结论；",
        "3) 语言自然精炼，适当使用加粗与短列表，方便一眼扫读。",
    ]
    if persona:
        sys_parts.append("\n[用户为你设定的人设风格]\n" + persona)
    if instructions:
        sys_parts.append("\n[用户要求遵守的全局规则]\n" + instructions)
    sys_parts.append("\n--- 以下是你掌握的实时项目上下文 ---\n" + context_text)
    messages: list[dict] = [{"role": "system", "content": "\n".join(sys_parts)}]
    for prev in recent_history:
        role = "assistant" if prev.get("role") == "assistant" else "user"
        txt = str(prev.get("text") or "").strip()
        if txt:
            messages.append({"role": role, "content": txt[:1200]})
    messages.append({"role": "user", "content": q[:2000]})

    caller = llm_fn if callable(llm_fn) else _call_llm_chat
    answer = None
    try:
        answer = caller(messages, cfg)
    except Exception:
        answer = None
    used_llm = bool(answer)
    if not answer:
        answer = _fallback_chat_reply(q, project, bundle)

    asst_msg = {
        "id": "msg-" + uuid.uuid4().hex[:10],
        "role": "assistant",
        "text": str(answer).strip(),
        "project": project or "",
        "usedLlm": used_llm,
        "createdAt": int(time.time()),
    }
    with _FILE_LOCK:
        history = _load_chat_unlocked()
        history.append(asst_msg)
        _save_chat_unlocked(history)
        snapshot = history[-40:]
    return {"ok": True, "reply": asst_msg, "messages": snapshot, "usedLlm": used_llm}


def _call_llm_chat_stream(messages: list[dict], cfg: dict):
    """Yield text deltas from an OpenAI-compatible streaming chat endpoint."""
    base_url, api_key, model = _resolve_chat_endpoint(cfg)
    if not base_url or not api_key or not model:
        return
    body = json.dumps({
        "model": model,
        "messages": messages,
        "temperature": 0.35,
        "max_tokens": 1800,
        "stream": True,
    }, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(
        base_url.rstrip("/") + "/chat/completions",
        data=body,
        headers={
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
            "Authorization": "Bearer " + api_key,
        },
        method="POST",
    )
    try:
        with urllib.request.urlopen(req, timeout=60.0) as resp:
            ctype = str(resp.headers.get("Content-Type") or "").lower()
            if "application/json" in ctype:
                doc = json.loads(resp.read().decode("utf-8", "replace"))
                choices = doc.get("choices") or []
                if choices:
                    text = ((choices[0].get("message") or {}).get("content") or "")
                    if text:
                        yield text
                return
            while True:
                raw_line = resp.readline()
                if not raw_line:
                    break
                line = raw_line.decode("utf-8", "replace").strip()
                if not line or line.startswith(":"):
                    continue
                if line.startswith("data:"):
                    payload_str = line[5:].strip()
                    if not payload_str or payload_str == "[DONE]":
                        if payload_str == "[DONE]":
                            break
                        continue
                    try:
                        ev = json.loads(payload_str)
                    except ValueError:
                        continue
                    choices = ev.get("choices") or []
                    if not choices:
                        continue
                    delta = choices[0].get("delta") or {}
                    chunk = delta.get("content")
                    if isinstance(chunk, str) and chunk:
                        yield chunk
                    elif not chunk:
                        msg_text = ((choices[0].get("message") or {}).get("content") or "")
                        if isinstance(msg_text, str) and msg_text:
                            yield msg_text
    except Exception:
        return


def ask_assistant_stream(
    question: str,
    project: str = "",
    memories: list[dict] | None = None,
    llm_stream_fn=None,
):
    """Generator yielding structured SSE dicts: start -> delta* -> done."""
    q = str(question or "").strip()
    if not q:
        yield {"type": "error", "error": "question is required"}
        return
    cfg = get_config()
    now = int(time.time())
    user_msg = {
        "id": "msg-" + uuid.uuid4().hex[:10],
        "role": "user",
        "text": q[:2000],
        "project": project or "",
        "createdAt": now,
    }
    with _FILE_LOCK:
        history = _load_chat_unlocked()
        recent_history = history[-6:]
        history.append(user_msg)
        _save_chat_unlocked(history)
    yield {"type": "start", "userMessage": user_msg}

    context_text, bundle = _gather_dot_context(q, project=project, memories=memories)
    persona, instructions = _read_global_style()
    sys_parts = [
        "你是用户的专属全局项目助理 Dot，随时掌握用户的全部项目进展、活跃会话与长期记忆。",
        "请像一位聪明、直奔主题的个人幕僚一样用简体中文直接回答或汇报：",
        "1) 先给结论，再按【项目名】分条说明关键成果、卡点或待办；",
        "2) 严格基于下方提供的本地记录作答，不要编造未发生的代码改动或结论；",
        "3) 语言自然精炼，适当使用加粗与短列表，方便一眼扫读。",
    ]
    if persona:
        sys_parts.append("\n[用户为你设定的人设风格]\n" + persona)
    if instructions:
        sys_parts.append("\n[用户要求遵守的全局规则]\n" + instructions)
    sys_parts.append("\n--- 以下是你掌握的实时项目上下文 ---\n" + context_text)
    messages: list[dict] = [{"role": "system", "content": "\n".join(sys_parts)}]
    for prev in recent_history:
        role = "assistant" if prev.get("role") == "assistant" else "user"
        txt = str(prev.get("text") or "").strip()
        if txt:
            messages.append({"role": role, "content": txt[:1200]})
    messages.append({"role": "user", "content": q[:2000]})

    streamer = llm_stream_fn if callable(llm_stream_fn) else _call_llm_chat_stream
    pieces: list[str] = []
    try:
        for chunk in streamer(messages, cfg):
            if isinstance(chunk, str) and chunk:
                pieces.append(chunk)
                yield {"type": "delta", "text": chunk}
    except Exception:
        pass

    used_llm = bool("".join(pieces).strip())
    if not used_llm:
        fallback = _fallback_chat_reply(q, project, bundle)
        step = 24
        for i in range(0, len(fallback), step):
            seg = fallback[i:i + step]
            pieces.append(seg)
            yield {"type": "delta", "text": seg}

    final_text = "".join(pieces).strip()
    asst_msg = {
        "id": "msg-" + uuid.uuid4().hex[:10],
        "role": "assistant",
        "text": final_text,
        "project": project or "",
        "usedLlm": used_llm,
        "createdAt": int(time.time()),
    }
    with _FILE_LOCK:
        history = _load_chat_unlocked()
        history.append(asst_msg)
        _save_chat_unlocked(history)
        snapshot = history[-40:]
    yield {"type": "done", "ok": True, "reply": asst_msg, "messages": snapshot, "usedLlm": used_llm}
