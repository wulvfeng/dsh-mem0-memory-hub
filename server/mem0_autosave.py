"""Stop-hook autosave: distill finished conversation turns into mem0.

The Claude Code hook bridge cannot hand a hook the transcript, so this script
locates the session log on disk, decodes its zstd frames, and forwards each
finished turn to mem0. Run "hook" (default) as the hook itself, or --sync to
process inline for testing.
"""

from __future__ import annotations

import argparse
import contextlib
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import time

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, HERE)

import mem0_mcp_server as mem  # noqa: E402

try:
    from mem0_wiki import _file_lock  # noqa: E402
except Exception:
    @contextlib.contextmanager
    def _file_lock(_path: str, timeout: float = 10.0):
        yield

# Distiller writes may merge/rewrite; `add_auto` puts curated (project/global)
# memories back if the inference step removed them.
_add_auto = getattr(mem, "add_auto", mem.add)

_DEFAULT_STATE_DIR = os.path.join(ROOT, "data", "autosave")
_DEFAULT_STATE_PATH = os.path.join(_DEFAULT_STATE_DIR, "state.json")
_DEFAULT_LOG_PATH = os.path.join(_DEFAULT_STATE_DIR, "autosave.log")
STATE_DIR = _DEFAULT_STATE_DIR
STATE_PATH = _DEFAULT_STATE_PATH
LOG_PATH = _DEFAULT_LOG_PATH


def _state_dir() -> str:
    if os.path.abspath(STATE_DIR) != os.path.abspath(_DEFAULT_STATE_DIR):
        return STATE_DIR
    return os.path.join(mem.data_dir(), "autosave")


def _state_path() -> str:
    if os.path.abspath(STATE_PATH) != os.path.abspath(_DEFAULT_STATE_PATH):
        return STATE_PATH
    return os.path.join(_state_dir(), "state.json")


def _log_path() -> str:
    if os.path.abspath(LOG_PATH) != os.path.abspath(_DEFAULT_LOG_PATH):
        return LOG_PATH
    return os.path.join(_state_dir(), "autosave.log")

USER_MAX = 1500
_FAILED_TURN_BACKOFF: dict[tuple[str, int], float] = {}
_FAIL_BACKOFF_SEC = 300.0
# A short prompt is still worth distilling when the answer carries the content
# (e.g. "嗯" + a long explanation); both short means pure filler.
MIN_USER_CHARS = 8
MIN_ASSISTANT_CHARS = 100
ASSISTANT_MAX = 3000
MIN_ERROR_ASSISTANT_CHARS = 300
# Only flush an unclosed (no turn/end yet) turn after genuine inactivity so long
# multi-tool agent turns are never captured repeatedly mid-flight.
OPEN_TURN_IDLE_SEC = max(30.0, float(os.environ.get("MEM0_OPEN_TURN_IDLE_SEC") or 300.0))


def _log(message: str) -> None:
    try:
        os.makedirs(_state_dir(), exist_ok=True)
        with open(_log_path(), "a", encoding="utf-8") as fh:
            fh.write(time.strftime("%Y-%m-%d %H:%M:%S ") + message + "\n")
    except OSError:
        pass


def session_dir_stem(cwd: str) -> str:
    safe = re.sub(r"[\\/:]+", "-", cwd).strip("-")
    return "--" + safe + "--"


def find_log(session_id: str, cwd: str):
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    base = os.path.join(home, "sessions", session_dir_stem(cwd))
    # A session id comes from a hook payload; refuse path separators so it can
    # only ever name a child of the project's session directory.
    safe_session = bool(session_id) and ".." not in session_id and not any(
        ch in session_id for ch in "/\\\x00:")
    if safe_session:
        direct = os.path.join(base, session_id, "session.v4.jsonl.zstd")
        if os.path.isfile(direct):
            return direct
    try:
        names = os.listdir(base)
    except OSError:
        return None
    candidates = [os.path.join(base, n, "session.v4.jsonl.zstd") for n in names]
    candidates = [p for p in candidates if os.path.isfile(p)]
    if not candidates:
        return None
    return max(candidates, key=os.path.getmtime)


def read_events(path: str):
    import zstandard as zstd

    with open(path, "rb") as fh:
        raw = fh.read()
    reader = zstd.ZstdDecompressor().stream_reader(io.BytesIO(raw), read_across_frames=True)
    text = reader.read().decode("utf-8", "replace")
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


