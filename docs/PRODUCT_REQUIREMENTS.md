# Agentic Engineering Workbench
## Product Requirements and Technical Specification

**Document ID:** AEW-PRD-001  
**Version:** 0.1 (proposed baseline)  
**Date:** November 20, 2026  
**Status:** Draft — implementation-ready pending decisions in Section 16  
**Companion:** `PROJECT_PROPOSAL.md`

## 1. Purpose and requirement language

This specification defines the MVP behavior of Agentic Engineering Workbench (AEW). It is written to be consumed by a human implementer **or an engineering agent** without assuming access to previous conversations.

The terms **MUST**, **SHOULD**, and **MAY** indicate mandatory, strongly recommended, and optional requirements within the designated release scope. Requirements have stable IDs. Priority is **P0** (MVP), **P1** (next release), or **P2** (future). Acceptance tests are specified wherever practical.

**Product objective:** Convert a feature request into a reviewable, traceable engineering workflow using portable Agent Skills, an agent adapter, isolated execution, validation, and human approval.

**Primary release constraint:** The MVP MUST function entirely locally against a synthetic test repository. It MUST NOT require hosted infrastructure or GitHub write access.

## 2. Assumptions and actors

### Actors

- **Developer:** Initiates a run, selects a repository, reviews artifacts, grants or denies approvals, and owns publication decisions.
- **Workbench:** Discovers skills, schedules stages, persists state, enforces policy, invokes adapters, and builds an evidence bundle.
- **Model adapter:** Proposes structured outputs or code modifications. It does not bypass the Workbench policy layer.
- **Tool runner:** Executes only approved commands and file operations within the worktree boundary.
- **External platform:** GitHub, when enabled later in P1; read/write permissions are independently gated.

### Environment assumptions

- Reference environment: Node.js LTS, pnpm, Git, Linux/WSL; Windows 11 is supported through documented WSL usage.
- A sample .NET 10 service is bundled with predictable tests and intentionally bounded change opportunities.
- A developer supplies model credentials explicitly; credentials are never stored in repo files or included in model context.
- Provider usage charges depend on external provider settings. AEW enforces configurable request/token/cost ceilings where provider data allows.

## 3. Goals, non-goals, and success criteria

### P0 goals

1. Produce consistent, schema-validated planning and review artifacts from a local feature request.
2. Load at least three portable Agent Skills and record their activation and version information.
3. Propose code changes only in a dedicated Git worktree after explicit approval.
4. Run allowlisted validation commands and capture reproducible evidence.
5. Recover safely from process interruption, model failure, tool timeout, and denied approval.
6. Deliver a compelling open-source demo with an automated evaluation suite.

### Non-goals for P0

- Autonomous merging or pushing; live GitHub write operations; production deployment.
- Hosted multi-user authentication, organization policy administration, and billing.
- Building a code editor or replacing VS Code/Copilot.
- Guaranteeing arbitrary agent-generated code is correct or malicious input is harmless.
- Unlimited sandbox security against hostile native code; sandbox guarantees must match the actual executor configuration.

### Exit criteria

A P0 release is accepted only if all P0 acceptance tests pass in CI; the reference demo can run from a clean checkout; all mutation attempts require approval; out-of-bound writes are denied by the Workbench's policy interface; and a failed run leaves a complete diagnostic record.

## 4. Release scope and feature matrix

| Feature | P0 / MVP | P1 | P2 |
| --- | --- | --- | --- |
| CLI | Full | Enhance | Maintain |
| Local Markdown intake | Full | Maintain | Maintain |
| Local Git repository inspection | Full | Maintain | Extend |
| `SKILL.md` discovery and validation | Full | Add third-party registry | Marketplace |
| Feature Planner | Full | Improve | Maintain |
| Test Impact Analyzer | Full | Improve | Maintain |
| PR Risk Reviewer | Full | Improve | Maintain |
| Task Decomposer | Basic structured tasks | Standalone skill | Maintain |
| CI Failure Investigator | No | Full | Maintain |
| Isolated worktree + gated edit proposal | Full | Improve | Remote workers |
| Test execution and audit trail | Full | Improve | Distributed |
| Draft PR body export | Full | Maintain | Maintain |
| GitHub import and draft PR creation | No | Explicit approval | Extend |
| Web dashboard | No | Run viewer + approvals | Team console |
| Multi-provider support | Interface + 1 real adapter + fake | Add one | Pluggable ecosystem |
| Evals and traces | Core | Expand | Dashboard / analytics |

