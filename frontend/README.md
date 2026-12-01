# Local Release Review & Playwright Test Agents

The static dashboard presents sanitized campaign exports (`src/mixed-campaign.json`, `src/showcase-export.json`) and the sanitized 120-trial live Bedrock benchmark report (`src/live-evaluation.json`).

## Run Locally

Requires Node.js 22.12+ and Python 3.11+ with `jsonschema[format-nongpl]==4.26.0`:

```sh
npm ci
npm run dev -- --port 4173
```

Open `http://127.0.0.1:4173/` for the project overview, with links to recorded campaigns and the evaluation comparison (`/?view=evaluation`). Campaigns are available at `/?view=campaigns`.

The overview loads PRs, checks, and CI test counts from the static `public/github-status.json` snapshot. Browsing the dashboard does not call GitHub's API, so visitors do not consume the anonymous REST quota. The manually triggered Pages workflow generates a new snapshot with a read-only `GITHUB_TOKEN` whenever it deploys. CI publishes the `qualityops-ci-summary` artifact with sanitized run metadata, job results, and aggregate Python `unittest`, Node `node:test`, and Playwright test case counts. Counts include cases reported by those runners. One-off validation checks remain represented by job status. The summary excludes test names, logs, and fixture contents.

For local PR status, set `GITHUB_TOKEN` to a read-only token with Actions, Checks, and Pull requests read access, then run:

```sh
GITHUB_TOKEN="$(gh auth token)" npm run status:snapshot
npm run dev -- --port 4173
```

The token is used only by the Node generator and is not bundled into browser assets. Use **Generate a fresh snapshot** in the dashboard to open the manual Pages workflow; updating the public snapshot requires a maintainer to run that workflow.

## Playwright test history and Allure-style trends

The campaign dashboard at `/?view=campaigns` includes historical outcomes from the regular Chromium and WebMCP Playwright projects alongside the recorded campaign cards. The standalone `/?view=test-history` route remains available. CI builds the static `public/test-history.json` dataset from sanitized Playwright JSON and retained Stage 4 artifacts. It includes run/commit metadata, aggregate counts, stable test IDs, outcomes, durations, retry counts, and explicit attempt outcomes. The report records its history window (up to 90 days) and how many workflow runs were omitted because their per-test artifact was unavailable. The dashboard calculates Allure-style stability signals; it does not publish or embed native Allure HTML. These are repository-level CI runs and are not linked to individual campaign fixtures.

The browser reads this same-origin snapshot only; it makes no GitHub API calls. Published test data is allowlisted metadata only. It excludes failure messages, stack traces, attachments, traces, logs, and fixture contents. When a project's report is unavailable, its contracted tests are marked `missing` and the run is `incomplete`; missing results are never treated as passes. A possible flaky signal requires a pass/failure change across recorded runs or explicit differing attempt outcomes within a retry. Retry counts by themselves do not establish flakiness.

To refresh the local snapshot from the repository root, use a GitHub token with read access to Actions artifacts:

```sh
GITHUB_TOKEN="$(gh auth token --hostname github.com)" GITHUB_REPOSITORY=camiloavilacm/QualityOps-AI \
  python -B harness/collect_test_history.py --output frontend/public/test-history.json --days 90
```

The token is used only by the collector process; it is not saved in the snapshot or bundled into browser assets.

## Verify Exports & Run E2E Tests

From the repository root:

```sh
python -B frontend/scripts/export_mixed.py --check
python -B frontend/scripts/export_showcase.py --check
npm --prefix frontend run build
npm --prefix frontend run test:github-status
npm --prefix frontend run test:e2e
```

## Playwright Test Agents (Local Dev-Time Only)

This directory includes official Playwright v1.56+ (`@playwright/test@1.65.1`) Test Agent definitions initialized via:

```sh
npx --prefix frontend playwright init-agents --loop=codex --config=playwright.config.ts --project=chromium
```

- **Seed test:** `tests/seed.spec.ts` verifies clean dashboard boot (`5` campaign cards, zero console/page errors).
- **Reviewed plan:** `specs/dashboard-plan.md` defines the human-reviewed scenarios before spec generation.
- **Generated specs:** `tests/mixed-campaign.spec.ts` and `tests/dashboard-flows.spec.ts`.

### Strict Healer Guardrails ([SPEC.md §2](../SPEC.md) & [PLAN.md](../PLAN.md))

