# Agentic Engineering Workbench
## Project Proposal and Product Brief

**Version:** 0.1 (proposed)  
**Date:** November 20, 2026  
**Status:** Draft for implementation planning  
**Working name:** Agentic Engineering Workbench (AEW)  
**Project type:** Public, local-first, open-source developer tooling

> **Decision requested:** Approve a small, demonstrable MVP that connects reusable Agent Skills to a controlled software-development workflow, while retaining explicit human approval for any source modification or external write.

## 1. Executive summary

Agentic Engineering Workbench (AEW) is a developer tool for turning a feature request into a traceable series of engineering artifacts: a technical plan, decomposed tasks, test-impact assessment, proposed code changes, validation results, and a draft pull-request summary. It packages engineering expertise as reusable, version-controlled Agent Skills and makes the sequence visible and reproducible.

The product is **not** another general-purpose coding assistant, autonomous IDE, or prompt collection. Its primary contribution is the engineering control plane around agents: planning contracts, explicit permissions, isolated worktrees, quality gates, evaluations, and human review. A developer can inspect what the system decided, which skill ran, what evidence was used, and whether the resulting work passed established checks.

The initial release is deliberately **CLI-first and local-first**. A React dashboard, GitHub write integrations, and additional agent providers are follow-on capabilities, not prerequisites for a credible demonstration. The project's public sample repository will be synthetic and separate from any employer's proprietary code or agent configuration.

## 2. The problem

Coding agents can make implementation fast, but teams struggle to answer basic engineering questions after the fact:

- What requirement led to a change, and which acceptance criterion does it satisfy?
- Which architectural assumptions did the agent make?
- What testing evidence exists beyond a plausible explanation?
- Can the same request be run consistently against another repository or model?
- Which decisions were automated, which were approved by a human, and what can be audited?
- Can useful organizational practices be packaged once and applied across projects without copying giant instruction files?

These are engineering-management and reliability problems, not merely prompting problems. AEW targets the space between reviewing every line manually and delegating changes with no structured oversight.

## 3. Product thesis and differentiation

**Thesis:** A small set of composable, testable engineering skills, coupled with a deterministic workflow engine and explicit validation, can make coding agents more useful without hiding the engineering process.

| Existing approach | Common limitation | AEW response |
| --- | --- | --- |
| Prompt files | Hard to version and assess behavior | Portable Agent Skills with validation and evaluation fixtures |
| Autonomous coding agent | Limited visibility into decisions | Inspectable stage outputs, evidence, and run history |
| Ticket-to-code automation | Unclear approval and verification gates | Isolated worktree, policy checks, human approval, tests |
| CI scripts | Little requirement-level context | Traceability from request to plan, code, and tests |
| AI chat interface | Difficult to reproduce | Stable CLI commands, inputs, artifacts, and recorded configuration |

The core promise is **reviewable automation**, not unattended software delivery.

## 4. Target users and initial use cases

**Primary user:** Experienced individual contributor or technical lead responsible for planning, implementation quality, and review on a Git repository.

**Secondary user:** A team lead who wants consistent outputs for feature breakdown, code review, and test readiness.

**Initial use case:** A developer points AEW at a local sample .NET repository and provides a Markdown feature request. The tool selects the appropriate skills, generates a plan, links proposed tasks to requirements, identifies test impact, and—only after permission—prepares an isolated implementation branch. It runs configured checks, then produces a review bundle and draft PR description. It does not push, publish, merge, or open a remote PR by default.

**Non-goal:** Replace the developer's IDE, existing coding-agent subscription, issue tracker, or CI platform.

## 5. Demonstration scenario

**Example request:** “Add a configurable retry policy to the sample notification service, with telemetry, unit tests, and a safe default.”

A successful live demonstration proceeds as follows:

1. The user runs `aew run examples/requests/retry-policy.md --repo examples/notification-service`.
2. AEW records the request and repository revision, discovers eligible skills, and generates a proposed plan.
3. The developer inspects assumptions, dependency risks, and ordered tasks, then approves the plan.
4. AEW creates an isolated Git worktree and proposes code changes using a configured agent adapter.
5. AEW runs the repository's allowlisted tests and static checks.
6. AEW creates a review bundle containing changed files, traceability, risks, test evidence, unresolved questions, and a draft PR description.
7. The developer chooses whether to keep, discard, or manually publish the work. External publication is never automatic in the MVP.

