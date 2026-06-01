import { homedir } from 'os';
import { join } from 'path';
import { existsSync, mkdirSync, readFileSync, writeFileSync, chmodSync } from 'fs';

const CONFIG_DIR = join(homedir(), '.codeshare');
const CONFIG_FILE = join(CONFIG_DIR, 'config.json');

export interface Config {
  token?: string;
  host: string;
}

const defaults: Config = {
  host: 'https://codeshare.me',
};

export function readConfig(): Config {
  if (!existsSync(CONFIG_FILE)) return { ...defaults };
  try {
    return { ...defaults, ...JSON.parse(readFileSync(CONFIG_FILE, 'utf8')) };
  } catch {
    return { ...defaults };
  }
}

export function writeConfig(config: Partial<Config>): void {
  if (!existsSync(CONFIG_DIR)) mkdirSync(CONFIG_DIR, { recursive: true, mode: 0o700 });
  const existing = readConfig();
  writeFileSync(CONFIG_FILE, JSON.stringify({ ...existing, ...config }, null, 2), { mode: 0o600 });
  // Ensure permissions are tight even if files/dirs already existed
  try { chmodSync(CONFIG_DIR, 0o700); } catch { /* non-fatal */ }
  try { chmodSync(CONFIG_FILE, 0o600); } catch { /* non-fatal */ }
}

export function requireToken(): string {
  const { token } = readConfig();
  if (!token) {
    console.error('Not logged in. Run: cs login --token <your-token>');
    console.error('Get a token at: https://codeshare.me/settings (Personal Access Tokens section)');
    process.exit(1);
  }
  return token;
}