1. **No CI self-healing:** GitHub Actions CI runs `npm --prefix frontend run test:e2e` (`--retries=0`) deterministically with zero agent/Healer invocation.
2. **Human approval required:** Every Planner Markdown plan, Generator spec, or Healer repair diff requires independent review and human approval before promotion.
3. **Never weaken assertions:** Accept a Healer locator repair only after verifying it targets the intended control and preserves all decision and reason assertions. If a UI change drops a required reason or alters a decision, retain the failing test as a product regression—never delete assertions, skip tests, or increase retries.


## PR verification foundation (V7-C1/C2)

The shared trusted container runner is the candidate-execution entry point; see
`../harness/README.md`. Candidate dependencies and dashboard builds are prepared
before execution. Sources and bundles remain read-only. `PW_OUTPUT_DIR`, the
Playwright JSON reporter path, and each script's explicit `--report` / `--output`
argument support evidence under `/evidence`; internal preview uses IPv4 loopback
and a strict port. Tests use one worker and zero retries. Stage 2 inventory, hygiene and the paired canary are described below. Stage 4
summary-tool acceptance remains pending.

The initial container attempts were blocked by corrupted extracted-image storage and
then Chromium's sandbox failing at `chroot` with an empty capability bounding set.
Docker was restarted from an empty image/container/volume store, and the pinned AMD64
image was freshly pulled. Apple Virtualization Framework and Rosetta were already
enabled. The approved runner now retains only `CAP_SYS_CHROOT` in the capability
bounding set; effective, permitted, and ambient capabilities remain empty, and
Chromium sandboxing stays enabled.

The approved Stage 1 container gate **PASS** at verifier SHA
`06a50ab582e1e9b6c19254964603df534b4794cd`: 8 ordinary passes, two guard controls
and six correctly attributed guard failures, and four lifecycle passes. The
accepted rerun evidence is in [the runtime summary](../harness/artifacts/container-accepted-stage1/summary.json)
and [published report](../harness/artifacts/container-accepted-stage1/publication/summary.json).
Stages 2–4 and remote R12/R14 checks remain NOT RUN; this is not merge or deployment
authorization. See the [container runner instructions](../harness/container/README.md)
for the exact policy and reproduction command.
The installed local package commands are `npm run pw -- <arguments>`,
`npm run typecheck`, `npm run build`, and `npm run test:e2e -- --reporter=json`.
The ordinary project retains the eight original dashboard test titles/assertions;
seed's former inline error check now uses the automatic production fixture.
`node scripts/test_guard_fixture.mjs --report /evidence/guard/report.json` selects
only `chromium-guard-meta`: exactly two clean controls and six guard-attributed
failures. Its successful orchestration intentionally contains a nonzero child
Playwright exit. `node scripts/test_webmcp_lifecycle.mjs --report
/evidence/lifecycle/report.json` selects exactly four passing lifecycle tests.
Both scripts save discovery, execution, child commands and validation outcome.
They reject missing reports, crashes, timeouts and unexpected identities/statuses.

Run the capability probe before changing native lifecycle support:
`node scripts/probe_webmcp.mjs --output /evidence/probe/report.json`. It checks
actual Chromium `159.0.8154.6`, native `document.modelContext` hints separately
from Playwright's translated adapter, execution, abort disposal, and unsupported
mode. A host preparation probe does not establish container isolation or verifier
acceptance. Native lifecycle source currently supplies transaction/rollback and
idempotence only; the dashboard does not register summary tools yet. The four
lifecycle tests import the production core and inject registration hosts in the
approved meta-test only. Native host integration and read-only summary contracts
remain Stage 4 acceptance.

Reports and traces contain synthetic fixture diagnostics only. The production
error guard records bounded reason codes, omitting raw console/error text, URLs,
headers and credentials. Navigation cancellation is accepted only after another
successful navigation on the same frame supersedes the aborted request.


## Stage 2 inventory, hygiene and paired canary

`tests/expected-tests.json` records actual discovery identities and source-reviewed
assertion minimums: eight ordinary dashboard tests, eight production-guard meta
tests, and four lifecycle tests. The fourth `chromium-webmcp` project records zero
discovery as **NOT INTRODUCED**, pending Stage 4; an empty run cannot pass.
The mixed test retains ID `DASH-003`; its unchanged missing-evidence assertions
are grouped in `DASH-003-REASON-01` for mutation attribution.