def _text_of(parts) -> str:
    out = []
    for part in parts or []:
        if isinstance(part, dict) and part.get("type") == "text":
            value = part.get("text")
            if isinstance(value, str):
                out.append(value)
    return "\n".join(out).strip()


def _end_reason_kind(data: dict) -> str:
    reason = (data or {}).get("reason")
    if isinstance(reason, dict):
        kind = str(reason.get("kind") or "").strip().lower()
        return kind or "completed"
    if isinstance(reason, str) and reason.strip():
        return reason.strip().lower()
    return "completed"


def extract_turns(events, after_seq: int, include_open: bool = False):
    turns = []
    current = None
    for event in events:
        kind = event.get("type")
        data = event.get("data") or {}
        seq = event.get("seq", 0)
        if kind == "turn/start":
            current = {"turn": data.get("turn"), "start": seq, "user": [], "assistant": [], "end": 0, "reason": "open"}
            turns.append(current)
        elif current is None:
            continue
        elif kind == "user/message":
            source = data.get("source") or {}
            if source.get("kind") != "user":
                continue
            text = _text_of(data.get("content"))
            if text and not text.lstrip().startswith("<system-reminder>"):
                current["user"].append(text)
        elif kind == "assistant/message":
            text = _text_of((data.get("message") or {}).get("content"))
            if text:
                current["assistant"].append(text)
        elif kind == "turn/end":
            current["end"] = seq
            current["reason"] = _end_reason_kind(data)
            current = None
    last_seq = max((e.get("seq", 0) for e in events), default=0)
    result = [dict(t, closed=True) for t in turns if t["end"] and t["end"] > after_seq]
    if include_open and turns:
        last = turns[-1]
        if not last["end"] and last["user"] and last["assistant"] and last_seq > after_seq:
            result.append(dict(last, end=last_seq, closed=False, reason="open"))
    return result


def load_state():
    path = _state_path()
    try:
        with _file_lock(path):
            with open(path, "r", encoding="utf-8") as fh:
                return json.load(fh)
    except (OSError, ValueError):
        return {}


def save_state(state) -> None:
    path = _state_path()
    os.makedirs(os.path.dirname(path), exist_ok=True)
    with _file_lock(path):
        tmp = f"{path}.{os.getpid()}.tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(state, fh, ensure_ascii=False, indent=1)
        os.replace(tmp, path)


def _lock(session: str):
    safe = re.sub(r"[^A-Za-z0-9_.-]+", "_", str(session or "unknown"))[:80] or "unknown"
    sdir = _state_dir()
    path = os.path.join(sdir, "lock-" + safe + ".txt")
    os.makedirs(sdir, exist_ok=True)
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        os.close(fd)
        return path
    except FileExistsError:
        try:
            if time.time() - os.path.getmtime(path) > 120:
                os.remove(path)
                return _lock(session)
        except OSError:
            pass
        return None


def run_worker(session: str, cwd: str, limit: int = 3) -> int:
    lock = _lock(session)
    if not lock:
        return 0
    try:
        path = find_log(session, cwd)
        if not path:
            _log("no session log for " + session + " at " + cwd)
            return 0
        state = load_state()
        cursor = int(state.get(session, {}).get("last_end", -1))
        deadline = time.time() + 12
        turns = []
        while True:
            events = read_events(path)
            _record_title(session, events)
            turns = extract_turns(events, cursor)
            if turns or time.time() > deadline:
                break
            time.sleep(0.4)
        if not turns:
            return 0
        project = os.path.basename(cwd.rstrip("\\/")) or "default"
        # Oldest pending turns first: processing only the newest ones advanced
        # the cursor past earlier turns that were never stored.
        for turn in turns[:max(1, int(limit or 3))]:
            user = "\n".join(turn["user"])[:USER_MAX]
            assistant = "\n".join(turn["assistant"])[:ASSISTANT_MAX]
            if not is_capturable_turn(turn, user, assistant):
                state.setdefault(session, {})["last_end"] = turn["end"]
                save_state(state)
                continue
            messages = []
            if user:
                messages.append({"role": "user", "content": user})
            if assistant:
                messages.append({"role": "assistant", "content": assistant})
            result = _add_auto(
                messages,
                session=session,
                project=project,
                scope="session",
                metadata={"source": "autosave", "turn": turn.get("turn")},
            )
            try:
                parsed = json.loads(result)
                items = ((parsed.get("result") or {}).get("results") or []) if isinstance(parsed, dict) else []
                summary = "ok=" + str(parsed.get("ok")) + " memories=" + str(len(items))
            except ValueError:
                summary = result[:120]
            _log("turn " + str(turn.get("turn")) + " -> " + summary)
            if '"ok": true' in result:
                # Index the transcript only once the memory write succeeded: a
                # failed turn stays pending and must not leave a transcript row
                # that looks like it was already distilled.
                _record_turn_index(session, project, turn.get("turn"), user, assistant,
                                   start_seq=int(turn.get("start") or 0),
                                   end_seq=int(turn.get("end") or 0), source="autosave")
                state.setdefault(session, {})["last_end"] = turn["end"]
                save_state(state)
            else:
                break
        return 0
    finally:
        try:
            os.remove(lock)
        except OSError:
            pass


