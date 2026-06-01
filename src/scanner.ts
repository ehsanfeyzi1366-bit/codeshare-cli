import { readdirSync, readFileSync, statSync, existsSync } from 'fs';
import { join, relative } from 'path';
import ignore from 'ignore';

const DEFAULT_IGNORE = [
  '.git', '.svn', '.hg',
  'node_modules', '.pnp', '.pnp.js',
  'dist', 'build', '.next', 'out', '.nuxt',
  '.cache', '.parcel-cache', '.turbo',
  '__pycache__', '*.pyc', '.pytest_cache',
  'vendor/', '.bundle/',
  '*.log', 'npm-debug.log*', 'yarn-debug.log*',
  '.DS_Store', 'Thumbs.db', 'desktop.ini',
  '.env', '.env.*', '!.env.example',
  '.csproject',
  '*.lock', 'yarn.lock', 'package-lock.json', 'pnpm-lock.yaml',
  // common binary / media extensions
  '*.png', '*.jpg', '*.jpeg', '*.gif', '*.bmp', '*.ico', '*.webp', '*.avif',
  '*.mp4', '*.mp3', '*.wav', '*.mov', '*.avi', '*.webm',
  '*.pdf', '*.zip', '*.tar', '*.gz', '*.rar', '*.7z',
  '*.exe', '*.dll', '*.so', '*.dylib', '*.bin', '*.wasm',
  '*.ttf', '*.otf', '*.woff', '*.woff2', '*.eot',
];

const MAX_FILE_SIZE = 512 * 1024; // 512 KB per file
const MAX_TOTAL_FILES = 500;

export interface LocalFile {
  name: string;
  path: string;
  content: string;
  language: string;
  type: 'file';
  isMain: boolean;
}

export interface ScanResult {
  files: LocalFile[];
  truncated: boolean;
  skippedBinary: number;
  skippedSize: number;
}

function guessLanguage(filename: string): string {
  const lower = filename.toLowerCase();
  // Exact filename matches first
  if (lower === 'dockerfile' || lower.startsWith('dockerfile.')) return 'dockerfile';
  if (lower === 'makefile' || lower === 'gnumakefile' || lower === 'bsdmakefile') return 'makefile';
  if (lower === 'cmakelists.txt') return 'cmake';
  if (lower === '.env.example' || lower === '.env.sample') return 'dotenv';
  if (lower === 'gemfile' || lower === 'gemfile.lock') return 'ruby';
  if (lower === 'rakefile') return 'ruby';
  if (lower === 'podfile') return 'ruby';
  if (lower === 'procfile') return 'ini';
  if (lower === 'vagrantfile') return 'ruby';
  if (lower === 'brewfile') return 'ruby';
  if (lower === 'jenkinsfile') return 'groovy';
  if (lower === '.gitignore' || lower === '.npmignore' || lower === '.dockerignore' || lower === '.csignore') return 'gitignore';
  if (lower === '.editorconfig') return 'ini';
  if (lower === '.htaccess') return 'apache';
  if (lower === 'cargo.toml' || lower === 'cargo.lock') return 'toml';
  if (lower === 'go.mod' || lower === 'go.sum') return 'go';
  if (lower === 'package.json' || lower === 'tsconfig.json' || lower === 'jsconfig.json') return 'json';
  if (lower === 'requirements.txt' || lower === 'pipfile') return 'python';

  const ext = filename.split('.').pop()?.toLowerCase() ?? '';
  const map: Record<string, string> = {
    // Web
    ts: 'typescript', tsx: 'typescript', mts: 'typescript', cts: 'typescript',
    js: 'javascript', jsx: 'javascript', mjs: 'javascript', cjs: 'javascript',
    html: 'html', htm: 'html', xhtml: 'html',
    css: 'css', scss: 'scss', sass: 'sass', less: 'less', styl: 'stylus',
    vue: 'vue', svelte: 'svelte', astro: 'astro',
    // Templates
    hbs: 'handlebars', mustache: 'handlebars',
    ejs: 'html', pug: 'pug', jade: 'pug',
    njk: 'nunjucks', twig: 'twig', liquid: 'liquid', haml: 'haml',
    // Systems / Backend
    py: 'python', pyw: 'python', ipynb: 'python',
    rb: 'ruby', erb: 'ruby',
    go: 'go',
    rs: 'rust',
    java: 'java', kt: 'kotlin', kts: 'kotlin',
    groovy: 'groovy', gradle: 'groovy', gvy: 'groovy',
    cs: 'csharp', csx: 'csharp', vb: 'vb',
    cpp: 'cpp', cc: 'cpp', cxx: 'cpp', 'c++': 'cpp',
    c: 'c', h: 'c', hpp: 'cpp', hxx: 'cpp',
    swift: 'swift',
    scala: 'scala', sc: 'scala',
    d: 'd', cr: 'crystal',
    // Functional / FP
    // Scripting
    sh: 'bash', bash: 'bash', zsh: 'bash', fish: 'bash',
    ps1: 'powershell', psm1: 'powershell', psd1: 'powershell',
    bat: 'batch', cmd: 'batch',
    lua: 'lua',
    r: 'r', rmd: 'r',
    jl: 'julia',
    pl: 'perl', pm: 'perl',
    php: 'php', phtml: 'php', php3: 'php', php4: 'php', php5: 'php',
    nim: 'nim', nims: 'nim',
    coffee: 'coffeescript', litcoffee: 'coffeescript',
    // Low-level
    asm: 'assembly', nasm: 'assembly',
    zig: 'zig',
    // Data / Config
    json: 'json', jsonc: 'json', json5: 'json',
    yaml: 'yaml', yml: 'yaml',
    toml: 'toml',
    xml: 'xml', xsd: 'xml', xslt: 'xml', svg: 'xml',
    ini: 'ini', cfg: 'ini', conf: 'ini',
    env: 'dotenv',
    properties: 'ini', editorconfig: 'ini',
    hcl: 'terraform', csv: 'csv', tsv: 'csv',
    http: 'http',
    // Docs
    md: 'markdown', mdx: 'mdx', markdown: 'markdown',
    rst: 'restructuredtext',
    tex: 'latex', ltx: 'latex', cls: 'latex', sty: 'latex',
    adoc: 'asciidoc', asciidoc: 'asciidoc',
    // DB / Query
    sql: 'sql', psql: 'sql', mysql: 'sql', sqlite: 'sql',
    prisma: 'prisma',
    // Infra
    tf: 'terraform', tfvars: 'terraform',
    graphql: 'graphql', gql: 'graphql',
    sol: 'solidity',
    // Misc
    diff: 'diff', patch: 'diff',
    proto: 'protobuf',
    nix: 'nix',
    vim: 'vim',
  };
  return map[ext] ?? 'text';
}