The demo deliberately includes a failing test or a disallowed tool request to prove that the workflow can stop safely and show a useful diagnostic.

## 6. Proposed architecture

```mermaid
flowchart TD
  A[CLI / optional future Web UI] --> B[Workflow Orchestrator]
  B --> C[Skill Registry and Loader]
  B --> D[Agent Provider Adapter]
  B --> E[Policy and Approval Engine]
  B --> F[Run Store and Artifact Writer]
  E --> G[Git Worktree + Allowlisted Tools]
  G --> H[Validation Runner]
  B --> I[Evaluation Harness]
  B --> J[OpenTelemetry Instrumentation]
  F --> K[Review Bundle / Draft PR Text]
```

**Recommended structure:** a TypeScript monorepo using Node.js, pnpm, a CLI application, core orchestration package, skill loader, Git adapter, tool runner, evaluation package, and optional web application later. Use a small .NET 10 sample project as the target repository. Store run state and evidence locally in SQLite or an equivalent embedded database; export human-readable artifacts into a dedicated run folder. Model execution is provider-agnostic by interface, with one real adapter plus a deterministic fake for tests.

**Why this architecture?** TypeScript shows breadth relevant to developer-platform positions; .NET showcases established strengths; a local-first CLI avoids early authentication, hosting, and multi-user complexity; interfaces keep the system extensible without prematurely building a plugin marketplace.

## 7. Core product capabilities

| Capability | MVP expectation |
| --- | --- |
| Portable skill discovery | Load and validate `SKILL.md` directories using the Agent Skills format |
| Reusable workflows | At least three built-in skills: Feature Planner, Test Impact Analyzer, PR Risk Reviewer |
| Traceability | Every artifact references a run, skill version, source revision, and input request |
| Controlled execution | Explicit approval before any source modification; execution in a dedicated Git worktree |
| Verification | Configured test commands, timeouts, exit codes, and stored output |
| Observability | Run-level events, durations, tool operations, cost/token metadata when available |
| Evaluation | Golden fixtures and deterministic checks for skill outputs and policy behavior |
| Delivery artifact | Markdown plan, task breakdown, test-impact report, review summary, draft PR text |

## 8. Scope boundaries

### P0 — Portfolio-ready MVP

- Node/TypeScript CLI; one sample .NET service; documented setup on Windows with WSL and on Linux.
- Local repository and Markdown request input; Git branch/worktree isolation.
- Skill discovery, validation, selection, and three bundled skills.
- Plan approval, bounded implementation attempt, allowlisted validation commands, review bundle.
- One concrete model adapter, deterministic test adapter, local run history, and evaluation fixtures.
- No unattended remote writes, no hosted service, no team permissions, no automatic merge.

### P1 — Useful early product

- Task Decomposer and CI Failure Investigator skills.
- GitHub issue import and optional **human-approved** draft PR creation through narrowly scoped credentials.
- React UI for run history, stage detail, diff review, and approvals.
- One additional model adapter; richer per-skill evaluations; redaction and export controls.

### P2 — Extensions, not initial commitments

- Team workspaces, multi-user authorization, remote runners, distributed queues, marketplace, background agents, advanced scheduling, and organization policies.
- Support for repositories beyond the tested sample stack and expanded CI providers.

## 9. Acceptance targets and evaluation plan

These are **proposed launch thresholds**, not claims about an existing implementation.

| Measure | MVP target | How measured |
| --- | --- | --- |
| Cold-start setup | 15 minutes or less on a documented reference machine | Timed clean-room installation |
| Reproducible demo | 100% of deterministic runs complete with identical structural outputs | Automated fixture tests |
| Skill format compliance | 100% of bundled skills validate | Official-format validation in CI |
| Unsafe source writes | 0 writes outside the authorized worktree in the security test suite | Filesystem boundary tests |
| Unauthorized remote writes | 0 by default; only explicit approved GitHub actions in P1 | Network/tool audit tests |
| Review completeness | Every completed run has request, plan, diff/decision, test evidence, and outcome | Artifact schema checks |
| Recovery behavior | Interruption and validation failure result in visible, resumable or safely terminal state | Failure-injection tests |

