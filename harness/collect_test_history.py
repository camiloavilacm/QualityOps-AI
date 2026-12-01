"""Collect only sanitized main-branch Playwright history for the static dashboard."""
import argparse
import datetime as dt
import io
import json
import os
import re
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
REPO = "camiloavilacm/QualityOps-AI"
PUBLIC_SCHEMA_VERSION = "qualityops-test-history/1"
API = "https://api.github.com"
MAX_RUNS = 300
MAX_JSON = 5 * 1024 * 1024
MAX_ZIP = 24 * 1024 * 1024
SHA_RE = re.compile(r"^[0-9a-f]{40}$")


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def api_json(url, token):
    request = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "qualityops-test-history-collector",
    })
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            data = response.read(MAX_JSON + 1)
    except Exception:
        raise RuntimeError("GitHub Actions API request failed") from None
    if len(data) > MAX_JSON:
        raise RuntimeError("GitHub Actions API response exceeded its size limit")
    try:
        return json.loads(data)
    except (UnicodeDecodeError, json.JSONDecodeError):
        raise RuntimeError("GitHub Actions API returned invalid JSON") from None


def artifact_zip(url, token):
    parsed_api_url = urllib.parse.urlsplit(url)
    if (parsed_api_url.scheme != "https" or parsed_api_url.hostname != "api.github.com" or
            parsed_api_url.username or parsed_api_url.password or
            not re.fullmatch(r"/repos/camiloavilacm/QualityOps-AI/actions/artifacts/\d+/zip", parsed_api_url.path) or
            parsed_api_url.query):
        raise RuntimeError("GitHub returned an invalid artifact API URL")
    request = urllib.request.Request(url, headers={
        "Accept": "application/vnd.github+json",
        "Authorization": f"Bearer {token}",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "qualityops-test-history-collector",
    })
    opener = urllib.request.build_opener(NoRedirect)
    try:
        opener.open(request, timeout=30)
        raise RuntimeError("artifact download unexpectedly skipped its redirect")
    except urllib.error.HTTPError as response:
        if response.code != 302:
            raise RuntimeError("GitHub artifact download request failed") from None
        location = response.headers.get("Location", "")
        response.close()
    parsed_location = urllib.parse.urlsplit(location)
    if (parsed_location.scheme != "https" or not parsed_location.hostname or parsed_location.username or
            parsed_location.password or len(location) > 8192):
        raise RuntimeError("GitHub returned an invalid artifact download URL")
    try:
        with urllib.request.urlopen(location, timeout=60) as response:
            body = response.read(MAX_ZIP + 1)
    except Exception:
        raise RuntimeError("artifact file download failed") from None
    if len(body) > MAX_ZIP:
        raise RuntimeError("artifact exceeded its download size limit")
    return body


def safe_history_from_zip(body, expected_run):
    try:
        archive = zipfile.ZipFile(io.BytesIO(body))
    except zipfile.BadZipFile:
        raise RuntimeError("workflow artifact is not a valid ZIP") from None
    items = archive.infolist()
    if len(items) > 2000 or sum(item.file_size for item in items) > 64 * 1024 * 1024:
        raise RuntimeError("workflow artifact contains too many or oversized entries")
    matching = [item for item in items if item.filename == "test-history.json"]
    if matching:
        if len(matching) != 1 or matching[0].file_size > MAX_JSON or matching[0].is_dir():
            raise RuntimeError("test-history artifact has an unexpected file layout")
        raw = archive.read(matching[0])
        try:
            data = json.loads(raw)
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise RuntimeError("test-history artifact contains invalid JSON") from None
        return validate_history(data, expected_run)
    return history_from_legacy_stage4_archive(archive, expected_run)


def load_policy():
    policy = json.loads((ROOT / "harness/pr-verification-policy.json").read_text())
    return {project: {json.dumps((item["file"], item["titles"])): item
                      for item in policy["projects"][project]}
            for project in ("chromium", "chromium-webmcp")}


