import importlib.util
import io
import json
import unittest
import zipfile
from pathlib import Path

MODULE = Path(__file__).with_name("collect_test_history.py")
spec = importlib.util.spec_from_file_location("collect_test_history", MODULE)
collector = importlib.util.module_from_spec(spec)
spec.loader.exec_module(collector)


class TestHistoryArtifactTests(unittest.TestCase):
    def setUp(self):
        self.sha = "a" * 40
        policy = json.loads((MODULE.parents[1] / "harness/pr-verification-policy.json").read_text())
        tests = []
        for project in ("chromium", "chromium-webmcp"):
            for item in policy["projects"][project]:
                tests.append({
                    "test_id": item["id"],
                    "name": item["titles"][-1],
                    "project": project,
                    "suite": item["file"],
                    "status": "passed",
                    "duration_ms": 123,
                    "retry_count": 0,
                    "attempt_statuses": ["passed"],
                    "run_id": "12345",
                    "run_attempt": 2,
                })
        self.data = {
            "schema_version": "1.0",
            "generated_at": "2026-01-02T03:04:05Z",
            "runs": [{
                "run_id": "12345", "run_attempt": 2, "commit_sha": self.sha,
                "started_at": "2026-01-02T03:04:05Z", "conclusion": "success",
                "counts": {"passed": len(tests), "failed": 0, "skipped": 0, "missing": 0,
                           "total": len(tests)},
            }],
            "tests": tests,
        }
        self.run = {"id": 12345, "run_attempt": 2, "head_sha": self.sha,
                    "created_at": "2026-01-02T03:04:05Z", "run_started_at": "2026-01-02T03:04:05Z"}

    def zip_data(self, data=None, entry="test-history.json"):
        output = io.BytesIO()
        with zipfile.ZipFile(output, "w", zipfile.ZIP_DEFLATED) as archive:
            archive.writestr(entry, json.dumps(self.data if data is None else data))
        return output.getvalue()

    def test_accepts_exact_allowlisted_sanitized_history(self):
        result = collector.safe_history_from_zip(self.zip_data(), self.run)
        self.assertEqual(len(result["tests"]), len(self.data["tests"]))
        self.assertNotIn("attachments", json.dumps(result))

    def test_public_snapshot_uses_the_dashboard_wire_version(self):
        output = collector.public_snapshot([], [], 90, 2, "2026-01-02T03:04:05Z")
        self.assertEqual(output["schema_version"], "qualityops-test-history/1")
        self.assertEqual(output["generated_at"], "2026-01-02T03:04:05Z")
        self.assertEqual(output["runs_without_history_artifacts"], 2)

    def test_rejects_mismatched_commit_sha(self):
        data = json.loads(json.dumps(self.data))
        data["runs"][0]["commit_sha"] = "b" * 40
        with self.assertRaisesRegex(RuntimeError, "identity does not match"):
            collector.safe_history_from_zip(self.zip_data(data), self.run)

    def test_rejects_unexpected_public_fields(self):
        data = json.loads(json.dumps(self.data))
        data["tests"][0]["failure_message"] = "must not be public"
        with self.assertRaisesRegex(RuntimeError, "unexpected shape"):
            collector.safe_history_from_zip(self.zip_data(data), self.run)

    def test_rejects_unexpected_zip_paths(self):
        with self.assertRaisesRegex(RuntimeError, "no supported test reports"):
            collector.safe_history_from_zip(self.zip_data(entry="../test-history.json"), self.run)

    def test_backfills_only_allowlisted_outcomes_from_recent_stage4_artifacts(self):
        policy = json.loads((MODULE.parents[1] / "harness/pr-verification-policy.json").read_text())
        root_suite = {"title": "root", "file": "/repo/frontend/tests", "suites": [], "specs": []}
        for item in policy["projects"]["chromium"]:
            parent = root_suite
            for title in item["titles"][:-1]:
                child = next((row for row in parent["suites"] if row["title"] == title), None)
                if child is None:
                    child = {"title": title, "suites": [], "specs": []}
                    parent["suites"].append(child)
                parent = child
            parent["specs"].append({
                "title": item["titles"][-1],
                "file": f"/repo/frontend/tests/{item['file']}",
                "tests": [{"projectName": "chromium", "results": [
                    {"status": "failed", "duration": 10}, {"status": "passed", "duration": 12}],
                    "status": "expected"}],
            })
        archive = self.zip_data({"errors": [], "suites": [root_suite]}, "container/e2e/report.json")
        result = collector.safe_history_from_zip(archive, self.run)
        self.assertEqual(len(result["tests"]), len(policy["projects"]["chromium"]))
        retried = next(row for row in result["tests"] if row["test_id"] == "DASH-001")
        self.assertEqual(retried["status"], "passed")
        self.assertEqual(retried["attempt_statuses"], ["failed", "passed"])
        self.assertEqual(retried["retry_count"], 1)
        self.assertEqual(result["run"]["conclusion"], "incomplete")
        self.assertEqual(result["run"]["counts"]["missing"], 0)
        self.assertEqual(result["run"]["counts"]["total"], len(policy["projects"]["chromium"]))


if __name__ == "__main__":
    unittest.main()
