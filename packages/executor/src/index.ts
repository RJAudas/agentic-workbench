import { randomUUID } from 'node:crypto';
import {
  chmodSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { dirname } from 'node:path';
import { createTwoFilesPatch } from 'diff';
import { errorMessage, hash, isSafePath, isoNow, redact, WorkbenchError } from '../../contracts/src/index.ts';
import type { Config, FileEdit, RunRecord, SourceFile, ValidationResult } from '../../contracts/src/index.ts';
import { containedFile, materialize } from '../../git/src/index.ts';
import { runProcess } from './process.ts';

type ToolRequest =
  | { operation: 'create-worktree' }
  | { operation: 'write-source'; path: string }
  | { operation: 'run-validation'; commandAlias: string };

export function authorize(run: RunRecord, request: ToolRequest): void {
  const approval = run.approvals.at(-1);
  const validStage = request.operation === 'run-validation' ? 'VALIDATING' : 'IMPLEMENTING';
  if (run.status !== validStage || run.mode !== 'implementation' || approval?.decision !== 'approved'
    || approval.bindingHash !== run.bindingHash || !approval.scope.operations.includes(request.operation)) {
    throw new WorkbenchError('A current implementation approval is required for ' + request.operation + '.', 3);
  }
  if (request.operation === 'write-source'
    && (!isEditablePath(request.path) || !approval.scope.paths.includes(request.path))) {
    throw new WorkbenchError('Edit path is outside the approved scope: ' + request.path, 3);
  }
  if (request.operation === 'run-validation' && !approval.scope.commandAliases.some((alias) => alias === request.commandAlias)) {
    throw new WorkbenchError('Validation command is not approved: ' + request.commandAlias, 3);
  }
}

export function isEditablePath(path: string): boolean {
  return isSafePath(path) && /^(?:src\/NotificationService|tests\/NotificationService\.Checks)\/[A-Za-z][A-Za-z0-9_.-]*\.cs$/.test(path);
}

export function prepareEdits(edits: FileEdit[], baseline: SourceFile[], maxBytes: number): SourceFile[] {
  const names = new Set<string>();
  const originals = new Map(baseline.map((file) => [file.path, file]));
  const folded = new Set(baseline.map(({ path }) => path.toLowerCase()));
  let total = 0;
  const replacement = new Map<string, SourceFile>();
  for (const edit of edits) {
    const key = edit.path.toLowerCase();
    if (!isEditablePath(edit.path) || names.has(key) || (folded.has(key) && !originals.has(edit.path))) {
      throw new WorkbenchError('Rejected unsafe or duplicate edit path ' + edit.path, 3);
    }
    names.add(key);
    const original = originals.get(edit.path);
    if ((original?.sha256 ?? null) !== edit.beforeSha256) {
      throw new WorkbenchError('Source digest differs from the proposal for ' + edit.path, 3);
    }
    if (redact(edit.content) !== edit.content || edit.content.includes('\0')) {
      throw new WorkbenchError('Edit contains a detected credential or invalid text.', 3);
    }
    const bytes = Buffer.byteLength(edit.content);
    total += bytes;
    if (total > maxBytes) throw new WorkbenchError('Proposed edits exceed the configured size limit.', 3);
    const digest = hash(edit.content);
    if (digest === original?.sha256) continue;
    replacement.set(edit.path, { path: edit.path, content: edit.content, bytes, sha256: digest });
  }
  if (replacement.size === 0) throw new WorkbenchError('The implementation proposal contains no changes.');
  return [...baseline.map((file) => replacement.get(file.path) ?? file),
    ...[...replacement.values()].filter(({ path }) => !originals.has(path))];
}

export function writeSource(root: string, edit: FileEdit): void {
  const target = containedFile(root, edit.path);
  const current = lstatSync(target, { throwIfNoEntry: false });
  if ((current && (!current.isFile() || current.nlink !== 1))
    || (current ? hash(readFileSync(target)) : null) !== edit.beforeSha256) {
    throw new WorkbenchError('Refusing to overwrite changed or linked source: ' + edit.path, 3);
  }
  if (!current) {
    writeFileSync(containedFile(root, edit.path), edit.content, { flag: 'wx', mode: 0o644, flush: true });
    return;
  }
  const temporary = target + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(temporary, edit.content, { flag: 'wx', mode: 0o644, flush: true });
    renameSync(temporary, containedFile(root, edit.path));
  } finally {
    if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
  }
}

