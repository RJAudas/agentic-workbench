# ADR 0001 — Local workflow and execution boundary

**Status** Accepted for the MVP implementation.

## Runtime and contracts

Pin Node.js 24.22.3 and pnpm 11.25.0. Keep the CLI and workflow in strict TypeScript. Use versioned JSON Schema to validate adapter artifacts and durable run records. The CLI assembles adapters and infrastructure at the boundary of the workflow. The Linux/WSL2 validation image pins .NET SDK 10.0.404.

## Persistence and recovery

Use SQLite with a versioned schema, WAL, and transactional stage and approval changes. Insulate the Node SQLite API behind the run store. Keep human-readable payloads in atomically written files with SHA-256 digests. Artifact manifests and event snapshots are versioned so a crash between a file write and the database commit leaves the previous snapshot readable. Use one active worker per run. On a dead worker, examine the recorded operation and its possible effects, preserve available evidence, and require a new run for another implementation attempt.

## Providers and skills

Use a deterministic adapter for the offline reference path and a single opt-in OpenAI adapter for live calls. The adapter interface returns data and usage only. Portable Markdown skills supply stage instructions and have no tool privileges. Inputs, source, and proposed outputs remain data at the policy boundary. Audit events capture stages, durations, decisions, tool outcomes, and available provider usage locally.

## Execution

Bind approval to the run, stage, source revision, request and plan hashes, provider settings, skills, and allowed operations. Use Git plumbing without checkout hooks or filters to materialize the verified synthetic fixture in a dedicated worktree. Validate file scope and digests before edits. Pass a separate snapshot of the resulting files to the locally identified Docker image. Limit container privileges, networking, host mounts, and resources. Use the allowlisted check alias to build and run the dependency-free .NET fixture.

The Docker boundary is designed for the synthetic fixture. Worktree rollback and cleanup stay under the developer’s control. AEW preserves failed and interrupted worktrees for review. GitHub publishing and shared services are follow-on scope.
