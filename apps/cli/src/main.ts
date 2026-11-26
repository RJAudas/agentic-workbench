#!/usr/bin/env node
import { lstatSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import type { ParseArgsConfig } from 'node:util';
import { createAdapter } from '../../../packages/agents/src/index.ts';
import { RunStore } from '../../../packages/artifacts/src/index.ts';
import { effectiveConfig, homeDirectory, initialize, readConfig } from '../../../packages/artifacts/src/config.ts';
import { errorMessage, WorkbenchError } from '../../../packages/contracts/src/index.ts';
import type { ExitCode, RunRecord } from '../../../packages/contracts/src/index.ts';
import { Workbench } from '../../../packages/core/src/index.ts';
import { renderReport } from '../../../packages/core/src/reports.ts';
import { runGoldenSuite } from '../../../packages/evals/src/index.ts';
import * as executor from '../../../packages/executor/src/index.ts';
import { runProcess } from '../../../packages/executor/src/process.ts';
import * as git from '../../../packages/git/src/index.ts';
import * as skills from '../../../packages/skills/src/index.ts';

const commands = {
  doctor: 'aew doctor',
  init: 'aew init [--repo <path>] [--validation-image <sha256:id>]',
  'skills list': 'aew skills list [--json]',
  'skills validate': 'aew skills validate <skill-directory>',
  run: 'aew run <request.md> [--repo <path>] [--plan-only] [--provider fake|openai] [--json]',
  status: 'aew status <run-id> [--json]',
  report: 'aew report <run-id> [--format markdown] [--export <path>] [--json]',
  approve: 'aew approve <run-id> --stage implementation [--confirm <fingerprint>] [--json]',
  deny: 'aew deny <run-id> --stage implementation [--reason <text>] [--json]',
  cancel: 'aew cancel <run-id> [--json]',
  eval: 'aew eval [--suite <path>] [--container] [--json]',
} as const;

type Command = keyof typeof commands;

const bool = { type: 'boolean' } as const;
const string = { type: 'string' } as const;
const flags = {
  doctor: {},
  init: { repo: string, 'validation-image': string },
  'skills list': { json: bool },
  'skills validate': {},
  run: { repo: string, 'plan-only': bool, provider: string, json: bool },
  status: { json: bool },
  report: { format: string, export: string, json: bool },
  approve: { stage: string, confirm: string, json: bool },
  deny: { stage: string, reason: string, json: bool },
  cancel: { json: bool },
  eval: { suite: string, container: bool, json: bool },
} satisfies Record<Command, Record<string, typeof bool | typeof string>>;

const noPositionals = new Set<Command>(['doctor', 'init', 'skills list', 'eval']);

function printJson(value: unknown): void { console.log(JSON.stringify(value, null, 2)); }

function usage(command?: Command): void {
  console.log(command ? commands[command] + ' [--help]'
    : 'Agentic Engineering Workbench\n\n' + Object.values(commands).join('\n') + '\n\nUse --help with any command.');
}

function stateCode(run: RunRecord): ExitCode {
  if (run.status === 'DENIED' || run.status === 'CANCELLED') return 3;
  if (run.status === 'FAILED' || (run.validation !== null && run.validation !== 'passed')) return 1;
  return 0;
}

function printState(run: RunRecord, json: boolean, directory?: string): void {
  if (json) return printJson(run);
  console.log(run.id + ' ' + run.status + (run.validation ? ' · validation ' + run.validation : ''));
  if (run.failure) console.log(run.failure);
  if (directory) console.log('Evidence: ' + directory);
  if (run.status === 'APPROVAL_PENDING' && run.scope && run.bindingHash) {
    console.log('Allowed paths: ' + (run.scope.paths.join(', ') || '(no editable paths)'));
    console.log('Operations: ' + run.scope.operations.join(', '));
    console.log('Validation: ' + run.scope.commandAliases.join(', '));
    console.log('Approval fingerprint: ' + run.bindingHash);
    if (run.scope.paths.length) console.log('Review the plan, then run aew approve ' + run.id + ' --stage implementation.');
  }
  if (run.worktree && lstatSync(run.worktree, { throwIfNoEntry: false })?.isDirectory()) console.log('Worktree: ' + run.worktree);
}

async function approvalFingerprint(run: RunRecord, flag: string | undefined): Promise<string> {
  if (flag !== undefined) return flag;
  if (!process.stdin.isTTY || !process.stdout.isTTY) {
    throw new WorkbenchError('Review the scope and pass --confirm with the displayed approval fingerprint in a non-interactive terminal.', 2);
  }
  printState(run, false);
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await prompt.question('Approve these operations in a dedicated worktree? Type yes to approve: ');
    if (answer.trim() !== 'yes' || !run.bindingHash) throw new WorkbenchError('Approval was not granted.', 3);
    return run.bindingHash;
  } finally {
    prompt.close();
  }
}

async function doctor(home: string): Promise<ExitCode> {
  const [version, docker] = await Promise.all([
    runProcess('git', ['--version'], { timeoutMs: 5000, maxBytes: 2048 }), executor.checkDocker(readConfig(home)?.validationImage),
  ]);
  const node = /^24\./.test(process.versions.node);
  console.log('Node ' + process.versions.node + (node ? ' · compatible' : ' · expected Node 24 LTS'));
  console.log(version.code === 0 ? version.stdout.toString().trim() : 'Git unavailable');
  console.log(docker ?? 'Local Docker daemon and configured validation image are available');
  if (docker) console.log('Planning and deterministic contract evals are available without Docker.');
  return version.code === 0 && node && !docker ? 0 : 1;
}