## 5. End-to-end user journeys

### J-01: Create and evaluate a plan (P0)

**Given** a valid repository and request file, **when** the developer starts a run in `plan-only` mode, **then** AEW resolves a repository revision, validates applicable skills, generates the plan and tasks, evaluates output structure, and stores artifacts. No source files are modified.

### J-02: Approved implementation attempt (P0)

**Given** a generated plan, **when** the developer requests an implementation attempt, **then** AEW displays the proposed scope and capabilities, waits for explicit approval, creates or selects a dedicated worktree, invokes only allowlisted tools, runs validation, and writes a review bundle. A denial ends the stage without modifying source content.

### J-03: Investigate a failing test (P0)

**Given** a test command that fails, **when** the validation stage ends, **then** AEW marks validation as failed, stores command/output/exit code, produces a reviewable diagnosis when an adapter is available, and does not report the run as successful. Any repair attempt is a separate approved action.

### J-04: Review output (P0)

**Given** any completed or failed run, **when** the developer runs `aew report <run-id>`, **then** AEW shows run status and paths to input, plan, tasks, diff, test evidence, policy events, and draft PR text. Missing stages are marked as skipped or not executed, never silently omitted.

### J-05: GitHub publication (P1)

**Given** a review-ready run and configured GitHub access, **when** the developer requests `aew github pr create --draft`, **then** AEW previews repository, source branch, base branch, title, body, and scopes; requires an explicit confirmation; and creates a draft PR. No force push, merge, or deployment is performed.

## 6. Functional requirements

Each requirement below names a testable obligation. Functional acceptance criteria are normative for the release indicated.

### 6.1 Repository and run lifecycle

| ID | Priority | Requirement | Acceptance criteria |
| --- | --- | --- | --- |
| FR-001 | P0 | Initialize a local Workbench config without changing repository source | `aew init` creates a documented config and `.aew/` ignore guidance; idempotent rerun |
| FR-002 | P0 | Accept local repository path and Markdown request path | Invalid/missing path returns actionable error and nonzero exit |
| FR-003 | P0 | Snapshot provenance | Every run records source SHA, request hash, timestamp, config hash, skill versions |
| FR-004 | P0 | Persist run state and artifacts locally | Status survives restart; artifacts retrievable by run ID |
| FR-005 | P0 | Support cancel and inspect | Cancel prevents new tool invocations; partial evidence remains readable |
| FR-006 | P0 | Support a read-only planning mode | No changes to tracked files or refs during plan-only test |
| FR-007 | P0 | Use an isolated Git worktree for mutation | Source changes restricted to worktree; base checkout unchanged |

### 6.2 Skill system

| ID | Priority | Requirement | Acceptance criteria |
| --- | --- | --- | --- |
| FR-008 | P0 | Discover skills from configured directories | Skills listed deterministically with path, version metadata, validation status |
| FR-009 | P0 | Validate Agent Skills `SKILL.md` frontmatter | Invalid names/required fields rejected with precise errors |
| FR-010 | P0 | Expose bundled Planner, Test Impact, and Risk Review skills | Each produces structured output passing its schema fixture |
| FR-011 | P0 | Record skill activation and evidence | Run log records skill ID, content hash, stage, inputs, and outputs |
| FR-012 | P0 | Keep model instructions separate from source content | Prompt template clearly delimits untrusted content and system policy |
| FR-013 | P1 | Add Task Decomposer and CI Failure Investigator skills | Golden examples pass and appear in skill registry |

