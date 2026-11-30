#!/usr/bin/env python3
"""Run unittest selections and write aggregate counts without test names."""

from __future__ import annotations

import json
import os
import sys
import unittest
from pathlib import Path


class CountResult(unittest.TextTestResult):
    def __init__(self, *args, count_path: Path, **kwargs):
        super().__init__(*args, **kwargs)
        self.count_path = count_path

    def stopTestRun(self):
        super().stopTestRun()
        is_case = lambda test: isinstance(test, unittest.case.TestCase)
        failed_ids = {test.id() for test, _ in [*self.failures, *self.errors] if is_case(test)}
        failed_ids.update(test.id() for test in self.unexpectedSuccesses if is_case(test))
        skipped_ids = {test.id() for test, _ in self.skipped if is_case(test)}
        skipped_ids.update(test.id() for test, _ in self.expectedFailures if is_case(test))
        skipped_ids -= failed_ids
        failed = len(failed_ids)
        skipped = len(skipped_ids)
        counts = {
            "passed": max(0, self.testsRun - failed - skipped),
            "failed": failed,
            "skipped": skipped,
            "total": self.testsRun,
        }
        self.count_path.parent.mkdir(parents=True, exist_ok=True)
        self.count_path.write_text(json.dumps(counts, sort_keys=True) + "\n", encoding="utf-8")


class CountRunner(unittest.TextTestRunner):
    def __init__(self, *args, count_path: Path, **kwargs):
        super().__init__(*args, **kwargs)
        self.count_path = count_path

    def _makeResult(self):
        return CountResult(self.stream, self.descriptions, self.verbosity, count_path=self.count_path)


def parse_selection(args: list[str]) -> tuple[unittest.TestSuite, int]:
    loader = unittest.TestLoader()
    verbosity = 1
    if args and args[0] == "discover":
        start = "."
        pattern = "test*.py"
        top = None
        index = 1
        while index < len(args):
            value = args[index]
            if value in {"-v", "--verbose"}:
                verbosity = 2
                index += 1
            elif value in {"-q", "--quiet"}:
                verbosity = 0
                index += 1
            elif value in {"-s", "--start-directory", "-p", "--pattern", "-t", "--top-level-directory"}:
                if index + 1 >= len(args):
                    raise ValueError(f"Missing value for {value}")
                item = args[index + 1]
                if value in {"-s", "--start-directory"}:
                    start = item
                elif value in {"-p", "--pattern"}:
                    pattern = item
                else:
                    top = item
                index += 2
            else:
                raise ValueError("Unsupported unittest discovery option")
        return loader.discover(start, pattern, top), verbosity

    names = []
    for value in args:
        if value in {"-v", "--verbose"}:
            verbosity = 2
        elif value in {"-q", "--quiet"}:
            verbosity = 0
        elif value.startswith("-"):
            raise ValueError("Unsupported unittest option")
        else:
            if value.endswith(".py"):
                value = value[:-3].replace("/", ".")
            names.append(value)
    if not names:
        raise ValueError("At least one test module is required")
    return loader.loadTestsFromNames(names), verbosity


def main() -> int:
    try:
        if len(sys.argv) < 3 or sys.argv[1] != "--count-file":
            raise ValueError("Usage: run_counted_unittest.py --count-file PATH unittest arguments...")
        count_path = Path(sys.argv[2])
        suite, verbosity = parse_selection(sys.argv[3:])
        result = CountRunner(verbosity=verbosity, count_path=count_path).run(suite)
        return 0 if result.wasSuccessful() else 1
    except (OSError, ValueError, ImportError) as error:
        print(f"Counted unittest runner failed: {error}", file=sys.stderr)
        return 2


if __name__ == "__main__":
    # Match `python -m unittest` import behavior for invocations from a subdirectory.
    sys.path.insert(0, os.getcwd())
    raise SystemExit(main())