A portfolio walkthrough should report observed measurements honestly, including failure cases, rather than only screenshots of successful responses.

## 10. Delivery plan

Assume solo development alongside full-time work. These are **planning ranges**, not commitments.

| Milestone | Focus | Exit demonstration |
| --- | --- | --- |
| M0 — Foundation (1–2 weeks) | CLI skeleton, contracts, skills loader, sample repo, mock adapter | `aew doctor`, `aew skills list`, validation tests |
| M1 — Planning workflow (2 weeks) | Intake, planner, test impact, task output, persistence and traces | Reproducible request-to-plan demo |
| M2 — Controlled execution (2–3 weeks) | Worktree, approval, constrained tools, test runner, review bundle | Approved change followed by test results and audit trail |
| M3 — Portfolio release (1–2 weeks) | Evals, docs, screen capture, CI, security failure tests | Stranger can reproduce a successful and failed run |

The critical path is **M0 → M1 → M2 → M3**. A dashboard or GitHub remote integration should not delay the MVP release.

## 11. Risks and mitigation

| Risk | Mitigation |
| --- | --- |
| Scope creep into building an IDE | CLI-first scope; postpone dashboard and remote runners |
| Unpredictable LLM outputs | Deterministic adapters for CI; output schemas; evaluations and recorded artifacts |
| Untrusted repository or issue content | Treat all as data, not instructions; strict tool permissions and approval policies |
| Accidental file or remote writes | Worktree boundary checks; no GitHub write token by default; explicit gates |
| Cross-platform complexity | Choose Linux/WSL as the reference executor; document Windows host constraints |
| Provider lock-in or usage cost | Abstract model adapter; configurable limits; record estimated costs when available |
| Shallow portfolio impression | Publish architectural decisions, failure testing, measurements, and coherent PR history |
| Employer IP exposure | Independently implement all code; use public synthetic requirements and sample repositories |

## 12. Portfolio and job-search value

This work produces demonstrable evidence in four categories: **developer experience** (CLI and skill authoring), **AI-native engineering** (tool use and orchestration), **reliability/security** (approvals and evaluation), and **technical leadership** (architecture records and tradeoff analysis).

For a recruiter, the ideal entry point is a concise README with a two-minute demo, architecture overview, “run locally” instructions, and a link to an evaluation report. For a hiring engineer, the deeper evidence is in the interfaces, tests, failure scenarios, ADRs, and realistic pull-request discussions.

**Recommendation:** Build the smallest complete and defensible workflow first. Make the run explainable and testable before increasing the number of agents, providers, skills, or UIs.

## 13. Decisions to confirm before implementation

| Decision | Proposed default | Reason |
| --- | --- | --- |
| License | Apache-2.0 | Permissive contribution and reuse; confirm before publication |
| Platform | Linux/WSL first; Windows host for CLI | Fits the development environment without pretending all shells behave identically |
| Language | TypeScript/Node.js; .NET 10 demo repo | Broadens platform experience while leveraging C# strength |
| Agent support | One configurable production adapter, one deterministic fake | Testability and bounded scope |
| Storage | SQLite + filesystem artifacts | Local durability, easy inspection, no cloud account |
| Execution | Only within a managed Git worktree | Isolation and easier cleanup |
| Approval | Required before edits or external writes | Human control; auditable checkpoints |
| UI | CLI MVP, React P1 | Keep complexity down |

## 14. Standards and references

These are design inputs, not claims of compatibility until verified by tests.

- Agent Skills specification (skill directory and `SKILL.md` contract): https://agentskills.io/specification
- Model Context Protocol specification, 2026-07-28: https://modelcontextprotocol.io/specification/2026-07-28
- MCP tools and human confirmation guidance: https://github.com/modelcontextprotocol/modelcontextprotocol/blob/main/docs/specification/2026-07-28/server/tools.mdx
- OpenTelemetry GenAI semantic conventions (development status; pin version): https://github.com/open-telemetry/semantic-conventions-genai
- GitHub REST API pull-request endpoints: https://docs.github.com/en/rest/pulls/pulls
- GitHub Actions script-injection security: https://docs.github.com/en/actions/concepts/security/script-injections

**Companion document:** `PRODUCT_REQUIREMENTS.md` contains normative requirements, state transitions, interfaces, acceptance criteria, and the implementation backlog.
