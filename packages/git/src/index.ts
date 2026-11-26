import { lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hash, isSafePath, redact, WorkbenchError } from '../../contracts/src/index.ts';
import type { Limits, Repository, SourceFile } from '../../contracts/src/index.ts';
import { minimalEnv, runProcess } from '../../executor/src/process.ts';

const fixtureDirectory = new URL('../../../examples/notification-service/', import.meta.url);
const fixturePaths = [
  '.gitignore', 'NuGet.Config', 'global.json',
  'src/NotificationService/NotificationService.csproj',
  'src/NotificationService/NotificationSender.cs',
  'tests/NotificationService.Checks/NotificationService.Checks.csproj',
  'tests/NotificationService.Checks/Program.cs',
  'tests/NotificationService.Checks/RetryChecks.cs',
];

const gitEnv = (): NodeJS.ProcessEnv => ({
  ...minimalEnv(),
  GIT_CONFIG_NOSYSTEM: '1',
  GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
  GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_OPTIONAL_LOCKS: '0',
  GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: '',
  GIT_PAGER: '', LC_ALL: 'C',
});

async function git(cwd: string, args: string[], maxBytes = 1024 * 1024, signal?: AbortSignal) {
  return runProcess('git', ['-c', 'core.fsmonitor=false', '-c', 'core.autocrlf=false',
    '-c', 'core.splitIndex=false', ...args], { cwd, env: gitEnv(), maxBytes, timeoutMs: 15_000, signal });
}

async function checkedGit(cwd: string, args: string[], maxBytes?: number, signal?: AbortSignal): Promise<Buffer> {
  const result = await git(cwd, args, maxBytes, signal);
  if (result.stopped || result.code !== 0 || result.truncated) {
    throw new WorkbenchError('Git ' + args[0] + ' failed: ' + redact(result.error ?? result.stopped
      ?? (result.truncated ? 'output exceeded its bound' : result.stderr.toString('utf8').trim())));
  }
  return result.stdout;
}

const readText = (bytes: Buffer) => new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);