def _record_turn_index(session: str, project: str, turn, user: str, assistant: str,
                      start_seq: int = 0, end_seq: int = 0, source: str = "") -> None:
    """Project a finished turn into the transcript index (wiki backend only).

    The conversation stays in DSH's session log; this only makes it searchable
    and lets a memory point back at the turn it came from.
    """
    try:
        if mem.storage_backend() != "wiki":
            return
        mem._wiki().record_turn(session, project, turn, user, assistant,
                                start_seq=start_seq, end_seq=end_seq, source=source)
    except Exception as exc:  # never let bookkeeping break distillation
        _log("transcript index failed: " + type(exc).__name__ + ": " + str(exc))


def maybe_collect_garbage(interval: int = 120) -> None:
    """Drop memories of sessions the user deleted or archived."""
    gc_dir = mem.data_dir()
    path = os.path.join(gc_dir, "gc.json")
    try:
        with open(path, "r", encoding="utf-8") as fh:
            state = json.load(fh) or {}
    except (OSError, ValueError):
        state = {}
    if time.time() - float(state.get("lastRun") or 0) < interval:
        return
    script = os.path.join(HERE, "mem0_cli.py")
    if getattr(mem, "_PERSISTENT_MODE", False):
        try:
            import argparse as _ap
            import mem0_cli as _cli
            # cmd_gc prints its JSON result; inside the long-lived MCP/HTTP
            # process that would leak into the protocol stream, so swallow it.
            with contextlib.redirect_stdout(io.StringIO()):
                _cli.cmd_gc(_ap.Namespace(user=mem.DEFAULT_USER, yes=True, grace=None, policy="", force=False, all_scopes=False))
            return
        except Exception as exc:
            _log("gc failed: " + type(exc).__name__ + ": " + str(exc))
            return
    try:
        subprocess.run(
            [sys.executable, script, "gc", "--yes"],
            cwd=ROOT, stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL, timeout=180,
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
    except Exception as exc:
        _log("gc failed: " + type(exc).__name__ + ": " + str(exc))


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description="mem0 autosave hook")
    parser.add_argument("mode", nargs="?", default="hook", choices=["hook", "worker", "sweep"])
    parser.add_argument("--session", default="")
    parser.add_argument("--cwd", default="")
    parser.add_argument("--limit", type=int, default=3)
    parser.add_argument("--sync", action="store_true")
    args = parser.parse_args(argv)

    if args.mode == "worker":
        return run_worker(args.session, args.cwd or os.getcwd(), args.limit)

    if args.mode == "sweep":
        try:
            done = sweep_once(max_turns=args.limit)
            _log("sweep cycle done turns=" + str(done))
        except Exception as exc:
            _log("sweep failed: " + type(exc).__name__ + ": " + str(exc))
        maybe_collect_garbage()
        return 0

    payload = {}
    if not sys.stdin.isatty():
        try:
            raw = sys.stdin.read()
            if raw.strip():
                payload = json.loads(raw)
        except (ValueError, OSError):
            payload = {}

    event = payload.get("hook_event_name")
    if event not in (None, "", "Stop"):
        return 0

    session = str(payload.get("session_id") or os.environ.get("DSH_SESSION_ID") or "")
    cwd = str(payload.get("cwd") or os.getcwd())

    if args.sync:
        return run_worker(session, cwd, args.limit)

    try:
        flags = 0
        for name in ("DETACHED_PROCESS", "CREATE_NEW_PROCESS_GROUP", "CREATE_NO_WINDOW"):
            flags |= getattr(subprocess, name, 0)
        subprocess.Popen(
            [sys.executable, os.path.abspath(__file__), "worker", "--session", session, "--cwd", cwd, "--limit", str(args.limit)],
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
            creationflags=flags,
            close_fds=True,
        )
    except Exception as exc:
        _log("spawn failed: " + str(exc))
    return 0