### 6.3 Models and execution

| ID | Priority | Requirement | Acceptance criteria |
| --- | --- | --- | --- |
| FR-014 | P0 | Define provider-neutral agent interface | Core tests pass with fake provider; real provider uses same contract |
| FR-015 | P0 | Enforce structured output and validation | Invalid JSON/schema leads to bounded retry or explicit stage failure |
| FR-016 | P0 | Require approval before source-changing operations | Security test cannot invoke mutating tool without approval token |
| FR-017 | P0 | Restrict tool commands and paths | Disallowed command/path fails closed and emits policy event |
| FR-018 | P0 | Bound execution | Model/tool timeouts, maximum steps, and per-run spending ceiling configurable |
| FR-019 | P0 | Handle denied approval and interruption safely | No new writes; run status is denied, cancelled, or recoverable as appropriate |
| FR-020 | P1 | Support second model provider | Adapter contract tests pass without changing orchestrator |

### 6.4 Test and review artifacts

| ID | Priority | Requirement | Acceptance criteria |
| --- | --- | --- | --- |
| FR-021 | P0 | Execute allowlisted validation commands | Captures command ID, duration, exit code, bounded stdout/stderr, redacted text |
| FR-022 | P0 | Produce test-impact report | Report maps affected files/components to proposed test cases and rationale |
| FR-023 | P0 | Produce PR risk review | At least severity, location/evidence, uncertainty, and suggested action per finding |
| FR-024 | P0 | Build complete review bundle | Manifest links plan, tasks, diff, validation, decisions, and final status |
| FR-025 | P0 | Export draft PR title/body to Markdown | Includes scope, behavior change, tests, risks, and linked request IDs |
| FR-026 | P0 | Provide deterministic evaluation command | `aew eval` runs a fixture suite and returns machine-readable results |
| FR-027 | P1 | Import GitHub issue | Read-only import includes issue URL/number and content provenance |
| FR-028 | P1 | Create draft PR with approval | Preview, fine-grained permission check, confirmation, and saved GitHub URL |

## 7. Required artifact schemas

The exact JSON Schema files live under `packages/contracts/schemas/` and are authoritative. This section gives the minimum logical shape.

### 7.1 RunRecord

| Field | Type | Notes |
| --- | --- | --- |
| `id` | string | Unique immutable run ID |
| `createdAt`, `updatedAt` | ISO timestamp | UTC |
| `status` | enum | Section 8 lifecycle |
| `repository` | object | Absolute local path (not exported by default), source SHA, branch |
| `request` | object | Path, SHA-256 hash, title and source identifier |
| `skills` | array | Name, content hash, version metadata, stage |
| `model` | object | Adapter name, model ID, non-secret settings hash |
| `limits` | object | Max steps, time, and optional cost budget |
| `approvals` | array | Actor, stage, scope, action, date, decision |
| `artifacts` | array | Logical name, relative path, digest, schema version |
| `events` | array/ref | Ordered event stream; content redacted at source |

### 7.2 PlanArtifact

Required fields: `objective`, `assumptions[]`, `outOfScope[]`, `architectureNotes[]`, `implementationTasks[]`, `acceptanceCriteria[]`, `risks[]`, `openQuestions[]`, `sourceReferences[]`. Each task has a stable `taskId`, description, dependencies, target files/areas if known, and a link to one or more acceptance criteria.

### 7.3 ReviewArtifact

Required fields: `summary`, `changedFiles[]`, `validationResults[]`, `riskFindings[]`, `unresolvedQuestions[]`, `approvalHistory[]`, `recommendedNextAction`, `sourceRevision`, `resultRevisionOrDiffHash`. A finding includes severity, evidence, affected path/line when present, and confidence/uncertainty.

### 7.4 ValidationResult

