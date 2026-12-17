"""Isolation self-test: every read scope stays inside one project.

Run with the bundled interpreter:
    runtime\\python\\python.exe server\\selftest_isolation.py
"""
import json
import os
import sys

HERE = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(HERE)
sys.path.insert(0, os.path.join(ROOT, 'pylibs'))
sys.path.insert(0, HERE)

import mem0_mcp_server as srv

# Use your own project folders: pass them as CLI args "name=path", or set the
# MEM0_TEST_PROJECTS env var as "name=path,name=path". Defaults are neutral.
def _default_cases():
    raw = os.environ.get('MEM0_TEST_PROJECTS', '')
    pairs = [p for p in raw.split(',') if '=' in p] or [
        'projectA=./sample-project-a',
        'projectB=./sample-project-b',
    ]
    cases = []
    for pair in pairs:
        name, path = pair.split('=', 1)
        cases.append((name.strip(), os.path.abspath(path.strip())))
    return cases


CASES = _default_cases()
if len(sys.argv) > 1:
    CASES = []
    for pair in sys.argv[1:]:
        if '=' in pair:
            name, path = pair.split('=', 1)
            CASES.append((name.strip(), os.path.abspath(path.strip())))


def rows(doc):
    return (doc.get('result') or {}).get('results') or []


def main() -> int:
    failures = 0
    for project, cwd in CASES:
        state = {'session': 'session-selftest-' + project, 'cwd': cwd, 'project': project}
        srv._live_state = lambda max_age=600.0, _s=state: dict(_s)
        for scope in ('auto', 'session', 'project', 'global', 'all'):
            doc = json.loads(srv.list_all(limit=40, scope=scope))
            foreign = [r for r in rows(doc)
                       if (r.get('metadata') or {}).get('project') not in (None, '', project)]
            status = 'ok' if not foreign else 'LEAK'
            if foreign:
                failures += 1
            print(f'{status:4} {project[:26]:26} {scope:8} rows={len(rows(doc)):3} foreign={len(foreign)}')
    print('failures:', failures)
    return 1 if failures else 0


if __name__ == '__main__':
    raise SystemExit(main())