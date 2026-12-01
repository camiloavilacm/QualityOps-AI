#!/usr/bin/env python3
"""Write the deliberately small public CI summary artifact."""

from __future__ import annotations

import json
import os
import re
import sys
from datetime import datetime, timezone


def parse_time(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


def merge_test_counts() -> dict[str, int] | None:
    total = {"passed": 0, "failed": 0, "skipped": 0, "total": 0}
    sources = 0
    for name in ("COUNTS_PYTHON", "COUNTS_E2E", "COUNTS_WEBMCP"):
        encoded = os.environ.get(name, "")
        if not encoded:
            continue
        counts = json.loads(encoded)
        keys = ("passed", "failed", "skipped", "total")
        if (not isinstance(counts, dict) or
                any(type(counts.get(key)) is not int or counts[key] < 0 for key in keys) or
                counts["passed"] + counts["failed"] + counts["skipped"] != counts["total"]):
            raise ValueError("Malformed job test counts")
        for key in keys:
            total[key] += counts[key]
        sources += 1
    return total if sources else None


def main() -> int:
    run_id = int(os.environ["GITHUB_RUN_ID"])
    commit_sha = os.environ.get("CI_COMMIT_SHA", "")
    if not re.fullmatch(r"[0-9a-f]{40}", commit_sha):
        print("Expected workflow commit revision was unavailable or malformed.", file=sys.stderr)
        return 1
    started = os.environ["RUN_STARTED_AT"]
    completed = datetime.now(timezone.utc).isoformat(timespec="seconds").replace("+00:00", "Z")
    required_jobs = {
        "python-contracts-and-eval": os.environ["JOB_PYTHON"],
        "frontend-e2e": os.environ["JOB_E2E"],
        "frontend-webmcp": os.environ["JOB_WEBMCP"],
    }
    allowed = {"success", "failure", "cancelled", "skipped"}
    if any(status not in allowed for status in required_jobs.values()):
        print("Unexpected required job result.", file=sys.stderr)
        return 1
    conclusion = "success" if all(status == "success" for status in required_jobs.values()) else "failure"
    if any(status == "cancelled" for status in required_jobs.values()):
        conclusion = "cancelled"
    try:
        duration = max(0, int((parse_time(completed) - parse_time(started)).total_seconds()))
        test_counts = merge_test_counts()
    except (TypeError, ValueError):
        print("Workflow metadata or test counts were unavailable or malformed.", file=sys.stderr)
        return 1

    # No logs, traces, test names, fixture data, or evaluation labels are copied here.
    summary = {
        "run_id": run_id,
        "commit_sha": commit_sha,
        "run_started_at": started,
        "completed_at": completed,
        "duration_seconds": duration,
        "conclusion": conclusion,
        "required_jobs": required_jobs,
        "test_counts": test_counts,
        "test_count_scope": "Python unittest, Node test, and Playwright test cases",
    }
    os.makedirs("summary", exist_ok=True)
    with open("summary/summary.json", "w", encoding="utf-8") as artifact:
        json.dump(summary, artifact, sort_keys=True, separators=(",", ":"))
        artifact.write("\n")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