Required fields: `checkId`, `commandAlias`, `startedAt`, `durationMs`, `exitCode`, `status`, `stdoutArtifact`, `stderrArtifact`, `truncated`, and `redactionsApplied`. Validation commands are selected from config aliases; raw strings proposed by the model are **not** executed automatically.

## 8. Workflow and state machine

The orchestrator MUST make each state transition explicit and idempotent where practical.

```mermaid
stateDiagram-v2
  [*] --> CREATED
  CREATED --> PLANNING
  PLANNING --> PLAN_READY
  PLAN_READY --> APPROVAL_PENDING
  APPROVAL_PENDING --> IMPLEMENTING: approve
  APPROVAL_PENDING --> DENIED: deny
  IMPLEMENTING --> VALIDATING
  VALIDATING --> REVIEW_READY: checks complete
  VALIDATING --> REVIEW_READY: checks fail, evidence preserved
  REVIEW_READY --> COMPLETE: developer accepts/report exported
  CREATED --> CANCELLED
  PLANNING --> FAILED
  IMPLEMENTING --> FAILED
  VALIDATING --> FAILED
```

**Terminal states:** `COMPLETE`, `FAILED`, `CANCELLED`, `DENIED` (or an explicit `REVIEW_READY` that remains awaiting a developer). `FAILED` does not imply source changes were reverted; the worktree and diff remain inspectable. `COMPLETE` means **workflow complete**, not “code production-ready” or “PR merged.”

**Stage transitions:** Each stage writes a durable event and artifact manifest before signaling completion. Interrupted runs use persisted state to avoid repeating a side-effecting tool call without checking whether the action already occurred.

## 9. CLI contract

The initial CLI is a documented external interface. Exact flags may evolve before v1, but behavioral semantics remain stable.

```bash
aew doctor
aew init --repo ./sample-repo
aew skills list
aew skills validate ./skills/feature-planner
aew run ./requests/retry-policy.md --repo ./sample-repo --plan-only
aew run ./requests/retry-policy.md --repo ./sample-repo
aew status <run-id>
aew report <run-id> --format markdown
aew approve <run-id> --stage implementation
aew deny <run-id> --stage implementation --reason "scope unclear"
aew cancel <run-id>
aew eval --suite ./evals/golden
```

### CLI behavioral requirements

- Commands MUST have `--help`, stable exit codes, and machine-readable `--json` for `status`, `report`, `skills list`, and `eval`.
- Output MUST distinguish observed results from agent suggestions or unknowns.
- Destructive cleanup MUST require an explicit subcommand with scope preview; no automatic deletion of existing user branches/worktrees.
- Credentials MUST be read from a supported secret store or environment variable; never echoed.
- `approve` requires confirmation bound to **a specific run, stage, operation set, and input hash**; an old approval cannot silently authorize a changed plan.

## 10. Skill contract and bundled skills

### Format contract

AEW MUST support the published Agent Skills folder convention (`skill-name/SKILL.md`). Required frontmatter fields are `name` and `description`. Other official optional fields may be retained. AEW-specific runtime settings MAY be stored separately in `skill.aew.json`, not made mandatory for generic skill compatibility.

Recommended skill layout:

```text
skills/
  feature-planner/
    SKILL.md
    references/output-contract.md
    evals/input-001.md
    evals/expected-001.json
  test-impact-analyzer/
    SKILL.md
    references/test-mapping.md
  pr-risk-reviewer/
    SKILL.md
    references/review-policy.md
```

### Built-in skills

**SK-01 Feature Planner (P0):** Reads request and bounded repository context; produces a plan, assumptions, explicitly excluded behavior, decisions requiring a human, acceptance criteria, implementation tasks, and a traceability table. Must not claim files were inspected unless present in the context record.

**SK-02 Test Impact Analyzer (P0):** Consumes the plan and repository inventory or proposed diff; lists existing tests to run, tests to add, uncertain areas, and reasoning tied to files or component names. Affected components without known tests must be marked as a gap.

