import { randomUUID } from 'node:crypto';
import { lstatSync, openSync, closeSync, readSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { userInfo } from 'node:os';
import {
  errorMessage, hash, hashObject, isoNow, redact, redactJson, schema, validate, WorkbenchError,
} from '../../contracts/src/index.ts';
import type {
  AgentAdapter, AgentRequest, Approval, ApprovalScope, Config, EditProposal, PlanArtifact, RequestInfo,
  ReviewArtifact, ReviewSuggestions, RunRecord, SchemaName, SourceFile, TestImpact, ValidationResult,
} from '../../contracts/src/index.ts';
import type { RunStore } from '../../artifacts/src/index.ts';
import { draftPullRequest, renderImpact, renderPlan } from './reports.ts';

type Source = Pick<typeof import('../../git/src/index.ts'),
  'inspectRepository' | 'inventory' | 'verifyFixture' | 'createWorktree' | 'isInside' | 'assertStateLocation'>;
type Tools = Pick<typeof import('../../executor/src/index.ts'),
  'authorize' | 'isEditablePath' | 'prepareEdits' | 'writeSource' | 'readWorktreeFiles' | 'diffFiles'
  | 'validateInContainer' | 'removeRunContainer' | 'containerName' | 'createManagedDirectory'>;
type Skills = Pick<typeof import('../../skills/src/index.ts'), 'discoverSkills' | 'requireSkill'>;
type Skill = ReturnType<Skills['requireSkill']>;
type ToolRequest = Parameters<Tools['authorize']>[1];

const selected = { planning: 'feature-planner', 'test-impact': 'test-impact-analyzer', review: 'pr-risk-reviewer' } as const;

function readRequest(path: string, maxContextBytes: number): { info: RequestInfo; content: string } {
  const absolute = resolve(path);
  const maxBytes = Math.min(Math.floor(maxContextBytes / 4), 64 * 1024);
  let data: Buffer;
  try {
    if (!lstatSync(absolute).isFile()) throw new Error('Expected a regular file.');
    const fd = openSync(absolute, 'r');
    try {
      const bytes = Buffer.alloc(maxBytes + 1);
      let offset = 0;
      while (offset < bytes.length) {
        const length = readSync(fd, bytes, offset, bytes.length - offset, null);
        if (!length) break;
        offset += length;
      }
      data = bytes.subarray(0, offset);
    } finally {
      closeSync(fd);
    }
    if (data.length > maxBytes) throw new Error('Request exceeds ' + maxBytes + ' bytes.');
  } catch (error) {
    throw new WorkbenchError('Cannot read Markdown request at ' + absolute + '. ' + errorMessage(error), 2);
  }
  let content: string;
  try { content = redact(new TextDecoder('utf-8', { fatal: true }).decode(data)); }
  catch { throw new WorkbenchError('Request must be valid UTF-8 Markdown.', 2); }
  if (!content.trim()) throw new WorkbenchError('Request is empty.', 2);
  const sha256 = hash(data);
  const title = (/^#\s+(.+)$/m.exec(content)?.[1] ?? content.trim().split(/\r?\n/)[0]).slice(0, 180).trim();
  const sourceId = /^Request ID:\s*([A-Za-z0-9_-]+)\s*$/m.exec(content)?.[1] ?? 'request-' + sha256.slice(0, 12);
  return { info: { path: absolute, sha256, title, sourceId }, content };
}

function planReferences(plan: PlanArtifact, files: SourceFile[], requestId: string): void {
  const ids = new Set(plan.acceptanceCriteria.map(({ id }) => id));
  if (ids.size !== plan.acceptanceCriteria.length) throw new WorkbenchError('Acceptance criterion IDs must be unique.');
  const tasks = new Set<string>();
  for (const task of plan.implementationTasks) {
    if (tasks.has(task.taskId) || task.dependencies.some((id) => !tasks.has(id))) {
      throw new WorkbenchError('Task IDs must be unique, with dependencies listed before dependents.');
    }
    if (task.acceptanceCriteria.some((id) => !ids.has(id))) {
      throw new WorkbenchError('A task references an unknown acceptance criterion.');
    }
    tasks.add(task.taskId);
  }
  const observed = new Set([requestId, ...files.map(({ path }) => path)]);
  if (plan.sourceReferences.some((path) => !observed.has(path))) {
    throw new WorkbenchError('The plan cites a source absent from its context.');
  }
}

function actorName(): string {
  try { return redact(userInfo().username); } catch { return 'local developer'; }
}

function boundedExcerpt(text: string, maxBytes: number): string {
  const bytes = Buffer.from(text);
  return bytes.length <= maxBytes ? text : bytes.subarray(0, maxBytes).toString('utf8') + '\n[excerpt truncated]';
}

export class Workbench {
  readonly #store: RunStore;
  readonly #source: Source;
  readonly #tools: Tools;
  readonly #skills: Skills;

  constructor(store: RunStore, source: Source, tools: Tools, skills: Skills) {
    this.#store = store;
    this.#source = source;
    this.#tools = tools;
    this.#skills = skills;
  }

  private registry(config: Config) {
    const skills = this.#skills.discoverSkills(config.skillDirs);
    return {
      planning: this.#skills.requireSkill(skills, selected.planning),
      'test-impact': this.#skills.requireSkill(skills, selected['test-impact']),
      review: this.#skills.requireSkill(skills, selected.review),
    };
  }

  private binding(run: RunRecord, registry: ReturnType<Workbench['registry']>, scope: ApprovalScope): string {
    return hashObject({
      runId: run.id, stage: 'implementation', repo: run.repository, requestHash: run.request.sha256,
      plan: hash(this.#store.read(run.id, 'plan.json')), configHash: run.configHash, model: run.model, scope,
      skills: Object.values(registry).map((skill) => ({ name: skill.name, digest: skill.contentHash })),
    });
  }

  private async stage<T>(id: string, stage: string, action: () => Promise<T>): Promise<T> {
    const start = Date.now();
    this.#store.event(id, 'stage.started', { stage });
    try {
      const result = await action();
      this.#store.event(id, 'stage.finished', { stage, durationMs: Date.now() - start, outcome: 'completed' });
      return result;
    } catch (error) {
      this.#store.event(id, 'stage.finished', { stage, durationMs: Date.now() - start,
        outcome: 'failed', error: errorMessage(error) });
      throw error;
    }
  }

  private async owned(run: RunRecord, action: (signal: AbortSignal) => Promise<Partial<RunRecord>>): Promise<RunRecord> {
    const controller = new AbortController();
    const poll = () => {
      if (this.#store.cancellationRequested(run.id)) controller.abort(new WorkbenchError('Cancelled by developer.', 3));
    };
    const interrupt = () => {
      this.#store.requestCancel(run.id, actorName());
      poll();
    };
    const interval = setInterval(poll, 100);
    interval.unref();
    process.on('SIGINT', interrupt);
    process.on('SIGTERM', interrupt);
    try {
      const changes = await action(controller.signal);
      return this.#store.finish(run.id, changes);
    } catch (error) {
      const failure = errorMessage(error);
      this.#store.event(run.id, 'run.error', { failure });
      try { await this.preservePartialDiff(this.#store.get(run.id)); }
      catch (captureError) { this.#store.event(run.id, 'evidence.capture-failed', { error: errorMessage(captureError) }); }
      return this.#store.finish(run.id, { status: 'FAILED', failure });
    } finally {
      clearInterval(interval);
      process.off('SIGINT', interrupt);
      process.off('SIGTERM', interrupt);
    }
  }

  private activate(run: RunRecord, stage: 'planning' | 'test-impact' | 'review', skill: Skill, context: unknown): void {
    const activation = { name: skill.name, version: skill.version, contentHash: skill.contentHash,
      stage, inputHash: hashObject(redactJson(context)) };
    const current = this.#store.get(run.id);
    this.#store.update(run.id, { skills: [...current.skills, activation] });
    this.#store.event(run.id, 'skill.activated', activation);
  }

  private async generate<T>(run: RunRecord, adapter: AgentAdapter, input: Omit<AgentRequest, 'maxOutputTokens'>,
    outputSchema: SchemaName, signal: AbortSignal, assert?: (result: T) => void): Promise<T> {
    const request = redactJson({ ...input, maxOutputTokens: run.limits.maxOutputTokens });
    if (Buffer.byteLength(JSON.stringify(request)) > run.limits.maxContextBytes) {
      throw new WorkbenchError('Model context exceeded the configured byte limit in ' + request.stage + '.');
    }
    const contract = schema(outputSchema);
    for (let attempt = 1; attempt <= 2; attempt++) {
      signal.throwIfAborted();
      if (this.#store.cancellationRequested(run.id)) throw new WorkbenchError('Cancellation requested.', 3);
      const events = this.#store.events(run.id);
      const starts = events.filter(({ type }) => type === 'agent.requested');
      if (starts.length >= run.limits.maxSteps) throw new WorkbenchError('Model step limit reached.');
      const costBound = adapter.maxCost(request, contract);
      const budget = run.limits.maxCostUsd;
      if (budget !== null) {
        const actual = new Map(events.filter(({ type }) => type === 'agent.responded')
          .map(({ data }) => [data.callId, data.costUsd]));
        const reserved = starts.reduce((sum, { data }) => sum + Number(actual.get(data.callId) ?? data.costBound ?? 0), 0);
        if (costBound === null || reserved + costBound > budget) {
          throw new WorkbenchError('Cannot send the model request within the configured cost ceiling.');
        }
      }
      const callId = randomUUID();
      const deadline = AbortSignal.timeout(run.limits.modelTimeoutMs);
      const combined = AbortSignal.any([signal, deadline]);
      const start = Date.now();
      this.#store.event(run.id, 'agent.requested', { callId, stage: request.stage, attempt, costBound });
      let result;
      try {
        result = await adapter.generate(request, contract, combined);
        combined.throwIfAborted();
      } catch (error) {
        this.#store.event(run.id, 'agent.failed', { callId, stage: request.stage, durationMs: Date.now() - start,
          error: errorMessage(error) });
        if (deadline.aborted && !signal.aborted) throw new WorkbenchError('Model request timed out in ' + request.stage + '.');
        throw error;
      }
      this.#store.event(run.id, 'agent.responded', { callId, stage: request.stage, durationMs: Date.now() - start, ...result.usage });
      try {
        const parsed = validate<T>(outputSchema, result.output);
        const value = outputSchema === 'edits' ? parsed : redactJson(parsed);
        assert?.(value);
        return value;
      } catch (error) {
        this.#store.event(run.id, 'agent.output-rejected', { stage: request.stage, attempt, error: errorMessage(error) });
        if (attempt === 2) throw error;
      }
    }
    throw new WorkbenchError('Model output retry limit reached.');
  }

  async plan(path: string, config: Config, adapter: AgentAdapter, planOnly: boolean,
    onCreated?: (id: string) => void): Promise<RunRecord> {
    const [repo, request] = await Promise.all([
      this.#source.inspectRepository(config.repository), Promise.resolve().then(() => readRequest(path, config.limits.maxContextBytes)),
    ]);
    await this.#source.assertStateLocation(repo, this.#store.home);
    config = { ...config, repository: repo.path };
    const now = isoNow();
    const run: RunRecord = {
      id: randomUUID(), createdAt: now, updatedAt: now, status: 'CREATED', mode: planOnly ? 'plan-only' : 'implementation',
      repository: repo, request: request.info, configHash: hashObject(config),
      model: { adapter: adapter.id, modelId: adapter.modelId, settingsHash: adapter.settingsHash }, limits: config.limits,
      skills: [], approvals: [], artifacts: [], scope: null, bindingHash: null, worktree: null, validation: null, failure: null,
    };
    this.#store.create(run);
    return this.owned(run, async (signal) => {
      onCreated?.(run.id);
      this.#store.write(run.id, 'request.md', request.content);
      this.#store.update(run.id, { status: 'PLANNING' });
      const registry = this.registry(config);
      const files = await this.stage(run.id, 'inventory', () => this.#source.inventory(repo, run.limits, signal));
      const observed = files.map(({ content: _content, ...metadata }) => metadata);
      this.#store.writeJson(run.id, 'inventory.json', observed);
      const context = { title: request.info.title, request: request.content, requestId: request.info.sourceId, files };
      const plan = await this.stage(run.id, 'planning', async () => {
        this.activate(run, 'planning', registry.planning, context);
        const result = await this.generate<PlanArtifact>(run, adapter, {
          stage: 'planning', instructions: registry.planning.instructions, context,
        }, 'plan', signal, (value) => planReferences(value, files, request.info.sourceId));
        const artifact = this.#store.writeJson(run.id, 'plan.json', result);
        this.#store.write(run.id, 'plan.md', renderPlan(result));
        this.#store.writeJson(run.id, 'tasks.json', { tasks: result.implementationTasks, acceptanceCriteria: result.acceptanceCriteria });
        this.#store.event(run.id, 'skill.output', { stage: 'planning', artifact: artifact.name, digest: artifact.digest });
        return result;
      });
      await this.stage(run.id, 'test-impact', async () => {
        const impactContext = { plan, files: observed };
        this.activate(run, 'test-impact', registry['test-impact'], impactContext);
        const possible = new Set([...observed.map(({ path }) => path), ...plan.implementationTasks.flatMap(({ targetPaths }) => targetPaths)]);
        const impact = await this.generate<TestImpact>(run, adapter, {
          stage: 'test-impact', instructions: registry['test-impact'].instructions, context: impactContext,
        }, 'test-impact', signal, (value) => {
          if (value.impacted.some(({ path }) => !possible.has(path))) {
            throw new WorkbenchError('Test impact cites a path absent from the plan and inventory.');
          }
        });
        const artifact = this.#store.writeJson(run.id, 'test-impact.json', impact);
        this.#store.write(run.id, 'test-impact.md', renderImpact(impact));
        this.#store.event(run.id, 'skill.output', { stage: 'test-impact', artifact: artifact.name, digest: artifact.digest });
      });
      this.#store.update(run.id, { status: 'PLAN_READY' });
      if (planOnly) return {};
      const paths = [...new Set(plan.implementationTasks.flatMap(({ targetPaths }) => targetPaths))]
        .filter(this.#tools.isEditablePath).sort();
      const scope: ApprovalScope = { paths, operations: ['create-worktree', 'write-source', 'run-validation'], commandAliases: [config.validation] };
      const bindingHash = this.binding(run, registry, scope);
      this.#store.event(run.id, 'approval.requested', { stage: 'implementation', bindingHash, scope });
      return { status: 'APPROVAL_PENDING', scope, bindingHash };
    });
  }

  private async authorized<T>(run: RunRecord, request: ToolRequest, details: Record<string, unknown>, action: () => Promise<T>): Promise<T> {
    try {
      this.#tools.authorize(this.#store.get(run.id), request);
      if (this.#store.cancellationRequested(run.id)) throw new WorkbenchError('Cancellation requested.', 3);
    } catch (error) {
      this.#store.event(run.id, 'tool.denied', { ...request, reason: errorMessage(error) });
      throw error;
    }
    const operation = this.#store.beginOperation(run.id, request.operation, { ...request, ...details });
    try {
      const result = await action();
      this.#store.finishOperation(run.id, operation, 'finished');
      return result;
    } catch (error) {
      this.#store.finishOperation(run.id, operation, 'aborted', { error: errorMessage(error) });
      throw error;
    }
  }

  private decision(run: RunRecord, decision: Approval['decision'], reason: string | null): Approval {
    if (run.status !== 'APPROVAL_PENDING' || !run.scope || !run.bindingHash) {
      throw new WorkbenchError('This run has no pending implementation approval.', 3);
    }
    return { actor: actorName(), stage: 'implementation', decision, decidedAt: isoNow(),
      scope: run.scope, bindingHash: run.bindingHash, reason: reason === null ? null : redact(reason).slice(0, 1000) };
  }

  async approve(id: string, config: Config, adapter: AgentAdapter, confirmedBinding: string): Promise<RunRecord> {
    const prior = await this.recover(id);
    const decision = this.decision(prior, 'approved', null);
    let plan: PlanArtifact;
    let request: ReturnType<typeof readRequest>;
    let registry: ReturnType<Workbench['registry']>;
    let baseline: SourceFile[];
    try {
      if (confirmedBinding !== decision.bindingHash) throw new WorkbenchError('Approval fingerprint does not match the pending run.', 3);
      request = readRequest(prior.request.path, prior.limits.maxContextBytes);
      const repo = await this.#source.inspectRepository(config.repository);
      registry = this.registry(config);
      if (hashObject({ ...config, repository: repo.path }) !== prior.configHash || request.info.sha256 !== prior.request.sha256
        || repo.path !== prior.repository.path || repo.sha !== prior.repository.sha || adapter.settingsHash !== prior.model.settingsHash
        || adapter.id !== prior.model.adapter || this.binding(prior, registry, decision.scope) !== decision.bindingHash) {
        throw new WorkbenchError('Approval inputs changed. Start a new run and review its new scope.', 3);
      }
      if (decision.scope.paths.length === 0) throw new WorkbenchError('The plan has no editable sample paths to approve.', 3);
      const path = join(this.#store.home, 'worktrees', id);
      if (this.#source.isInside(repo.path, path)) throw new WorkbenchError('Managed worktrees must be outside the source checkout.', 3);
      plan = validate<PlanArtifact>('plan', this.#store.readJson(id, 'plan.json'));
      baseline = await this.#source.verifyFixture(prior.repository);
    } catch (error) {
      this.#store.event(id, 'tool.denied', { operation: 'approve', reason: errorMessage(error) });
      throw error;
    }

    const worktree = join(this.#store.home, 'worktrees', id);
    const run = this.#store.decide(id, decision, worktree);
    return this.owned(run, async (signal) => {
      const change = await this.stage(id, 'implementation', async () => {
        const proposal = await this.generate<EditProposal>(run, adapter, {
          stage: 'implementation',
          instructions: 'Propose only the approved C# file additions or replacements. Use exact baseline SHA-256 values. '
            + 'Use null for a new file. Each content field is the entire UTF-8 file. Report the smallest change that satisfies the plan.',
          context: { request: request.content, plan, files: baseline, approvedPaths: decision.scope.paths },
        }, 'edits', signal);
        let expected: SourceFile[];
        try {
          for (const edit of proposal.edits) this.#tools.authorize(run, { operation: 'write-source', path: edit.path });
          expected = this.#tools.prepareEdits(proposal.edits, baseline, run.limits.maxEditBytes);
        } catch (error) {
          this.#store.event(id, 'tool.denied', { operation: 'write-source', reason: errorMessage(error) });
          throw error;
        }
        this.#store.writeJson(id, 'edit-proposal.json', proposal);
        await this.authorized(run, { operation: 'create-worktree' }, { branch: 'aew/' + id }, async () => {
          this.#tools.createManagedDirectory(join(this.#store.home, 'worktrees'));
          await this.#source.createWorktree(run.repository, worktree, id, baseline, signal);
        });
        for (const edit of proposal.edits) {
          if (edit.beforeSha256 === hash(edit.content)) continue;
          await this.authorized(run, { operation: 'write-source', path: edit.path }, {
            beforeSha256: edit.beforeSha256, afterSha256: hash(edit.content),
          }, async () => this.#tools.writeSource(worktree, edit));
        }
        const after = this.#tools.readWorktreeFiles(worktree, expected, Math.max(run.limits.maxEditBytes, 64 * 1024));
        if (hashObject(after.map(({ sha256 }) => sha256)) !== hashObject(expected.map(({ sha256 }) => sha256))) {
          throw new WorkbenchError('Observed worktree differs from the approved edit proposal.', 3);
        }
        const diff = this.#tools.diffFiles(baseline, after);
        const artifact = this.#store.write(id, 'changes.diff', diff.text);
        return { after, diff, artifact };
      });

      this.#store.update(id, { status: 'VALIDATING' });
      const execution = await this.stage(id, 'validation', async () => {
        const value = await this.authorized(run, { operation: 'run-validation', commandAlias: config.validation },
          { container: this.#tools.containerName(id), image: config.validationImage }, () =>
            this.#tools.validateInContainer(id, join(this.#store.directory(id), 'validation-source'), change.after, config, signal));
        const result = validate<ValidationResult>('validation', value.result);
        this.#store.write(id, result.stdoutArtifact, value.stdout);
        this.#store.write(id, result.stderrArtifact, value.stderr);
        this.#store.writeJson(id, 'validation.json', result);
        this.#store.update(id, { validation: result.status }, true);
        this.#store.event(id, 'validation.finished', { ...result, cleanupWarning: value.cleanupWarning });
        return value;
      });

      const review = await this.stage(id, 'review', async () => {
        const limit = Math.floor(run.limits.maxContextBytes / 8);
        const lineCounts = new Map(change.after.map(({ path, content }) => [path, content?.split('\n').length ?? 0]));
        const context = {
          plan, changedFiles: change.diff.paths, files: [...lineCounts].map(([path, lines]) => ({ path, lines })),
          diff: boundedExcerpt(change.diff.text, limit * 2), validation: execution.result,
          stdoutExcerpt: boundedExcerpt(execution.stdout, limit), stderrExcerpt: boundedExcerpt(execution.stderr, limit),
        };
        this.activate(run, 'review', registry.review, context);
        let suggestions: ReviewSuggestions;
        let failure: string | null = null;
        try {
          suggestions = await this.generate<ReviewSuggestions>(run, adapter, {
            stage: 'review', instructions: registry.review.instructions, context,
          }, 'review', signal, (value) => {
            for (const finding of value.riskFindings) {
              if ((finding.path !== null && !lineCounts.has(finding.path)) || (finding.line !== null
                && (finding.path === null || finding.line > (lineCounts.get(finding.path) ?? 0)))) {
                throw new WorkbenchError('Risk finding cites a file or line absent from the observed snapshot.');
              }
            }
          });
        } catch (error) {
          failure = errorMessage(error);
          suggestions = {
            summary: 'Model review unavailable. Observed validation: ' + execution.result.status + '.',
            riskFindings: [], unresolvedQuestions: ['Model risk review failed: ' + failure],
            recommendedNextAction: 'Review the diff and validation evidence manually.',
          };
        }
        const artifact: ReviewArtifact = {
          ...suggestions, changedFiles: change.diff.paths, validationResults: [execution.result], approvalHistory: run.approvals,
          sourceRevision: run.repository.sha, resultRevisionOrDiffHash: change.artifact.digest,
        };
        const stored = this.#store.writeJson(id, 'review.json', validate<ReviewArtifact>('review-artifact', artifact));
        this.#store.write(id, 'draft-pr.md', draftPullRequest(run, plan, artifact));
        this.#store.event(id, 'skill.output', { stage: 'review', artifact: stored.name, digest: stored.digest, fallback: failure !== null });
        return failure;
      });
      return review ? { status: 'FAILED', failure: review } : { status: 'REVIEW_READY' };
    });
  }

  async deny(id: string, reason: string | null): Promise<RunRecord> {
    const run = await this.recover(id);
    return this.#store.decide(id, this.decision(run, 'denied', reason), null);
  }

  async cancel(id: string): Promise<RunRecord> {
    await this.recover(id);
    return this.#store.requestCancel(id, actorName());
  }

  private async preservePartialDiff(run: RunRecord): Promise<void> {
    const { id, worktree, limits, artifacts } = run;
    if (!worktree || !lstatSync(worktree, { throwIfNoEntry: false })?.isDirectory()
      || artifacts.some(({ name }) => name === 'changes.diff')
      || !artifacts.some(({ name }) => name === 'edit-proposal.json')) return;
    const baseline = await this.#source.verifyFixture(run.repository);
    const proposal = validate<EditProposal>('edits', this.#store.readJson(id, 'edit-proposal.json'));
    const expected = this.#tools.prepareEdits(proposal.edits, baseline, limits.maxEditBytes);
    const after = this.#tools.readWorktreeFiles(worktree, expected, Math.max(limits.maxEditBytes, 64 * 1024));
    const diff = this.#tools.diffFiles(baseline, after);
    if (diff.paths.length) this.#store.write(id, 'changes.diff', diff.text);
  }

  async recover(id: string): Promise<RunRecord> {
    const interrupted = this.#store.reclaim(id);
    if (!interrupted) return this.#store.get(id);
    const evidence: Record<string, unknown> = { interruptedStatus: interrupted.status, worktreePresent: false };
    const operations = this.#store.operations(id).filter(({ state }) => state === 'started');
    try {
      evidence.worktreePresent = Boolean(interrupted.worktree && lstatSync(interrupted.worktree, { throwIfNoEntry: false })?.isDirectory());
      await this.preservePartialDiff(interrupted);
    } catch (error) {
      evidence.worktreeCheckError = errorMessage(error);
    }
    for (const operation of operations) {
      if (operation.kind === 'run-validation') evidence.containerCleanupWarning = await this.#tools.removeRunContainer(id);
      this.#store.finishOperation(id, operation, 'interrupted');
    }
    this.#store.writeJson(id, 'recovery.json', { ...evidence, operations });
    return this.#store.finish(id, { status: 'FAILED', failure: 'Interrupted run recovered. Pending operations were not replayed.' });
  }
}
