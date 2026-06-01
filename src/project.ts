/**
 * .csproject — local per-repo config file (committed to snippet)
 * Stores snippetId so cs push/pull/etc know which snippet this maps to
 */
import { existsSync, readFileSync, writeFileSync } from 'fs';
import { join } from 'path';

const PROJECT_FILE = '.csproject';

export interface ProjectConfig {
  id: string;
  title?: string;
  host?: string;
}

export function readProject(cwd: string = process.cwd()): ProjectConfig | null {
  const file = join(cwd, PROJECT_FILE);
  if (!existsSync(file)) return null;
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

export function writeProject(config: ProjectConfig, cwd: string = process.cwd()): void {
  writeFileSync(join(cwd, PROJECT_FILE), JSON.stringify(config, null, 2));
}

export function requireProject(cwd: string = process.cwd()): ProjectConfig {
  const p = readProject(cwd);
  if (!p) {
    console.error('No .csproject file found. Run "cs init" or "cs clone <id>" first.');
    process.exit(1);
  }
  return p;
}
