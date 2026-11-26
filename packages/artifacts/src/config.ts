import { lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { errorMessage, validate, WorkbenchError } from '../../contracts/src/index.ts';
import type { Config, Limits } from '../../contracts/src/index.ts';

export const defaultLimits: Limits = {
  maxFiles: 150, maxContextBytes: 96_000, maxLogBytes: 48_000, maxEditBytes: 48_000,
  maxSteps: 10, modelTimeoutMs: 45_000, toolTimeoutMs: 120_000, maxOutputTokens: 8_000, maxCostUsd: null,
};
export const noImage = 'sha256:' + '0'.repeat(64);

export function homeDirectory(): string {
  return resolve(process.env.AEW_HOME ?? fileURLToPath(new URL('../../../.aew', import.meta.url)));
}

export function ensureHome(home: string): string {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (!lstatSync(home).isDirectory()) throw new WorkbenchError('AEW_HOME must be a real directory.', 2);
  if (realpathSync(home) !== resolve(home)) throw new WorkbenchError('AEW_HOME must use its canonical path.', 2);
  return home;
}

function configPath(home: string) { return join(home, 'config.json'); }

export function readConfig(home: string): Config | null {
  const path = configPath(home);
  try {
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (!info) return null;
    if (!info.isFile() || info.size > 64 * 1024) throw new WorkbenchError('Expected a regular config file under 64 KiB.');
    const config = validate<Config>('config', JSON.parse(readFileSync(path, 'utf8')));
    return { ...config, repository: resolve(dirname(path), config.repository),
      skillDirs: config.skillDirs.map((directory) => isAbsolute(directory) ? directory : resolve(home, directory)) };
  } catch (error) {
    throw new WorkbenchError('Invalid config at ' + path + '. ' + errorMessage(error), 2);
  }
}

export function initialize(home: string, repository: string, image?: string): { path: string; created: boolean } {
  const existing = readConfig(home);
  const path = configPath(home);
  if (existing) return { path, created: false };
  const config = validate<Config>('config', {
    repository, skillDirs: [], validation: 'notification-tests', validationImage: image ?? noImage,
    openai: null, limits: defaultLimits,
  });
  ensureHome(home);
  try {
    writeFileSync(path, JSON.stringify(config, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    return { path, created: true };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST' && readConfig(home)) return { path, created: false };
    throw error;
  }
}

export function effectiveConfig(home: string, repository?: string): Config {
  const existing = readConfig(home);
  const target = repository ?? existing?.repository;
  if (!target) throw new WorkbenchError('Provide --repo or initialize a default repository with aew init.', 2);
  return {
    ...(existing ?? { skillDirs: [], validation: 'notification-tests', validationImage: noImage, openai: null, limits: defaultLimits }),
    repository: resolve(target),
  };
}
