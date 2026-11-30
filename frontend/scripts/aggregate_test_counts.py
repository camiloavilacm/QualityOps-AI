#!/usr/bin/env python3
"""Aggregate bounded unittest, Node/JUnit, and Playwright summaries."""

from __future__ import annotations

import argparse
import json
import os
import sys
import xml.etree.ElementTree as ET
from pathlib import Path


def add_counts(total: dict[str, int], counts: dict) -> None:
    keys = ("passed", "failed", "skipped", "total")
    if not isinstance(counts, dict) or any(type(counts.get(key)) is not int or counts[key] < 0 for key in keys):
        raise ValueError("Malformed test count report")
    if counts["passed"] + counts["failed"] + counts["skipped"] != counts["total"]:
        raise ValueError("Test count totals do not reconcile")
    for key in keys:
        total[key] += counts[key]


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--counts-dir", action="append", default=[])
    parser.add_argument("--count-file", action="append", default=[])
    parser.add_argument("--playwright-report", action="append", default=[])
    parser.add_argument("--junit-report", action="append", default=[])
    parser.add_argument("--summary-counts", action="append", default=[])
    parser.add_argument("--output-file")
    parser.add_argument("--delete-junit-reports", action="store_true")
    args = parser.parse_args()
    total = {"passed": 0, "failed": 0, "skipped": 0, "total": 0}
    sources = 0
    try:
        for count_file in args.count_file:
            path = Path(count_file)
            if not path.exists():
                continue
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 1024 * 1024:
                raise ValueError("Unsafe or oversized test count file")
            counts = json.loads(path.read_text(encoding="utf-8"))
            if counts is None:
                continue
            add_counts(total, counts)
            sources += 1
        for directory in args.counts_dir:
            for path in sorted(Path(directory).glob("*.json")):
                if path.is_symlink() or not path.is_file() or path.stat().st_size > 1024 * 1024:
                    raise ValueError("Unsafe or oversized test count file")
                counts = json.loads(path.read_text(encoding="utf-8"))
                if counts is None:
                    continue
                add_counts(total, counts)
                sources += 1
        for report_path in args.playwright_report:
            path = Path(report_path)
            if not path.exists():
                continue
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 8 * 1024 * 1024:
                raise ValueError("Unsafe or oversized Playwright report")
            report = json.loads(path.read_text(encoding="utf-8"))
            stats = report.get("stats") if isinstance(report, dict) else None
            if not isinstance(stats, dict):
                raise ValueError("Malformed Playwright report")
            passed = stats.get("expected")
            failed = stats.get("unexpected")
            skipped = stats.get("skipped")
            flaky = stats.get("flaky", 0)
            if any(type(value) is not int or value < 0 for value in (passed, failed, skipped, flaky)):
                raise ValueError("Malformed Playwright test statistics")
            add_counts(total, {"passed": passed + flaky, "failed": failed, "skipped": skipped,
                               "total": passed + failed + skipped + flaky})
            sources += 1
        for summary_path in args.summary_counts:
            path = Path(summary_path)
            if not path.exists():
                continue
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 8 * 1024 * 1024:
                raise ValueError("Unsafe or oversized verifier summary")
            summary = json.loads(path.read_text(encoding="utf-8"))
            counts = summary.get("test_counts") if isinstance(summary, dict) else None
            if counts is not None:
                add_counts(total, counts)
                sources += 1
        for report_path in args.junit_report:
            path = Path(report_path)
            if not path.exists():
                continue
            if path.is_symlink() or not path.is_file() or path.stat().st_size > 8 * 1024 * 1024:
                raise ValueError("Unsafe or oversized JUnit report")
            root = ET.fromstring(path.read_bytes())
            cases = root.findall(".//testcase")
            failed = sum(case.find("failure") is not None or case.find("error") is not None for case in cases)
            skipped = sum(case.find("skipped") is not None for case in cases)
            total_cases = len(cases)
            add_counts(total, {"passed": total_cases - failed - skipped, "failed": failed,
                               "skipped": skipped, "total": total_cases})
            sources += 1
            if args.delete_junit_reports:
                path.unlink()
        encoded = json.dumps(total, sort_keys=True, separators=(",", ":")) if sources else ""
        output = os.environ.get("GITHUB_OUTPUT")
        if output:
            with open(output, "a", encoding="utf-8") as stream:
                stream.write(f"counts={encoded}\n")
        if args.output_file:
            output_path = Path(args.output_file)
            output_path.parent.mkdir(parents=True, exist_ok=True)
            output_path.write_text(json.dumps(total if sources else None, sort_keys=True) + "\n", encoding="utf-8")
        print(encoded or "Test counts unavailable: no runner reports were produced.")
        return 0
    except (OSError, ValueError, ET.ParseError, json.JSONDecodeError) as error:
        if args.delete_junit_reports:
            for report_path in args.junit_report:
                path = Path(report_path)
                try:
                    if path.is_symlink() or path.is_file():
                        path.unlink()
                except OSError:
                    pass
        print(f"Unable to aggregate test counts: {error}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
