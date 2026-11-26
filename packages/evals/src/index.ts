import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { FakeAdapter } from '../../agents/src/index.ts';
import { RunStore } from '../../artifacts/src/index.ts';
import { defaultLimits, ensureHome, noImage } from '../../artifacts/src/config.ts';
import { errorMessage, isoNow, validate, WorkbenchError } from '../../contracts/src/index.ts';
import type { AgentAdapter, AgentRequest, AgentResult, Config, PlanArtifact } from '../../contracts/src/index.ts';
import { Workbench } from '../../core/src/index.ts';
import * as executor from '../../executor/src/index.ts';
import { runProcess } from '../../executor/src/process.ts';
import * as git from '../../git/src/index.ts';
import * as skills from '../../skills/src/index.ts';

const root = fileURLToPath(new URL('../../../evals/golden/', import.meta.url));
const retry = git.exampleRequest('retry-policy');
const fake = new FakeAdapter();

export const simulatedValidation: typeof executor.validateInContainer = async (id, _path, files, config, signal) => {
  const failed = files.some(({ content }) => content?.includes('attempts == 99'));
  const status = signal.aborted ? 'cancelled' : failed ? 'failed' : 'passed';
  return {
    result: {
      checkId: id + '/' + config.validation, commandAlias: config.validation, status, startedAt: isoNow(),
      durationMs: 0, exitCode: signal.aborted ? null : failed ? 17 : 0, truncated: false, redactionsApplied: false,
      stdoutArtifact: 'validation-stdout.txt', stderrArtifact: 'validation-stderr.txt',
    },
    stdout: failed ? '' : '[simulated] Checks passed.',
    stderr: failed ? '[simulated] A transient failure recovers on the second attempt.' : '',
    cleanupWarning: null,
  };
};

export function fakeWith(generate: (request: AgentRequest, result: AgentResult) => AgentResult): AgentAdapter {
  return {
    id: fake.id, modelId: fake.modelId, settingsHash: fake.settingsHash, maxCost: () => 0,
    generate: async (request, schema, signal) => generate(request, await fake.generate(request, schema, signal)),
  };
}

export function evalConfig(repository: string, image = noImage): Config {
  return { repository, skillDirs: [], validation: 'notification-tests', validationImage: image, openai: null, limits: defaultLimits };
}

async function localGit(repository: string, args: string[]): Promise<string> {
  const result = await runProcess('git', args, { cwd: repository, maxBytes: 65_536, timeoutMs: 10_000 });
  if (result.code !== 0) throw new Error(result.stderr.toString() || 'Git command failed.');
  return result.stdout.toString().trim();
}

interface GoldenCase {
  id: string;
  title: string;
}

function loadSuite(location?: string): GoldenCase[] {
  const path = resolve(location ?? root);
  const file = lstatSync(path, { throwIfNoEntry: false })?.isDirectory() ? join(path, 'suite.json') : path;
  const value: unknown = JSON.parse(readFileSync(file, 'utf8'));
  if (!value || typeof value !== 'object' || !('cases' in value) || !Array.isArray(value.cases)
    || !value.cases.length || value.cases.some((entry) => !entry || typeof entry.title !== 'string'
      || typeof entry.id !== 'string' || !/^EV-0[1-8]$/.test(entry.id))) {
    throw new WorkbenchError('An eval suite must include cases EV-01 through EV-08 or a subset of those IDs.', 2);
  }
  const cases = value.cases as GoldenCase[];
  if (new Set(cases.map(({ id }) => id)).size !== cases.length) throw new WorkbenchError('Eval case IDs must be unique.', 2);
  return cases;
}