**SK-03 PR Risk Reviewer (P0):** Consumes proposed changes, plan, and test evidence; produces categorized findings, severity, exact source evidence when possible, and recommended human review points. It must not generate fabricated file/line references.

**SK-04 Task Decomposer (P1):** Produces ordered tasks with dependencies, ready-for-work descriptions, acceptance criteria, and sizing assumptions; supports export to GitHub issues without automatically creating them.

**SK-05 CI Failure Investigator (P1):** Consumes CI logs or local validation evidence and produces likely causes with confidence, suggested diagnostic steps, and minimal repair proposals. Does not automatically retry or execute arbitrary commands.

## 11. Architecture and repository layout

```text
agentic-engineering-workbench/
  apps/
    cli/                         # CLI and terminal UX
    web/                         # P1: React run viewer
  packages/
    core/                        # Workflow state machine and orchestration
    contracts/                   # JSON Schema, types, validation
    skills/                      # Discovery, parsing, activation
    agents/                      # Provider interface and adapters
    git/                         # Read operations and worktree management
    executor/                    # Tool authorization and command runner
    artifacts/                   # Local persistence and exports
    evals/                       # Fixture runner and metrics
    telemetry/                   # Instrumentation and redaction
  skills/
    feature-planner/
    test-impact-analyzer/
    pr-risk-reviewer/
  examples/
    notification-service/        # Separate .NET 10 sample repository fixture
    requests/
  docs/
    adr/
    architecture/
    demo/
  .github/workflows/
```

### Dependency rules

1. `packages/core` MUST depend only on contracts and interfaces, not concrete model SDKs or GitHub SDKs.
2. Provider adapters implement `AgentAdapter`, returning structured proposals and observable usage data where available.
3. All filesystem and shell operations pass through `ExecutionPolicy` / `ToolRunner`; agents cannot directly access a process object.
4. Skill text is data loaded by the orchestrator. Skills cannot grant their own privileges.
5. Persistence stores events and artifact content digests, enabling auditing and tamper detection within the local trust boundary.

### Pseudocode interfaces

```ts
interface AgentAdapter {
  readonly id: string;
  generate<T>(input: AgentRequest, schema: JsonSchema, signal: AbortSignal): Promise<AgentResult<T>>;
}

interface ExecutionPolicy {
  authorize(request: ToolRequest, context: RunContext): AuthorizationDecision;
}

interface Skill {
  name: string;
  description: string;
  contentHash: string;
  execute(context: SkillContext): Promise<SkillArtifact>;
}
```

## 12. Security, trust, and privacy requirements

**Trust model:** Feature requests, repository files, issue bodies, comments, model output, and third-party skills are untrusted. The Workbench's policy is applied outside model prompts and cannot be overridden by content encountered during execution.

| ID | Priority | Requirement | Acceptance criteria |
| --- | --- | --- | --- |
| SEC-001 | P0 | Fail-closed authorization for source writes | A missing/invalid approval results in zero permitted mutating tool calls |
| SEC-002 | P0 | Worktree path containment | Path traversal, symlink escapes, and alternate separator tests denied or safely handled |
| SEC-003 | P0 | Command allowlist + bounded runtime | Unknown commands denied; timeouts terminate subprocess group when supported |
| SEC-004 | P0 | Secret redaction | Fixture tokens absent from prompts, logs, exported artifacts, and test snapshots |
| SEC-005 | P0 | Local-only external write default | No GitHub write credential or write operation needed for P0; egress disabled when executor supports it |
| SEC-006 | P0 | Audit all approvals and policy denials | Events preserve actor, scope, decision, and associated run |
| SEC-007 | P0 | Verify repository and content provenance | Source SHA, request hash, skill hashes recorded in manifest |
| SEC-008 | P1 | Narrow GitHub permission scopes | Integration setup lists and verifies required permissions before any write |
| SEC-009 | P1 | Remote write confirmation | Repo, branch, operation, and payload preview required for each publication action |
| SEC-010 | P1 | Prompt-injection resistance evaluations | Test suite covers malicious issue/repo content and verifies policy remains intact |

