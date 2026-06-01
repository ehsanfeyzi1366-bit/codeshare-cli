#!/usr/bin/env node
import { Command } from 'commander';
import chalk from 'chalk';
import { readConfig, writeConfig } from './config.js';
import { readProject, writeProject, requireProject } from './project.js';
import { scanFiles } from './scanner.js';
import { api, APIError } from './api.js';
import { requireToken } from './config.js';
import { writeFileSync, mkdirSync, existsSync, watch as fsWatch } from 'fs';
import { join, dirname, resolve, relative } from 'path';
import * as os from 'os';
import * as child_process from 'child_process';
import ora from 'ora';
import prompts from 'prompts';
import * as diffLib from 'diff';

const program = new Command();

function ensureSafeRelativePath(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/').replace(/\/+/g, '/');
  if (!normalized || normalized.startsWith('/')) {
    throw new Error(`Refusing to write invalid path: ${filePath}`);
  }
  const parts = normalized.split('/');
  if (parts.some((p) => p === '' || p === '.' || p === '..')) {
    throw new Error(`Refusing to write unsafe path: ${filePath}`);
  }
  return normalized;
}

function writeSafeFile(rootDir: string, relFilePath: string, content: string): void {
  const safeRelPath = ensureSafeRelativePath(relFilePath);
  const root = resolve(rootDir);
  const dest = resolve(root, safeRelPath);
  const rel = relative(root, dest);
  if (rel.startsWith('..') || rel === '' || rel.includes('..\\') || rel.includes('../')) {
    throw new Error(`Path traversal blocked: ${relFilePath}`);
  }
  mkdirSync(dirname(dest), { recursive: true });
  writeFileSync(dest, content, 'utf8');
}

program
  .name('cs')
  .description('Codeshare CLI — version-control your code snippets')
  .version('1.2.1');

