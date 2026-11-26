import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseDocument } from 'yaml';
import { errorMessage, hash, redact, WorkbenchError } from '../../contracts/src/index.ts';
import type { SkillInfo } from '../../contracts/src/index.ts';

type LoadedSkill = SkillInfo & { instructions: string };
const root = fileURLToPath(new URL('../../../skills/', import.meta.url));
const maxSkillBytes = 64 * 1024;

export function loadSkill(directory: string): LoadedSkill {
  const path = join(resolve(directory), 'SKILL.md');
  const skill: LoadedSkill = {
    name: basename(directory), description: '', path, version: null,
    contentHash: null, valid: false, errors: [], instructions: '',
  };
  try {
    const dirInfo = lstatSync(directory);
    const info = lstatSync(path);
    if (!dirInfo.isDirectory() || !info.isFile() || info.size > maxSkillBytes) {
      throw new WorkbenchError('Expected a regular SKILL.md file up to ' + maxSkillBytes + ' bytes.');
    }
    const bytes = readFileSync(path);
    const text = bytes.toString('utf8').replace(/^\uFEFF/, '');
    const match = /^---[ \t]*\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)([\s\S]*)$/.exec(text);
    if (!match) throw new WorkbenchError('SKILL.md must start with YAML frontmatter.');
    const document = parseDocument(match[1], { uniqueKeys: true });
    if (document.errors.length) throw document.errors[0];
    const data: unknown = document.toJS({ maxAliasCount: 0 });
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      throw new WorkbenchError('Frontmatter must be a YAML mapping.');
    }
    const { name, description, metadata } = data as Record<string, unknown>;
    if (typeof name !== 'string' || name.length > 64 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name)) {
      skill.errors.push('name must be 1–64 lowercase letters, digits, or single hyphens between words.');
    } else if (name !== skill.name) {
      skill.errors.push('name must match its directory (' + skill.name + ').');
    }
    if (typeof description !== 'string' || !description.trim() || description.length > 1024) {
      skill.errors.push('description must be a nonempty string of at most 1024 characters.');
    } else {
      skill.description = redact(description);
    }
    if (metadata && typeof metadata === 'object' && 'version' in metadata && typeof metadata.version === 'string') {
      skill.version = redact(metadata.version);
    }
    skill.contentHash = hash(bytes);
    skill.instructions = redact(match[2].trim());
    skill.valid = skill.errors.length === 0;
  } catch (error) {
    skill.errors.push(errorMessage(error));
  }
  return skill;
}

export function discoverSkills(extraDirectories: string[]): LoadedSkill[] {
  const skills: LoadedSkill[] = [];
  for (const directory of new Set([root, ...extraDirectories].map((path) => realpathSync(path)))) {
    for (const entry of readdirSync(directory, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      if (entry.isDirectory() && !entry.name.startsWith('.')) skills.push(loadSkill(join(directory, entry.name)));
    }
  }
  for (const skill of skills) {
    if (skills.filter(({ name }) => name === skill.name).length > 1) {
      skill.valid = false;
      skill.errors.push('Duplicate skill name in configured directories.');
    }
  }
  return skills.sort((a, b) => a.name.localeCompare(b.name) || a.path.localeCompare(b.path));
}

export function publicSkill({ instructions: _instructions, ...info }: LoadedSkill): SkillInfo { return info; }

export function requireSkill(skills: LoadedSkill[], name: string): LoadedSkill & { contentHash: string } {
  const skill = skills.find((entry) => entry.name === name);
  if (!skill?.valid || !skill.contentHash) {
    throw new WorkbenchError('Cannot activate ' + name + ': ' + (skill?.errors.join(' ') || 'skill missing'));
  }
  return { ...skill, contentHash: skill.contentHash };
}