Run `npm run test:hygiene` for positive/negative scanner and report tests. Run
`npm run check:hygiene -- --project=chromium [--report <execution-json>]` and select
the guard/lifecycle project explicitly for their corresponding checks. The
checker uses the installed local Playwright binary, independently scans every
file under `tests/`, checks exact identities and per-test AST assertion counts,
and rejects unapproved imports, hidden test files, aliases, unsupported test APIs,
browser injection, retries and known workflow bypasses. Fixture and meta-test
operation exceptions are pinned to reviewed source bytes; new helpers require
separate policy review. Reserved read-only WebMCP evaluation checks do not
introduce absent interface tests. Counts detect deletion, not semantic equivalence.

Set `PW_HYGIENE_OUTPUT_DIR` to a fresh evidence directory and, from the trusted
launcher, `PW_VERIFIER_REVISION` to the verifier SHA. Hygiene JSON records relative
discovery/execution paths, raw report digests, separate inventory/policy digests,
and hashes labeled as the observed candidate source bytes. Execution reports
outside that directory are copied into it for durable publication. Without an
output override, evidence uses a fresh temporary directory. Parent workflows and
harness policy are read-only inputs, supplied by the trusted runner.

The trusted Stage 2 image build prepares the positive and mutated bundles from
verifier-owned sources, removes its temporary build copies, and stores both bundles
read-only in the image. `npm run test:canary` serves those prepared bundles on free
strict loopback ports 4184 and 4185, checks the rendered states independently, and
executes exactly `DASH-003` once from the read-only approved test mount against
each bundle. Runtime candidate code cannot rebuild or modify the bundles. Only the
designated missing-evidence step can kill the mutant. Set
`PW_CANARY_OUTPUT_DIR` to the trusted evidence mount; `summary.json` records
`PASS`/`KILLED` only for an attributed pair with successful cleanup. The mutated
export snapshot and each discovery/execution report remain in that output
directory. A single presentation mutant and static checks do not establish
universal assertion correctness or authorize merge. Host diagnostic passes remain
distinct from accepted container runs.

## Native WebMCP recorded summaries (Stage 4 frontend slice)

The dashboard registers two tools when native `document.modelContext` is
available: `get_campaign_summary` accepts exactly `{ "campaign_id":
"fixture-mixed" }`, and `get_evaluation_summary` accepts exactly `{}`. They return
projections of the existing sanitized showcase export, including the full recorded
mixed gate and the offline evaluation labeled `source: "authored"`,
`live_trials: 0`. The displayed live benchmark is outside this tool interface.
There is no inference, arbitrary lookup, private evidence retrieval or write API.
Unsupported or failed registration leaves the dashboard functioning.

Handlers enforce their own exact argument shapes and return JSON text envelopes
bounded to 16,384 bytes, with fixed public error messages. Registration uses the
existing transactional lifecycle: one abort signal, idempotent initialization,
rollback and explicit disposal. The four protected lifecycle tests retain their
identities and additionally check direct-handler rejection of omitted evaluation
arguments, since an adapter can normalize omission to `{}`. Malformed JSON may instead be
rejected by the native transport before a handler receives a parsed value; the
direct handler cases cover malformed/wrong-type arguments without claiming that
the transport passes raw invalid JSON through.

`npm run test:webmcp` explicitly selects the three `chromium-webmcp` interface
cases. Their inventory derives from actual discovery; ordinary, guard and
lifecycle counts remain 8, 8 and 4. The privileged interface spec is protected by
its reviewed source hash and an additional browser-callback policy that permits
bounded native tool operations and read-only observations. Ordinary-spec policy
and Healer scope remain unchanged.

The fixed `window.qualityopsRecordedState` getter exposes only JSON for the same
sanitized projections, with no setter or registration controls. Interface tests
hash observed DOM, URL, storage and recorded state before/after repeated calls.
They emit JSON-only `webmcp-discovery`, `webmcp-campaign` and
`webmcp-evaluation` attachments, each bounded to 256 KiB; DOM and storage contents
are not attached. These observations do not prove arbitrary code purity. The lead
compares payloads to independent campaign/oracle expectations outside frontend
inputs and assets. Candidate browser execution remains pending the isolated Gate
4 runner; type checking, builds and discovery alone do not establish acceptance.
