# Agentic Engineering Workbench

AEW turns a Markdown feature request into a reviewable engineering run. It records a plan and test impact, asks for implementation approval, edits a dedicated Git worktree, and assembles the diff, test evidence, risks, and draft PR text.

## Quickstart

Use Node.js 24.22.3, pnpm 11.25.0, and Git. For the complete demo, use a local Docker Engine with Linux containers. On Windows 11, run these commands inside a WSL2 distribution and keep the checkout in the distribution’s Linux filesystem. The Docker image supplies the .NET 10 SDK.

```sh
pnpm install --frozen-lockfile
pnpm setup:sample
docker build -t aew-validation:local infra/validation
pnpm aew init --validation-image "$(docker image inspect aew-validation:local --format '{{.Id}}')"
pnpm aew doctor
pnpm aew run examples/requests/retry-policy.md
```

Open the plan and test-impact files in the evidence directory shown by `run`. Approve the displayed scope, then inspect the report. Replace `<run-id>` with the ID printed by `run`.

```sh
pnpm aew approve <run-id> --stage implementation
pnpm aew report <run-id>
pnpm aew report <run-id> --export .aew/review.md
```

Approval in a terminal requires typing `yes`. For automation, inspect the scope in `aew status <run-id> --json` and supply its exact `bindingHash` with `--confirm`. Use `deny` to decline a pending run or `cancel` to stop an active one. The original checkout and existing user branches stay intact. The approved change remains as uncommitted edits in the run’s own branch and worktree.

For planning alone, skip the Docker build and use `pnpm aew init` followed by `pnpm aew run examples/requests/retry-policy.md --plan-only`. If you configure Docker later, set `validationImage` in the existing `.aew/config.json` to the image ID. For an existing Git checkout, pass `--repo <path>`. The deterministic provider supplies a generic plan for requests outside its fixtures. It supplies implementation edits for the bundled retry requests.

Run `pnpm aew --help` for the full CLI. Exit codes are `0` for successful commands, `1` for run or validation failure, `2` for invalid arguments or configuration, and `3` for denied or cancelled decisions. `status` returns `0` when it successfully retrieves a run. `cancel` returns `0` when the cancellation request is accepted. A report can be exported even when validation failed. It still returns `1` and records the non-passing result.

## Two-minute walkthrough

1. Run `pnpm aew run examples/requests/retry-policy.md` and open `plan.md`. Point to the task IDs, acceptance criteria, proposed source paths, and test cases.
2. Approve the run, then open the diff, review, and draft PR text linked in `pnpm aew report <run-id>`. Show `PASS container isolation` in validation stdout and the unchanged base checkout.
3. Repeat with `examples/requests/retry-policy-failing.md`. Show the nonzero result, the failing assertion in stderr, and the retained diff. Use `report --json` to trace approval, tool operations, and validation back to the run.

## Architecture and boundaries

The CLI wires together the workflow, providers, skill loader, Git adapter, executor, and artifact store. The workflow accepts only schema-validated proposals from providers. It binds approval to the run and its inputs, records operations before execution, and reconciles interrupted runs without replaying operations.

AEW stores data in `.aew/` by default. Set `AEW_HOME` to an absolute directory to use a separate store. `config.json` holds limits and the validation image ID. `runs.sqlite` holds state and ordered events. Each `runs/<run-id>/` directory contains the artifacts and a versioned evidence manifest. Treat the review bundle as source-bearing when sharing it. Git worktrees isolate source changes. Validation uses a non-root, network-disabled container with a read-only source snapshot, restricted resources, and ephemeral build storage. A missing runner produces an explicit `unavailable` check. [Architecture decision record](docs/adr/0001-local-workflow.md)

Approval-gated editing is scoped to the original synthetic service fixture and limited to the selected C# paths. Project files and the validation entrypoint remain under developer control. The demo test project uses the .NET SDK and a small console runner with no third-party packages, so validation builds and checks the fixture without a package feed. Docker and the Node package registry are needed during setup. The deterministic demo and evals can run offline after setup.

## Evaluation

```sh
pnpm typecheck
pnpm test
pnpm aew eval --json
pnpm aew eval --container --json
```

The default golden suite covers deterministic plans, ambiguity, redaction, untrusted input, denied edits, validation failure, interruption, and invalid provider output. It uses simulated validation outcomes. The `--container` suite uses the configured Docker image for failing-validation coverage. Set `AEW_TEST_VALIDATION_IMAGE` to that image ID when running the test suite to exercise the passing container path as well. CI configures both paths.

Local verification on Node.js 24.22.3 passed type checking, 13 tests, and all eight golden cases. The standalone .NET 10 checks passed for the retry feature and failed at the intended assertion for the failure demo. The Docker test was skipped on the Windows host. Linux and WSL2 container verification and clean-room setup timing are release checks.

## Optional OpenAI adapter

In `.aew/config.json` set `openai` to an object containing `model`, `inputUsdPerMillion`, and `outputUsdPerMillion`. Use `null` for unknown prices. Set `OPENAI_API_KEY` in the environment and pass `--provider openai` to `run`. OpenAI receives the bounded request, relevant source excerpts, and review evidence after redaction. Pricing information is required when a cost ceiling is configured.

The reference demo and CI use the fake provider. Setup, full Linux/WSL verification, and the intended license are tracked as release checks in the [product requirements](docs/PRODUCT_REQUIREMENTS.md).
