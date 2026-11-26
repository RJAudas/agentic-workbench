import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { Ajv } from 'ajv';
import type { ValidateFunction } from 'ajv';

export const statuses = [
  'CREATED', 'PLANNING', 'PLAN_READY', 'APPROVAL_PENDING', 'IMPLEMENTING',
  'VALIDATING', 'REVIEW_READY', 'COMPLETE', 'DENIED', 'CANCELLED', 'FAILED',
] as const;
export type Status = typeof statuses[number];
export type SchemaName = 'config' | 'plan' | 'test-impact' | 'edits' | 'review' | 'review-artifact' | 'validation' | 'run';
type JsonSchema = Record<string, unknown>;
export const schemaVersion = 1;

export interface Limits {
  maxFiles: number;
  maxContextBytes: number;
  maxLogBytes: number;
  maxEditBytes: number;
  maxSteps: number;
  modelTimeoutMs: number;
  toolTimeoutMs: number;
  maxOutputTokens: number;
  maxCostUsd: number | null;
}

export interface OpenAISettings {
  model: string;
  inputUsdPerMillion: number | null;
  outputUsdPerMillion: number | null;
}

export interface Config {
  repository: string;
  skillDirs: string[];
  validation: 'notification-tests';
  validationImage: string;
  openai: OpenAISettings | null;
  limits: Limits;
}

export interface SkillInfo {
  name: string;
  description: string;
  path: string;
  version: string | null;
  contentHash: string | null;
  valid: boolean;
  errors: string[];
}

export interface SkillActivation {
  name: string;
  version: string | null;
  contentHash: string;
  stage: 'planning' | 'test-impact' | 'review';
  inputHash: string;
}

export interface AcceptanceCriterion { id: string; description: string }
export interface Task {
  taskId: string;
  description: string;
  dependencies: string[];
  targetPaths: string[];
  acceptanceCriteria: string[];
}

export interface PlanArtifact {
  objective: string;
  assumptions: string[];
  outOfScope: string[];
  architectureNotes: string[];
  implementationTasks: Task[];
  acceptanceCriteria: AcceptanceCriterion[];
  risks: string[];
  openQuestions: string[];
  sourceReferences: string[];
}

export interface TestImpact {
  impacted: Array<{ path: string; existingChecks: string[]; proposedCases: string[]; rationale: string; gap: boolean }>;
  uncertainty: string[];
}

export interface FileEdit { path: string; beforeSha256: string | null; content: string }
export interface EditProposal { edits: FileEdit[] }
export interface ObservedFile { path: string; sha256: string; bytes: number }
export interface SourceFile extends ObservedFile { content: string | null }
export interface Repository {
  path: string;
  sha: string;
  branch: string | null;
}
export interface RequestInfo { path: string; sha256: string; title: string; sourceId: string }
export type ValidationStatus = 'passed' | 'failed' | 'timed-out' | 'cancelled' | 'unavailable';
export interface ValidationResult {
  checkId: string;
  commandAlias: Config['validation'];
  startedAt: string;
  durationMs: number;
  exitCode: number | null;
  status: ValidationStatus;
  stdoutArtifact: string;
  stderrArtifact: string;
  truncated: boolean;
  redactionsApplied: boolean;
}

export interface Finding {
  severity: 'info' | 'low' | 'medium' | 'high' | 'critical';
  evidence: string;
  path: string | null;
  line: number | null;
  uncertainty: string;
  suggestedAction: string;
}

export interface ReviewSuggestions {
  summary: string;
  riskFindings: Finding[];
  unresolvedQuestions: string[];
  recommendedNextAction: string;
}

export interface ReviewArtifact extends ReviewSuggestions {
  changedFiles: string[];
  validationResults: ValidationResult[];
  approvalHistory: Approval[];
  sourceRevision: string;
  resultRevisionOrDiffHash: string;
}

export interface ApprovalScope {
  paths: string[];
  operations: Array<'create-worktree' | 'write-source' | 'run-validation'>;
  commandAliases: Config['validation'][];
}

export interface Approval {
  actor: string;
  stage: 'implementation';
  decision: 'approved' | 'denied';
  decidedAt: string;
  bindingHash: string;
  scope: ApprovalScope;
  reason: string | null;
}

export interface ArtifactRef {
  name: string;
  path: string;
  digest: string;
  schemaVersion: number;
}

