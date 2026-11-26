import { randomUUID } from 'node:crypto';
import { lstatSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { hash, isoNow, redact, redactJson, schemaVersion, validate, WorkbenchError } from '../../contracts/src/index.ts';
import type { Approval, ArtifactRef, RunEvent, RunRecord, Status } from '../../contracts/src/index.ts';
import { ensureHome } from './config.ts';

interface StoredRun {
  record: string;
  worker: string | null;
  pid: number | null;
  cancel_requested: number;
}

export interface Operation {
  id: string;
  kind: string;
  details: Record<string, unknown>;
  state: 'started' | 'finished' | 'aborted' | 'interrupted';
  startedAt: string;
}

const allowed: Record<Status, Status[]> = {
  CREATED: ['PLANNING', 'CANCELLED', 'FAILED'],
  PLANNING: ['PLAN_READY', 'CANCELLED', 'FAILED'],
  PLAN_READY: ['APPROVAL_PENDING', 'CANCELLED', 'FAILED'],
  APPROVAL_PENDING: ['IMPLEMENTING', 'DENIED', 'CANCELLED', 'FAILED'],
  IMPLEMENTING: ['VALIDATING', 'CANCELLED', 'FAILED'],
  VALIDATING: ['REVIEW_READY', 'CANCELLED', 'FAILED'],
  REVIEW_READY: ['COMPLETE', 'CANCELLED'],
  COMPLETE: [], DENIED: [], CANCELLED: [], FAILED: [],
};

const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const artifactPattern = /^[a-z0-9-]+\.[a-z0-9]+$/;

function assertDirectory(path: string): void {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (!lstatSync(path).isDirectory()) throw new WorkbenchError('Expected a real directory at ' + path);
}

function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (error) {
    return (error as NodeJS.ErrnoException).code !== 'ESRCH';
  }
}

function decode(row: StoredRun): RunRecord {
  return validate<RunRecord>('run', JSON.parse(row.record));
}

export class RunStore {
  readonly home: string;
  #database: DatabaseSync | undefined;
  readonly #worker = randomUUID();

  constructor(home: string) {
    this.home = resolve(home);
  }

