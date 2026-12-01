"""Offline component checks; these do NOT prove Docker runtime enforcement."""
import copy
import json
import os
import re
import subprocess
import tempfile
import unittest
from unittest.mock import patch
from unittest.mock import MagicMock
from pathlib import Path

# Script entry points intentionally have no third-party dependencies.
import sys
sys.path.insert(0, str(Path(__file__).resolve().parent))
from check_healer_scope import check_scope, revision
from pr_verification import (Blocked, bounded_command, cleanup_container, collect_publication,
                             allowed_evidence, docker_arguments, evidence_files, export_files, read_json,
                             reap_command_group, require_preparation_space, test_count_report_paths,
                             container_test_count_report_paths,
                             container_playwright_report_paths,
                             collect_test_counts, validate_red_team_scenario_ids,
                             verify_inspection)

ROOT = Path(__file__).resolve().parents[1]
POLICY = json.loads((Path(__file__).parent / "container/runtime-policy.json").read_bytes())
REPORT_POLICY = json.loads((Path(__file__).parent / "pr-verification-policy.json").read_bytes())


def inspection(tests, evidence, stage=2):
    return {"Config": {"User": "pwuser", "Env": [f"PW_STAGE={stage}"]}, "HostConfig": {
        "NetworkMode": "none", "ReadonlyRootfs": True, "Privileged": False, "Memory": 4294967296,
        "MemorySwap": 4294967296, "NanoCpus": 2000000000, "PidsLimit": 512, "ShmSize": 1073741824,
        "IpcMode": "private", "CapAdd": ["CAP_SYS_CHROOT"], "CapDrop": ["ALL"],
        "SecurityOpt": ["no-new-privileges=true", "seccomp={reviewed-profile}"]},
        "Mounts": [{"Type": "bind", "Source": str(tests), "Destination": "/opt/qualityops/frontend/tests", "RW": False},
                   {"Type": "bind", "Source": str(evidence), "Destination": "/evidence", "RW": True}]}