export interface RunRecord {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: Status;
  mode: 'plan-only' | 'implementation';
  repository: Repository;
  request: RequestInfo;
  configHash: string;
  model: { adapter: string; modelId: string; settingsHash: string };
  limits: Limits;
  skills: SkillActivation[];
  approvals: Approval[];
  artifacts: ArtifactRef[];
  scope: ApprovalScope | null;
  bindingHash: string | null;
  worktree: string | null;
  validation: ValidationStatus | null;
  failure: string | null;
}

export interface RunEvent {
  sequence: number;
  runId: string;
  type: string;
  at: string;
  data: Record<string, unknown>;
}

export interface AgentRequest {
  stage: 'planning' | 'test-impact' | 'implementation' | 'review';
  instructions: string;
  context: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface AgentResult {
  output: unknown;
  usage: { inputTokens: number | null; outputTokens: number | null; costUsd: number | null };
}

export interface AgentAdapter {
  readonly id: string;
  readonly modelId: string;
  readonly settingsHash: string;
  generate(request: AgentRequest, schema: JsonSchema, signal: AbortSignal): Promise<AgentResult>;
  maxCost(request: AgentRequest, schema: JsonSchema): number | null;
}

export type ExitCode = 0 | 1 | 2 | 3;

export class WorkbenchError extends Error {
  readonly exitCode: ExitCode;
  constructor(message: string, exitCode: ExitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

const ajv = new Ajv({ allErrors: true, strict: true });
const schemas = new Map<SchemaName, JsonSchema>();
const validators = new Map<SchemaName, ValidateFunction>();

export function schema(name: SchemaName): JsonSchema {
  let value = schemas.get(name);
  if (!value) {
    value = JSON.parse(readFileSync(new URL('../schemas/' + name + '.schema.json', import.meta.url), 'utf8')) as JsonSchema;
    schemas.set(name, value);
  }
  return value;
}

export function validate<T>(name: SchemaName, value: unknown): T {
  let check = validators.get(name);
  if (!check) {
    if (name === 'review-artifact') {
      for (const dependency of ['validation', 'run'] as const) {
        ajv.addSchema(schema(dependency), dependency + '.schema.json');
      }
    }
    check = ajv.compile(schema(name));
    validators.set(name, check);
  }
  if (!check(value)) {
    const errors = check.errors?.map((error) => (error.instancePath || '/') + ' ' + error.message);
    throw new WorkbenchError(name + ' schema rejected the output: ' + errors?.join('; '));
  }
  return value as T;
}

export function hash(value: string | Buffer): string {
  return createHash('sha256').update(value).digest('hex');
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => [key, sorted(entry)]));
  }
  return value;
}

export function hashObject(value: unknown): string {
  return hash(JSON.stringify(sorted(value)));
}

export function redact(value: string): string {
  let result = value;
  const secretNames = /(?:^|_)(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIALS)(?:_|$)/i;
  for (const [name, secret] of Object.entries(process.env)) {
    if (secretNames.test(name) && secret && secret.length >= 8) result = result.replaceAll(secret, '[REDACTED]');
  }
  return result
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/g, '')
    .replace(/\b(?:sk-(?:proj-|ant-)?[a-zA-Z0-9_-]{12,}|github_pat_[a-zA-Z0-9_]{12,}|gh[pousr]_[a-zA-Z0-9]{12,}|AKIA[A-Z0-9]{16})\b/g, '[REDACTED]')
    .replace(/(\b(?:api[_-]?key|access[_-]?token|password|secret|authorization)\s*[:=]\s*)(?:Bearer\s+)?["']?[^\s"',;]{8,}/gi, '$1[REDACTED]')
    .replace(/-----BEGIN [^-]*PRIVATE KEY-----[\s\S]*?-----END [^-]*PRIVATE KEY-----/g, '[REDACTED]');
}

export function redactJson<T>(value: T): T {
  if (typeof value === 'string') return redact(value) as T;
  if (Array.isArray(value)) return value.map(redactJson) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, entry]) => [redact(key), redactJson(entry)])) as T;
  }
  return value;
}

export function errorMessage(error: unknown): string {
  return redact(error instanceof Error ? error.message : String(error));
}

export function isoNow(): string { return new Date().toISOString(); }

export function isSafePath(path: string): boolean {
  return /^[A-Za-z0-9_.-]+(?:\/[A-Za-z0-9_.-]+)*$/.test(path)
    && path.length <= 240
    && path.split('/').every((segment) => segment !== '.' && segment !== '..'
      && segment.toLowerCase() !== '.git' && !segment.endsWith('.')
      && !/^(?:con|prn|aux|nul|com[0-9]|lpt[0-9])(?:\.|$)/i.test(segment));
}