def walk_playwright_tests(report):
    output = []

    def visit(suites, titles=(), current_file=""):
        for suite in suites:
            next_file = suite.get("file") or current_file
            next_titles = tuple(titles) if suite.get("file") and not current_file else (*titles, suite.get("title"))
            for spec in suite.get("specs", []):
                full_path = (spec.get("file") or next_file or "").replace("\\", "/")
                test_file = "tests/" + re.sub(r"^.*\/tests\/|^tests\/", "", full_path)
                for test in spec.get("tests", []):
                    output.append((test_file, (*next_titles, spec.get("title")), test))
            visit(suite.get("suites", []), next_titles, next_file)

    if not isinstance(report, dict) or not isinstance(report.get("suites"), list):
        raise RuntimeError("retained Playwright report has an invalid shape")
    visit(report["suites"])
    return output


def history_from_legacy_stage4_archive(archive, expected_run):
    """Backfill only the allowlisted test names/statuses from seven-day Stage 4 artifacts."""
    expected_projects = load_policy()
    exact_paths = {"container/e2e/report.json": "chromium",
                   "container/webmcp/report.json": "chromium-webmcp"}
    members = {item.filename: item for item in archive.infolist()}
    reports = {}
    for member_path, project in exact_paths.items():
        item = members.get(member_path)
        if item is None:
            continue
        if item.is_dir() or item.file_size > MAX_JSON:
            raise RuntimeError("retained Stage 4 report exceeded its size limit")
        try:
            reports[project] = json.loads(archive.read(item))
        except (UnicodeDecodeError, json.JSONDecodeError):
            raise RuntimeError("retained Stage 4 report contains invalid JSON") from None

    tests = []
    incomplete = False
    for project, contracted in expected_projects.items():
        report = reports.get(project)
        report_by_identity = {}
        if report is not None:
            if not isinstance(report.get("errors"), list):
                raise RuntimeError("retained Playwright report is invalid")
            incomplete |= bool(report["errors"])
            for file, titles, test in walk_playwright_tests(report):
                if test.get("projectName") != project:
                    continue
                identity = json.dumps((file, list(titles)))
                if identity not in contracted or identity in report_by_identity:
                    raise RuntimeError("retained Playwright report has an unexpected test identity")
                report_by_identity[identity] = test
        else:
            incomplete = True

        for identity, entry in contracted.items():
            test = report_by_identity.get(identity)
            if test is None:
                # Legacy artifacts predate this test inventory. Absence can mean
                # the test was added later, so don't invent an outcome.
                continue
            attempts = test.get("results")
            if not isinstance(attempts, list):
                raise RuntimeError("retained Playwright attempts are invalid")
            attempt_statuses = []
            for attempt in attempts:
                outcome = attempt.get("status")
                if outcome not in {"passed", "failed", "skipped", "timedOut", "interrupted"}:
                    raise RuntimeError("retained Playwright status is invalid")
                attempt_statuses.append(outcome)
            if attempts:
                status = attempt_statuses[-1]
                duration = attempts[-1].get("duration")
                if type(duration) is not int or duration < 0:
                    raise RuntimeError("retained Playwright duration is invalid")
            else:
                status, duration = "missing", 0
                incomplete = True
            tests.append({
                "test_id": entry["id"], "name": entry["titles"][-1],
                "project": project, "suite": entry["file"], "status": status,
                "duration_ms": duration, "retry_count": max(0, len(attempt_statuses) - 1),
                "attempt_statuses": attempt_statuses,
                "run_id": str(expected_run["id"]), "run_attempt": int(expected_run["run_attempt"]),
            })

    if not reports or not tests:
        raise RuntimeError("retained Stage 4 artifact contains no supported test reports")
    counts = {"passed": 0, "failed": 0, "skipped": 0, "missing": 0, "total": len(tests)}
    for test in tests:
        status = test["status"]
        if status == "missing":
            counts["missing"] += 1
        else:
            counts["passed" if status == "passed" else "skipped" if status == "skipped" else "failed"] += 1
    started = expected_run.get("run_started_at") or expected_run["created_at"]
    conclusion = "incomplete" if incomplete else "failure" if counts["failed"] else "success"
    run = {"run_id": str(expected_run["id"]), "run_attempt": int(expected_run["run_attempt"]),
           "commit_sha": expected_run["head_sha"], "started_at": started,
           "conclusion": conclusion, "counts": counts}
    return {"run": run, "tests": tests}