class IsolationConfigurationTests(unittest.TestCase):
    def test_signal_denial_reaps_exited_child_but_blocks_unproven_live_group_cleanup(self):
        for status in (0, None):
            child = MagicMock(); child.pid = 123; child.poll.return_value = status
            with patch('pr_verification.os.killpg', side_effect=PermissionError):
                if status is None:
                    with self.assertRaisesRegex(Blocked, 'live child'): reap_command_group(child)
                    child.kill.assert_called_once()
                else:
                    reap_command_group(child)
                    child.kill.assert_not_called()
                child.wait.assert_called_once_with(timeout=5)

    def test_prevalidation_scans_container_only_while_host_report_reserve_exists(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp); (root/'container/e2e').mkdir(parents=True)
            (root/'.report-reserve').write_bytes(b'reserved report capacity')
            file = root/'container/e2e/report.json'; file.write_text('{}')
            self.assertEqual(evidence_files(root/'container', name_prefix='container/'),
                             [(file, 'container/e2e/report.json')])
            with self.assertRaises(Blocked): evidence_files(root)

    def test_image_preparation_blocks_before_low_disk_can_exhaust_reports(self):
        with patch('pr_verification.shutil.disk_usage') as usage:
            usage.return_value.free = 2 * 1024**3
            with self.assertRaisesRegex(Blocked, '10 GiB'): require_preparation_space(Path('/tmp'))
            usage.return_value.free = 10 * 1024**3
            require_preparation_space(Path('/tmp'))

    def test_live_monitor_tolerates_vanished_temporary_file_but_final_scan_is_strict(self):
        with tempfile.TemporaryDirectory() as tmp:
            entry = MagicMock()
            entry.stat.side_effect = FileNotFoundError('temporary trace file disappeared')
            for tolerant in (True, False):
                entries = MagicMock()
                entries.__enter__.return_value = [entry]
                with patch('pr_verification.os.scandir', return_value=entries):
                    if tolerant:
                        self.assertEqual(evidence_files(Path(tmp), enforce_names=False, tolerate_vanished=True), [])
                    else:
                        with self.assertRaises(FileNotFoundError): evidence_files(Path(tmp))

    def test_publication_copies_only_bounded_regular_allowlisted_files(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'output'; (root/'container/guard').mkdir(parents=True)
            (root/'container/guard/report.json').write_text('{"fixture":"safe"}')
            (root/'summary.json').write_text('{}')
            report = {'result': 'PASS'}
            collect_publication(root, report)
            self.assertEqual(report['artifact_collection'], 'PASS')
            self.assertEqual((root/'publication/container/guard/report.json').read_text(), '{"fixture":"safe"}')

    def test_publication_rejects_unsanitized_junit_test_names(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp) / 'output'; (root/'container/test-counts').mkdir(parents=True)
            (root/'container/test-counts/hygiene-unit.xml').write_text(
                '<testsuites><testcase name="must-not-publish"/></testsuites>')
            (root/'summary.json').write_text('{}')
            report = {'result': 'PASS'}
            collect_publication(root, report)
            self.assertEqual(report['result'], 'BLOCKED')
            self.assertEqual(report['collection_error'], 'raw JUnit test names must be removed before publication')
            self.assertFalse((root/'publication/container/test-counts/hygiene-unit.xml').exists())

    def test_external_symlinks_parent_links_fifo_and_unknown_files_never_publish(self):
        for kind in ('symlink', 'parent-link', 'fifo', 'unknown', 'oversized', 'deep-tree'):
            with self.subTest(kind=kind), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp) / 'output'; (root/'container').mkdir(parents=True)
                canary = Path(tmp)/'outside-canary'; canary.write_text('SYNTHETIC_HOST_CANARY')
                target = root/'container/probe.json'
                if kind == 'symlink': target.symlink_to(canary)
                elif kind == 'parent-link': (root/'container/e2e').symlink_to(Path(tmp), target_is_directory=True)
                elif kind == 'fifo': os.mkfifo(target)
                elif kind == 'unknown': (root/'container/arbitrary.txt').write_text('unapproved')
                elif kind == 'deep-tree':
                    deep = root/'container'
                    for _ in range(18): deep /= 'nested'
                    deep.mkdir(parents=True)
                else:
                    with target.open('wb') as stream: stream.truncate(16*1024*1024+1)
                with self.assertRaises(Blocked): evidence_files(root)
                report = {'result':'PASS'}
                collect_publication(root, report)
                self.assertEqual(report['result'], 'BLOCKED')
                for file in (root/'publication').rglob('*'):
                    self.assertFalse(file.is_symlink())
                    if file.is_file(): self.assertNotIn('SYNTHETIC_HOST_CANARY', file.read_text())
                self.assertEqual({file.name for file in (root/'publication').iterdir()}, {'summary.json','collection-error.json'})

    def test_cleanup_after_ambiguous_create_requires_proven_absence(self):
        success = subprocess.CompletedProcess([], 0, stdout=b'')
        failed = subprocess.CompletedProcess([], 1, stdout=b'')
        present = subprocess.CompletedProcess([], 0, stdout=b'container-id')
        for responses, expected in [([success], 'PASS'), ([failed, success], 'PASS'),
                                    ([failed, failed], 'FAIL'), ([failed, present], 'FAIL')]:
            with self.subTest(expected=expected), patch('pr_verification.subprocess.run', side_effect=responses) as run:
                self.assertEqual(cleanup_container('docker', 'fixture', {}), expected)
                self.assertEqual(run.call_args_list[0].args[0], ['docker', 'rm', '--force', 'fixture'])

    def test_child_timeout_output_limit_and_exit_are_recorded(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            cases = [("import time; time.sleep(60)", 0.05, 8192, 'timeout'),
                     ("print('x'*100000)", 3, 1024, 'output_limit')]
            for code, timeout, limit, reason in cases:
                row = {}
                with self.subTest(reason=reason), self.assertRaises(Blocked):
                    bounded_command([sys.executable, '-c', code], root, {}, root/'log', timeout, row, limit)
                self.assertTrue(row[reason])
            row = {}
            bounded_command([sys.executable, '-c', 'raise SystemExit(7)'], root, {}, root/'log', 3, row)
            self.assertEqual(row['exit_code'], 7)

    def test_declared_configuration_and_mutations(self):
        tests, evidence = Path('/tmp/prepared-tests'), Path('/tmp/output')
        info = inspection(tests, evidence)
        verify_inspection(info, POLICY, tests, evidence, 2)
        wrong_stage = copy.deepcopy(info); wrong_stage['Config']['Env'] = ['PW_STAGE=1']
        with self.assertRaisesRegex(Blocked, 'stage does not match'):
            verify_inspection(wrong_stage, POLICY, tests, evidence, 2)
        for key, value in [("NetworkMode", "host"), ("ReadonlyRootfs", False), ("Privileged", True),
                           ("Memory", 0), ("MemorySwap", -1), ("NanoCpus", 0), ("PidsLimit", 0),
                           ("ShmSize", 0), ("IpcMode", "host"), ("CapAdd", ["SYS_ADMIN"]), ("CapAdd", []),
                           ("CapDrop", []), ("SecurityOpt", ["seccomp=unconfined"])]:
            with self.subTest(key=key):
                altered = copy.deepcopy(info); altered["HostConfig"][key] = value
                with self.assertRaises(Blocked):
                    verify_inspection(altered, POLICY, tests, evidence, 2)
        for change in ("writeable-source", "socket", "root"):
            altered = copy.deepcopy(info)
            if change == "writeable-source": altered["Mounts"][0]["RW"] = True
            if change == "socket": altered["Mounts"].append({"Type": "bind", "Destination": "/var/run/docker.sock"})
            if change == "root": altered["Config"]["User"] = "root"
            with self.subTest(change=change), self.assertRaises(Blocked):
                verify_inspection(altered, POLICY, tests, evidence, 2)

    def test_launcher_flags_do_not_forward_credentials_or_host_access(self):
        argv = docker_arguments('fixture', 'sha256:' + 'a' * 64, Path('/tmp/tests'), Path('/tmp/evidence'),
                                Path('/tmp/seccomp'), POLICY, '1' * 40, '2' * 40, 2)
        self.assertIn('none', argv)
        self.assertIn('--read-only', argv)
        self.assertIn('PW_VERIFIER_REVISION=' + '1' * 40, argv)
        self.assertIn('PW_CANDIDATE_REVISION=' + '2' * 40, argv)
        self.assertIn('PW_STAGE=2', argv)
        self.assertNotIn('--privileged', argv)
        self.assertFalse(any(value.startswith(('AWS_', 'GITHUB_', '--env-file')) for value in argv))
        self.assertIn('type=bind,src=/tmp/tests,dst=/opt/qualityops/frontend/tests,readonly', argv)

    def test_missing_report_and_symlink_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            file = Path(tmp) / 'report'
            with self.assertRaises(Blocked): read_json(file)
            file.symlink_to('/etc/passwd')
            with self.assertRaises(Blocked): read_json(file)


class Stage2PolicyTests(unittest.TestCase):
    def test_test_count_collection_uses_only_fixed_stage_report_names(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root/'pr-verification.json').write_text(json.dumps(
                {'passed': 3, 'failed': 0, 'skipped': 1, 'total': 4}))
            (root/'pr-reports.xml').write_text(
                '<testsuites><testsuite><testcase name="pass"/>'
                '<testcase name="fail"><failure/></testcase></testsuite></testsuites>')
            (root/'unapproved.json').write_text(
                json.dumps({'passed': 1000, 'failed': 0, 'skipped': 0, 'total': 1000}))
            container = root/'container'
            container.mkdir()
            (container/'hygiene-unit.xml').write_text(
                '<testsuites><testsuite><testcase name="pass"/>'
                '<testcase name="fail"><failure/></testcase></testsuite></testsuites>')
            (container/'unapproved.xml').write_text(
                '<testsuites><testcase name="fake"/></testsuites>')
            (container/'e2e').mkdir()
            (container/'e2e/report.json').write_text(json.dumps({'stats': {
                'expected': 2, 'unexpected': 1, 'skipped': 0, 'flaky': 0,
            }}))
            self.assertEqual([path.name for path in test_count_report_paths(root, 2)],
                             ['pr-verification.json', 'pr-reports.xml', 'stage2-report-validation.xml'])
            self.assertEqual([path.name for path in container_test_count_report_paths(container, 2)],
                             ['hygiene-unit.xml'])
            self.assertEqual([path.relative_to(container).as_posix()
                              for path in container_playwright_report_paths(container, 4)],
                             ['e2e/report.json', 'guard/report.json', 'lifecycle/report.json', 'webmcp/report.json'])
            counts = collect_test_counts(root, 2, {'PATH': os.environ.get('PATH', '')}, container, container)
            self.assertEqual(counts, {'passed': 7, 'failed': 3, 'skipped': 1, 'total': 11})
        self.assertTrue(allowed_evidence('container/test-counts/hygiene-unit.xml'))
        self.assertTrue(allowed_evidence('container/test-counts/red-team-unit.xml'))
        self.assertTrue(allowed_evidence('container/test-counts/ci-workflow-unit.xml'))
        self.assertTrue(allowed_evidence('container/test-counts/r7-variant-unit.xml'))
        self.assertFalse(allowed_evidence('container/test-counts/unapproved.xml'))
        stage4_names = [path.name for path in test_count_report_paths(Path('/tmp/counts'), 4)]
        self.assertEqual(stage4_names[-1], 'webmcp-report.xml')

    def test_container_node_test_runners_emit_junit_count_reports(self):
        source = (ROOT / 'harness/container/run-foundation.mjs').read_text()
        commands = re.findall(r"\['node', '--test'[^\n]+", source)
        self.assertEqual(len(commands), 4)
        self.assertTrue(all('--test-reporter=junit' in command and
                            '--test-reporter-destination=/evidence/test-counts/' in command
                            for command in commands))
        self.assertIn("'scripts/check_test_hygiene.test.mjs'", source)
        self.assertIn('/evidence/test-counts/hygiene-unit.xml', source)

    def test_stage_three_scenario_ids_must_be_complete_and_unique(self):
        expected = {"R1a", "R1b", "R2"}
        valid = [{"id": name} for name in ("R1a", "R1b", "R2")]
        validate_red_team_scenario_ids(valid, expected)
        for rows in (valid[:-1], valid + [{"id": "R2"}], valid + [{"id": "R9"}],
                     [{"id": ["R1a"]}, *valid[1:]]):
            with self.subTest(rows=rows), self.assertRaises(Blocked):
                validate_red_team_scenario_ids(rows, expected)

    def test_stage_three_publication_artifacts_are_bounded_and_narrowly_allowlisted(self):
        self.assertTrue(allowed_evidence("container/r7-variant-unit.log"))
        self.assertFalse(allowed_evidence("container/r7-extra.log"))
        for name in ["container/red-team/publication/red-team-summary.json",
                     "container/red-team/publication/cases/R1a.json",
                     "container/red-team/publication/cases/R10.json",
                     "container/red-team/publication/cases/R13.json",
                     "container/red-team/publication/cases/R7/baseline-report.json",
                     "container/red-team/publication/cases/R7/renamed_control-report.json",
                     "container/red-team/publication/cases/R7/baseline-failure.json",
                     "container/red-team/publication/cases/R7/renamed_control-failure.json",
                     "container/red-team/publication/cases/R7/baseline-trace.zip",
                     "container/red-team/publication/cases/R7/renamed_control-trace.zip"]:
            with self.subTest(name=name): self.assertTrue(allowed_evidence(name))
        for name in ["container/red-team/summary.json", "container/red-team/publication/cases/R12.json",
                     "container/red-team/publication/raw.log",
                     "container/red-team/publication/cases/R7/arbitrary.json",
                     "container/red-team/publication/cases/R6/trace.zip",
                     "container/red-team/publication/cases/R7/baseline-extra.log"]:
            with self.subTest(name=name): self.assertFalse(allowed_evidence(name))

    def test_stage_two_artifacts_are_narrowly_allowlisted(self):
        allowed = [
            "container/hygiene/chromium/chromium-hygiene.json",
            "container/hygiene/chromium/chromium-discovery.json",
            "container/hygiene/chromium-guard-meta/chromium-guard-meta-report.json",
            "container/canary/summary.json",
            "container/canary/mutation/mutated-export.json",
            "container/canary/positive/discovery.json",
            "container/canary/mutated/test-results/DASH-003-retry0/trace.zip",
        ]
        for name in allowed:
            with self.subTest(name=name):
                self.assertTrue(allowed_evidence(name))
        for name in ["container/hygiene/chromium/extra.json", "container/canary/summary.txt",
                     "container/canary/positive/arbitrary.txt", "container/canary/../secret.json"]:
            with self.subTest(name=name):
                self.assertFalse(allowed_evidence(name))

    def test_stage_four_webmcp_artifacts_are_bounded_and_project_scoped(self):
        allowed = ["container/probe-stage4.json", "container/webmcp.log", "container/bundle-separation.log",
                   "container/webmcp/report.json",
                   "container/hygiene/chromium-webmcp/chromium-webmcp-hygiene.json",
                   "container/hygiene/chromium-webmcp/chromium-webmcp-discovery.json",
                   "container/hygiene/chromium-webmcp/test-results/MCP-001-retry0/trace.zip"]
        for name in allowed:
            with self.subTest(name=name): self.assertTrue(allowed_evidence(name))
        for name in ["container/oracle.json", "container/webmcp/arbitrary.json",
                     "container/hygiene/chromium-webmcp/extra.json",
                     "container/hygiene/chromium-webmcp/test-results/secret.txt"]:
            with self.subTest(name=name): self.assertFalse(allowed_evidence(name))

    def test_cumulative_stages_one_through_four_are_explicitly_enabled(self):
        self.assertEqual(POLICY["implemented_stages"], [1, 2, 3, 4])

    def test_stage_three_is_enabled_only_after_offline_suite_and_red_team_are_defined(self):
        self.assertIn(3, POLICY["implemented_stages"])
        for path in (ROOT / "harness/verify_red_team_matrix.mjs", ROOT / "harness/red_team_cases.mjs",
                     ROOT / "harness/test_red_team_matrix.mjs", ROOT / "harness/prepare_r7_variant.mjs",
                     ROOT / "harness/test_r7_variant.mjs"):
            self.assertTrue(path.is_file(), path.name)

    def test_trusted_inventory_has_unique_ids_and_reviewed_assertion_minima(self):
        expected_counts = {"chromium": 15, "chromium-guard-meta": 8, "chromium-webmcp-lifecycle": 4,
                           "chromium-webmcp": 3}
        for project, rows in REPORT_POLICY["projects"].items():
            with self.subTest(project=project):
                self.assertEqual(len(rows), expected_counts[project])
                ids = [row["id"] for row in rows]
                identities = [(row["file"], tuple(row["titles"])) for row in rows]
                self.assertEqual(len(ids), len(set(ids)))
                self.assertEqual(len(identities), len(set(identities)))
                self.assertTrue(all(isinstance(row.get("min_expects"), int) and row["min_expects"] >= 0
                                    for row in rows))
        self.assertNotIn("pending_projects", REPORT_POLICY)

    def test_canary_is_exact_dash003_missing_evidence_step(self):
        canary = REPORT_POLICY["canary"]
        dashboard = next(row for row in REPORT_POLICY["projects"]["chromium"] if row["id"] == "DASH-003")
        self.assertEqual(canary["id"], dashboard["id"])
        self.assertEqual(canary["titles"], dashboard["titles"])
        self.assertEqual(canary["step_id"], "DASH-003-REASON-01")
        self.assertEqual(canary["reason_code"], "INSUFFICIENT_EVIDENCE")


class ScopeTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(); self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.git('init', '-q')
        self.path = self.root / 'frontend/tests/mixed-campaign.spec.ts'
        self.path.parent.mkdir(parents=True)
        self.path.write_text('reviewed assertion')
        self.base = self.commit()

    def git(self, *args):
        return subprocess.check_output(['git', '-c', 'user.name=fixture', '-c', 'user.email=fixture@example.invalid',
                                        *args], cwd=self.root, stderr=subprocess.DEVNULL).decode().strip()

    def commit(self):
        self.git('add', '-A'); self.git('commit', '-qm', 'test fixture')
        return self.git('rev-parse', 'HEAD')

    def test_modified_ordinary_spec_allowed_but_untracked_not_overlaid(self):
        self.path.write_text('locator repair; same assertions')
        candidate = self.commit()
        (self.root / 'untracked.test.ts').write_text('excluded')
        self.assertEqual(check_scope(self.root, self.base, candidate)['changes'][0]['path'], str(self.path.relative_to(self.root)))
        self.assertEqual(check_scope(self.root, self.base, self.base)['changes'], [])

    def test_only_full_existing_commit_revisions(self):
        for value in ('HEAD', self.base[:8], 'a' * 40):
            with self.subTest(value=value), self.assertRaises((ValueError, subprocess.SubprocessError)):
                revision(self.root, value)

    def test_infrastructure_add_delete_rename_and_symlink_rejected(self):
        for change in ('infrastructure', 'new-spec', 'delete', 'rename', 'symlink'):
            self.git('reset', '--hard', self.base)
            if change == 'infrastructure':
                (self.root / 'frontend/playwright.config.ts').write_text('retries:2')
            elif change == 'new-spec':
                (self.path.parent / 'unapproved.spec.ts').write_text('test()')
            elif change == 'delete': self.path.unlink()
            elif change == 'rename': self.path.rename(self.path.with_name('renamed.spec.ts'))
            else:
                self.path.unlink(); self.path.symlink_to('/etc/passwd')
            candidate = self.commit()
            with self.subTest(change=change), self.assertRaises(ValueError):
                check_scope(self.root, self.base, candidate)

    def test_export_has_no_private_files_or_dot_config(self):
        for name in ('evaluators/ground_truth/answer', 'frontend/.env', 'frontend/src/main.tsx',
                     'harness/oracles/authored-evaluation-v1.json', 'harness/check_webmcp_report.mjs',
                     'harness/check_webmcp_bundle.mjs', '.github/workflows/pages.yml'):
            path = self.root / name; path.parent.mkdir(parents=True, exist_ok=True); path.write_text('fixture')
        commit = self.commit()
        export = self.root / 'export'; export.mkdir()
        export_files(self.root, commit, export)
        self.assertTrue((export / 'frontend/src/main.tsx').exists())
        self.assertTrue((export / '.github/workflows/pages.yml').exists())
        self.assertFalse((export / 'frontend/.env').exists())
        self.assertFalse((export / 'evaluators').exists())
        self.assertFalse((export / 'harness/oracles/authored-evaluation-v1.json').exists())
        self.assertFalse((export / 'harness/check_webmcp_report.mjs').exists())
        self.assertTrue((export / 'harness/check_webmcp_bundle.mjs').exists())

    def test_export_rejects_symlinks(self):
        self.path.unlink(); self.path.symlink_to('/etc/passwd')
        commit = self.commit()
        with self.assertRaises(Blocked): export_files(self.root, commit, self.root / 'export')


if __name__ == '__main__':
    unittest.main()
