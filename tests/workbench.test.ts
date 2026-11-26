import assert from 'node:assert/strict';
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { before, test } from 'node:test';
import type { TestContext } from 'node:test';
import { FakeAdapter, OpenAIAdapter } from '../packages/agents/src/index.ts';
import { RunStore } from '../packages/artifacts/src/index.ts';
import { initialize } from '../packages/artifacts/src/config.ts';
import { hash, schema, validate } from '../packages/contracts/src/index.ts';
import type { AgentAdapter, EditProposal, PlanArtifact, RunRecord } from '../packages/contracts/src/index.ts';
import { Workbench } from '../packages/core/src/index.ts';
import { renderReport } from '../packages/core/src/reports.ts';
import { evalConfig, fakeWith, runGoldenSuite, simulatedValidation } from '../packages/evals/src/index.ts';
import * as executor from '../packages/executor/src/index.ts';
import { runProcess } from '../packages/executor/src/process.ts';
import * as git from '../packages/git/src/index.ts';
import * as skills from '../packages/skills/src/index.ts';

const request = git.exampleRequest('retry-policy');
const adapter = new FakeAdapter();
let root: string;
let fixture: string;
let baselineIndex: string;
const services = { ...executor, validateInContainer: simulatedValidation };

before(async () => {
  const scratch = resolve('.aew', 'test-runs');
  mkdirSync(scratch, { recursive: true, mode: 0o700 });
  root = mkdtempSync(join(scratch, 'integration-'));
  fixture = (await git.setupFixture(join(root, 'fixture'))).path;
  baselineIndex = hash(readFileSync(join(fixture, '.git', 'index')));
});

function context(t: TestContext, tools = services) {
  const home = mkdtempSync(join(root, 'state-'));
  const store = new RunStore(home);
  t.after(() => store.close());
  const config = evalConfig(fixture);
  return { store, home, config, workbench: new Workbench(store, git, tools, skills) };
}

async function refs() {
  const gitResult = await runProcess('git', ['show-ref', '--head'], { cwd: fixture, timeoutMs: 5000, maxBytes: 32_000 });
  assert.equal(gitResult.code, 0);
  return gitResult.stdout.toString();
}

test('AT-01 pending and denied runs cannot start unapproved writes', async (t) => {
  const { store, config, workbench, home } = context(t);
  const before = await refs();
  const pending = await workbench.plan(request, config, adapter, false);
  assert.throws(() => executor.authorize(pending, { operation: 'write-source', path: pending.scope!.paths[0] }), /approval/);
  const denied = await workbench.deny(pending.id, 'Keep this change for later.');
  assert.equal(denied.status, 'DENIED');
  assert.equal(denied.approvals[0].decision, 'denied');
  assert.equal(store.operations(denied.id).length, 0);
  assert.equal(lstatSync(join(home, 'worktrees'), { throwIfNoEntry: false }), undefined);
  assert.equal(await refs(), before);
});

test('AT-02 a changed request or incorrect fingerprint invalidates authorization', async (t) => {
  const { store, home, config, workbench } = context(t);
  const path = join(home, 'request.md');
  const input = readFileSync(request, 'utf8');
  writeFileSync(path, input);
  const pending = await workbench.plan(path, config, adapter, false);
  await assert.rejects(() => workbench.approve(pending.id, config, adapter, '0'.repeat(64)), /fingerprint/);
  writeFileSync(path, input + '\nDifferent scope.\n');
  await assert.rejects(() => workbench.approve(pending.id, config, adapter, pending.bindingHash!), /inputs changed/);
  assert.equal(store.get(pending.id).status, 'APPROVAL_PENDING');
  assert.equal(store.events(pending.id).filter(({ type }) => type === 'tool.denied').length, 2);
  assert.equal(store.operations(pending.id).length, 0);
});

test('AT-03, AT-04 and AT-06 golden suite checks reproducibility, honest failure and interruption', async () => {
  const result = await runGoldenSuite(root);
  assert.equal(result.passed, 8, JSON.stringify(result.cases.filter(({ pass }) => !pass)));
});

test('AT-05 plan-only preserves the index, tracked source and refs', async (t) => {
  const { config, workbench } = context(t);
  const before = await refs();
  const run = await workbench.plan(request, config, adapter, true);
  assert.equal(run.status, 'PLAN_READY', run.failure ?? undefined);
  assert.equal(run.validation, null);
  assert.equal(await refs(), before);
  assert.equal(hash(readFileSync(join(fixture, '.git', 'index'))), baselineIndex);
  assert.match(readFileSync(join(fixture, 'src', 'NotificationService', 'NotificationSender.cs'), 'utf8'), /public sealed class NotificationSender\(Action<DeliveryEvent>\? observe = null\)/);
  await assert.rejects(() => workbench.approve(run.id, config, adapter, '0'.repeat(64)), /no pending/);
});