def _session_header(events):
    # The session header is a flat event (type/id/cwd at top level), unlike the
    # envelope-wrapped events that carry a "data" object.
    for event in events:
        if event.get("type") == "session":
            return event.get("data") or event
    return {}


def _record_title(session: str, events):
    title = None
    for event in events:
        if event.get("type") == "session/title":
            value = (event.get("data") or {}).get("title")
            if isinstance(value, str) and value.strip():
                title = value.strip()
    if not title:
        return
    base = os.path.dirname(STATE_DIR) if os.path.abspath(STATE_DIR) != os.path.abspath(_DEFAULT_STATE_DIR) else mem.data_dir()
    target = os.path.join(base, "titles.json")
    try:
        os.makedirs(os.path.dirname(target), exist_ok=True)
        with _file_lock(target):
            try:
                with open(target, "r", encoding="utf-8") as fh:
                    data = json.load(fh) or {}
            except (OSError, ValueError):
                data = {}
            if data.get(session) == title:
                return
            data[session] = title
            tmp = f"{target}.{os.getpid()}.tmp"
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(data, fh, ensure_ascii=False)
            os.replace(tmp, target)
    except OSError:
        pass


def worth_remembering(user: str, assistant: str) -> bool:
    """True when a turn carries enough substance to distil into memory."""
    return len(user.strip()) >= MIN_USER_CHARS or len(assistant.strip()) >= MIN_ASSISTANT_CHARS


def is_capturable_turn(turn: dict, user: str | None = None, assistant: str | None = None) -> bool:
    """Decide whether a turn should enter long-term memory / progress reports.

    - ``aborted`` (user cancelled immediately or mid-flight): skip so aborted or
      off-track work never pollutes memory.
    - ``error`` (rate-limit / timeout / gateway error): skip when there is no
      substantial assistant content (>= MIN_ERROR_ASSISTANT_CHARS).
    - ``open`` (no turn/end yet): require both user & assistant text.
    - ``completed`` (or legacy turn/end without reason): apply worth_remembering.
    """
    reason = str((turn or {}).get("reason") or ("completed" if (turn or {}).get("closed", True) else "open")).strip().lower()
    u = "\n".join(turn.get("user") or [])[:USER_MAX] if user is None else str(user)
    a = "\n".join(turn.get("assistant") or [])[:ASSISTANT_MAX] if assistant is None else str(assistant)
    if reason in ("aborted", "cancelled", "canceled", "interrupted"):
        return False
    if reason == "error":
        return len(a.strip()) >= MIN_ERROR_ASSISTANT_CHARS
    if reason == "open":
        return bool(u.strip()) and bool(a.strip()) and worth_remembering(u, a)
    return worth_remembering(u, a)