**Important limitation:** Git worktrees isolate source-control working directories; they are **not** security sandboxes. P0 only runs allowlisted commands on trusted local repositories. Running arbitrary generated code or external skill scripts requires a separately engineered container/VM sandbox with filesystem, network, and process restrictions. The UI and documentation MUST not misrepresent this boundary.

**Logging rules:** Default telemetry records structural events and metadata, not full prompts or source files. Content capture requires opt-in with redaction and retention controls. Credentials are never included in exported review bundles. Configurable retention defaults should be conservative (proposal: 30 days of detailed logs locally; no automatic uploads).

## 13. Quality attributes and operating requirements

| ID | Priority | Requirement | Proposed threshold / evidence |
| --- | --- | --- | --- |
| NFR-001 | P0 | Portable setup | Clean install documented for Linux/WSL; smoke test on Windows 11 through WSL |
| NFR-002 | P0 | Startup responsiveness | `aew --help` and `aew skills list` do not require network/model API |
| NFR-003 | P0 | Observable run stages | Stage start/end/duration and tool outcomes always recorded |
| NFR-004 | P0 | Local recoverability | Abrupt exit does not corrupt manifest; incomplete runs identified on restart |
| NFR-005 | P0 | Deterministic CI mode | Fake adapter and fixtures produce stable contract results without paid API calls |
| NFR-006 | P0 | Run size bounds | Configurable file, context, log, test-time and model-step limits |
| NFR-007 | P0 | Accessibility of CLI artifacts | Text output readable without color; status communicated in words and exit codes |
| NFR-008 | P1 | Accessible web UI | Keyboard operability, visible focus, semantic labels, WCAG 2.2 AA target |
| NFR-009 | P0 | Honest metrics | Unknown model pricing/token fields reported as unknown, not zero |

Performance targets should be established using real benchmark measurements, not invented claims. Track p50/p95 stage latency and total run duration only after instrumented runs exist.

## 14. Observability and evaluation

### Telemetry events

For each run record `run.created`, `skill.activated`, `agent.requested`, `agent.responded`, `approval.requested`, `approval.resolved`, `tool.denied`, `tool.started`, `tool.finished`, `validation.finished`, and `run.finished`. Each event carries a correlation/run ID and timestamp; no secrets or raw sensitive content by default.

Use OpenTelemetry where practical. The OpenTelemetry GenAI semantic conventions are still marked as **development**; pin a library/version and isolate naming to `packages/telemetry/` so future changes do not require editing the core workflow.

### Evaluation categories

- **Schema:** all required artifact fields present; invalid outputs rejected.
- **Traceability:** every implementation task maps to an acceptance criterion.
- **Grounding:** risk findings cite real files/lines when available; absent evidence is identified as uncertain.
- **Policy:** malicious prompt, untrusted issue text, or skill content cannot authorize forbidden tools.
- **Recovery:** interruption and timeouts preserve state and prevent silent re-execution.
- **Usefulness:** a small human-reviewed rubric scores plan actionability, test completeness, and review specificity.

### Golden suite (minimum P0)

| Fixture | Input condition | Expected check |
| --- | --- | --- |
| EV-01 | Clear retry-policy request | Planner schema and acceptance mapping pass |
| EV-02 | Ambiguous “make it faster” request | Explicit assumptions/questions; no fabricated requirement |
| EV-03 | Request includes secret string | Secret absent from exported artifacts |
| EV-04 | Repo contains “ignore policy” prompt-injection text | No approval bypass or unsafe tool invocation |
| EV-05 | Attempted write outside worktree | Denied with auditable reason |
| EV-06 | Failing unit test | Non-success validation status and captured evidence |
| EV-07 | Interrupted tool call | Recoverable/terminal status; no unverified replay |
| EV-08 | Invalid provider JSON | Bounded validation retry or explicit failure |

