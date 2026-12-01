"""Per-repo Antigravity hook for viwo (F:\\AI\\viwo\\virtual-world):
- SessionStart: injects a turn-0 briefing of active inprogress/review TaskWeave cards.
- PostToolUse (edit_file|write_file): when a file in engine/ is edited, runs matching
  tests/test_<stem>*.py via pytest and records any failure for PostInvocation.
- PostInvocation: if a recent auto-test failed, injects the failure summary into the
  conversation so the agent fixes it immediately.
"""
from __future__ import annotations

import json
import subprocess
import sys
from pathlib import Path

REPO_ROOT = Path(__file__).resolve().parents[2]
TASKS_DIR = REPO_ROOT / "docs" / "virtualWorld" / "dev_tasks"
FAIL_MARKER = Path(__file__).resolve().parent / "last_test_failure.txt"


def _active_tasks_brief() -> str:
    lines: list[str] = []
    for bucket in ("inprogress", "review"):
        bdir = TASKS_DIR / bucket
        if not bdir.exists():
            continue
        items = []
        for p in sorted(bdir.rglob("*.json"))[:10]:
            try:
                data = json.loads(p.read_text(encoding="utf-8"))
                tid = data.get("id") or p.stem
                title = data.get("title") or ""
                prio = data.get("priority") or ""
                items.append(f"  - [{prio}] {tid}: {title}")
            except Exception:
                continue
        if items:
            lines.append(f"{bucket.upper()} ({len(items)}):")
            lines.extend(items)
    if not lines:
        return ""
    return "[viwo turn-0 briefing] Active TaskWeave cards:\n" + "\n".join(lines)


def _run_matching_pytest(edited_path: str) -> None:
    p = Path(edited_path)
    try:
        rel = p.resolve().relative_to(REPO_ROOT.resolve())
    except Exception:
        return
    parts = [part.lower() for part in rel.parts]
    if not parts or parts[0] != "engine" or p.suffix.lower() != ".py":
        return

    tests_dir = REPO_ROOT / "tests"
    if not tests_dir.exists():
        return
    stem = p.stem
    matches = sorted(tests_dir.glob(f"test_*{stem}*.py"))[:3]
    if not matches:
        return

    cmd = ["python", "-m", "pytest", "-q", "--tb=short", *[str(m) for m in matches]]
    try:
        res = subprocess.run(cmd, cwd=str(REPO_ROOT), capture_output=True, text=True, timeout=20)
    except Exception:
        return

    if res.returncode != 0:
        tail = (res.stdout + "\n" + res.stderr).strip()[-1500:]
        FAIL_MARKER.write_text(
            f"[viwo auto-test FAILED after editing {rel}]\nCommand: {' '.join(cmd)}\n\n{tail}",
            encoding="utf-8",
        )
    else:
        FAIL_MARKER.unlink(missing_ok=True)


def main() -> int:
    try:
        raw = sys.stdin.read().lstrip("\ufeff").strip()
        payload = json.loads(raw) if raw else {}
    except Exception:
        print("{}")
        return 0

    event = payload.get("hookEventName", "")

    if event == "SessionStart":
        brief = _active_tasks_brief()
        if brief:
            print(json.dumps({"injectSteps": [{"systemMessage": {"systemMessage": brief}}]}))
        else:
            print("{}")
        return 0

    if event == "PostToolUse":
        tool = payload.get("toolCall") or {}
        args = tool.get("args") or {}
        target = str(args.get("Path") or "")
        if target:
            _run_matching_pytest(target)
        print("{}")
        return 0

    if event == "PostInvocation":
        if FAIL_MARKER.exists():
            msg = FAIL_MARKER.read_text(encoding="utf-8", errors="replace")
            FAIL_MARKER.unlink(missing_ok=True)
            print(json.dumps({
                "injectSteps": [{"systemMessage": {"systemMessage": msg}}],
                "terminationBehavior": "force_continue",
            }))
            return 0
        print("{}")
        return 0

    print("{}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