async function main(argv: string[]): Promise<ExitCode> {
  const [first, ...rest] = argv;
  if (!first || first === '--help' || first === '-h') { usage(); return 0; }
  if (first === 'skills' && (!rest.length || rest[0] === '--help' || rest[0] === '-h')) {
    usage('skills list');
    usage('skills validate');
    return 0;
  }
  const command = (first === 'skills' ? 'skills ' + rest.shift() : first) as Command;
  if (!Object.hasOwn(commands, command)) throw new WorkbenchError('Unknown command. Run aew --help.', 2);
  let args;
  try {
    const options: ParseArgsConfig['options'] = { help: { ...bool, short: 'h' }, ...flags[command] };
    args = parseArgs({ args: rest, allowPositionals: true, options });
  } catch (error) {
    throw new WorkbenchError(errorMessage(error) + ' · ' + commands[command], 2);
  }
  if (args.values.help) { usage(command); return 0; }
  if (args.positionals.length !== (noPositionals.has(command) ? 0 : 1)) throw new WorkbenchError(commands[command], 2);
  const target = args.positionals[0];
  const get = (name: string): string | undefined => {
    const value = args.values[name];
    return typeof value === 'string' ? value : undefined;
  };
  const json = args.values.json === true;
  const home = homeDirectory();

  if (command === 'doctor') return doctor(home);
  if (command === 'init') {
    const repo = await git.inspectRepository(get('repo') ?? join(home, 'fixtures', 'notification-service'));
    await git.assertStateLocation(repo, home);
    const image = get('validation-image');
    if (image !== undefined && !/^sha256:[a-f0-9]{64}$/.test(image)) {
      throw new WorkbenchError('--validation-image requires a local Docker image ID beginning with sha256:.', 2);
    }
    const result = initialize(home, repo.path, image);
    console.log((result.created ? 'Created ' : 'Using existing ') + result.path);
    console.log('Keep .aew/ out of version control. Config, worktrees, and run evidence stay in AEW_HOME.');
    return 0;
  }
  if (command === 'skills list') {
    const list = skills.discoverSkills(readConfig(home)?.skillDirs ?? []).map(skills.publicSkill);
    if (json) printJson(list);
    else for (const skill of list) console.log([skill.name, skill.version ?? 'unversioned', skill.valid ? 'valid' : 'invalid', skill.path, ...skill.errors].join(' · '));
    return list.every((skill) => skill.valid) ? 0 : 1;
  }
  if (command === 'skills validate') {
    const skill = skills.loadSkill(resolve(target));
    console.log(skill.valid ? skill.name + ' is valid.' : skill.errors.join('\n'));
    return skill.valid ? 0 : 1;
  }
  if (command === 'eval') {
    const result = await runGoldenSuite(home, get('suite'), args.values.container === true ? readConfig(home)?.validationImage : undefined,
      args.values.container === true);
    if (json) printJson(result);
    else {
      for (const check of result.cases) console.log(check.id + ' ' + (check.pass ? 'PASS' : 'FAIL') + ' · ' + check.title
        + (check.error ? ' · ' + check.error : ''));
      console.log(result.passed + '/' + result.total + ' passed · ' + result.validation + ' · Evidence: ' + result.directory);
    }
    return result.passed === result.total ? 0 : 1;
  }

  const store = new RunStore(home);
  const workbench = new Workbench(store, git, executor, skills);
  try {
    if (command === 'run') {
      const config = effectiveConfig(home, get('repo'));
      const name = get('provider') ?? 'fake';
      if (name !== 'openai' && name !== 'fake') throw new WorkbenchError('Expected --provider fake or openai.', 2);
      const run = await workbench.plan(target, config, createAdapter(name, config.openai), args.values['plan-only'] === true,
        json ? undefined : (id) => console.log('Started run ' + id));
      printState(run, json, store.directory(run.id));
      return stateCode(run);
    }
    const before = await workbench.recover(target);
    if (command === 'status') {
      printState(before, json, store.directory(before.id));
      return 0;
    }
    if (command === 'report') {
      if (get('format') !== undefined && get('format') !== 'markdown') throw new WorkbenchError('Expected --format markdown.', 2);
      const output = get('export');
      const directory = store.directory(before.id);
      const run = output === undefined ? before : store.exportReport(before.id, resolve(output),
        (record) => renderReport(record, relative(dirname(resolve(output)), directory)));
      if (json) printJson({ run, directory, events: store.events(run.id), operations: store.operations(run.id) });
      else process.stdout.write(renderReport(run, directory));
      return stateCode(run);
    }
    if ((command === 'approve' || command === 'deny') && get('stage') !== 'implementation') {
      throw new WorkbenchError('Specify --stage implementation.', 2);
    }
    if (command === 'approve') {
      if (before.status !== 'APPROVAL_PENDING') throw new WorkbenchError('Run is not waiting for implementation approval.', 3);
      const config = effectiveConfig(home, before.repository.path);
      const name = before.model.adapter === 'openai' ? 'openai' : 'fake';
      const confirmed = await approvalFingerprint(before, get('confirm'));
      const run = await workbench.approve(before.id, config, createAdapter(name, config.openai), confirmed);
      printState(run, json, store.directory(run.id));
      return stateCode(run);
    }
    if (command === 'deny') {
      const run = await workbench.deny(before.id, get('reason') ?? null);
      printState(run, json, store.directory(run.id));
      return stateCode(run);
    }
    const run = await workbench.cancel(before.id);
    printState(run, json, store.directory(run.id));
    if (run.status !== 'CANCELLED' && !json) console.log('Cancellation requested.');
    return 0;
  } finally {
    store.close();
  }
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  console.error(errorMessage(error));
  process.exitCode = error instanceof WorkbenchError ? error.exitCode : 1;
}