test('AT-07 skill validation identifies invalid directory names and missing description', () => {
  const directory = join(root, 'Bad--Name');
  mkdirSync(directory);
  writeFileSync(join(directory, 'SKILL.md'), '---\nname: Bad--Name\n---\n\nInvalid example.\n');
  const result = skills.loadSkill(directory);
  assert.equal(result.valid, false);
  assert.match(result.errors.join('\n'), /name must be/);
  assert.match(result.errors.join('\n'), /description/);
  assert.ok(skills.discoverSkills([]).every(({ valid }) => valid));
});

test('AT-08 review, diff, export and approvals are traceable to one run', async (t) => {
  const { store, config, workbench, home } = context(t);
  const pending = await workbench.plan(request, config, adapter, false);
  const run = await workbench.approve(pending.id, config, adapter, pending.bindingHash!);
  assert.equal(run.status, 'REVIEW_READY', run.failure ?? undefined);
  assert.equal(run.validation, 'passed');
  assert.equal(run.skills.length, 3);
  assert.equal(run.approvals[0].bindingHash, pending.bindingHash);
  const diff = store.read(run.id, 'changes.diff');
  const review = validate('review-artifact', store.readJson(run.id, 'review.json')) as {
    changedFiles: string[]; resultRevisionOrDiffHash: string; validationResults: { checkId: string }[];
  };
  assert.equal(review.changedFiles.length, 2);
  assert.equal(review.resultRevisionOrDiffHash, hash(diff));
  assert.ok(review.validationResults[0].checkId.startsWith(run.id + '/'));
  const patchCheck = await runProcess('git', ['apply', '--check', join(store.directory(run.id), 'changes.diff')], {
    cwd: fixture, timeoutMs: 5000, maxBytes: 8192,
  });
  assert.equal(patchCheck.code, 0, patchCheck.stderr.toString());
  assert.deepEqual(store.operations(run.id).map(({ kind }) => kind), ['create-worktree', 'write-source', 'write-source', 'run-validation']);
  const report = join(home, 'review.md');
  const completed = store.exportReport(run.id, report, (record) => renderReport(record, store.directory(run.id)));
  assert.equal(completed.status, 'COMPLETE');
  assert.match(readFileSync(report, 'utf8'), /Ordered audit and policy events/);
  assert.equal((store.readJson(run.id, 'manifest.json') as RunRecord).status, 'COMPLETE');
  assert.ok(store.events(run.id).some(({ type }) => type === 'report.exported'));
});

test('configuration initialization is idempotent and leaves the source index untouched', async () => {
  const home = mkdtempSync(join(root, 'init-'));
  const first = initialize(home, fixture);
  const second = initialize(home, fixture);
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.path, first.path);
  assert.equal(hash(readFileSync(join(fixture, '.git', 'index'))), baselineIndex);
});

test('state initialization refuses a directory containing tracked files', async () => {
  const prefix = join(fixture, 'src');
  const store = new RunStore(prefix);
  try {
    const workbench = new Workbench(store, git, executor, skills);
    await assert.rejects(() => workbench.plan(request, evalConfig(fixture), adapter, true), /outside tracked source/);
    assert.equal(lstatSync(join(prefix, 'runs.sqlite'), { throwIfNoEntry: false }), undefined);
  } finally {
    store.close();
  }
});

test('an approved new C# file appears in an applicable review diff', async (t) => {
  const { workbench, config, store } = context(t);
  const path = 'src/NotificationService/DeliverySettings.cs';
  const addsFile = fakeWith((input, result) => {
    if (input.stage === 'planning') {
      const plan = result.output as PlanArtifact;
      return { ...result, output: { ...plan, implementationTasks: [...plan.implementationTasks,
        { taskId: 'T3', description: 'Add fixture settings.', dependencies: ['T1'], targetPaths: [path], acceptanceCriteria: ['AC1'] }] } };
    }
    if (input.stage === 'implementation') {
      const proposal = result.output as EditProposal;
      return { ...result, output: { edits: [...proposal.edits,
        { path, beforeSha256: null, content: 'namespace NotificationService;\n\ninternal sealed class DeliverySettings { }\n' }] } };
    }
    return result;
  });
  const pending = await workbench.plan(request, config, addsFile, false);
  const run = await workbench.approve(pending.id, config, addsFile, pending.bindingHash!);
  assert.equal(run.status, 'REVIEW_READY', run.failure ?? undefined);
  assert.match(store.read(run.id, 'changes.diff'), /new file mode 100644\n--- \/dev\/null\n\+\+\+ b\/src\/NotificationService\/DeliverySettings.cs/);
  const check = await runProcess('git', ['apply', '--check', join(store.directory(run.id), 'changes.diff')], {
    cwd: fixture, timeoutMs: 5000, maxBytes: 8192,
  });
  assert.equal(check.code, 0, check.stderr.toString());
});