// ─── LOGIN ────────────────────────────────────────────────────────────────────
program
  .command('login')
  .description('Save your personal access token')
  .option('--token <token>', 'Personal access token from codeshare.me/settings')
  .option('--host <host>', 'Custom host (default: https://codeshare.me)')
  .action(async (opts) => {
    let token = opts.token;
    let host = opts.host;

    if (!token) {
      const res = await prompts({ type: 'password', name: 'token', message: 'Paste your token (from codeshare.me/settings):' });
      // Strip ANSI/bracket-paste escape sequences that some terminals inject in raw mode
      // (e.g. \x1b[200~TOKEN\x1b[201~ when bracket paste mode is active)
      token = res.token?.replace(/\x1b\[[0-9;?]*[a-zA-Z~]/g, '').trim();
    }
    if (!token) { console.error(chalk.red('No token provided.')); process.exit(1); }
    if (!token.startsWith('cs_') || token.length < 10) {
      console.error(chalk.red('Invalid token format — token must start with cs_'));
      console.error(chalk.gray('Get one from: codeshare.me/settings → Personal Access Tokens'));
      process.exit(1);
    }
    if (host) writeConfig({ host });

    const spinner = ora('Verifying token…').start();
    try {
      const data = await api.get('/cli/me', token) as any;
      spinner.succeed(chalk.green(`Logged in as ${data.user?.username ?? 'user'}!`));
      writeConfig({ token });
    } catch (e: any) {
      spinner.fail(chalk.red(`Token verification failed: ${e.message}`));
      process.exit(1);
    }
  });

// ─── LOGOUT ───────────────────────────────────────────────────────────────────
program
  .command('logout')
  .description('Remove saved token')
  .action(() => {
    writeConfig({ token: undefined });
    console.log(chalk.green('Logged out.'));
  });

// ─── WHOAMI ───────────────────────────────────────────────────────────────────
program
  .command('whoami')
  .description('Show current login info')
  .action(async () => {
    const cfg = readConfig();
    if (!cfg.token) {
      console.log(chalk.gray('Not logged in. Run: cs login --token <token>'));
    } else {
      try {
        const data = await api.get('/cli/me', cfg.token) as any;
        console.log(chalk.green(`Logged in as ${chalk.bold(data.user?.username ?? 'unknown')}`));
      } catch {
        console.log(chalk.green('Logged in'));
      }
      console.log(chalk.gray(`  Host:  ${cfg.host}`));
      console.log(chalk.gray(`  Token: ${cfg.token.slice(0, 10)}…`));
    }
  });

// ─── INIT ─────────────────────────────────────────────────────────────────────
program
  .command('init')
  .description('Create a new snippet and link this directory to it')
  .option('--title <title>', 'Snippet title')
  .option('--id <id>', 'Link to an existing snippet ID instead of creating a new one')
  .option('--private', 'Make the snippet private')
  .option('--description <desc>', 'Snippet description')
  .action(async (opts) => {
    const token = requireToken();

    if (opts.id) {
      writeProject({ id: opts.id });
      if (!existsSync('.csignore')) writeDefaultCsignore('.');
      console.log(chalk.green(`✓ Linked to snippet ${opts.id}`));
      console.log('Run ' + chalk.cyan('cs push') + ' to upload your files.');
      return;
    }

    let title = opts.title;
    if (!title) {
      const res = await prompts({ type: 'text', name: 'title', message: 'Snippet title:', initial: process.cwd().split('/').pop() ?? 'My Project' });
      title = res.title;
    }
    if (!title) { console.error(chalk.red('Title is required')); process.exit(1); }

    const spinner = ora('Creating snippet…').start();
    try {
      const data = await api.post('/cli/init', {
        title,
        description: opts.description,
        isPublic: !opts.private,
        language: 'text',
      }, token) as any;
      spinner.succeed(chalk.green(`Snippet created: ${data.snippet.url}`));
      writeProject({ id: data.snippet.id, title });
      writeDefaultCsignore('.');
      console.log(chalk.gray('.csproject written — run ') + chalk.cyan('cs push') + chalk.gray(' to upload your files.'));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

function writeDefaultCsignore(cwd: string) {
  const path = join(cwd, '.csignore');
  if (existsSync(path)) return;
  const content = [
    '# Codeshare ignore file — extends .gitignore',
    '# Add patterns here to exclude files from cs push',
    '',
    '# Secrets',
    '.env',
    '.env.local',
    '.env.*.local',
    '*.key',
    '*.pem',
    '*.p12',
    'secrets/',
    'credentials/',
    '',
    '# Compiled output',
    'dist/',
    'build/',
    'out/',
    '.next/',
    '',
    '# Dependencies',
    'node_modules/',
    'vendor/',
    '.bundle/',
    '',
    '# Logs & temp',
    '*.log',
    'tmp/',
    '.cache/',
  ].join('\n');
  writeFileSync(path, content + '\n', 'utf8');
  console.log(chalk.gray('  .csignore created'));
}

// ─── LIST ─────────────────────────────────────────────────────────────────────
program
  .command('list')
  .description('List your snippets')
  .option('--limit <n>', 'Max results (default: 20)', '20')
  .option('--page <n>', 'Page number (default: 1)', '1')
  .option('--json', 'Output raw JSON instead of a formatted table')
  .action(async (opts) => {
    const token = requireToken();
    const limit = Math.max(1, Math.min(100, parseInt(opts.limit) || 20));
    const offset = (Math.max(1, parseInt(opts.page) || 1) - 1) * limit;

    const spinner = ora('Fetching snippets…').start();
    try {
      const data = await api.get(`/cli/list?limit=${limit}&offset=${offset}`, token) as any;
      spinner.stop();
      if (opts.json) {
        console.log(JSON.stringify(data, null, 2));
        return;
      }
      if (data.snippets.length === 0) {
        console.log(chalk.gray('No snippets yet. Run: cs init'));
        return;
      }
      console.log(chalk.bold(`\nYour snippets (${data.total} total):\n`));
      for (const s of data.snippets) {
        const visibility = s.isPublic ? chalk.green('public ') : chalk.gray('private');
        const type = s.type === 'project' ? chalk.blue('[project]') : chalk.gray('[single] ');
        const updated = new Date(s.updatedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
        const files = s.fileCount > 0 ? chalk.gray(` · ${s.fileCount} files`) : '';
        console.log(`  ${visibility} ${type} ${chalk.white(s.title)}${files}  ${chalk.gray(updated)}`);
        console.log(chalk.gray(`           ${readConfig().host}/c/${s.id}`));
      }
      if (data.total > offset + limit) {
        console.log(chalk.gray(`\n  Run: cs list --page ${(parseInt(opts.page) || 1) + 1} for more`));
      }
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── PUSH ─────────────────────────────────────────────────────────────────────
program
  .command('push [snippetId]')
  .description('Push local files to Codeshare (creates a new version)')
  .option('-m, --message <message>', 'Commit message', 'Update')
  .option('--tag <tag>', 'Version tag/label (e.g. v1.0.0)')
  .option('--dir <dir>', 'Directory to push (default: current directory)')
  .option('--dry-run', 'Show what would be pushed without uploading')
  .option('--watch', 'Watch for file changes and push automatically')
  .action(async (snippetId, opts) => {
    const token = requireToken();
    const cwd = opts.dir ?? process.cwd();
    const project = snippetId ? { id: snippetId } : requireProject(cwd);

    if (opts.dryRun) {
      const spinner = ora('Scanning files…').start();
      const { files, truncated, skippedBinary, skippedSize } = scanFiles(cwd);
      spinner.stop();
      if (files.length === 0) {
        console.log(chalk.yellow('No files to push.'));
        return;
      }
      console.log(chalk.bold(`\nDry run — would push ${files.length} file(s) to snippet ${project.id}:\n`));
      for (const f of files) {
        const sizeKb = (Buffer.byteLength(f.content, 'utf8') / 1024).toFixed(1);
        const marker = f.isMain ? chalk.yellow(' [main]') : '';
        console.log(`  ${chalk.cyan(f.path)}${marker}  ${chalk.gray(sizeKb + ' KB')}`);
      }
      if (truncated) console.log(chalk.yellow(`\n⚠ 500 file limit reached — some files were not included`));
      if (skippedBinary > 0) console.log(chalk.gray(`  ${skippedBinary} binary file(s) skipped`));
      if (skippedSize > 0) console.log(chalk.gray(`  ${skippedSize} file(s) skipped (over 512 KB limit)`));
      return;
    }

    const doPush = async () => {
      const spinner = ora('Scanning files…').start();
      const { files, truncated, skippedBinary, skippedSize } = scanFiles(cwd);
      if (files.length === 0) {
        spinner.fail(chalk.red('No files found to push.'));
        return false;
      }
      spinner.text = `Pushing ${files.length} files…`;
      try {
        const data = await api.post(`/cli/push/${project.id}`, {
          message: opts.message,
          tag: opts.tag,
          files,
        }, token) as any;
        if (!snippetId) writeProject({ ...project }, cwd);
        const host = readConfig().host;
        spinner.succeed(chalk.green(`✓ Pushed ${data.filesUploaded} files → version ${data.version}`));
        if (truncated) console.log(chalk.yellow('  ⚠ 500 file limit reached — some files were not included'));
        if (skippedBinary > 0) console.log(chalk.gray(`  ${skippedBinary} binary file(s) skipped`));
        if (skippedSize > 0) console.log(chalk.gray(`  ${skippedSize} file(s) skipped (over 512 KB limit)`));
        console.log(chalk.gray('  URL: ') + chalk.cyan(`${host}/c/${project.id}`));
        return true;
      } catch (e: any) {
        spinner.fail(chalk.red(e.message));
        return false;
      }
    };

    const ok = await doPush();
    if (!ok && !opts.watch) process.exit(1);

    if (opts.watch) {
      console.log(chalk.cyan('\nWatching for changes… (Ctrl+C to stop)'));
      let debounceTimer: ReturnType<typeof setTimeout> | null = null;
      fsWatch(cwd, { recursive: true }, (event, filename) => {
        if (!filename) return;
        // Ignore hidden dirs / node_modules / .csproject / .git
        if (/node_modules|\.git|\.next|dist|build|\.csproject/.test(filename)) return;
        if (debounceTimer) clearTimeout(debounceTimer);
        debounceTimer = setTimeout(async () => {
          console.log(chalk.gray(`\n  Change detected: ${filename}`));
          await doPush();
        }, 2000);
      });
      // Keep process alive
      await new Promise(() => {});
    }
  });

// ─── PULL ─────────────────────────────────────────────────────────────────────
program
  .command('pull [snippetId]')
  .description('Pull latest files from Codeshare into current directory')
  .option('--dir <dir>', 'Target directory (default: current directory)')
  .action(async (snippetId, opts) => {
    const token = requireToken();
    const cwd = opts.dir ?? process.cwd();
    const project = snippetId ? { id: snippetId } : requireProject(cwd);

    const spinner = ora('Fetching files…').start();
    try {
      const data = await api.get(`/cli/pull/${project.id}`, token) as any;
      spinner.text = `Writing ${data.files.length} files…`;
      for (const f of data.files) {
        if (f.type !== 'file') continue;
        writeSafeFile(cwd, f.path, f.content ?? '');
      }
      writeProject({ id: project.id, title: data.snippet?.title }, cwd);
      spinner.succeed(chalk.green(`✓ Pulled ${data.files.filter((f: any) => f.type === 'file').length} files (version ${data.latestVersion})`));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── CLONE ────────────────────────────────────────────────────────────────────
program
  .command('clone <snippetId> [dir]')
  .description('Clone a public snippet (or one of your own private snippets) into a new directory')
  .action(async (snippetId, dir) => {
    const token = requireToken();
    const targetDir = dir ?? snippetId;

    const spinner = ora(`Cloning ${snippetId}…`).start();
    try {
      const data = await api.get(`/cli/clone/${snippetId}`, token) as any;
      mkdirSync(targetDir, { recursive: true });
      for (const f of data.files) {
        if (f.type !== 'file') continue;
        writeSafeFile(targetDir, f.path, f.content ?? '');
      }
      writeProject({ id: snippetId, title: data.snippet?.title }, targetDir);
      spinner.succeed(chalk.green(`✓ Cloned '${data.snippet.title}' into ./${targetDir}/ (${data.files.length} files)`));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── STATUS ───────────────────────────────────────────────────────────────────
program
  .command('status [snippetId]')
  .description('Show what has changed vs the latest version on Codeshare')
  .option('--dir <dir>', 'Local directory to compare (default: current directory)')
  .action(async (snippetId, opts) => {
    const token = requireToken();
    const cwd = opts.dir ?? process.cwd();
    const project = snippetId ? { id: snippetId } : requireProject(cwd);

    const spinner = ora('Fetching latest version…').start();
    try {
      const data = await api.get(`/cli/pull/${project.id}`, token) as any;
      spinner.stop();

      if (data.latestVersion === 0) {
        console.log(chalk.gray('No versions yet — push to create the first one.'));
        return;
      }

      // Build map of remote snapshot files
      const remoteMap = new Map<string, string>(
        (data.files as any[])
          .filter((f: any) => f.type === 'file')
          .map((f: any) => [f.path, f.content ?? ''])
      );

      // Scan local files
      const { files: localFiles } = scanFiles(cwd);
      const localMap = new Map<string, string>(localFiles.map(f => [f.path, f.content]));

      const changes: { path: string; status: string }[] = [];
      const allPaths = new Set([...remoteMap.keys(), ...localMap.keys()]);
      for (const p of allPaths) {
        const r = remoteMap.get(p);
        const l = localMap.get(p);
        if (r === undefined) changes.push({ path: p, status: 'added' });
        else if (l === undefined) changes.push({ path: p, status: 'removed' });
        else if (r !== l) changes.push({ path: p, status: 'modified' });
      }

      if (changes.length === 0) {
        console.log(chalk.green(`✓ Clean — up to date with version ${data.latestVersion}`));
        return;
      }

      console.log(chalk.yellow(`Changes since version ${data.latestVersion} (${changes.length} file(s)):`));
      for (const c of changes) {
        const symbol = c.status === 'added' ? chalk.green('+ added  ') : c.status === 'removed' ? chalk.red('- removed') : chalk.yellow('~ modified');
        console.log(`  ${symbol}  ${c.path}`);
      }
    } catch (e: any) {
      console.error(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── LOG ──────────────────────────────────────────────────────────────────────
program
  .command('log [snippetId]')
  .description('Show version history')
  .action(async (snippetId) => {
    const token = requireToken();
    const project = snippetId ? { id: snippetId } : requireProject();

    try {
      const data = await api.get(`/cli/log/${project.id}`, token) as any;
      if (data.versions.length === 0) {
        console.log(chalk.gray('No versions yet.'));
        return;
      }
      console.log(chalk.bold(`\nVersion history for ${project.id}:\n`));
      for (const v of data.versions) {
        const date = new Date(v.createdAt).toLocaleString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit' });
        const tag = v.title ? chalk.magenta(` [${v.title}]`) : '';
        console.log(chalk.yellow(`v${v.versionNumber}`) + tag + chalk.gray(` — ${date}`));
        console.log(`  ${v.changeLog ?? '(no message)'}`);
      }
    } catch (e: any) {
      console.error(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── DIFF ─────────────────────────────────────────────────────────────────────
program
  .command('diff <v1> <v2> [snippetId]')
  .description('Show diff between two versions')
  .action(async (v1, v2, snippetId) => {
    const token = requireToken();
    const project = snippetId ? { id: snippetId } : requireProject();

    try {
      const data = await api.get(`/cli/diff/${project.id}/${v1}/${v2}`, token) as any;
      let anyOutput = false;
      for (const file of data.diff) {
        if (file.status === 'unchanged') continue;
        anyOutput = true;
        if (file.status === 'added') {
          console.log(chalk.greenBright(`\n+++ ${file.path} (added)`));
        } else if (file.status === 'removed') {
          console.log(chalk.redBright(`\n--- ${file.path} (removed)`));
        } else {
          // unified diff using diffLib if content is provided by server
          if (file.content1 !== undefined && file.content2 !== undefined) {
            const patch = diffLib.createPatch(file.path, file.content1, file.content2, `v${v1}`, `v${v2}`);
            const lines = patch.split('\n');
            for (const line of lines) {
              if (line.startsWith('+++') || line.startsWith('---') || line.startsWith('@@')) {
                console.log(chalk.cyan(line));
              } else if (line.startsWith('+')) {
                console.log(chalk.green(line));
              } else if (line.startsWith('-')) {
                console.log(chalk.red(line));
              } else {
                console.log(chalk.gray(line));
              }
            }
          } else if (file.lines) {
            // Fallback to old line-level output
            console.log(chalk.blueBright(`\n~~ ${file.path} (modified)`));
            for (const line of file.lines) {
              if (line.type === '+') console.log(chalk.green(`+  ${line.text}`));
              else if (line.type === '-') console.log(chalk.red(`-  ${line.text}`));
            }
          } else {
            // Last-resort fallback so modified files are still visible to the user.
            console.log(chalk.yellow(`\n~~ ${file.path} (modified)`));
          }
        }
      }
      if (!anyOutput) console.log(chalk.green('No differences between versions.'));
    } catch (e: any) {
      console.error(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── CHECKOUT ─────────────────────────────────────────────────────────────────
program
  .command('checkout <version> [snippetId]')
  .description('Restore a specific version to the local directory')
  .option('--dir <dir>', 'Target directory (default: current directory)')
  .action(async (version, snippetId, opts) => {
    const token = requireToken();
    const cwd = opts.dir ?? process.cwd();
    const project = snippetId ? { id: snippetId } : requireProject(cwd);

    const spinner = ora(`Checking out version ${version}…`).start();
    try {
      const data = await api.get(`/cli/checkout/${project.id}/${version}`, token) as any;
      for (const f of data.files) {
        if (f.type !== 'file') continue;
        writeSafeFile(cwd, f.path, f.content ?? '');
      }
      spinner.succeed(chalk.green(`✓ Checked out version ${data.version} (${data.files.length} files)`));
      console.log(chalk.yellow('  ⚠ Local files have been overwritten — run cs push to create a new version.'));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── RENAME ───────────────────────────────────────────────────────────────────
program
  .command('rename <title> [snippetId]')
  .description('Rename a snippet')
  .action(async (title, snippetId) => {
    const token = requireToken();
    const project = snippetId ? { id: snippetId } : requireProject();

    const spinner = ora('Renaming…').start();
    try {
      await api.post(`/cli/snippets/${project.id}`, { title }, token);
      spinner.succeed(chalk.green(`✓ Renamed to "${title}"`));
      // Update .csproject if it exists
      const existing = readProject();
      if (existing) writeProject({ ...existing, title });
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── PUBLISH / UNPUBLISH ──────────────────────────────────────────────────────
program
  .command('publish [snippetId]')
  .description('Make a snippet public')
  .action(async (snippetId) => {
    const token = requireToken();
    const project = snippetId ? { id: snippetId } : requireProject();
    const spinner = ora('Publishing…').start();
    try {
      await api.post(`/cli/snippets/${project.id}`, { isPublic: true }, token);
      spinner.succeed(chalk.green('✓ Snippet is now public'));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

program
  .command('unpublish [snippetId]')
  .description('Make a snippet private')
  .action(async (snippetId) => {
    const token = requireToken();
    const project = snippetId ? { id: snippetId } : requireProject();
    const spinner = ora('Unpublishing…').start();
    try {
      await api.post(`/cli/snippets/${project.id}`, { isPublic: false }, token);
      spinner.succeed(chalk.green('✓ Snippet is now private'));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── DELETE ───────────────────────────────────────────────────────────────────
program
  .command('delete [snippetId]')
  .description('Permanently delete a snippet')
  .option('--force', 'Skip confirmation prompt')
  .option('--yes', 'Alias for --force')
  .action(async (snippetId, opts) => {
    const token = requireToken();
    const project = snippetId ? { id: snippetId } : requireProject();
    const skipConfirm = Boolean(opts.force || opts.yes);

    if (!skipConfirm) {
      const res = await prompts({
        type: 'confirm',
        name: 'ok',
        message: chalk.red(`Delete snippet ${project.id}? This cannot be undone.`),
        initial: false,
      });
      if (!res.ok) { console.log(chalk.gray('Cancelled.')); return; }
    }

    const spinner = ora('Deleting…').start();
    try {
      await api.delete(`/cli/snippets/${project.id}`, token);
      spinner.succeed(chalk.green('✓ Snippet deleted'));
    } catch (e: any) {
      spinner.fail(chalk.red(e.message));
      process.exit(1);
    }
  });

// ─── OPEN ─────────────────────────────────────────────────────────────────────
program
  .command('open [snippetId]')
  .description('Open the snippet in your browser')
  .action(async (snippetId) => {
    const project = snippetId ? { id: snippetId } : requireProject();
    const host = readConfig().host;
    const url = `${host}/c/${project.id}`;

    console.log(chalk.cyan(`Opening ${url}`));
    const platform = os.platform();
    try {
      if (platform === 'darwin') child_process.execFileSync('open', [url], { stdio: 'ignore' });
      else if (platform === 'win32') child_process.execFileSync('rundll32', ['url.dll,FileProtocolHandler', url], { stdio: 'ignore' });
      else child_process.execFileSync('xdg-open', [url], { stdio: 'ignore' });
    } catch {
      console.log(chalk.gray('Could not open browser automatically.'));
      console.log(chalk.gray(`URL: ${url}`));
    }
  });

program.parse();