export function readWorktreeFiles(root: string, expected: SourceFile[], maxBytes: number): SourceFile[] {
  return expected.flatMap((file) => {
    const target = containedFile(root, file.path);
    const info = lstatSync(target, { throwIfNoEntry: false });
    if (!info) return [];
    if (!info.isFile() || info.nlink !== 1 || info.size > maxBytes) {
      throw new WorkbenchError('Cannot read a linked, nonregular or oversized worktree entry: ' + file.path, 3);
    }
    const bytes = readFileSync(target);
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return [{ path: file.path, bytes: bytes.length, content, sha256: hash(bytes) }];
  });
}

export function diffFiles(before: SourceFile[], after: SourceFile[]): { paths: string[]; text: string } {
  const originals = new Map(before.map((file) => [file.path, file]));
  const changes = after.filter((file) => originals.get(file.path)?.sha256 !== file.sha256);
  return {
    paths: changes.map(({ path }) => path),
    text: changes.map((file) => {
      const original = originals.get(file.path);
      const body = createTwoFilesPatch(original ? 'a/' + file.path : '/dev/null', 'b/' + file.path,
        original?.content ?? '', file.content ?? '', undefined, undefined);
      return 'diff --git a/' + file.path + ' b/' + file.path + '\n'
        + (original ? '' : 'new file mode 100644\n') + body.split('\n').slice(1).join('\n');
    }).join(''),
  };
}

export interface ValidationExecution {
  result: ValidationResult;
  stdout: string;
  stderr: string;
  cleanupWarning: string | null;
}

const label = 'org.aew.validation-run';

function dockerSocket(): string | null {
  if (process.platform !== 'linux') return null;
  const rootless = process.env.XDG_RUNTIME_DIR ? process.env.XDG_RUNTIME_DIR + '/docker.sock' : null;
  const candidates = [rootless, '/var/run/docker.sock'];
  for (const path of candidates) {
    if (!path) continue;
    try {
      if (lstatSync(realpathSync(path)).isSocket()) return path;
    } catch { /* The next local socket may be available. */ }
  }
  return null;
}

export function containerName(id: string): string { return 'aew-' + id; }

export async function removeRunContainer(id: string): Promise<string | null> {
  const socket = dockerSocket();
  if (!socket) return null;
  const options = { timeoutMs: 5000, maxBytes: 4096 };
  const name = containerName(id);
  const inspect = await runProcess('docker', ['--host=unix://' + socket, 'inspect', '--type=container',
    '--format', '{{ index .Config.Labels "' + label + '" }}', name], options);
  if (inspect.code !== 0) {
    return /no such (?:object|container)/i.test(inspect.stderr.toString()) ? null : 'Could not check for a leftover validation container.';
  }
  if (inspect.stdout.toString().trim() !== id) return 'Validation container name exists with a different ownership label.';
  const result = await runProcess('docker', ['--host=unix://' + socket, 'rm', '--force', name], options);
  return result.code !== 0 ? 'Could not remove the validation container.' : null;
}

export async function checkDocker(image?: string): Promise<string | null> {
  const socket = dockerSocket();
  if (!socket) return 'A local Linux Docker socket is required for isolated validation.';
  const result = await runProcess('docker', ['--host=unix://' + socket, 'version', '--format', '{{.Server.Version}}'], {
    timeoutMs: 5000, maxBytes: 4096,
  });
  if (result.code !== 0) return 'AEW could not reach the local Docker daemon.';
  if (!image || image === 'sha256:' + '0'.repeat(64)) return 'Configure the image ID to enable isolated validation.';
  const localImage = await runProcess('docker', ['--host=unix://' + socket, 'image', 'inspect', image], {
    timeoutMs: 5000, maxBytes: 4096,
  });
  return localImage.code === 0 ? null : 'The configured validation image is absent from the local Docker daemon.';
}