def validate_history(data, expected_run):
    if not isinstance(data, dict) or data.get("schema_version") != "1.0":
        raise RuntimeError("test-history artifact has an unsupported schema")
    if set(data) != {"schema_version", "generated_at", "runs", "tests"}:
        raise RuntimeError("test-history artifact contains unexpected fields")
    if not isinstance(data["runs"], list) or len(data["runs"]) != 1 or not isinstance(data["tests"], list):
        raise RuntimeError("test-history artifact must contain exactly one run")
    run = data["runs"][0]
    if not isinstance(run, dict) or set(run) != {"run_id", "run_attempt", "commit_sha", "started_at", "conclusion", "counts"}:
        raise RuntimeError("test-history run has an unexpected shape")
    if (str(expected_run["id"]) != run["run_id"] or int(expected_run["run_attempt"]) != run["run_attempt"] or
            expected_run["head_sha"] != run["commit_sha"] or not SHA_RE.fullmatch(run["commit_sha"])):
        raise RuntimeError("test-history run identity does not match GitHub metadata")
    try:
        dt.datetime.fromisoformat(run["started_at"].replace("Z", "+00:00"))
        dt.datetime.fromisoformat(data["generated_at"].replace("Z", "+00:00"))
    except (AttributeError, TypeError, ValueError):
        raise RuntimeError("test-history timestamps are invalid") from None
    if run["conclusion"] not in {"success", "failure", "incomplete"}:
        raise RuntimeError("test-history run conclusion is invalid")
    if not isinstance(run["counts"], dict) or set(run["counts"]) != {
        "passed", "failed", "skipped", "missing", "total"
    } or any(type(value) is not int or value < 0 for value in run["counts"].values()):
        raise RuntimeError("test-history counts are invalid")

    policy = json.loads((ROOT / "harness/pr-verification-policy.json").read_text())
    expected_tests = {}
    for project in ("chromium", "chromium-webmcp"):
        for item in policy["projects"][project]:
            expected_tests[item["id"]] = {
                "name": item["titles"][-1],
                "project": project,
                "suite": item["file"],
            }
    if len(data["tests"]) != len(expected_tests):
        raise RuntimeError("test-history artifact has an incomplete test inventory")
    seen = set()
    safe_tests = []
    required = {"test_id", "name", "project", "suite", "status", "duration_ms", "retry_count",
                "attempt_statuses", "run_id", "run_attempt"}
    statuses = {"passed", "failed", "skipped", "timedOut", "interrupted", "missing"}
    attempts = statuses - {"missing"}
    for item in data["tests"]:
        if not isinstance(item, dict) or set(item) != required:
            raise RuntimeError("test-history test row has an unexpected shape")
        test_id = item["test_id"]
        allowed = expected_tests.get(test_id)
        if (allowed is None or test_id in seen or any(item[key] != value for key, value in allowed.items()) or
                item["status"] not in statuses or type(item["duration_ms"]) is not int or item["duration_ms"] < 0 or
                type(item["retry_count"]) is not int or item["retry_count"] < 0 or
                not isinstance(item["attempt_statuses"], list) or
                any(status not in attempts for status in item["attempt_statuses"]) or
                item["retry_count"] != max(0, len(item["attempt_statuses"]) - 1) or
                (item["status"] == "missing" and item["attempt_statuses"]) or
                (item["attempt_statuses"] and item["attempt_statuses"][-1] != item["status"]) or
                item["run_id"] != run["run_id"] or item["run_attempt"] != run["run_attempt"]):
            raise RuntimeError("test-history row failed identity or value validation")
        seen.add(test_id)
        safe_tests.append({key: item[key] for key in required})
    if seen != set(expected_tests):
        raise RuntimeError("test-history artifact omitted a contracted test identity")
    actual_counts = {"passed": 0, "failed": 0, "skipped": 0, "missing": 0, "total": len(safe_tests)}
    for item in safe_tests:
        if item["status"] == "missing":
            actual_counts["missing"] += 1
        else:
            bucket = item["status"] if item["status"] in {"passed", "skipped"} else "failed"
            actual_counts[bucket] += 1
    if run["counts"] != actual_counts:
        raise RuntimeError("test-history counts do not match test outcome rows")
    expected_conclusion = "incomplete" if actual_counts["missing"] else "failure" if actual_counts["failed"] else "success"
    if run["conclusion"] != expected_conclusion:
        raise RuntimeError("test-history conclusion does not match test outcomes")
    return {"run": run, "tests": safe_tests}