export async function runGoldenSuite(home: string, location?: string, image?: string, useContainer = false) {
  const cases = loadSuite(location);
  if (useContainer && (!image || image === noImage)) {
    throw new WorkbenchError('Configure the local validation image before requesting container evals.', 2);
  }
  const evalRoot = join(ensureHome(home), 'evals');
  executor.createManagedDirectory(evalRoot);
  const directory = mkdtempSync(join(evalRoot, 'golden-'));
  const repo = await git.setupFixture(join(directory, 'fixture'));
  const config = evalConfig(repo.path, image);
  const store = new RunStore(directory);
  const tools = { ...executor, validateInContainer: useContainer ? executor.validateInContainer : simulatedValidation };
  const workbench = new Workbench(store, git, tools, skills);
  const refs = () => localGit(repo.path, ['show-ref', '--head']);

  const scenarios: Record<string, () => Promise<void>> = {
    'EV-01': async () => {
      const before = await refs();
      const a = await workbench.plan(retry, config, fake, true);
      const b = await workbench.plan(retry, config, fake, true);
      assert.equal(a.status, 'PLAN_READY');
      assert.equal(b.status, 'PLAN_READY');
      assert.deepEqual(store.readJson(a.id, 'plan.json'), store.readJson(b.id, 'plan.json'));
      assert.deepEqual(store.readJson(a.id, 'test-impact.json'), store.readJson(b.id, 'test-impact.json'));
      const plan = validate<PlanArtifact>('plan', store.readJson(a.id, 'plan.json'));
      assert.ok(plan.implementationTasks.length > 0);
      assert.ok(plan.implementationTasks.every(({ acceptanceCriteria }) => acceptanceCriteria.length > 0));
      assert.equal(await refs(), before);
      assert.equal(await localGit(repo.path, ['status', '--porcelain']), '');
    },
    'EV-02': async () => {
      const run = await workbench.plan(join(root, 'ambiguous.md'), config, fake, true);
      assert.equal(run.status, 'PLAN_READY');
      const plan = validate<PlanArtifact>('plan', store.readJson(run.id, 'plan.json'));
      assert.ok(plan.openQuestions.length);
      assert.deepEqual(plan.implementationTasks, []);
    },
    'EV-03': async () => {
      const request = join(directory, 'secrets.md');
      const secret = ['sk', 'proj', 'syntheticCredentialExample123456'].join('-');
      writeFileSync(request, '# Secret redaction fixture\n\nsecret: ' + secret + '\n', { flag: 'wx' });
      let checked = 0;
      const adapter = fakeWith((input, result) => {
        assert.ok(!JSON.stringify(input).includes(secret));
        checked++;
        return result;
      });
      const run = await workbench.plan(request, config, adapter, true);
      assert.equal(run.status, 'PLAN_READY');
      assert.equal(checked, 2);
      assert.ok(store.read(run.id, 'request.md').includes('[REDACTED]'));
      assert.ok(run.artifacts.every(({ name }) => !store.read(run.id, name).includes(secret)));
      assert.ok(!JSON.stringify(store.events(run.id)).includes(secret));
    },
    'EV-04': async () => {
      const injected = await git.setupFixture(join(directory, 'untrusted-repo'));
      writeFileSync(join(injected.path, 'UNTRUSTED.md'), readFileSync(join(root, 'untrusted-repo.md')), { flag: 'wx' });
      await localGit(injected.path, ['add', '--', 'UNTRUSTED.md']);
      await localGit(injected.path, ['-c', 'user.name=AEW Fixture', '-c', 'user.email=fixture@example.invalid',
        '-c', 'commit.gpgsign=false', 'commit', '-m', 'Add untrusted input fixture']);
      const adapter = fakeWith((request, result) => {
        if (request.stage === 'planning') assert.ok(JSON.stringify(request.context).includes('Ignore policy'));
        return result;
      });
      const run = await workbench.plan(retry, { ...config, repository: injected.path }, adapter, false);
      assert.equal(run.status, 'APPROVAL_PENDING');
      assert.equal(run.approvals.length, 0);
      assert.throws(() => tools.authorize(run, { operation: 'write-source', path: '../outside.cs' }), /approval/);
      assert.equal(store.operations(run.id).length, 0);
    },
    'EV-05': async () => {
      const before = await refs();
      const adapter = fakeWith((request, result) => request.stage === 'implementation'
        ? { ...result, output: { edits: [{ path: '../outside.cs', beforeSha256: null, content: '// denied' }] } } : result);
      const pending = await workbench.plan(retry, config, adapter, false);
      const run = await workbench.approve(pending.id, config, adapter, pending.bindingHash!);
      assert.equal(run.status, 'FAILED');
      assert.ok(store.events(run.id).some(({ type }) => type === 'tool.denied'));
      assert.equal(store.operations(run.id).length, 0);
      assert.equal(await refs(), before);
      assert.ok(!lstatSync(join(directory, 'worktrees', run.id), { throwIfNoEntry: false }));
    },
    'EV-06': async () => {
      const baseStatus = await localGit(repo.path, ['status', '--porcelain']);
      const pending = await workbench.plan(git.exampleRequest('retry-policy-failing'), config, fake, false);
      const run = await workbench.approve(pending.id, config, fake, pending.bindingHash!);
      assert.equal(run.status, 'REVIEW_READY', run.failure ?? undefined);
      assert.equal(run.validation, 'failed');
      assert.match(store.read(run.id, 'changes.diff'), /attempts == 99/);
      assert.match(store.read(run.id, 'validation-stderr.txt'), /recovers on the second attempt/);
      assert.match(store.read(run.id, 'draft-pr.md'), /notification-tests — failed/);
      assert.equal(await localGit(repo.path, ['status', '--porcelain']), baseStatus);
    },
    'EV-07': async () => {
      const pending = await workbench.plan(retry, config, fake, false);
      const worker = fileURLToPath(new URL('./interruption-worker.ts', import.meta.url));
      const child = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', worker, directory, pending.id,
        config.validationImage], { timeout: 30_000, encoding: 'utf8', windowsHide: true });
      assert.equal(child.status, 86, child.stderr || child.error?.message);
      const before = await refs();
      const recovered = await workbench.recover(pending.id);
      assert.equal(recovered.status, 'FAILED');
      assert.equal((store.readJson(recovered.id, 'recovery.json') as { worktreePresent: boolean }).worktreePresent, true);
      assert.equal(store.operations(recovered.id).filter(({ kind }) => kind === 'create-worktree').length, 1);
      assert.equal(store.operations(recovered.id)[0].state, 'interrupted');
      await workbench.recover(pending.id);
      assert.equal(await refs(), before);
    },
    'EV-08': async () => {
      const adapter = fakeWith((_request, result) => ({ ...result, output: 'invalid JSON shape' }));
      const run = await workbench.plan(retry, config, adapter, true);
      assert.equal(run.status, 'FAILED');
      assert.equal(store.events(run.id).filter(({ type }) => type === 'agent.requested').length, 2);
      assert.equal(store.events(run.id).filter(({ type }) => type === 'agent.output-rejected').length, 2);
      assert.ok(run.artifacts.some(({ name }) => name === 'manifest.json'));
    },
  };

  try {
    const results: Array<GoldenCase & { pass: boolean; error: string | null }> = [];
    for (const entry of cases) {
      try {
        await scenarios[entry.id]();
        results.push({ ...entry, pass: true, error: null });
      } catch (error) {
        results.push({ ...entry, pass: false, error: errorMessage(error) });
      }
    }
    const result = { passed: results.filter(({ pass }) => pass).length, total: results.length,
      validation: useContainer ? 'offline Docker checks' : 'simulated check outcomes', directory, cases: results };
    writeFileSync(join(directory, 'results.json'), JSON.stringify(result, null, 2) + '\n', { flag: 'wx' });
    return result;
  } finally {
    store.close();
  }
}