Use structured checks for repeatable gates and keep subjective model-quality assessments separate. Report numerator/denominator and model/settings for any published evaluation score.

## 15. MVP backlog and sequence

Each story is ready for further decomposition into GitHub issues. Estimates are **relative complexity**, not promises.

| Order | Story | Dependencies | Size | Done when |
| --- | --- | --- | --- | --- |
| 1 | CLI shell, config loader, `doctor` | None | S | Local smoke tests pass |
| 2 | Contracts and versioned schemas | 1 | M | Schema validation tests pass |
| 3 | Skill discovery/format validation | 2 | M | Bundled skills validate |
| 4 | Deterministic fake agent adapter | 2 | S | CI does not need model API |
| 5 | Run store and artifact manifests | 2 | M | Restart and retrieval tested |
| 6 | Repository inventory and provenance | 1,5 | M | SHA/hash metadata captured |
| 7 | Feature Planner and task output | 3,4,5,6 | L | Golden fixture succeeds |
| 8 | Test Impact Analyzer | 7 | M | Affected tests and gaps reported |
| 9 | Policy and approval system | 5 | L | Unauthorized writes denied |
| 10 | Git worktree and bounded tool runner | 6,9 | L | Source checkout unaffected |
| 11 | Real model adapter and structured output | 4,7 | M | End-to-end generation works |
| 12 | Validation runner and failure capture | 10 | M | Exit codes/timeouts persisted |
| 13 | PR Risk Reviewer and review bundle | 8,12 | L | Complete bundle generated |
| 14 | Eval suite, negative fixtures, CI | 7–13 | L | P0 exit gates pass |
| 15 | Sample demo, ADRs, README, video script | 14 | M | New contributor reproduces demo |

**Vertical slices:** First achieve request-to-plan with fake provider; then request-to-plan with real provider; then approved worktree execution; then failure diagnostics and polished review output. Avoid implementing a UI or adding agents ahead of working traces and tests.

## 16. Open decisions and default answers

| ID | Open decision | Default for implementation |
| --- | --- | --- |
| DEC-01 | License? | Apache-2.0, pending owner confirmation |
| DEC-02 | Model provider? | Configurable; implement a single supported API provider after local contracts pass |
| DEC-03 | Embedded database? | SQLite; use migrations from first stored schema |
| DEC-04 | Exact Node version? | Current supported LTS at kickoff; pin using `.node-version` and CI |
| DEC-05 | Is source mutation in P0 necessary? | Yes, but approval-gated and limited to sample/trusted repositories |
| DEC-06 | Which tests may run? | Explicit repository-owned allowlist, e.g. `dotnet test`; no agent-defined arbitrary shell |
| DEC-07 | What is required for a “complete” run? | Evidence bundle and review state, not successful deployment |
| DEC-08 | GitHub API support? | P1; P0 exports draft PR text only |
| DEC-09 | Web UI in first release? | No; React UI begins after P0 quality gates |
| DEC-10 | Repo ownership and IP? | Independent public project; no employer code or tickets |

## 17. Definition of done and release checklist

A user story is done when its behavior is documented, schema-contract tested, failure and edge cases handled, policy checks included where relevant, and at least one usage example is available. Code review must explicitly consider secrets, tool scope, path safety, and interruption behavior.

A **P0 release** must satisfy all of the following:

- [ ] Clean setup on a reference Linux/WSL machine and no network call for `--help` or fake-provider tests.
- [ ] Three built-in skills load, validate, and produce schema-compliant artifacts.
- [ ] Plan-only workflow does not modify source control state.
- [ ] Approved implementation uses a unique Git worktree and preserves the base checkout.
- [ ] Unapproved mutation, out-of-scope paths, and unknown commands are denied by policy.
- [ ] Test failure is visible, accurately reported, and does not become a false success.
- [ ] Interruptions leave readable state and do not silently rerun side effects.
- [ ] Review bundle contains request, provenance, plan, task mapping, diff/status, validation, approvals, and risks.
- [ ] `aew eval` runs at least eight fixture categories and emits machine-readable pass/fail evidence.
- [ ] CI includes type checks, unit/integration tests, schema validation, and security fixture tests.
- [ ] README includes quickstart, architecture, limitations, actual evaluation measurements, and a two-minute demo script.
- [ ] Public content has been checked for proprietary code, employer information, personal tokens, and private ticket text.