  get #db(): DatabaseSync {
    if (this.#database) return this.#database;
    const home = ensureHome(this.home);
    const path = join(home, 'runs.sqlite');
    if (lstatSync(path, { throwIfNoEntry: false })?.isFile() === false) {
      throw new WorkbenchError('Run database must be a regular file.');
    }
    this.#database = new DatabaseSync(path);
    this.#db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL');
    this.transaction(() => {
      const version = (this.#db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
      if (version > 1) throw new WorkbenchError('Run database was created by a newer Workbench.');
      if (version === 0) {
        this.#db.exec(`
          CREATE TABLE runs (
            id TEXT PRIMARY KEY, record TEXT NOT NULL, worker TEXT, pid INTEGER,
            cancel_requested INTEGER NOT NULL DEFAULT 0
          );
          CREATE TABLE events (
            sequence INTEGER PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
            type TEXT NOT NULL, at TEXT NOT NULL, data TEXT NOT NULL
          );
          CREATE INDEX events_run ON events(run_id, sequence);
          CREATE TABLE operations (
            id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES runs(id),
            kind TEXT NOT NULL, details TEXT NOT NULL, state TEXT NOT NULL, started_at TEXT NOT NULL
          );
          PRAGMA user_version=1;
        `);
      }
    });
    return this.#database;
  }

  close() {
    this.#database?.close();
    this.#database = undefined;
  }

  private transaction<T>(operation: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const result = operation();
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  private row(id: string): StoredRun {
    if (!idPattern.test(id)) throw new WorkbenchError('Invalid run ID: ' + id, 2);
    const row = this.#db.prepare('SELECT * FROM runs WHERE id=?').get(id) as unknown as StoredRun | undefined;
    if (!row) throw new WorkbenchError('No run with ID ' + id, 2);
    return row;
  }

  get(id: string): RunRecord { return decode(this.row(id)); }

  private assertOwner(row: StoredRun, allowCancelled = false) {
    if (row.worker !== this.#worker) throw new WorkbenchError('Run is not owned by this process.', 3);
    if (!allowCancelled && row.cancel_requested) throw new WorkbenchError('Cancellation requested.', 3);
  }

  private save(current: RunRecord, changes: Partial<RunRecord>): RunRecord {
    if (changes.status && changes.status !== current.status && !allowed[current.status].includes(changes.status)) {
      throw new WorkbenchError('Invalid status transition from ' + current.status + ' to ' + changes.status);
    }
    const next = { ...current, ...changes, updatedAt: isoNow() };
    validate<RunRecord>('run', next);
    this.#db.prepare('UPDATE runs SET record=? WHERE id=?').run(JSON.stringify(next), current.id);
    if (current.status !== next.status) this.event(current.id, 'run.transition', { from: current.status, to: next.status });
    return next;
  }

  private saveWithEvidence(current: RunRecord, changes: Partial<RunRecord>): RunRecord {
    const next = this.save(current, changes);
    if (next.status === 'REVIEW_READY') this.event(current.id, 'review.ready', { validation: next.validation });
    else if (next.status !== 'APPROVAL_PENDING') this.event(current.id, 'run.finished', { status: next.status, validation: next.validation });
    return this.save(next, { artifacts: this.manifest(next) });
  }

  event(id: string, type: string, data: Record<string, unknown> = {}): void {
    this.#db.prepare('INSERT INTO events(run_id,type,at,data) VALUES (?,?,?,?)')
      .run(id, type, isoNow(), JSON.stringify(redactJson(data)));
  }

  events(id: string): RunEvent[] {
    this.row(id);
    const rows = this.#db.prepare('SELECT sequence,type,at,data FROM events WHERE run_id=? ORDER BY sequence').all(id);
    return rows.map((row) => ({ sequence: Number(row.sequence), runId: id, type: String(row.type),
      at: String(row.at), data: JSON.parse(String(row.data)) as Record<string, unknown> }));
  }

  create(record: RunRecord): void {
    validate<RunRecord>('run', record);
    this.transaction(() => {
      this.#db.prepare('INSERT INTO runs(id,record,worker,pid) VALUES (?,?,?,?)')
        .run(record.id, JSON.stringify(record), this.#worker, process.pid);
      this.event(record.id, 'run.created', { sha: record.repository.sha, mode: record.mode });
    });
  }

  update(id: string, changes: Partial<RunRecord>, allowCancelled = false): RunRecord {
    return this.transaction(() => {
      const row = this.row(id);
      this.assertOwner(row, allowCancelled);
      return this.save(decode(row), changes);
    });
  }

  finish(id: string, changes: Partial<RunRecord> = {}): RunRecord {
    return this.transaction(() => {
      const row = this.row(id);
      this.assertOwner(row, true);
      const current = decode(row);
      const cancelled = Boolean(row.cancel_requested);
      const patch: Partial<RunRecord> = cancelled ? { ...changes, status: 'CANCELLED', failure: 'Cancelled by developer.' } : changes;
      const next = this.saveWithEvidence(current, patch);
      this.#db.prepare('UPDATE runs SET worker=NULL,pid=NULL,cancel_requested=0 WHERE id=?').run(id);
      return next;
    });
  }

  decide(id: string, approval: Approval, worktree: string | null): RunRecord {
    return this.transaction(() => {
      const row = this.row(id);
      const run = decode(row);
      if (row.worker || run.status !== 'APPROVAL_PENDING' || approval.bindingHash !== run.bindingHash) {
        throw new WorkbenchError('This approval no longer matches a pending run.', 3);
      }
      const granted = approval.decision === 'approved';
      if (granted) this.#db.prepare('UPDATE runs SET worker=?,pid=? WHERE id=?').run(this.#worker, process.pid, id);
      this.event(id, 'approval.resolved', { ...approval });
      const changes: Partial<RunRecord> = {
        status: granted ? 'IMPLEMENTING' : 'DENIED', approvals: [...run.approvals, approval], worktree,
      };
      return granted ? this.save(run, changes) : this.saveWithEvidence(run, changes);
    });
  }

  requestCancel(id: string, actor: string): RunRecord {
    return this.transaction(() => {
      const row = this.row(id);
      const run = decode(row);
      if (run.status === 'CANCELLED') return run;
      if (!allowed[run.status].includes('CANCELLED') || (run.mode === 'plan-only' && run.status === 'PLAN_READY' && !row.worker)) {
        throw new WorkbenchError('Run has already reached ' + run.status + '.', 3);
      }
      this.event(id, 'run.cancel-requested', { actor });
      if (row.worker) {
        this.#db.prepare('UPDATE runs SET cancel_requested=1 WHERE id=?').run(id);
        return run;
      }
      const changes = { status: 'CANCELLED' as const, failure: 'Cancelled by developer.' };
      return this.saveWithEvidence(run, changes);
    });
  }

  cancellationRequested(id: string): boolean { return Boolean(this.row(id).cancel_requested); }

  reclaim(id: string): RunRecord | null {
    return this.transaction(() => {
      const row = this.row(id);
      if (!row.worker || row.pid === null || alive(row.pid)) return null;
      this.#db.prepare('UPDATE runs SET worker=?,pid=? WHERE id=?').run(this.#worker, process.pid, id);
      this.event(id, 'run.interrupted', { previousPid: row.pid });
      return decode(row);
    });
  }

  beginOperation(id: string, kind: string, details: Record<string, unknown>): Operation {
    return this.transaction(() => {
      const row = this.row(id);
      this.assertOwner(row);
      const operation: Operation = { id: randomUUID(), kind, details: redactJson(details), state: 'started', startedAt: isoNow() };
      this.#db.prepare('INSERT INTO operations(id,run_id,kind,details,state,started_at) VALUES (?,?,?,?,?,?)')
        .run(operation.id, id, operation.kind, JSON.stringify(operation.details), operation.state, operation.startedAt);
      this.event(id, 'tool.started', { ...operation });
      return operation;
    });
  }

  finishOperation(id: string, operation: Operation, state: Exclude<Operation['state'], 'started'>, data: Record<string, unknown> = {}) {
    this.transaction(() => {
      this.assertOwner(this.row(id), true);
      this.#db.prepare('UPDATE operations SET state=? WHERE run_id=? AND id=?').run(state, id, operation.id);
      this.event(id, 'tool.finished', { operationId: operation.id, kind: operation.kind, state,
        durationMs: Date.now() - Date.parse(operation.startedAt), ...data });
    });
  }

  operations(id: string): Operation[] {
    this.row(id);
    const rows = this.#db.prepare('SELECT id,kind,details,state,started_at FROM operations WHERE run_id=? ORDER BY rowid').all(id);
    return rows.map((row) => ({
      id: String(row.id), kind: String(row.kind), details: JSON.parse(String(row.details)) as Record<string, unknown>,
      state: String(row.state) as Operation['state'], startedAt: String(row.started_at),
    }));
  }

  directory(id: string): string {
    if (!idPattern.test(id)) throw new WorkbenchError('Invalid run ID.', 2);
    return join(this.home, 'runs', id);
  }

  private persist(id: string, name: string, text: string, versioned = false): ArtifactRef {
    if (!artifactPattern.test(name)) throw new WorkbenchError('Invalid artifact name.');
    const safe = redact(text);
    const digest = hash(safe);
    const filename = versioned ? name.replace('.', '-' + digest + '.') : name;
    const path = join(this.directory(id), filename);
    assertDirectory(dirname(dirname(path)));
    assertDirectory(dirname(path));
    const temporary = path + '.' + randomUUID() + '.tmp';
    try {
      writeFileSync(temporary, safe, { flag: 'wx', mode: 0o600, flush: true });
      renameSync(temporary, path);
    } finally {
      if (lstatSync(temporary, { throwIfNoEntry: false })) unlinkSync(temporary);
    }
    return { name, path: filename, digest, schemaVersion };
  }

  private manifest(record: RunRecord): ArtifactRef[] {
    const artifacts = record.artifacts.filter(({ name }) => name !== 'manifest.json' && name !== 'events.json');
    artifacts.push(this.persist(record.id, 'events.json', JSON.stringify(this.events(record.id), null, 2) + '\n', true));
    const payload = {
      schemaVersion, ...record, repository: { sha: record.repository.sha, branch: record.repository.branch },
      request: { sourceId: record.request.sourceId, title: record.request.title, sha256: record.request.sha256 },
      worktree: record.worktree && lstatSync(record.worktree, { throwIfNoEntry: false })?.isDirectory() ? 'available locally' : null,
      artifacts,
    };
    const ref = this.persist(record.id, 'manifest.json', JSON.stringify(redactJson(payload), null, 2) + '\n', true);
    return [...artifacts, ref];
  }

  write(id: string, name: string, text: string): ArtifactRef {
    this.assertOwner(this.row(id), true);
    const ref = this.persist(id, name, text);
    const current = this.get(id);
    this.update(id, { artifacts: [...current.artifacts.filter((entry) => entry.name !== name), ref] }, true);
    return ref;
  }

  writeJson(id: string, name: string, value: unknown): ArtifactRef {
    return this.write(id, name, JSON.stringify(redactJson(value), null, 2) + '\n');
  }

  read(id: string, name: string): string {
    const ref = this.get(id).artifacts.find((entry) => entry.name === name);
    if (!ref || !artifactPattern.test(ref.path)) throw new WorkbenchError('Artifact is missing: ' + name);
    const path = join(this.directory(id), ref.path);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isFile()) throw new WorkbenchError('Artifact file is missing: ' + name);
    const content = readFileSync(path, 'utf8');
    if (hash(content) !== ref.digest) throw new WorkbenchError('Artifact digest mismatch: ' + name, 3);
    return content;
  }

  readJson(id: string, name: string): unknown { return JSON.parse(this.read(id, name)) as unknown; }

  exportReport(id: string, path: string, render: (record: RunRecord) => string): RunRecord {
    return this.transaction(() => {
      const row = this.row(id);
      const run = decode(row);
      if (row.worker || run.status !== 'REVIEW_READY') throw new WorkbenchError('Only a review-ready run can be finalized.', 3);
      this.event(id, 'report.exported', { path });
      const next = this.saveWithEvidence(run, { status: 'COMPLETE' });
      writeFileSync(path, redact(render(next)), { flag: 'wx', mode: 0o600, flush: true });
      return next;
    });
  }
}