def public_snapshot(history_runs, history_tests, history_window_days, runs_without_history_artifacts,
                    generated_at=None):
    if generated_at is None:
        generated_at = dt.datetime.now(dt.timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "schema_version": PUBLIC_SCHEMA_VERSION,
        "generated_at": generated_at,
        "runs": history_runs,
        "tests": history_tests,
        "history_window_days": history_window_days,
        "runs_without_history_artifacts": runs_without_history_artifacts,
    }


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--days", type=int, default=90)
    args = parser.parse_args()
    token = os.environ.get("GITHUB_TOKEN")
    repo = os.environ.get("GITHUB_REPOSITORY")
    if not token:
        raise RuntimeError("GITHUB_TOKEN is required for Actions artifact reads")
    if repo != REPO or not 1 <= args.days <= 90:
        raise RuntimeError("repository or history window is outside the configured boundary")
    cutoff = dt.datetime.now(dt.timezone.utc) - dt.timedelta(days=args.days)
    encoded_repo = urllib.parse.quote(REPO, safe="/")
    page = 1
    workflow_runs = []
    while page <= 4 and len(workflow_runs) < MAX_RUNS:
        url = f"{API}/repos/{encoded_repo}/actions/workflows/ci.yml/runs?branch=main&event=push&status=completed&per_page=100&page={page}"
        payload = api_json(url, token)
        rows = payload.get("workflow_runs") if isinstance(payload, dict) else None
        if not isinstance(rows, list):
            raise RuntimeError("GitHub workflow-runs response has an invalid shape")
        if not rows:
            break
        for run in rows:
            try:
                created = dt.datetime.fromisoformat(run["created_at"].replace("Z", "+00:00"))
            except (KeyError, ValueError, TypeError):
                raise RuntimeError("GitHub workflow run timestamp is invalid") from None
            if created < cutoff:
                page = 5
                break
            if (run.get("head_branch") == "main" and run.get("event") == "push" and
                    isinstance(run.get("id"), int) and run["id"] > 0 and
                    SHA_RE.fullmatch(run.get("head_sha", "")) and
                    isinstance(run.get("run_attempt"), int) and run["run_attempt"] > 0):
                workflow_runs.append(run)
                if len(workflow_runs) >= MAX_RUNS:
                    break
        page += 1

    workflow_runs.sort(key=lambda run: (run["created_at"], int(run["id"]), int(run["run_attempt"])))
    history_runs = []
    history_tests = []
    skipped = 0
    for run in workflow_runs:
        run_id = int(run["id"])
        attempt = int(run["run_attempt"])
        artifacts_url = f"{API}/repos/{encoded_repo}/actions/runs/{run_id}/artifacts?per_page=100"
        artifact_response = api_json(artifacts_url, token)
        artifacts = artifact_response.get("artifacts") if isinstance(artifact_response, dict) else None
        if not isinstance(artifacts, list):
            raise RuntimeError("GitHub artifacts response has an invalid shape")
        artifact_names = (f"qualityops-test-history-{run_id}-{attempt}", f"container-stage4-{run_id}-{attempt}")
        artifact = None
        for name in artifact_names:
            artifact = next((item for item in artifacts if item.get("name") == name and not item.get("expired")), None)
            if artifact:
                break
        if not artifact:
            skipped += 1
            continue
        downloaded = artifact_zip(artifact["archive_download_url"], token)
        try:
            result = safe_history_from_zip(downloaded, run)
        except RuntimeError:
            # One expired-schema or malformed run must not poison the rest of the
            # historical page. It is omitted and counted in the availability note.
            skipped += 1
            continue
        history_runs.append(result["run"])
        history_tests.extend(result["tests"])

    output = public_snapshot(history_runs, history_tests, args.days, skipped)
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(output, indent=2) + "\n")
    print(f"Collected {len(history_runs)} verified runs and {len(history_tests)} test outcomes; {skipped} runs had no retained history artifact.")


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"result": "FAIL", "reason": str(error)}), file=sys.stderr)
        sys.exit(1)