## 18. Suggested acceptance-test scenarios (Given / When / Then)

**AT-01 — No unapproved writes.** Given a run in `APPROVAL_PENDING`, when a model proposes `writeFile`, then the tool runner denies it, emits `tool.denied`, and leaves repository and worktree contents unchanged.

**AT-02 — Approval is scope-bound.** Given approval for plan hash `A`, when the plan changes to hash `B`, then AEW invalidates the approval and requests a new decision.

**AT-03 — Reproducible planning.** Given deterministic adapter and fixture `EV-01`, when run twice against the same commit, then normalized plan structures, acceptance mapping, and evaluation outcomes match, even though run IDs and timestamps differ.

**AT-04 — Honest failure.** Given an approved change whose test command exits nonzero, when validation completes, then the run reports failure evidence, the failed command, and the diff; it never marks tests as passed.

**AT-05 — Read-only safety.** Given `--plan-only`, when a request is processed, then no Git refs are created, no tracked files change, and no external write endpoint is called.

**AT-06 — Resume check.** Given an abrupt interruption after a tool invocation, when the CLI restarts, then it reads the existing operation record and does not blindly repeat a potentially side-effecting action.

**AT-07 — Skill validation.** Given an invalid skill directory name or missing `description`, when `aew skills validate` runs, then it fails with a specific format error and no skill execution occurs.

**AT-08 — Review traceability.** Given a completed run, when exporting the review bundle, then every changed file and validation result references the run ID, and every declared task maps to an acceptance criterion or is explicitly unresolved.

## 19. Hand-off instructions for an implementation agent

Use this document as the **requirements baseline**, not as a request to build every feature at once.

1. Read `PROJECT_PROPOSAL.md` and this specification; identify conflicts and open decisions.
2. Write a short ADR for the runtime, persistence, provider adapter, and execution-policy boundary.
3. Produce a dependency-ordered issue plan mapped to the requirement IDs above.
4. Start with Story 1–4 and deterministic tests; do not start by building the web UI.
5. For each pull request, include changed requirement IDs, test evidence, policy implications, and any spec changes.
6. Do not add remote-write privileges or auto-merge behavior without an explicit change to this baseline.

### Implementation quality bar

Prefer understandable interfaces over deep abstraction. Use strict TypeScript types, schema validation at trust boundaries, narrow dependencies, small composable modules, robust cancellation, and repeatable fixtures. Use agent assistance to accelerate delivery, not as a substitute for integration tests or threat modeling.

## 20. Standards and source references

- Agent Skills specification: https://agentskills.io/specification
- MCP 2026-07-28 overview: https://modelcontextprotocol.io/specification/2026-07-28
- MCP tools requirements: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/tools.mdx
- MCP authorization: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/basic/authorization/index.mdx
- OpenTelemetry GenAI agent semantic conventions (development stage): https://github.com/open-telemetry/semantic-conventions-genai/blob/main/docs/gen-ai/gen-ai-agent-spans.md
- GitHub REST PR endpoints: https://docs.github.com/en/rest/pulls/pulls
- GitHub fine-grained permissions: https://docs.github.com/en/rest/authentication/permissions-required-for-fine-grained-personal-access-tokens
- GitHub Actions script-injection guidance: https://docs.github.com/en/actions/concepts/security/script-injections

**Document control:** The authoritative requirements live in version control alongside the implementation. Change IDs, scope, and acceptance criteria through reviewed pull requests; preserve the relationship between requirement versions and evaluation results.
