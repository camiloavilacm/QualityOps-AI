import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[2]
RUNNER = ROOT / "frontend/scripts/run_counted_unittest.py"
AGGREGATOR = ROOT / "frontend/scripts/aggregate_test_counts.py"
CI_SUMMARY = ROOT / "frontend/scripts/create_ci_summary.py"


class CiTestCountingTests(unittest.TestCase):
    def test_summary_uses_expected_pr_head_sha_not_synthetic_github_sha(self):
        head_sha = "a" * 40
        synthetic_merge_sha = "f" * 40
        counts = {
            "COUNTS_PYTHON": {"passed": 2, "failed": 0, "skipped": 0, "total": 2},
            "COUNTS_E2E": {"passed": 3, "failed": 1, "skipped": 0, "total": 4},
            "COUNTS_WEBMCP": {"passed": 1, "failed": 0, "skipped": 1, "total": 2},
        }
        with tempfile.TemporaryDirectory() as temporary:
            env = {
                **os.environ,
                "GITHUB_RUN_ID": "12345",
                "GITHUB_SHA": synthetic_merge_sha,
                "CI_COMMIT_SHA": head_sha,
                "RUN_STARTED_AT": "2026-11-30T10:00:00Z",
                "JOB_PYTHON": "success",
                "JOB_E2E": "failure",
                "JOB_WEBMCP": "success",
                **{name: json.dumps(value) for name, value in counts.items()},
            }
            subprocess.run([sys.executable, str(CI_SUMMARY)], cwd=temporary, env=env, check=True)
            summary = json.loads((Path(temporary) / "summary/summary.json").read_text())

        self.assertEqual(summary["commit_sha"], head_sha)
        self.assertNotEqual(summary["commit_sha"], synthetic_merge_sha)
        self.assertEqual(summary["test_counts"], {"passed": 6, "failed": 1, "skipped": 1, "total": 8})

    def test_unittest_runner_records_only_aggregate_outcomes(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "sample_tests.py").write_text(
                "import unittest\n"
                "class Cases(unittest.TestCase):\n"
                " def test_pass(self): self.assertTrue(True)\n"
                " def test_fail(self): self.assertTrue(False)\n"
                " @unittest.skip('fixture')\n"
                " def test_skip(self): pass\n",
                encoding="utf-8",
            )
            counts_path = root / "counts.json"
            result = subprocess.run(
                [sys.executable, str(RUNNER), "--count-file", str(counts_path), "sample_tests"],
                cwd=root,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(counts_path.read_text()),
                             {"passed": 1, "failed": 1, "skipped": 1, "total": 3})

    def test_unittest_class_setup_error_does_not_invent_a_case(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / "setup_error.py").write_text(
                "import unittest\n"
                "class Cases(unittest.TestCase):\n"
                " @classmethod\n"
                " def setUpClass(cls): raise RuntimeError('fixture unavailable')\n"
                " def test_not_reached(self): pass\n",
                encoding="utf-8",
            )
            counts_path = root / "counts.json"
            result = subprocess.run(
                [sys.executable, str(RUNNER), "--count-file", str(counts_path), "setup_error"],
                cwd=root,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                check=False,
            )
            self.assertEqual(result.returncode, 1)
            self.assertEqual(json.loads(counts_path.read_text()),
                             {"passed": 0, "failed": 0, "skipped": 0, "total": 0})

    def test_aggregator_combines_unittest_and_playwright_reports(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            counts_dir = root / "counts"
            counts_dir.mkdir()
            (counts_dir / "python.json").write_text(
                json.dumps({"passed": 2, "failed": 1, "skipped": 0, "total": 3}),
                encoding="utf-8",
            )
            report = root / "playwright.json"
            report.write_text(json.dumps({"stats": {
                "expected": 4, "unexpected": 1, "skipped": 2, "flaky": 0,
            }}), encoding="utf-8")
            junit = root / "node-tests.xml"
            junit.write_text(
                '<testsuites><testsuite tests="3">'
                '<testcase name="one"/><testcase name="two"/>'
                '<testcase name="three"><skipped/></testcase>'
                '</testsuite></testsuites>',
                encoding="utf-8",
            )
            verifier_summary = root / "verifier-summary.json"
            verifier_summary.write_text(json.dumps({"test_counts": {
                "passed": 1, "failed": 0, "skipped": 0, "total": 1,
            }}), encoding="utf-8")
            output = root / "github-output"
            env = {**os.environ, "GITHUB_OUTPUT": str(output)}
            sanitized_summary = root / "publication/container/test-counts/summary.json"
            subprocess.run(
                [sys.executable, str(AGGREGATOR), "--counts-dir", str(counts_dir),
                 "--playwright-report", str(report), "--junit-report", str(junit),
                 "--summary-counts", str(verifier_summary),
                 "--delete-junit-reports", "--output-file", str(sanitized_summary)],
                check=True,
                env=env,
                stdout=subprocess.DEVNULL,
            )
            expected = {"passed": 9, "failed": 2, "skipped": 3, "total": 14}
            self.assertEqual(json.loads(output.read_text().split("=", 1)[1]), expected)
            self.assertEqual(json.loads(sanitized_summary.read_text()), expected)
            self.assertFalse(junit.exists(), "Raw test names must not remain in the published artifact tree")

    def test_aggregator_leaves_counts_unavailable_when_no_runner_report_exists(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            output = root / "github-output"
            empty_summary = root / "empty.json"
            empty_summary.write_text("null\n", encoding="utf-8")
            env = {**os.environ, "GITHUB_OUTPUT": str(output)}
            subprocess.run(
                [sys.executable, str(AGGREGATOR), "--counts-dir", str(root / "missing"),
                 "--playwright-report", str(root / "missing-report.json"),
                 "--count-file", str(empty_summary)],
                check=True,
                env=env,
                stdout=subprocess.DEVNULL,
            )
            self.assertEqual(output.read_text(), "counts=\n")


if __name__ == "__main__":
    unittest.main()