export async function validateInContainer(
  id: string, directory: string, files: SourceFile[], config: Config, signal: AbortSignal,
): Promise<ValidationExecution> {
  const startedAt = isoNow();
  const begin = Date.now();
  const check = (status: ValidationResult['status'], exitCode: number | null, out: string, err: string,
    truncated = false, cleanupWarning: string | null = null): ValidationExecution => {
    const stdout = redact(out);
    const stderr = redact(err);
    return {
      result: { checkId: id + '/' + config.validation, commandAlias: config.validation, startedAt,
        durationMs: Date.now() - begin, exitCode, status, stdoutArtifact: 'validation-stdout.txt',
        stderrArtifact: 'validation-stderr.txt', truncated, redactionsApplied: stdout !== out || stderr !== err },
      stdout, stderr, cleanupWarning,
    };
  };

  const socket = dockerSocket();
  if (!socket) return check('unavailable', null, '', 'A local Linux Docker socket is required for isolated validation.');
  if (config.validationImage === 'sha256:' + '0'.repeat(64)) {
    return check('unavailable', null, '', 'Set validationImage to the local AEW validation image ID.');
  }
  if (signal.aborted) return check('cancelled', null, '', 'Validation cancelled before launch.');
  try {
    mkdirSync(directory, { mode: 0o700 });
    const snapshot = realpathSync(directory);
    if (snapshot !== directory || /[,\r\n]/.test(snapshot)) {
      return check('unavailable', null, '', 'The validation snapshot path must be canonical and contain no commas or newlines.');
    }
    materialize(snapshot, files);
    chmodSync(snapshot, 0o755);
    const command = [
      '--host=unix://' + socket, 'run', '--name', containerName(id), '--label', label + '=' + id,
      '--pull=never', '--network=none', '--read-only', '--user=10001:10001', '--cap-drop=ALL',
      '--security-opt=no-new-privileges=true', '--pids-limit=128', '--memory=1g', '--memory-swap=1g', '--cpus=2',
      '--ulimit', 'core=0', '--log-driver=none',
      '--tmpfs', '/scratch:rw,nosuid,nodev,noexec,size=384m,mode=1777',
      '--tmpfs', '/tmp:rw,nosuid,nodev,noexec,size=96m,mode=1777',
      '--mount', 'type=bind,source=' + snapshot + ',target=/source,readonly,bind-recursive=disabled',
      '--entrypoint', '/usr/local/bin/aew-check', config.validationImage,
    ];
    // The daemon must be able to traverse the private snapshot directory. Project files
    // are readable by the unprivileged container UID, and the mount itself is read-only.
    const result = await runProcess('docker', command, {
      signal, timeoutMs: config.limits.toolTimeoutMs, maxBytes: config.limits.maxLogBytes,
    });
    const warning = await removeRunContainer(id);
    const status = result.stopped === 'cancelled' ? 'cancelled' : result.stopped === 'timeout' ? 'timed-out'
      : result.error || result.code === null || result.code === 125 ? 'unavailable'
      : result.code === 0 ? 'passed' : 'failed';
    const notice = [result.error, warning].filter(Boolean).join('\n');
    return check(status, result.code, result.stdout.toString(), result.stderr.toString() + (notice ? '\n' + notice : ''),
      result.truncated, warning);
  } catch (error) {
    const warning = await removeRunContainer(id);
    return check('unavailable', null, '', errorMessage(error), false, warning);
  }
}

export function createManagedDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory() || realpathSync(path) !== path || !lstatSync(dirname(path)).isDirectory()) {
    throw new WorkbenchError('Expected a canonical managed directory at ' + path, 3);
  }
}