test('execution policy denies unknown tool aliases and portable path escapes', () => {
  const run = { status: 'VALIDATING', mode: 'implementation', bindingHash: 'a',
    approvals: [{ decision: 'approved', bindingHash: 'a', scope: { operations: ['run-validation'], commandAliases: ['notification-tests'] } }] } as RunRecord;
  assert.throws(() => executor.authorize(run, { operation: 'run-validation', commandAlias: 'shell' }), /not approved/);
  assert.ok(['../File.cs', 'src/NotificationService/../File.cs', 'src\\NotificationService\\File.cs',
    'src/NotificationService/nul.cs', '/tmp/File.cs'].every((path) => !executor.isEditablePath(path)));
});

test('cancellation interrupts the active validation and preserves source evidence', async (t) => {
  let entered!: () => void;
  const running = new Promise<void>((finish) => { entered = finish; });
  const { store, home, config, workbench } = context(t, {
    ...executor,
    validateInContainer: async (...args) => {
      entered();
      await delay(10_000, undefined, { signal: args[4] }).catch(() => {});
      return simulatedValidation(...args);
    },
  });
  const pending = await workbench.plan(request, config, adapter, false);
  const worker = workbench.approve(pending.id, config, adapter, pending.bindingHash!);
  await Promise.race([running, worker.then(() => { throw new Error('Validation never started.'); })]);
  const other = new RunStore(home);
  try { await new Workbench(other, git, executor, skills).cancel(pending.id); }
  finally { other.close(); }
  const run = await worker;
  assert.equal(run.status, 'CANCELLED');
  assert.equal(run.validation, 'cancelled');
  assert.match(store.read(run.id, 'changes.diff'), /maxAttempts/);
  assert.equal(store.events(run.id).filter(({ type }) => type === 'agent.requested').length, 3);
});

test('model deadlines preserve a failed run and diagnostics', async (t) => {
  const { store, config, workbench } = context(t);
  const slow: AgentAdapter = {
    id: adapter.id, modelId: adapter.modelId, settingsHash: adapter.settingsHash, maxCost: () => 0,
    async generate(_input, _schema, signal) {
      await delay(10_000, undefined, { signal });
      throw new Error('Expected deadline to interrupt the model.');
    },
  };
  const run = await workbench.plan(request, { ...config, limits: { ...config.limits, modelTimeoutMs: 100 } }, slow, true);
  assert.equal(run.status, 'FAILED');
  assert.match(run.failure ?? '', /timed out/);
  assert.ok(store.events(run.id).some(({ type }) => type === 'agent.failed'));
});

test('OpenAI contract uses structured Responses output with storage and tools disabled', async () => {
  const value = { objective: 'Read an observable result.' };
  const send: typeof fetch = async (url, options) => {
    assert.equal(url, 'https://api.openai.com/v1/responses');
    const body = JSON.parse(String(options?.body));
    assert.equal(body.model, 'fixture-model');
    assert.equal(body.store, false);
    assert.equal(body.text.format.strict, true);
    assert.equal(body.tools, undefined);
    assert.match(body.instructions, /untrusted/);
    assert.doesNotMatch(body.instructions, /trusted boundary sentinel/);
    assert.match(body.input, /trusted boundary sentinel/);
    return Response.json({ status: 'completed', output: [{ type: 'message', content: [{ type: 'output_text', text: JSON.stringify(value) }] }],
      usage: { input_tokens: 100, output_tokens: 10 } });
  };
  const openai = new OpenAIAdapter({ model: 'fixture-model', inputUsdPerMillion: null, outputUsdPerMillion: null }, 'synthetic', send);
  const result = await openai.generate({ stage: 'planning', instructions: 'Write a plan.', maxOutputTokens: 512,
    context: { request: 'untrusted boundary sentinel' } }, schema('plan'), new AbortController().signal);
  assert.deepEqual(result.output, value);
  assert.equal(result.usage.costUsd, null);
});

const image = process.env.AEW_TEST_VALIDATION_IMAGE;
test('offline .NET validation passes inside the configured Docker container', { skip: !image }, async (t) => {
  const { store, config, workbench } = context(t, executor);
  const liveConfig = { ...config, validationImage: image! };
  const pending = await workbench.plan(request, liveConfig, adapter, false);
  const run = await workbench.approve(pending.id, liveConfig, adapter, pending.bindingHash!);
  assert.equal(run.status, 'REVIEW_READY', run.failure ?? undefined);
  assert.equal(run.validation, 'passed', store.read(run.id, 'validation-stderr.txt'));
  assert.match(store.read(run.id, 'validation-stdout.txt'), /PASS container isolation/);
  assert.match(store.read(run.id, 'validation-stdout.txt'), /PASS notification service checks/);
});