/** Heuristic: returns true if the buffer looks like binary (contains null bytes or >30% non-printable chars) */
function isBinary(content: string): boolean {
  if (content.includes('\0')) return true;
  // Check first 512 chars for high non-printable ratio
  const sample = content.slice(0, 512);
  let nonPrintable = 0;
  for (let i = 0; i < sample.length; i++) {
    const code = sample.charCodeAt(i);
    if (code < 9 || (code > 13 && code < 32)) nonPrintable++;
  }
  return sample.length > 0 && nonPrintable / sample.length > 0.3;
}

export function scanFiles(cwd: string): ScanResult {
  const ig = ignore().add(DEFAULT_IGNORE);

  const csignorePath = join(cwd, '.csignore');
  if (existsSync(csignorePath)) {
    ig.add(readFileSync(csignorePath, 'utf8'));
  }

  const gitignorePath = join(cwd, '.gitignore');
  if (existsSync(gitignorePath)) {
    ig.add(readFileSync(gitignorePath, 'utf8'));
  }

  const files: LocalFile[] = [];
  let mainFile: string | null = null;
  let truncated = false;
  let skippedBinary = 0;
  let skippedSize = 0;

  function walk(dir: string) {
    if (files.length >= MAX_TOTAL_FILES) { truncated = true; return; }
    let entries: any[] = [];
    try { entries = readdirSync(dir, { withFileTypes: true }) as any[]; } catch { return; }
    for (const e of entries) {
      if (files.length >= MAX_TOTAL_FILES) { truncated = true; break; }
      const fullPath = join(dir, e.name);
      const relPath = relative(cwd, fullPath).replace(/\\/g, '/');
      try { if (ig.ignores(relPath)) continue; } catch { continue; }

      if (e.isDirectory()) {
        walk(fullPath);
      } else if (e.isFile()) {
        let stat: ReturnType<typeof statSync>;
        try { stat = statSync(fullPath); } catch { continue; }
        if (stat.size > MAX_FILE_SIZE) { skippedSize++; continue; }
        try {
          const content = readFileSync(fullPath, 'utf8');
          if (isBinary(content)) { skippedBinary++; continue; }
          const name = e.name;
          const lang = guessLanguage(name);
          const isMain = /^(index|main|app)\.(ts|tsx|js|jsx|py|go|rs|java|rb)$/i.test(name);
          if (isMain && !mainFile) mainFile = relPath;
          files.push({ name, path: relPath, content, language: lang, type: 'file', isMain: false });
        } catch {
          // unreadable / truly binary
          skippedBinary++;
        }
      }
    }
  }

  walk(cwd);

  if (mainFile) {
    const mf = files.find(f => f.path === mainFile);
    if (mf) mf.isMain = true;
  }

  return { files, truncated, skippedBinary, skippedSize };
}