def sweep_once(max_turns: int = 2, window_hours: int = 72) -> int:
    """Distill the newest finished turns of any recently active session.

    Runs inside the MCP server so capture does not depend on a DSH hook plugin.
    """
    home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
    root = os.path.join(home, "sessions")
    if not os.path.isdir(root):
        return 0
    cutoff = time.time() - window_hours * 3600
    candidates = []
    for project_dir in os.listdir(root):
        project_path = os.path.join(root, project_dir)
        if not os.path.isdir(project_path):
            continue
        for session in os.listdir(project_path):
            path = os.path.join(project_path, session, "session.v4.jsonl.zstd")
            try:
                modified = os.path.getmtime(path)
            except OSError:
                continue
            if modified >= cutoff:
                candidates.append((modified, session, path))
    candidates.sort(reverse=True)

    status_path = os.path.join(_state_dir(), "backfill.json")
    backfill_running = False
    try:
        with open(status_path, "r", encoding="utf-8") as fh:
            backfill = json.load(fh) or {}
        if backfill.get("state") == "running" and time.time() - float(backfill.get("updatedAt") or 0) < 180:
            backfill_running = True
    except (OSError, ValueError):
        pass
    if backfill_running:
        # The backfill holds the store most of the time, but the session the
        # user is talking in right now must still be captured.
        candidates = candidates[:1]
        _log("sweep while backfill: newest session only")

    settings = {}
    global_settings = {}
    try:
        import json as _json
        home = os.environ.get("DSH_HOME") or os.path.join(os.path.expanduser("~"), ".dsh")
        settings_path = os.path.join(home, "mem0", "session-settings.json")
        with open(settings_path, "r", encoding="utf-8") as fh:
            settings = _json.load(fh) or {}
        with open(os.path.join(home, "mem0", "settings.json"), "r", encoding="utf-8") as fh:
            global_settings = _json.load(fh) or {}
    except (OSError, ValueError):
        pass

    state = load_state()
    done = 0
    for modified, session, path in candidates:
        if settings.get(session, {}).get("autoCapture") is False:
            continue
        if done >= max_turns:
            break
        lock = _lock(session)
        if not lock:
            continue
        try:
            events = read_events(path)
            if not events:
                continue
            cwd = str(_session_header(events).get("cwd") or "")
            project = os.path.basename(cwd.rstrip("\\/")) or "default"
            cursor = int(state.get(session, {}).get("last_end", -1))
            try:
                idle = time.time() - os.path.getmtime(path)
            except OSError:
                idle = 0
            turns = extract_turns(events, cursor, include_open=idle >= OPEN_TURN_IDLE_SEC)
            if not turns:
                continue
            for turn in turns:
                if done >= max_turns:
                    break
                fail_key = (session, int(turn.get("end") or 0))
                retry_after = _FAILED_TURN_BACKOFF.get(fail_key, 0.0)
                if retry_after > time.monotonic():
                    # Still cooling down after a failure. Stop this session
                    # here: letting a later successful turn advance the cursor
                    # would skip the failed turn forever.
                    break
                user = "\n".join(turn["user"])[:USER_MAX]
                assistant = "\n".join(turn["assistant"])[:ASSISTANT_MAX]
                turn_no = str(turn.get("turn") if turn.get("turn") is not None else "")
                is_closed = bool(turn.get("closed", True))
                turn_digest = hashlib.sha1((user + "\0" + assistant).encode("utf-8")).hexdigest()[:16]
                sess_state = state.setdefault(session, {})
                prev_open = sess_state.get("open_turn") if isinstance(sess_state.get("open_turn"), dict) else None
                # Skip when this exact turn text was already captured as an open snapshot.
                if prev_open and str(prev_open.get("turn") or "") == turn_no and str(prev_open.get("digest") or "") == turn_digest:
                    sess_state["last_end"] = turn["end"]
                    if is_closed:
                        sess_state.pop("open_turn", None)
                    save_state(state)
                    continue
                if not is_capturable_turn(turn, user, assistant):
                    done += 1
                    sess_state["last_end"] = turn["end"]
                    if is_closed:
                        sess_state.pop("open_turn", None)
                    save_state(state)
                    continue
                messages = []
                if user:
                    messages.append({"role": "user", "content": user})
                if assistant:
                    messages.append({"role": "assistant", "content": assistant})
                result = _add_auto(
                    messages,
                    session=session,
                    project=project,
                    scope="session",
                    metadata={"source": "sweep", "turn": turn.get("turn")},
                )
                try:
                    parsed = json.loads(result)
                    items = ((parsed.get("result") or {}).get("results") or []) if isinstance(parsed, dict) else []
                    summary = "ok=" + str(parsed.get("ok")) + " memories=" + str(len(items))
                except ValueError:
                    summary = result[:120]
                _log("sweep " + project + " turn " + str(turn.get("turn")) + " -> " + summary)
                if '"ok": true' in result:
                    _FAILED_TURN_BACKOFF.pop(fail_key, None)
                    done += 1
                    # Only index the turn after the write succeeded, so a failed
                    # turn that is retried later cannot leave a ghost transcript.
                    _record_turn_index(session, project, turn.get("turn"), user, assistant,
                                       start_seq=int(turn.get("start") or 0),
                                       end_seq=int(turn.get("end") or 0), source="sweep")
                    sess_state["last_end"] = turn["end"]
                    if is_closed:
                        sess_state.pop("open_turn", None)
                    else:
                        sess_state["open_turn"] = {"turn": turn_no, "digest": turn_digest}
                    save_state(state)
                    if global_settings.get("autoAgentNote") and user:
                        try:
                            mem.add(
                                "[工作笔记] 第 " + str(turn.get("turn")) + " 轮：" + user[:80],
                                session=session,
                                project=project,
                                scope="session",
                                about="agent",
                            )
                        except Exception:
                            pass
                else:
                    _FAILED_TURN_BACKOFF[fail_key] = time.monotonic() + _FAIL_BACKOFF_SEC
                    return done
        finally:
            try:
                os.remove(lock)
            except OSError:
                pass
    return done


if __name__ == "__main__":
    raise SystemExit(main())