export async function inspectRepository(path: string): Promise<Repository> {
  try {
    const root = realpathSync((await checkedGit(resolve(path), ['rev-parse', '--show-toplevel'])).toString().trim());
    const sha = (await checkedGit(root, ['rev-parse', '--verify', 'HEAD^{commit}'])).toString().trim();
    const branch = await git(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']);
    return { path: root, sha, branch: branch.code === 0 ? branch.stdout.toString().trim() : null };
  } catch (error) {
    throw new WorkbenchError('Expected a local Git working directory with a commit at ' + path + '. '
      + (error instanceof Error ? error.message : ''), 2);
  }
}

interface TreeEntry { path: string; object: string; mode: string }

async function readTree(repo: Repository, signal?: AbortSignal): Promise<TreeEntry[]> {
  const result = await checkedGit(repo.path, ['ls-tree', '-r', '-z', '--full-tree', repo.sha], 4 * 1024 * 1024, signal);
  return result.toString('utf8').split('\0').filter(Boolean).flatMap((entry) => {
    const match = /^(100(?:644|755)) blob ([a-f0-9]{40,64})\t([\s\S]+)$/.exec(entry);
    return match ? [{ mode: match[1], object: match[2], path: match[3] }] : [];
  });
}

export async function inventory(repo: Repository, limits: Limits, signal?: AbortSignal): Promise<SourceFile[]> {
  const files: SourceFile[] = [];
  let remaining = Math.floor(limits.maxContextBytes * 0.55);
  const entries = (await readTree(repo, signal)).filter((entry) => redact(entry.path) === entry.path).slice(0, limits.maxFiles);
  for (const entry of entries) {
    if (signal?.aborted) signal.throwIfAborted();
    if (remaining < 256) break;
    const size = Number((await checkedGit(repo.path, ['cat-file', '-s', entry.object], 128, signal)).toString().trim());
    remaining -= Buffer.byteLength(entry.path) + 110;
    if (!Number.isSafeInteger(size) || size < 0 || size > remaining) continue;
    const bytes = await checkedGit(repo.path, ['cat-file', 'blob', entry.object], Math.max(1, size), signal);
    let content: string | null = null;
    if (!bytes.includes(0)) {
      try { content = readText(bytes); } catch { /* Binary contents are absent from the model context. */ }
    }
    files.push({ path: entry.path, sha256: hash(bytes), bytes: size, content });
    if (content !== null) remaining -= size;
  }
  return files;
}

function fixtureFiles(): SourceFile[] {
  return fixturePaths.map((path) => {
    const content = readFileSync(new URL(path, fixtureDirectory), 'utf8').replaceAll('\r\n', '\n');
    return { path, content, sha256: hash(content), bytes: Buffer.byteLength(content) };
  });
}

export async function verifyFixture(repo: Repository, signal?: AbortSignal): Promise<SourceFile[]> {
  const expected = fixtureFiles();
  const entries = await readTree(repo, signal);
  const allEntries = await checkedGit(repo.path, ['ls-tree', '-r', '-z', '--full-tree', repo.sha], 4 * 1024 * 1024, signal);
  if (entries.length !== expected.length || allEntries.toString().split('\0').filter(Boolean).length !== expected.length) {
    throw new WorkbenchError('Implementation requires the original bundled notification-service fixture.', 3);
  }
  for (const file of expected) {
    const entry = entries.find(({ path }) => path === file.path);
    if (!entry || entry.mode !== '100644') throw new WorkbenchError('Implementation fixture has an unexpected tree.', 3);
    const size = Number((await checkedGit(repo.path, ['cat-file', '-s', entry.object], 128, signal)).toString().trim());
    if (size !== file.bytes || hash(await checkedGit(repo.path, ['cat-file', 'blob', entry.object], Math.max(size, 1), signal)) !== file.sha256) {
      throw new WorkbenchError('Implementation fixture differs from the bundled file ' + file.path, 3);
    }
  }
  return expected;
}

export function isInside(root: string, path: string): boolean {
  const part = relative(root, path);
  return part === '' || (!isAbsolute(part) && part.split(/[\\/]/)[0] !== '..');
}

export async function assertStateLocation(repo: Repository, home: string): Promise<void> {
  if (!isInside(repo.path, home)) return;
  const path = relative(repo.path, home).replaceAll('\\', '/');
  if (!isSafePath(path) || (await checkedGit(repo.path, ['ls-files', '-z', '--', path], 64 * 1024)).length > 0) {
    throw new WorkbenchError('AEW_HOME must be outside tracked source and Git metadata. Choose a separate state directory.', 2);
  }
}

export function containedFile(root: string, path: string): string {
  if (!isSafePath(path)) throw new WorkbenchError('Unsafe relative path: ' + path, 3);
  let current = root;
  for (const segment of path.split('/')) {
    current = join(current, segment);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (info?.isSymbolicLink()) throw new WorkbenchError('Symbolic link in edit path: ' + path, 3);
  }
  if (!isInside(realpathSync(root), current)) throw new WorkbenchError('Path escapes the worktree: ' + path, 3);
  return current;
}

export function materialize(root: string, files: SourceFile[]): void {
  for (const file of files) {
    if (file.content === null) throw new WorkbenchError('Expected a UTF-8 source file.');
    const target = containedFile(root, file.path);
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, file.content, { flag: 'wx', mode: 0o644 });
  }
}

export async function createWorktree(repo: Repository, path: string, id: string, files: SourceFile[], signal: AbortSignal) {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const hooks = join(dirname(path), 'empty-git-hooks');
  mkdirSync(hooks, { recursive: true, mode: 0o700 });
  if (!lstatSync(hooks).isDirectory() || readdirSync(hooks).length !== 0) {
    throw new WorkbenchError('The managed Git hooks directory must be empty.', 3);
  }
  // No checkout means repository filters and checkout hooks never process the fixture files.
  const config = ['-c', 'core.hooksPath=' + hooks];
  await checkedGit(repo.path, [...config, 'worktree', 'add', '--no-checkout', '-b', 'aew/' + id, path, repo.sha], 64 * 1024, signal);
  signal.throwIfAborted();
  await checkedGit(path, [...config, 'read-tree', '--reset', repo.sha], 64 * 1024, signal);
  signal.throwIfAborted();
  materialize(path, files);
}

export async function setupFixture(path: string): Promise<Repository> {
  const root = resolve(path);
  const info = lstatSync(root, { throwIfNoEntry: false });
  if (info) {
    const repo = await inspectRepository(root);
    if (repo.path !== realpathSync(root)) throw new WorkbenchError('Fixture destination already exists.', 2);
    await verifyFixture(repo);
    return repo;
  }
  mkdirSync(root, { recursive: true, mode: 0o700 });
  materialize(realpathSync(root), fixtureFiles());
  await checkedGit(root, ['init', '--template=', '--initial-branch=main']);
  await checkedGit(root, ['add', '--', ...fixturePaths]);
  await checkedGit(root, ['-c', 'user.name=AEW Fixture', '-c', 'user.email=fixture@example.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-m', 'Synthetic notification service baseline']);
  return inspectRepository(root);
}

export function exampleRequest(name: 'retry-policy' | 'retry-policy-failing'): string {
  return fileURLToPath(new URL('../../../examples/requests/' + name + '.md', import.meta.url));
}
