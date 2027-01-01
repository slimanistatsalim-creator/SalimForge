import express, { type Request, type Response } from 'express';
import path from 'path';
import fs from 'fs';
import os from 'os';
import crypto from 'crypto';
import dns from 'dns/promises';
import net from 'net';
import zlib from 'zlib';
import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import dotenv from 'dotenv';
import JSZip from 'jszip';

const execFileAsync = promisify(execFile);

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
app.use(express.json({ limit: '4mb' }));

const OWNER_REPO_SEGMENT = /^[A-Za-z0-9_.-]{1,100}$/;
const SAFE_BUNDLE_NAME = /^[A-Za-z0-9._-]{1,80}$/;
const MAX_ZIP_ENTRIES = 600;
const MAX_ZIP_TEXT_READ = 256 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED = 64 * 1024 * 1024;

const EXT_TO_LANGUAGE: Record<string, string> = {
  '.ts': 'TypeScript',
  '.tsx': 'TypeScript',
  '.js': 'JavaScript',
  '.jsx': 'JavaScript',
  '.mjs': 'JavaScript',
  '.cjs': 'JavaScript',
  '.blood': 'Blood',
  '.rs': 'Rust',
  '.py': 'Python',
  '.go': 'Go',
  '.cs': 'C#',
  '.cpp': 'C++',
  '.cc': 'C++',
  '.c': 'C',
  '.h': 'C',
  '.java': 'Java',
  '.kt': 'Kotlin',
  '.html': 'HTML',
  '.css': 'CSS',
  '.scss': 'SCSS',
  '.vue': 'Vue',
  '.svelte': 'Svelte',
  '.json': 'JSON',
  '.toml': 'TOML',
  '.md': 'Markdown',
  '.ps1': 'PowerShell',
  '.bat': 'Batch',
  '.sh': 'Shell',
};

function parseGitHubTarget(input: string): { owner: string; repo: string } | null {
  const trimmed = input.trim().replace(/\.git$/i, '').replace(/\/+$/, '');
  if (!trimmed) return null;

  // Support shorthand: owner/repo
  if (!trimmed.includes('://') && !trimmed.startsWith('github.com/')) {
    const parts = trimmed.split('/').filter(Boolean);
    if (parts.length === 2 && OWNER_REPO_SEGMENT.test(parts[0]) && OWNER_REPO_SEGMENT.test(parts[1])) {
      if (parts[0] === '.' || parts[0] === '..' || parts[1] === '.' || parts[1] === '..') return null;
      return { owner: parts[0], repo: parts[1] };
    }
    return null;
  }

  let normalized = trimmed;
  if (normalized.startsWith('github.com/')) {
    normalized = `https://${normalized}`;
  }

  try {
    const parsed = new URL(normalized);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    if (parsed.hostname.toLowerCase() !== 'github.com' && parsed.hostname.toLowerCase() !== 'www.github.com') {
      return null;
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    if (parts.length < 2) return null;
    const owner = parts[0];
    const repo = parts[1].replace(/\.git$/i, '');
    if (!OWNER_REPO_SEGMENT.test(owner) || !OWNER_REPO_SEGMENT.test(repo)) return null;
    if (owner === '.' || owner === '..' || repo === '.' || repo === '..') return null;
    return { owner, repo };
  } catch {
    return null;
  }
}

function githubHeaders(): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'BloodForge-Studio/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
  };
  const token = process.env.GITHUB_TOKEN?.trim();
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }
  return headers;
}

interface AiProviderInfo {
  id: string;
  name: string;
  envVars: string[];
  endpoint: string;
}

interface AiRequirementsInfo {
  usesAi: boolean;
  providers: AiProviderInfo[];
  detectedEnvVars: string[];
  envExampleContent?: string;
}

const KNOWN_AI_PACKAGES: Array<{
  pkgPrefix: string;
  id: string;
  name: string;
  envVars: string[];
  endpoint: string;
}> = [
  { pkgPrefix: '@google/genai', id: 'gemini', name: 'Google Gemini API', envVars: ['GEMINI_API_KEY'], endpoint: 'https://generativelanguage.googleapis.com' },
  { pkgPrefix: '@google/generative-ai', id: 'gemini', name: 'Google Gemini API', envVars: ['GEMINI_API_KEY'], endpoint: 'https://generativelanguage.googleapis.com' },
  { pkgPrefix: '@langchain/google-genai', id: 'gemini', name: 'Google Gemini API', envVars: ['GOOGLE_API_KEY', 'GEMINI_API_KEY'], endpoint: 'https://generativelanguage.googleapis.com' },
  { pkgPrefix: 'openai', id: 'openai', name: 'OpenAI API', envVars: ['OPENAI_API_KEY'], endpoint: 'https://api.openai.com' },
  { pkgPrefix: '@langchain/openai', id: 'openai', name: 'OpenAI API', envVars: ['OPENAI_API_KEY'], endpoint: 'https://api.openai.com' },
  { pkgPrefix: '@anthropic-ai/sdk', id: 'anthropic', name: 'Anthropic Claude API', envVars: ['ANTHROPIC_API_KEY'], endpoint: 'https://api.anthropic.com' },
  { pkgPrefix: 'groq-sdk', id: 'groq', name: 'Groq Cloud API', envVars: ['GROQ_API_KEY'], endpoint: 'https://api.groq.com' },
  { pkgPrefix: '@mistralai/mistralai', id: 'mistral', name: 'Mistral AI API', envVars: ['MISTRAL_API_KEY'], endpoint: 'https://api.mistral.ai' },
  { pkgPrefix: '@huggingface/inference', id: 'huggingface', name: 'Hugging Face Inference', envVars: ['HF_TOKEN'], endpoint: 'https://api-inference.huggingface.co' },
  { pkgPrefix: 'ollama', id: 'ollama', name: 'Ollama Local AI', envVars: ['OLLAMA_HOST'], endpoint: 'http://127.0.0.1:11434' },
];

const KNOWN_AI_ENV_DEFS: Array<{
  envVar: string;
  id: string;
  name: string;
  endpoint: string;
}> = [
  { envVar: 'GEMINI_API_KEY', id: 'gemini', name: 'Google Gemini API', endpoint: 'https://generativelanguage.googleapis.com' },
  { envVar: 'GOOGLE_API_KEY', id: 'gemini', name: 'Google Gemini API', endpoint: 'https://generativelanguage.googleapis.com' },
  { envVar: 'OPENAI_API_KEY', id: 'openai', name: 'OpenAI API', endpoint: 'https://api.openai.com' },
  { envVar: 'ANTHROPIC_API_KEY', id: 'anthropic', name: 'Anthropic Claude API', endpoint: 'https://api.anthropic.com' },
  { envVar: 'NVIDIA_API_KEY', id: 'nvidia', name: 'NVIDIA NIM API', endpoint: 'https://integrate.api.nvidia.com' },
  { envVar: 'OPENROUTER_API_KEY', id: 'openrouter', name: 'OpenRouter API', endpoint: 'https://openrouter.ai' },
  { envVar: 'GROQ_API_KEY', id: 'groq', name: 'Groq Cloud API', endpoint: 'https://api.groq.com' },
  { envVar: 'MISTRAL_API_KEY', id: 'mistral', name: 'Mistral AI API', endpoint: 'https://api.mistral.ai' },
  { envVar: 'DEEPSEEK_API_KEY', id: 'deepseek', name: 'DeepSeek API', endpoint: 'https://api.deepseek.com' },
  { envVar: 'XAI_API_KEY', id: 'xai', name: 'xAI Grok API', endpoint: 'https://api.x.ai' },
  { envVar: 'TOGETHER_API_KEY', id: 'together', name: 'Together AI API', endpoint: 'https://api.together.xyz' },
  { envVar: 'HF_TOKEN', id: 'huggingface', name: 'Hugging Face Inference', endpoint: 'https://api-inference.huggingface.co' },
  { envVar: 'HUGGINGFACE_API_KEY', id: 'huggingface', name: 'Hugging Face Inference', endpoint: 'https://api-inference.huggingface.co' },
  { envVar: 'OLLAMA_HOST', id: 'ollama', name: 'Ollama Local AI', endpoint: 'http://127.0.0.1:11434' },
];

function sanitizeEnvExampleText(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, '').split(/\r?\n/).slice(0, 120);
  const out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      out.push(line);
      continue;
    }
    const m = /^(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(trimmed);
    if (!m) continue;
    const key = m[1];
    const val = m[2].replace(/^["']|["']$/g, '').trim();
    const isSafePlaceholder =
      !val ||
      /^MY_[A-Z0-9_]+$/i.test(val) ||
      /^YOUR_[A-Z0-9_]+$/i.test(val) ||
      /^(REPLACE_ME|CHANGEME|PLACEHOLDER|<[^>]+>)$/i.test(val) ||
      /^https?:\/\/localhost(?::\d+)?\/?$/i.test(val);
    out.push(`${key}=${isSafePlaceholder ? `"${val}"` : '""'}`);
  }
  return out.join('\n').trim();
}

function detectAiRequirements(opts: {
  pkgJson: Record<string, unknown> | null;
  rawEnvExample?: string | null;
  sourceSnippets?: string[];
}): AiRequirementsInfo {
  const providerMap = new Map<string, AiProviderInfo>();
  const envVarsSet = new Set<string>();

  const registerProvider = (id: string, name: string, envVars: string[], endpoint: string) => {
    const existing = providerMap.get(id);
    if (existing) {
      for (const v of envVars) {
        if (!existing.envVars.includes(v)) existing.envVars.push(v);
      }
    } else {
      providerMap.set(id, { id, name, envVars: [...envVars], endpoint });
    }
    for (const v of envVars) envVarsSet.add(v);
  };

  const deps = opts.pkgJson
    ? {
        ...((opts.pkgJson.dependencies as Record<string, unknown>) || {}),
        ...((opts.pkgJson.devDependencies as Record<string, unknown>) || {}),
      }
    : {};

  for (const depName of Object.keys(deps)) {
    for (const rule of KNOWN_AI_PACKAGES) {
      if (depName === rule.pkgPrefix || depName.startsWith(`${rule.pkgPrefix}/`)) {
        registerProvider(rule.id, rule.name, rule.envVars, rule.endpoint);
      }
    }
  }

  let envExampleContent = opts.rawEnvExample ? sanitizeEnvExampleText(opts.rawEnvExample) : '';
  const corpus = [envExampleContent, ...(opts.sourceSnippets || [])].join('\n');
  for (const def of KNOWN_AI_ENV_DEFS) {
    if (new RegExp(`\\b${def.envVar}\\b`).test(corpus)) {
      registerProvider(def.id, def.name, [def.envVar], def.endpoint);
    }
  }

  const detectedEnvVars = [...envVarsSet];
  if (!envExampleContent && detectedEnvVars.length > 0) {
    envExampleContent = [
      '# Place a copy of this file named ".env" next to the desktop executable (or in %USERPROFILE%\\.bloodforge\\.env)',
      ...detectedEnvVars.map((k) => `${k}=""`),
    ].join('\n');
  }

  return {
    usesAi: providerMap.size > 0 || detectedEnvVars.length > 0,
    providers: [...providerMap.values()],
    detectedEnvVars,
    envExampleContent: envExampleContent || undefined,
  };
}

function scanWorkspaceAiRequirements(
  rootDir: string,
  pkgJson: Record<string, unknown> | null,
): AiRequirementsInfo {
  let rawEnvExample: string | null = null;
  for (const name of ['.env.example', '.env.sample', '.env.template']) {
    const p = path.join(rootDir, name);
    if (fs.existsSync(p)) {
      try {
        rawEnvExample = fs.readFileSync(p, 'utf-8').slice(0, 64 * 1024);
        break;
      } catch {
        // ignore unreadable env template
      }
    }
  }

  const sourceSnippets: string[] = [];
  const serverCandidates = ['server.ts', 'server.js', 'server.mjs', 'server', 'src/server', 'api'];
  const rootResolved = path.resolve(rootDir) + path.sep;
  let scannedBytes = 0;
  const walkSource = (targetPath: string, depth: number) => {
    if (depth > 3 || scannedBytes >= 512 * 1024) return;
    const resolved = path.resolve(targetPath);
    if (!resolved.startsWith(rootResolved) && resolved !== path.resolve(rootDir)) return;
    let st: fs.Stats;
    try {
      st = fs.lstatSync(resolved);
    } catch {
      return;
    }
    if (st.isSymbolicLink()) return;
    if (st.isFile()) {
      if (/\.(ts|tsx|js|mjs|cjs|py)$/i.test(resolved) && st.size <= 256 * 1024) {
        try {
          const text = fs.readFileSync(resolved, 'utf-8');
          scannedBytes += text.length;
          sourceSnippets.push(text);
        } catch {
          // ignore
        }
      }
      return;
    }
    if (st.isDirectory()) {
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(resolved, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        walkSource(path.join(resolved, e.name), depth + 1);
      }
    }
  };
  for (const rel of serverCandidates) {
    const p = path.join(rootDir, rel);
    if (fs.existsSync(p)) walkSource(p, 0);
  }

  return detectAiRequirements({ pkgJson, rawEnvExample, sourceSnippets });
}

interface GitHubContentEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
}

interface DetectedStack {
  kind: 'blood' | 'web' | 'node' | 'rust' | 'python' | 'go' | 'dotnet' | 'generic';
  label: string;
  entryHint: string;
  buildCommand: string;
  runStrategy: 'native_ui' | 'webview_bundle' | 'process_supervisor';
  recommendedCaps: string[];
}

function detectStack(
  contents: GitHubContentEntry[],
  primaryLanguage: string | null,
  pkgJson: Record<string, unknown> | null,
  usesAi = false,
): DetectedStack {
  const names = new Set(contents.map((c) => c.name.toLowerCase()));
  const deps = pkgJson
    ? {
        ...((pkgJson.dependencies as Record<string, unknown>) || {}),
        ...((pkgJson.devDependencies as Record<string, unknown>) || {}),
      }
    : {};
  const scripts = (pkgJson?.scripts as Record<string, unknown>) || {};
  const appendAiCaps = (caps: string[]) => {
    if (!usesAi) return caps;
    const next = [...caps];
    if (!next.includes('.Net')) next.push('.Net');
    if (!next.includes('.Env')) next.push('.Env');
    return next;
  };

  if (names.has('package.blood') || names.has('workspace.blood') || primaryLanguage?.toLowerCase() === 'blood') {
    return {
      kind: 'blood',
      label: 'Native Blood Project',
      entryHint: names.has('package.blood') ? 'package.blood' : 'src/main.blood',
      buildCommand: 'blood build --target x86_64-pc-windows-msvc --release',
      runStrategy: 'native_ui',
      recommendedCaps: appendAiCaps(['.Fs', '.Stdio']),
    };
  }

  if (
    names.has('package.json') &&
    ('react' in deps || 'vue' in deps || 'svelte' in deps || 'vite' in deps || 'next' in deps || 'astro' in deps)
  ) {
    const hasBuild = typeof scripts.build === 'string';
    return {
      kind: 'web',
      label: 'Frontend Web Application',
      entryHint: names.has('index.html') ? 'index.html' : 'src/main.tsx',
      buildCommand: hasBuild ? 'npm run build' : 'npx vite build',
      runStrategy: 'webview_bundle',
      recommendedCaps: appendAiCaps(['.Fs', '.Net', '.Clipboard']),
    };
  }

  if (names.has('package.json')) {
    return {
      kind: 'node',
      label: 'Node.js Service / CLI',
      entryHint: typeof pkgJson?.main === 'string' ? String(pkgJson.main) : 'package.json',
      buildCommand: typeof scripts.build === 'string' ? 'npm run build' : 'npm install --omit=dev',
      runStrategy: 'process_supervisor',
      recommendedCaps: appendAiCaps(['.Fs', '.Net', '.Proc', '.Stdio', '.Env']),
    };
  }

  if (names.has('cargo.toml')) {
    return {
      kind: 'rust',
      label: 'Rust Systems Project',
      entryHint: 'Cargo.toml',
      buildCommand: 'cargo build --release --target x86_64-pc-windows-msvc',
      runStrategy: 'process_supervisor',
      recommendedCaps: appendAiCaps(['.Fs', '.Proc', '.Stdio']),
    };
  }

  if (names.has('pyproject.toml') || names.has('requirements.txt') || primaryLanguage?.toLowerCase() === 'python') {
    return {
      kind: 'python',
      label: 'Python Application',
      entryHint: names.has('pyproject.toml') ? 'pyproject.toml' : 'requirements.txt',
      buildCommand: 'py -m pip install -r requirements.txt',
      runStrategy: 'process_supervisor',
      recommendedCaps: appendAiCaps(['.Fs', '.Net', '.Proc', '.Stdio', '.Env']),
    };
  }

  if (names.has('go.mod')) {
    return {
      kind: 'go',
      label: 'Go Module',
      entryHint: 'go.mod',
      buildCommand: 'go build -o dist/app.exe .',
      runStrategy: 'process_supervisor',
      recommendedCaps: appendAiCaps(['.Fs', '.Net', '.Proc', '.Stdio']),
    };
  }

  if (contents.some((c) => c.name.endsWith('.csproj') || c.name.endsWith('.sln'))) {
    const proj = contents.find((c) => c.name.endsWith('.csproj') || c.name.endsWith('.sln'));
    return {
      kind: 'dotnet',
      label: '.NET Desktop / Service',
      entryHint: proj?.name ?? 'app.csproj',
      buildCommand: 'dotnet publish -c Release -r win-x64 --self-contained',
      runStrategy: 'process_supervisor',
      recommendedCaps: appendAiCaps(['.Fs', '.Proc', '.Stdio']),
    };
  }

  if (names.has('index.html')) {
    return {
      kind: 'web',
      label: 'Static Web App',
      entryHint: 'index.html',
      buildCommand: 'xcopy /E /I . dist\\web',
      runStrategy: 'webview_bundle',
      recommendedCaps: appendAiCaps(['.Fs', '.Clipboard']),
    };
  }

  return {
    kind: 'generic',
    label: primaryLanguage ? `${primaryLanguage} Repository` : 'Source Repository',
    entryHint: contents.find((c) => c.type === 'file')?.name ?? 'README.md',
    buildCommand: 'blood check && blood build --target x86_64-pc-windows-msvc',
    runStrategy: 'native_ui',
    recommendedCaps: appendAiCaps(['.Fs', '.Net', '.Stdio']),
  };
}

function sanitizeZipPath(rawPath: string): string | null {
  const normalized = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  if (!normalized || normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..' || !/^[A-Za-z0-9._-]+$/.test(seg)) {
      return null;
    }
  }
  return segments.join('/');
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PREVIEW_TTL_MS = 20 * 60 * 1000;
const PREVIEW_MAX_SESSIONS = 6;
const PREVIEW_MAX_BYTES = 24 * 1024 * 1024;
const PREVIEW_MAX_FILES = 350;

interface PreviewSession {
  id: string;
  createdAt: number;
  expiresAt: number;
  webRoot: string;
  isStaticRunnable: boolean;
  isSourceOnlyVite: boolean;
  files: Map<string, Buffer>;
  cachedHtml?: Map<string, { raw: Buffer; gzip: Buffer }>;
  serverBundle?: Buffer;
  serverEntry?: string;
  serverRuntimeAssets?: Map<string, Buffer>;
  aiRequirements?: AiRequirementsInfo;
}

const previewSessions = new Map<string, PreviewSession>();

const SOURCE_MAX_SESSIONS = 4;
interface SourceSession {
  id: string;
  createdAt: number;
  expiresAt: number;
  fileName: string;
  zipBuffer: Buffer;
}
const sourceSessions = new Map<string, SourceSession>();

function pruneSourceSessions() {
  const now = Date.now();
  for (const [id, session] of sourceSessions.entries()) {
    if (session.expiresAt <= now) {
      sourceSessions.delete(id);
    }
  }
  while (sourceSessions.size > SOURCE_MAX_SESSIONS) {
    const oldest = sourceSessions.keys().next().value;
    if (!oldest) break;
    sourceSessions.delete(oldest);
  }
}

function prunePreviewSessions() {
  const now = Date.now();
  for (const [id, session] of previewSessions.entries()) {
    if (session.expiresAt <= now) {
      previewSessions.delete(id);
    }
  }
  while (previewSessions.size > PREVIEW_MAX_SESSIONS) {
    const oldest = previewSessions.keys().next().value;
    if (!oldest) break;
    previewSessions.delete(oldest);
  }
}

function rewriteIndexHtmlPaths(html: string): string {
  // Rewrite root-relative local asset URLs (/assets/...) to ./assets/... while ignoring protocol-relative // URLs
  return html
    .replace(/(src|href)=(["'])\/(?!\/)/gi, '$1=$2./')
    .replace(/url\(\s*(['"]?)\/(?!\/)/gi, 'url($1./');
}

function collectOutputFiles(
  rootDir: string,
  maxFiles = 1200,
  maxBytes = 64 * 1024 * 1024,
): { files: Map<string, Buffer>; skippedCount: number } {
  const collected = new Map<string, Buffer>();
  let totalBytes = 0;
  let skippedCount = 0;

  // Always collect root index.html first so large asset folders can never crowd it out
  const rootIndexPath = path.join(rootDir, 'index.html');
  try {
    if (fs.existsSync(rootIndexPath)) {
      const stat = fs.statSync(rootIndexPath);
      if (stat.isFile()) {
        const raw = fs.readFileSync(rootIndexPath);
        const rewritten = Buffer.from(rewriteIndexHtmlPaths(raw.toString('utf-8')), 'utf-8');
        collected.set('index.html', rewritten);
        totalBytes += rewritten.length;
      }
    }
  } catch {
    // ignore unreadable root index.html
  }

  const isPriorityAsset = (name: string) => /\.(html?|js|mjs|cjs|css|json|webmanifest|svg|woff2?)$/i.test(name);

  // Breadth-first walk so top-level files and JS/CSS/HTML bundles are collected before heavy media folders
  const queue: Array<{ dir: string; prefix: string }> = [{ dir: rootDir, prefix: '' }];
  while (queue.length > 0) {
    const current = queue.shift()!;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(current.dir, { withFileTypes: true });
    } catch {
      continue;
    }

    const fileEntries: fs.Dirent[] = [];
    const dirEntries: fs.Dirent[] = [];

    for (const entry of entries) {
      if (entry.name === 'node_modules' || entry.name === '.git' || entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        dirEntries.push(entry);
      } else if (entry.isFile()) {
        fileEntries.push(entry);
      }
    }

    fileEntries.sort((a, b) => {
      const pa = isPriorityAsset(a.name) ? 0 : 1;
      const pb = isPriorityAsset(b.name) ? 0 : 1;
      if (pa !== pb) return pa - pb;
      return a.name.localeCompare(b.name);
    });
    dirEntries.sort((a, b) => a.name.localeCompare(b.name));

    for (const entry of fileEntries) {
      const relPath = current.prefix ? `${current.prefix}/${entry.name}` : entry.name;
      if (collected.has(relPath)) continue;
      if (collected.size >= maxFiles) {
        skippedCount += 1;
        continue;
      }
      const fullPath = path.join(current.dir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        if (totalBytes + stat.size > maxBytes) {
          skippedCount += 1;
          continue;
        }
        let buf = fs.readFileSync(fullPath);
        if (relPath === 'index.html') {
          buf = Buffer.from(rewriteIndexHtmlPaths(buf.toString('utf-8')), 'utf-8');
        }
        collected.set(relPath, buf);
        totalBytes += buf.length;
      } catch {
        skippedCount += 1;
      }
    }

    for (const entry of dirEntries) {
      const relPath = current.prefix ? `${current.prefix}/${entry.name}` : entry.name;
      queue.push({ dir: path.join(current.dir, entry.name), prefix: relPath });
    }
  }

  return { files: collected, skippedCount };
}

function sanitizedBuildEnv(): NodeJS.ProcessEnv {
  return {
    PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: process.env.HOME || os.tmpdir(),
    TMPDIR: os.tmpdir(),
    CI: 'true',
    NO_COLOR: '1',
    npm_config_ignore_scripts: 'true',
    NODE_NO_WARNINGS: '1',
    BUN_INSTALL: process.env.BUN_INSTALL || path.join(process.env.HOME || os.tmpdir(), '.bun'),
  };
}

function runCommandWithStream(
  cmd: string,
  args: string[],
  cwd: string,
  timeoutMs: number,
  onLine: (level: 'stdout' | 'stderr' | 'info', line: string) => void,
  extraEnv?: Record<string, string>,
  signal?: AbortSignal,
  label?: string,
): Promise<number> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new Error('Build cancelled.'));
      return;
    }

    const child = spawn(cmd, args, {
      cwd,
      env: { ...sanitizedBuildEnv(), ...(extraEnv || {}) },
      stdio: ['ignore', 'pipe', 'pipe'],
      shell: false,
      detached: true,
    });

    const killTree = () => {
      if (typeof child.pid === 'number') {
        try {
          process.kill(-child.pid, 'SIGKILL');
          return;
        } catch {
          // fallback if process group already exited
        }
      }
      try {
        child.kill('SIGKILL');
      } catch {
        // already exited
      }
    };

    const startedAt = Date.now();
    let lastOutputAt = startedAt;
    let settled = false;

    const cleanupTimers = () => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      signal?.removeEventListener('abort', onAbort);
    };

    const onAbort = () => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      killTree();
      reject(new Error('Build cancelled because the connection closed.'));
    };

    signal?.addEventListener('abort', onAbort, { once: true });

    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      killTree();
      reject(new Error(`Step timed out after ${Math.round(timeoutMs / 1000)}s.`));
    }, timeoutMs);

    const heartbeat = setInterval(() => {
      if (settled) return;
      const now = Date.now();
      if (now - lastOutputAt >= 9000) {
        const elapsedSec = Math.round((now - startedAt) / 1000);
        onLine('info', `${label || 'Working'}... ${elapsedSec}s elapsed`);
        lastOutputAt = now;
      }
    }, 5000);

    const MAX_LINE_BUF = 16384;
    let outBuf = '';
    let errBuf = '';

    child.stdout?.on('error', () => {
      // ignore broken pipe errors during shutdown/cancel
    });
    child.stderr?.on('error', () => {
      // ignore broken pipe errors during shutdown/cancel
    });

    child.stdout?.on('data', (chunk: Buffer) => {
      lastOutputAt = Date.now();
      outBuf += chunk.toString('utf-8');
      if (outBuf.length > MAX_LINE_BUF) {
        onLine('stdout', outBuf.slice(0, 300));
        outBuf = outBuf.slice(-2048);
      }
      const lines = outBuf.split(/\r?\n/);
      outBuf = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) onLine('stdout', l.slice(0, 300));
      }
    });

    child.stderr?.on('data', (chunk: Buffer) => {
      lastOutputAt = Date.now();
      errBuf += chunk.toString('utf-8');
      if (errBuf.length > MAX_LINE_BUF) {
        onLine('stderr', errBuf.slice(0, 300));
        errBuf = errBuf.slice(-2048);
      }
      const lines = errBuf.split(/\r?\n/);
      errBuf = lines.pop() ?? '';
      for (const l of lines) {
        if (l.trim()) onLine('stderr', l.slice(0, 300));
      }
    });

    child.on('error', (err) => {
      if (settled) return;
      settled = true;
      cleanupTimers();
      reject(err);
    });

    let exitDrainTimer: ReturnType<typeof setTimeout> | null = null;

    const finalize = (code: number | null, closeSignal: NodeJS.Signals | null) => {
      if (settled) return;
      settled = true;
      if (exitDrainTimer) {
        clearTimeout(exitDrainTimer);
        exitDrainTimer = null;
      }
      cleanupTimers();
      if (outBuf.trim()) onLine('stdout', outBuf.slice(0, 300));
      if (errBuf.trim()) onLine('stderr', errBuf.slice(0, 300));
      if (closeSignal === 'SIGKILL' || code === 137) {
        reject(
          new Error(
            `${label || 'Build step'} was stopped by the server memory limit (out of memory). Try building locally and uploading the prebuilt dist/ or build/ ZIP.`,
          ),
        );
        return;
      }
      resolve(code ?? 1);
    };

    child.on('exit', (code, exitSignal) => {
      if (settled || exitDrainTimer) return;
      exitDrainTimer = setTimeout(() => {
        killTree();
        finalize(code, exitSignal);
      }, 2000);
    });

    child.on('close', (code, closeSignal) => {
      finalize(code, closeSignal);
    });
  });
}

function guessMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.html': 'text/html; charset=utf-8',
    '.htm': 'text/html; charset=utf-8',
    '.js': 'text/javascript; charset=utf-8',
    '.mjs': 'text/javascript; charset=utf-8',
    '.css': 'text/css; charset=utf-8',
    '.json': 'application/json; charset=utf-8',
    '.svg': 'image/svg+xml',
    '.png': 'image/png',
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.gif': 'image/gif',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.woff': 'font/woff',
    '.woff2': 'font/woff2',
    '.ttf': 'font/ttf',
    '.txt': 'text/plain; charset=utf-8',
    '.wasm': 'application/wasm',
    '.xml': 'application/xml',
    '.mp3': 'audio/mpeg',
    '.wav': 'audio/wav',
    '.mp4': 'video/mp4',
    '.pdf': 'application/pdf',
  };
  return map[ext] || 'application/octet-stream';
}

function isSafeHttpUrl(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') return null;
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host === '169.254.169.254'
    ) {
      return null;
    }
    return parsed.toString();
  } catch {
    return null;
  }
}

const FULLSTACK_DEV_STUB_PKGS = [
  'vite',
  'esbuild',
  'lightningcss',
  '@tailwindcss/vite',
  '@vitejs/plugin-react',
  '@vitejs/plugin-react-swc',
  'tsx',
];

const FULLSTACK_EXTERNAL_FLAGS = FULLSTACK_DEV_STUB_PKGS.map((p) => `--external=${p}`);

function writeDevToolStubs(targetDir: string) {
  const stubCode = `const noop = function () { return {}; };
const proxy = new Proxy(noop, {
  get(_t, k) {
    if (k === "__esModule") return true;
    if (k === "default") return proxy;
    return noop;
  },
});
module.exports = proxy;
`;
  for (const pkg of FULLSTACK_DEV_STUB_PKGS) {
    const pkgDir = path.join(targetDir, 'node_modules', ...pkg.split('/'));
    fs.mkdirSync(pkgDir, { recursive: true });
    fs.writeFileSync(path.join(pkgDir, 'package.json'), JSON.stringify({ name: pkg, version: '0.0.0-stub', main: 'index.js' }));
    fs.writeFileSync(path.join(pkgDir, 'index.js'), stubCode);
  }
}

function collectBackendRuntimeAssets(
  rootDir: string,
  bundleText: string,
): Map<string, Buffer> {
  const assets = new Map<string, Buffer>();
  const nmRoot = path.join(rootDir, 'node_modules');
  if (!fs.existsSync(nmRoot)) return assets;

  const SKIP_DIRS = new Set([
    '.bin',
    '.cache',
    'vite',
    'esbuild',
    'rolldown',
    'rollup',
    '@rollup',
    'lightningcss',
    'tailwindcss',
    '@tailwindcss',
    'typescript',
    'sass',
    'postcss',
    '@swc',
    'oxc',
    'terser',
    'eslint',
    'prettier',
    'vitest',
    'jest',
    'playwright',
    'puppeteer',
    '@types',
    '@vitejs',
    'autoprefixer',
  ]);
  const RUNTIME_WASM_PKGS = new Set([
    'sql.js',
    '@libsql',
    'tiktoken',
    'yoga-wasm-web',
    '@resvg',
    'pdfjs-dist',
    'wa-sqlite',
  ]);

  const MAX_SINGLE = 6 * 1024 * 1024;
  const MAX_TOTAL = 8 * 1024 * 1024;
  const MAX_FILES = 20;
  let totalBytes = 0;

  const walk = (dir: string, relBase: string, depth: number) => {
    if (depth > 5 || assets.size >= MAX_FILES || totalBytes >= MAX_TOTAL) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (assets.size >= MAX_FILES || totalBytes >= MAX_TOTAL) break;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (SKIP_DIRS.has(entry.name)) continue;
        walk(
          path.join(dir, entry.name),
          relBase ? `${relBase}/${entry.name}` : entry.name,
          depth + 1,
        );
      } else if (entry.isFile() && /\.wasm$/i.test(entry.name)) {
        const full = path.join(dir, entry.name);
        try {
          const stat = fs.statSync(full);
          if (stat.size <= 0 || stat.size > MAX_SINGLE || totalBytes + stat.size > MAX_TOTAL) continue;
          const relInNm = relBase ? `${relBase}/${entry.name}` : entry.name;
          const parts = relInNm.split('/');
          const pkgName = parts[0]?.startsWith('@') && parts[1] ? `${parts[0]}/${parts[1]}` : parts[0] || '';
          const baseName = entry.name;
          const referenced =
            RUNTIME_WASM_PKGS.has(pkgName) ||
            bundleText.includes(baseName) ||
            (pkgName.length >= 3 && bundleText.includes(pkgName));
          if (!referenced) continue;
          const buf = fs.readFileSync(full);
          assets.set(`node_modules/${relInNm}`, buf);
          totalBytes += buf.length;
        } catch {
          // ignore unreadable runtime asset
        }
      }
    }
  };

  walk(nmRoot, '', 0);
  return assets;
}

async function tryBundleRepoServer(
  rootDir: string,
  pushLog?: (level: 'info' | 'stdout' | 'stderr' | 'success' | 'error', text: string) => void,
): Promise<{ entry: string; bundle: Buffer; runtimeAssets: Map<string, Buffer> } | null> {
  const candidates = [
    'server.ts',
    'server.js',
    'server.mjs',
    'server/index.ts',
    'server/index.js',
    'src/server.ts',
    'src/server.js',
    'backend/server.ts',
    'backend/server.js',
  ];
  const rootResolved = path.resolve(rootDir) + path.sep;
  let chosenEntry: string | null = null;
  for (const rel of candidates) {
    const abs = path.resolve(rootDir, rel);
    if (!abs.startsWith(rootResolved) || !fs.existsSync(abs)) continue;
    try {
      const stat = fs.statSync(abs);
      if (!stat.isFile() || stat.size > 2 * 1024 * 1024) continue;
      const src = fs.readFileSync(abs, 'utf-8');
      if (/\b(express\s*\(|createServer\s*\(|Bun\.serve\s*\(|app\.listen\s*\(|server\.listen\s*\(|fastify\s*\(|new\s+Hono\s*\()/.test(src)) {
        chosenEntry = rel;
        break;
      }
    } catch {
      // skip unreadable candidate
    }
  }
  if (!chosenEntry) return null;

  const outFile = path.join(rootDir, '.bf_server_bundle.js');
  try {
    pushLog?.('info', `Detected full-stack server entrypoint (${chosenEntry}). Bundling backend for standalone desktop apps...`);
    await execFileAsync(
      'bun',
      [
        'build',
        chosenEntry,
        '--target=bun',
        '--define',
        'process.env.NODE_ENV="production"',
        ...FULLSTACK_EXTERNAL_FLAGS,
        '--outfile',
        outFile,
      ],
      { cwd: rootDir, timeout: 60000 },
    );
    if (!fs.existsSync(outFile)) return null;
    const stat = fs.statSync(outFile);
    if (stat.size <= 0 || stat.size > 16 * 1024 * 1024) {
      pushLog?.('info', `Skipping embedded backend (${(stat.size / (1024 * 1024)).toFixed(1)} MB exceeds 16 MB limit).`);
      return null;
    }
    const bundle = fs.readFileSync(outFile);
    const runtimeAssets = collectBackendRuntimeAssets(rootDir, bundle.toString('utf-8'));
    const rtNote =
      runtimeAssets.size > 0 ? ` + ${runtimeAssets.size} runtime WASM asset(s)` : '';
    pushLog?.('success', `Full-stack backend bundled (${chosenEntry}, ${(bundle.length / 1024).toFixed(0)} KB${rtNote}). Desktop exports will run API routes locally.`);
    return { entry: chosenEntry, bundle, runtimeAssets };
  } catch (err) {
    const msg = err instanceof Error ? err.message.slice(0, 160) : 'bundle failed';
    pushLog?.('info', `Could not embed backend server (${chosenEntry}): ${msg}. Continuing with static frontend bundle.`);
    return null;
  } finally {
    fs.promises.rm(outFile, { force: true }).catch(() => {});
  }
}

function buildWindowsLauncherCode(opts: {
  appTitle: string;
  packageName: string;
  width: number;
  height: number;
  portable: boolean;
  appUrl: string | null;
  repoUrl: string;
  hasEmbeddedAssets: boolean;
  hasServerBundle?: boolean;
  hasRuntimeAssets?: boolean;
  aiEnvVars?: string[];
  envExampleContent?: string;
}): string {
  const hasServerBundle = Boolean(opts.hasServerBundle);
  const hasRuntimeAssets = Boolean(opts.hasRuntimeAssets);
  const cfgJson = JSON.stringify({
    appTitle: opts.appTitle,
    packageName: opts.packageName,
    width: Math.max(400, Math.min(3840, opts.width)),
    height: Math.max(300, Math.min(2160, opts.height)),
    portable: opts.portable,
    appUrl: opts.appUrl,
    repoUrl: opts.repoUrl,
    hasEmbeddedAssets: opts.hasEmbeddedAssets,
    hasServerBundle,
    hasRuntimeAssets,
    aiEnvVars: opts.aiEnvVars || [],
    envExampleContent: opts.envExampleContent || '',
  });

  const assetsImport = opts.hasEmbeddedAssets
    ? `import EMBEDDED_ASSETS from "./embedded_assets.json";`
    : `const EMBEDDED_ASSETS: Record<string, { mime: string; b64: string }> = {};`;
  const runtimeImport = hasRuntimeAssets
    ? `import EMBEDDED_RUNTIME_ASSETS from "./embedded_runtime.json";`
    : `const EMBEDDED_RUNTIME_ASSETS: Record<string, string> = {};`;

  return `// Compiled by BloodForge into a native desktop executable
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import os from "node:os";
import path from "node:path";
${assetsImport}
${runtimeImport}

const CONFIG = ${cfgJson};

function isPlaceholderEnvVal(val: string): boolean {
  const v = val.trim();
  return (
    !v ||
    /^MY_[A-Z0-9_]+$/i.test(v) ||
    /^YOUR_[A-Z0-9_]+$/i.test(v) ||
    /^(REPLACE_ME|CHANGEME|PLACEHOLDER|<[^>]+>)$/i.test(v)
  );
}

function loadDesktopEnvFiles(dataDir: string) {
  const exeDir = path.dirname(process.execPath);
  const homeDir = os.homedir();
  const sharedBfDir = homeDir ? path.join(homeDir, ".bloodforge") : "";
  const appBfDir = homeDir ? path.join(homeDir, ".bloodforge", CONFIG.packageName) : "";
  const candidates = [
    path.join(exeDir, ".env.local"),
    path.join(exeDir, ".env"),
    path.join(exeDir, ".env.txt"),
    path.join(exeDir, "env.txt"),
    path.join(dataDir, ".env.local"),
    path.join(dataDir, ".env"),
    path.join(dataDir, ".env.txt"),
    appBfDir ? path.join(appBfDir, ".env") : "",
    appBfDir ? path.join(appBfDir, ".env.txt") : "",
    sharedBfDir ? path.join(sharedBfDir, ".env") : "",
    sharedBfDir ? path.join(sharedBfDir, ".env.txt") : "",
    homeDir ? path.join(homeDir, ".env") : "",
  ].filter(Boolean);

  // Strip placeholder defaults inherited from build environment
  for (const [k, v] of Object.entries(process.env)) {
    if (typeof v === "string" && isPlaceholderEnvVal(v)) {
      delete process.env[k];
    }
  }

  const loadedFiles: string[] = [];
  const loadedKeys: string[] = [];
  for (const envPath of candidates) {
    if (!existsSync(envPath)) continue;
    try {
      const raw = readFileSync(envPath, "utf-8").replace(/^\\uFEFF/, "");
      let fileLoaded = false;
      for (const rawLine of raw.split(/\\r?\\n/)) {
        const line = rawLine.trim();
        if (!line || line.startsWith("#")) continue;
        const m = /^(?:export\\s+)?([A-Za-z_][A-Za-z0-9_]*)\\s*=\\s*(.*)$/.exec(line);
        if (!m) continue;
        const key = m[1];
        let val = m[2].trim();
        if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
          val = val.slice(1, -1);
          if (m[2].trim().startsWith('"')) val = val.replace(/\\\\n/g, "\\n");
        } else {
          const hashIdx = val.indexOf(" #");
          if (hashIdx !== -1) val = val.slice(0, hashIdx).trim();
        }
        if (isPlaceholderEnvVal(val)) continue;
        const existing = process.env[key];
        if (existing && !isPlaceholderEnvVal(existing)) continue;
        process.env[key] = val;
        loadedKeys.push(key);
        fileLoaded = true;
      }
      if (fileLoaded) loadedFiles.push(envPath);
    } catch {}
  }

  // Sync common Google Gemini key aliases so SDK & custom routes both find the key
  if (process.env.GEMINI_API_KEY && !process.env.GOOGLE_API_KEY) {
    process.env.GOOGLE_API_KEY = process.env.GEMINI_API_KEY;
  } else if (process.env.GOOGLE_API_KEY && !process.env.GEMINI_API_KEY) {
    process.env.GEMINI_API_KEY = process.env.GOOGLE_API_KEY;
  }

  if (CONFIG.envExampleContent) {
    const exampleDest = path.join(dataDir, ".env.example");
    if (!existsSync(exampleDest)) {
      try { writeFileSync(exampleDest, CONFIG.envExampleContent + "\\n", "utf-8"); } catch {}
    }
    if (sharedBfDir) {
      try {
        mkdirSync(sharedBfDir, { recursive: true });
        const sharedExDest = path.join(sharedBfDir, ".env.example");
        if (!existsSync(sharedExDest)) {
          writeFileSync(sharedExDest, CONFIG.envExampleContent + "\\n", "utf-8");
        }
      } catch {}
    }
  }

  if (loadedFiles.length > 0) {
    writeLog(dataDir, "Loaded .env from: " + loadedFiles.join(", ") + " (keys: " + [...new Set(loadedKeys)].join(", ") + ")");
  } else if (CONFIG.aiEnvVars.length > 0) {
    const active = CONFIG.aiEnvVars.filter((k: string) => Boolean(process.env[k] && !isPlaceholderEnvVal(String(process.env[k]))));
    if (active.length === 0) {
      writeLog(
        dataDir,
        "AI API keys not configured yet (" + CONFIG.aiEnvVars.join(", ") + "). Place a .env file next to " +
          path.basename(process.execPath) + " or at " + path.join(homeDir || dataDir, ".bloodforge", ".env"),
      );
    }
  }
}

function writeLog(dataDir: string, msg: string) {
  try {
    writeFileSync(path.join(dataDir, "launcher.log"), \`[\${new Date().toISOString()}] \${msg}\\n\`, { flag: "a" });
  } catch {}
}

function resolveDataDir(): string {
  if (CONFIG.portable) {
    const exeDir = path.dirname(process.execPath);
    const localData = path.join(exeDir, "data");
    try {
      mkdirSync(localData, { recursive: true });
      return localData;
    } catch {}
  }
  const candidates = [
    process.env.LOCALAPPDATA ? path.join(process.env.LOCALAPPDATA, CONFIG.packageName) : "",
    process.env.APPDATA ? path.join(process.env.APPDATA, CONFIG.packageName) : "",
    path.join(os.tmpdir(), CONFIG.packageName),
    path.join(".", CONFIG.packageName),
  ].filter(Boolean);
  for (const dir of candidates) {
    try {
      mkdirSync(dir, { recursive: true });
      return dir;
    } catch {}
  }
  return os.tmpdir();
}

function findAppBrowser(): string | null {
  const localAppData = process.env.LOCALAPPDATA || "";
  const candidates = [
    "C:\\\\Program Files (x86)\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe",
    "C:\\\\Program Files\\\\Microsoft\\\\Edge\\\\Application\\\\msedge.exe",
    "C:\\\\Program Files\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe",
    "C:\\\\Program Files (x86)\\\\Google\\\\Chrome\\\\Application\\\\chrome.exe",
    localAppData ? path.join(localAppData, "Google\\\\Chrome\\\\Application\\\\chrome.exe") : "",
    localAppData ? path.join(localAppData, "Microsoft\\\\Edge\\\\Application\\\\msedge.exe") : "",
    "C:\\\\Program Files\\\\BraveSoftware\\\\Brave-Browser\\\\Application\\\\brave.exe",
    localAppData ? path.join(localAppData, "BraveSoftware\\\\Brave-Browser\\\\Application\\\\brave.exe") : "",
  ].filter(Boolean);
  for (const bin of candidates) {
    if (existsSync(bin)) return bin;
  }
  return null;
}

function fallbackHtml(): string {
  const safeTitle = CONFIG.appTitle.replace(/[<>&"]/g, "");
  const safeRepo = CONFIG.repoUrl.replace(/[<>&"]/g, "");
  return \`<!doctype html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <title>\${safeTitle}</title>
  <style>
    body { margin: 0; font-family: "Segoe UI", system-ui, sans-serif; background: #f6f7f9; color: #111827; display: grid; place-items: center; min-height: 100vh; }
    .card { max-width: 520px; background: #fff; border: 1px solid #e2e6ec; border-radius: 10px; padding: 28px 32px; }
    h1 { margin: 0 0 8px; font-size: 20px; }
    p { margin: 0 0 16px; color: #4b5563; font-size: 14px; line-height: 1.55; }
    a { display: inline-block; background: #9f1239; color: #fff; text-decoration: none; padding: 9px 14px; border-radius: 6px; font-size: 13px; font-weight: 600; }
  </style>
</head>
<body>
  <div class="card">
    <h1>\${safeTitle}</h1>
    <p>This desktop executable is running locally on Windows. To embed a Vite or React app directly, build the project (<code>npm run build</code>) and package its <code>dist/</code> folder or attach a live App URL.</p>
    <a href="\${safeRepo}" target="_blank" rel="noreferrer">Open Repository</a>
  </div>
</body>
</html>\`;
}

async function resolveFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.once("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 3000;
      srv.close(() => resolve(port));
    });
  });
}

function extractEmbeddedAssets(distDir: string) {
  const resolvedRoot = path.resolve(distDir) + path.sep;
  const rootCmp = process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
  for (const [rawRel, entry] of Object.entries(EMBEDDED_ASSETS)) {
    const cleanRel = rawRel.replace(/\\\\/g, "/").replace(/^\\/+/, "");
    if (!cleanRel || cleanRel.split("/").includes("..")) continue;
    const outPath = path.resolve(distDir, cleanRel);
    const outCmp = process.platform === "win32" ? outPath.toLowerCase() : outPath;
    if (!outCmp.startsWith(rootCmp)) continue;
    try {
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, Buffer.from(entry.b64, "base64"));
    } catch {}
  }
}

function extractRuntimeAssets(dataDir: string) {
  const resolvedRoot = path.resolve(dataDir) + path.sep;
  const rootCmp = process.platform === "win32" ? resolvedRoot.toLowerCase() : resolvedRoot;
  for (const [rawRel, b64] of Object.entries(EMBEDDED_RUNTIME_ASSETS)) {
    const cleanRel = rawRel.replace(/\\\\/g, "/").replace(/^\\/+/, "");
    if (!cleanRel || cleanRel.split("/").includes("..")) continue;
    const outPath = path.resolve(dataDir, cleanRel);
    const outCmp = process.platform === "win32" ? outPath.toLowerCase() : outPath;
    if (!outCmp.startsWith(rootCmp)) continue;
    try {
      mkdirSync(path.dirname(outPath), { recursive: true });
      writeFileSync(outPath, Buffer.from(b64, "base64"));
    } catch {}
  }
}

function errorHtml(title: string, detail: string): string {
  const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return \`<!doctype html>
<html lang="en">
<head><meta charset="UTF-8" /><title>\${esc(title)}</title>
<style>body{margin:0;font-family:"Segoe UI",system-ui,sans-serif;background:#f6f7f9;color:#111827;display:grid;place-items:center;min-height:100vh}.card{max-width:560px;background:#fff;border:1px solid #e2e6ec;border-radius:10px;padding:28px 32px}h1{margin:0 0 8px;font-size:18px}pre{background:#f3f4f6;padding:12px;border-radius:6px;font-size:12px;overflow:auto;white-space:pre-wrap;color:#991b1b}</style>
</head><body><div class="card"><h1>\${esc(title)}</h1><pre>\${esc(detail)}</pre></div></body></html>\`;
}

async function waitForServerReady(baseUrl: string, timeoutMs = 20000, hasFailed?: () => boolean): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (hasFailed && hasFailed()) return false;
    try {
      const r = await fetch(baseUrl + "api/health", { cache: "no-store" });
      if (r.status >= 200 && r.status < 500) return true;
    } catch {}
    try {
      const r = await fetch(baseUrl, { cache: "no-store" });
      if (r.status >= 200 && r.status < 500) return true;
    } catch {}
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  return false;
}

async function main() {
  let targetUrl = CONFIG.appUrl;
  let server: ReturnType<typeof Bun.serve> | null = null;
  const dataDir = resolveDataDir();
  const profileDir = path.join(dataDir, "profile");
  try {
    mkdirSync(profileDir, { recursive: true });
  } catch {}

  if (CONFIG.hasServerBundle) {
    const distDir = path.join(dataDir, "dist");
    try {
      mkdirSync(distDir, { recursive: true });
    } catch {}
    if (CONFIG.hasEmbeddedAssets) {
      (globalThis as Record<string, unknown>).__BF_EMBEDDED_ASSETS__ = EMBEDDED_ASSETS;
      extractEmbeddedAssets(distDir);
    }
    if (CONFIG.hasRuntimeAssets) {
      extractRuntimeAssets(dataDir);
    }
    const apiPort = await resolveFreePort();
    process.env.NODE_ENV = "production";
    process.env.PORT = String(apiPort);
    process.env.HOST = "127.0.0.1";
    process.env.BF_HOST = "127.0.0.1";
    process.env.BF_DIST_DIR = distDir;
    loadDesktopEnvFiles(dataDir);
    try {
      process.chdir(dataDir);
    } catch {}

    // Redirect third-party hardcoded server ports (e.g. listen(3000, '0.0.0.0')) onto
    // our local loopback apiPort so ports never collide or trigger Windows Firewall prompts.
    // Note: in Bun, Express/http.createServer uses http.Server.prototype.listen directly rather than net.Server.
    let backendPortClaimed = false;
    const patchListen = (proto: { listen?: (...args: unknown[]) => unknown } | undefined) => {
      if (!proto || typeof proto.listen !== "function") return () => {};
      const orig = proto.listen;
      proto.listen = function (this: unknown, ...args: unknown[]) {
        if (!backendPortClaimed && args.length > 0) {
          const first = args[0];
          if (typeof first === "object" && first !== null && !("path" in (first as Record<string, unknown>))) {
            const opts = first as Record<string, unknown>;
            const reqPort = Number(opts.port);
            if (Number.isFinite(reqPort) && reqPort > 0) {
              backendPortClaimed = true;
              return orig.apply(this, [{ ...opts, port: apiPort, host: "127.0.0.1" }, ...args.slice(1)]);
            }
          } else if (typeof first === "number" || (typeof first === "string" && /^\\d+$/.test(first))) {
            const reqPort = Number(first);
            if (reqPort > 0) {
              backendPortClaimed = true;
              const nextArgs = [...args];
              nextArgs[0] = apiPort;
              if (typeof nextArgs[1] === "string") {
                nextArgs[1] = "127.0.0.1";
              } else {
                nextArgs.splice(1, 0, "127.0.0.1");
              }
              return orig.apply(this, nextArgs);
            }
          }
        }
        return orig.apply(this, args);
      };
      return () => {
        proto.listen = orig;
      };
    };
    const restoreNetListen = patchListen(net.Server.prototype as unknown as { listen?: (...args: unknown[]) => unknown });
    const restoreHttpListen = patchListen(http.Server.prototype as unknown as { listen?: (...args: unknown[]) => unknown });
    const restoreHttpsListen = patchListen(https.Server.prototype as unknown as { listen?: (...args: unknown[]) => unknown });

    const origBunServe = Bun.serve.bind(Bun);
    (Bun as unknown as Record<string, unknown>).serve = ((serveOpts: Record<string, unknown>, ...rest: unknown[]) => {
      if (
        !backendPortClaimed &&
        serveOpts &&
        typeof serveOpts === "object" &&
        !("unix" in serveOpts) &&
        Number(serveOpts.port) > 0
      ) {
        backendPortClaimed = true;
        return origBunServe({ ...serveOpts, port: apiPort, hostname: "127.0.0.1" } as any, ...(rest as []));
      }
      return origBunServe(serveOpts as any, ...(rest as []));
    }) as typeof Bun.serve;

    let startupError: string | null = null;
    let bootFinished = false;
    const origProcessExit = process.exit.bind(process);
    const onBootRejection = (reason: unknown) => {
      if (!bootFinished && !startupError) {
        startupError = reason instanceof Error ? reason.stack || reason.message : String(reason);
        writeLog(dataDir, "Server async rejection: " + startupError);
      }
    };
    const onBootException = (err: unknown) => {
      if (!bootFinished && !startupError) {
        startupError = err instanceof Error ? err.stack || err.message : String(err);
        writeLog(dataDir, "Server uncaught exception: " + startupError);
      }
    };
    process.on("unhandledRejection", onBootRejection);
    process.on("uncaughtException", onBootException);
    process.exit = ((code?: number) => {
      if (!bootFinished) {
        if (!startupError) {
          startupError = "Embedded server exited during startup (code " + (code ?? 0) + ").";
          writeLog(dataDir, startupError);
        }
        throw new Error(startupError);
      }
      return origProcessExit(code);
    }) as typeof process.exit;

    try {
      ${hasServerBundle ? `await import("./server_bundle.js");` : ``}
    } catch (err) {
      if (!startupError) {
        startupError = err instanceof Error ? err.stack || err.message : String(err);
        writeLog(dataDir, "Server import failed: " + startupError);
      }
    }

    const apiOrigin = \`http://127.0.0.1:\${apiPort}\`;
    const ready = startupError
      ? false
      : await waitForServerReady(apiOrigin + "/", 20000, () => Boolean(startupError));
    bootFinished = true;
    process.exit = origProcessExit;
    process.off("unhandledRejection", onBootRejection);
    process.off("uncaughtException", onBootException);
    restoreHttpListen();
    restoreHttpsListen();
    restoreNetListen();
    (Bun as unknown as Record<string, unknown>).serve = origBunServe;

    if (!ready) {
      const msg = startupError || "Embedded server did not respond on 127.0.0.1:" + apiPort + " within 20 seconds.";
      writeLog(dataDir, "Fallback error server: " + msg);
      if (!CONFIG.hasEmbeddedAssets) {
        server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch() {
            return new Response(errorHtml(CONFIG.appTitle + " Startup Error", msg), {
              headers: { "Content-Type": "text/html; charset=utf-8", "Cache-Control": "no-store" },
            });
          },
        });
        targetUrl = \`http://127.0.0.1:\${server.port}/\`;
      }
    }

    if (!server) {
      // Front-door Bun.serve serves embedded frontend assets directly from RAM
      // (zero Windows ENOENT/sendFile errors even for third-party Express repos)
      // and reverse-proxies /api/*, /preview/*, non-GET, and backend routes to Express.
      server = Bun.serve({
        hostname: "127.0.0.1",
        port: 0,
        async fetch(req) {
          const url = new URL(req.url);
          let reqPath = "";
          try {
            reqPath = decodeURIComponent(url.pathname)
              .replace(/\\\\/g, "/")
              .replace(/^(\\.\\/)+/, "")
              .replace(/^\\/+/, "")
              .replace(/\\/{2,}/g, "/");
          } catch {
            return new Response("Bad Request", { status: 400 });
          }
          if (reqPath.split("/").includes("..")) {
            return new Response("Bad Request", { status: 400 });
          }

          const method = (req.method || "GET").toUpperCase();
          const accept = (req.headers.get("accept") || "").toLowerCase();
          const secFetchDest = (req.headers.get("sec-fetch-dest") || "").toLowerCase();
          const isGetOrHead = method === "GET" || method === "HEAD";
          const isBackendPath = /^(api|preview|trpc|graphql|socket\\.io|oauth|_next\\/data)(\\/|$)/i.test(reqPath);
          const wantsHtml = secFetchDest === "document" || (accept.includes("text/html") && !accept.includes("application/json"));

          const proxyToBackend = async (): Promise<Response> => {
            if (!ready) {
              return new Response(
                JSON.stringify({ error: startupError || "Local backend server failed to start." }),
                { status: 503, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } },
              );
            }
            try {
              const proxyHeaders = new Headers(req.headers);
              proxyHeaders.delete("host");
              proxyHeaders.delete("connection");
              const upstream = await fetch(apiOrigin + url.pathname + url.search, {
                method,
                headers: proxyHeaders,
                body: isGetOrHead ? undefined : req.body,
                redirect: "manual",
              });
              const outHeaders = new Headers(upstream.headers);
              if (outHeaders.has("content-encoding")) {
                outHeaders.delete("content-encoding");
                outHeaders.delete("content-length");
              }
              const ct = (outHeaders.get("content-type") || "").toLowerCase();
              if (upstream.status >= 400 && ct.includes("application/json")) {
                const rawText = await upstream.text();
                let finalBody = rawText;
                try {
                  const parsed = JSON.parse(rawText) as { error?: unknown };
                  if (
                    parsed &&
                    typeof parsed.error === "string" &&
                    (/Settings\\s*>\\s*Secrets/i.test(parsed.error) || /_[A-Z]*KEY\\b/i.test(parsed.error))
                  ) {
                    const envTarget = path.join(path.dirname(process.execPath), ".env");
                    const sharedTarget = path.join(os.homedir() || dataDir, ".bloodforge", ".env");
                    parsed.error = parsed.error.replace(/configured in Settings\\s*>\\s*Secrets\\.?/gi, "in a desktop .env file.") +
                      " Add the key to " + envTarget + " or " + sharedTarget + " and restart the app.";
                    finalBody = JSON.stringify(parsed);
                    outHeaders.delete("content-length");
                  }
                } catch {}
                return new Response(method === "HEAD" ? null : finalBody, {
                  status: upstream.status,
                  headers: outHeaders,
                });
              }
              return new Response(method === "HEAD" ? null : upstream.body, {
                status: upstream.status,
                headers: outHeaders,
              });
            } catch (err) {
              const msg = err instanceof Error ? err.message : "Backend proxy error.";
              return new Response(
                JSON.stringify({ error: msg }),
                { status: 502, headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" } },
              );
            }
          };

          if (isBackendPath || !isGetOrHead) {
            return proxyToBackend();
          }

          if (CONFIG.hasEmbeddedAssets) {
            const assetKey = !reqPath || reqPath.endsWith("/") ? reqPath + "index.html" : reqPath;
            const hit = EMBEDDED_ASSETS[assetKey];
            if (hit) {
              const bytes = Buffer.from(hit.b64, "base64");
              return new Response(method === "HEAD" ? null : bytes, {
                headers: { "Content-Type": hit.mime, "Cache-Control": "no-store" },
              });
            }
            if (!assetKey.includes(".") && wantsHtml && EMBEDDED_ASSETS["index.html"]) {
              const indexHit = EMBEDDED_ASSETS["index.html"];
              const bytes = Buffer.from(indexHit.b64, "base64");
              return new Response(method === "HEAD" ? null : bytes, {
                headers: { "Content-Type": indexHit.mime, "Cache-Control": "no-store" },
              });
            }
          }

          return proxyToBackend();
        },
      });
      targetUrl = \`http://127.0.0.1:\${server.port}/\`;
      writeLog(dataDir, "Desktop server listening on " + targetUrl);
    }
  } else if (!targetUrl || CONFIG.hasEmbeddedAssets) {
    server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req) {
        const url = new URL(req.url);
        let reqPath = "";
        try {
          reqPath = decodeURIComponent(url.pathname)
            .replace(/\\\\/g, "/")
            .replace(/^(\\.\\/)+/, "")
            .replace(/^\\/+/, "")
            .replace(/\\/{2,}/g, "/");
        } catch {
          return new Response("Bad Request", { status: 400 });
        }
        if (reqPath.split("/").includes("..")) {
          return new Response("Bad Request", { status: 400 });
        }
        if (!reqPath || reqPath.endsWith("/")) reqPath += "index.html";

        const method = (req.method || "GET").toUpperCase();
        const accept = (req.headers.get("accept") || "").toLowerCase();
        const secFetchDest = (req.headers.get("sec-fetch-dest") || "").toLowerCase();
        const isGetOrHead = method === "GET" || method === "HEAD";
        const isApiPath = /^(api|trpc|graphql|socket\\.io|oauth|_next\\/data)(\\/|$)/i.test(reqPath);
        const wantsHtml = secFetchDest === "document" || (accept.includes("text/html") && !accept.includes("application/json"));
        const wantsJson = isApiPath || !isGetOrHead || accept.includes("application/json") || reqPath.toLowerCase().endsWith(".json") || secFetchDest === "empty";

        if (CONFIG.hasEmbeddedAssets) {
          const hit = EMBEDDED_ASSETS[reqPath];
          if (hit) {
            const bytes = Buffer.from(hit.b64, "base64");
            return new Response(method === "HEAD" ? null : bytes, {
              headers: { "Content-Type": hit.mime, "Cache-Control": "no-store" },
            });
          }
          if (isGetOrHead && !isApiPath && !reqPath.includes(".") && wantsHtml && EMBEDDED_ASSETS["index.html"]) {
            const indexHit = EMBEDDED_ASSETS["index.html"];
            const bytes = Buffer.from(indexHit.b64, "base64");
            return new Response(method === "HEAD" ? null : bytes, {
              headers: { "Content-Type": indexHit.mime, "Cache-Control": "no-store" },
            });
          }
          if (wantsJson) {
            return new Response(
              JSON.stringify({
                error: "This API endpoint is not included in the standalone static desktop bundle.",
                path: url.pathname,
                status: 404,
              }),
              {
                status: 404,
                headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
              },
            );
          }
          return new Response("Not Found", { status: 404 });
        }

        return new Response(fallbackHtml(), {
          headers: { "Content-Type": "text/html; charset=utf-8" },
        });
      },
    });
    targetUrl = \`http://127.0.0.1:\${server.port}/\`;
  }

  const browser = findAppBrowser();

  if (process.platform === "win32" && browser) {
    const proc = Bun.spawn(
      [
        browser,
        \`--app=\${targetUrl}\`,
        \`--window-size=\${CONFIG.width},\${CONFIG.height}\`,
        "--new-window",
        \`--user-data-dir=\${profileDir}\`,
        "--no-first-run",
        "--no-default-browser-check",
      ],
      { stdout: "ignore", stderr: "ignore" }
    );
    const launchedAt = Date.now();
    await proc.exited;
    // On Windows, Edge/Chrome Startup Boost or an existing browser instance can accept
    // the --app window and exit this stub process immediately. Keep the local server alive
    // so 127.0.0.1 does not return ERR_CONNECTION_REFUSED.
    if ((server || CONFIG.hasServerBundle) && Date.now() - launchedAt < 6000) {
      await new Promise((resolve) => setTimeout(resolve, 24 * 60 * 60 * 1000));
    }
  } else if (process.platform === "win32") {
    Bun.spawn(["cmd", "/c", "start", "", targetUrl], { stdout: "ignore", stderr: "ignore" });
    if (server || CONFIG.hasServerBundle) {
      await new Promise((resolve) => setTimeout(resolve, 24 * 60 * 60 * 1000));
    }
  } else if (process.platform === "darwin") {
    const macBrowsers = [
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser",
      "/Applications/Chromium.app/Contents/MacOS/Chromium",
    ];
    let launched = false;
    let keepAlive = false;
    for (const bin of macBrowsers) {
      if (existsSync(bin)) {
        const launchedAt = Date.now();
        const proc = Bun.spawn(
          [
            bin,
            \`--app=\${targetUrl}\`,
            \`--window-size=\${CONFIG.width},\${CONFIG.height}\`,
            "--new-window",
            \`--user-data-dir=\${profileDir}\`,
            "--no-first-run",
            "--no-default-browser-check",
          ],
          { stdout: "ignore", stderr: "ignore" }
        );
        launched = true;
        await proc.exited;
        if (Date.now() - launchedAt < 6000) keepAlive = true;
        break;
      }
    }
    if (!launched) {
      const proc = Bun.spawn(["open", targetUrl], { stdout: "ignore", stderr: "ignore" });
      await proc.exited;
      keepAlive = true;
    }
    if (keepAlive && (server || CONFIG.hasServerBundle)) {
      await new Promise((resolve) => setTimeout(resolve, 24 * 60 * 60 * 1000));
    }
  } else if (process.platform === "linux") {
    const candidates = ["google-chrome", "microsoft-edge", "brave-browser", "chromium", "chromium-browser", "xdg-open"];
    let launched = false;
    let keepAlive = false;
    for (const cmd of candidates) {
      try {
        const args =
          cmd === "xdg-open"
            ? [targetUrl]
            : [
                \`--app=\${targetUrl}\`,
                \`--window-size=\${CONFIG.width},\${CONFIG.height}\`,
                "--new-window",
                \`--class=\${CONFIG.packageName}\`,
                \`--user-data-dir=\${profileDir}\`,
                "--no-first-run",
                "--no-default-browser-check",
              ];
        const launchedAt = Date.now();
        const proc = Bun.spawn([cmd, ...args], { stdout: "ignore", stderr: "ignore" });
        launched = true;
        if (cmd === "xdg-open") {
          keepAlive = true;
        } else {
          await proc.exited;
          if (Date.now() - launchedAt < 6000) keepAlive = true;
        }
        break;
      } catch {}
    }
    if (!launched || keepAlive) {
      await new Promise((resolve) => setTimeout(resolve, 24 * 60 * 60 * 1000));
    }
  } else {
    Bun.spawn(["cmd", "/c", "start", "", targetUrl], { stdout: "ignore", stderr: "ignore" });
    if (server || CONFIG.hasServerBundle) {
      await new Promise((resolve) => setTimeout(resolve, 24 * 60 * 60 * 1000));
    }
  }

  if (server) server.stop(true);
  if (CONFIG.hasServerBundle) process.exit(0);
}

main().catch(() => process.exit(1));
`;
}

let activeExeBuilds = 0;
const MAX_CONCURRENT_EXE_BUILDS = 2;
let activeAppBuilds = 0;

interface ExportArtifact {
  id: string;
  dir: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  size: number;
  createdAt: number;
  expiresAt: number;
}

const EXPORT_ARTIFACT_TTL_MS = 10 * 60 * 1000;
const EXPORT_MAX_ARTIFACTS = 3;
const EXPORT_MAX_TOTAL_BYTES = 450 * 1024 * 1024;
const DIRECT_CONTENT_LENGTH_LIMIT = 24 * 1024 * 1024;
const exportArtifacts = new Map<string, ExportArtifact>();

function deleteExportArtifact(id: string) {
  const art = exportArtifacts.get(id);
  if (!art) return;
  exportArtifacts.delete(id);
  fs.promises.rm(art.dir, { recursive: true, force: true }).catch(() => {});
}

function pruneExportArtifacts(incomingBytes = 0) {
  const now = Date.now();
  for (const [id, art] of exportArtifacts.entries()) {
    if (art.expiresAt <= now || !fs.existsSync(art.filePath)) {
      deleteExportArtifact(id);
    }
  }
  const ordered = [...exportArtifacts.values()].sort((a, b) => a.createdAt - b.createdAt);
  let totalBytes = ordered.reduce((sum, a) => sum + a.size, 0);
  while (
    ordered.length > 0 &&
    (ordered.length >= EXPORT_MAX_ARTIFACTS || totalBytes + incomingBytes > EXPORT_MAX_TOTAL_BYTES)
  ) {
    const oldest = ordered.shift()!;
    totalBytes -= oldest.size;
    deleteExportArtifact(oldest.id);
  }
}

function safeDownloadFileName(name: string): string {
  const cleaned = path.basename(name).replace(/[^A-Za-z0-9._-]/g, '-').slice(0, 96);
  return cleaned || 'bloodforge-export.bin';
}

function storeExportArtifact(opts: {
  dir: string;
  filePath: string;
  fileName: string;
  mimeType: string;
  size: number;
}): ExportArtifact {
  pruneExportArtifacts(opts.size);
  const id = crypto.randomUUID();
  const now = Date.now();
  const artifact: ExportArtifact = {
    id,
    dir: opts.dir,
    filePath: opts.filePath,
    fileName: safeDownloadFileName(opts.fileName),
    mimeType: opts.mimeType,
    size: opts.size,
    createdAt: now,
    expiresAt: now + EXPORT_ARTIFACT_TTL_MS,
  };
  exportArtifacts.set(id, artifact);
  return artifact;
}

const exportSweepTimer = setInterval(() => pruneExportArtifacts(0), 60_000);
if (typeof exportSweepTimer.unref === 'function') {
  exportSweepTimer.unref();
}

app.get('/api/health', (_req: Request, res: Response) => {
  res.json({ ok: true, directWin64Compile: true });
});

function resolvePreviewAssetPath(wildcard: string): string | null {
  const withoutQuery = wildcard.split(/[?#]/, 1)[0] || 'index.html';
  let decoded = withoutQuery;
  try {
    decoded = decodeURIComponent(withoutQuery);
  } catch {
    return null;
  }
  const normalized = decoded.replace(/\\/g, '/').replace(/^\/+/, '').replace(/^\.\//, '');
  if (!normalized) return 'index.html';
  if (normalized.includes('\0')) return null;
  const segments = normalized.split('/');
  for (const seg of segments) {
    if (!seg || seg === '.' || seg === '..') return null;
  }
  return segments.join('/');
}

const PREVIEW_SANDBOX_SHIM = `<script>
(function(){
  function makeStorage(){
    var m = Object.create(null);
    return {
      getItem: function(k){ return Object.prototype.hasOwnProperty.call(m, k) ? m[k] : null; },
      setItem: function(k, v){ m[String(k)] = String(v); },
      removeItem: function(k){ delete m[String(k)]; },
      clear: function(){ m = Object.create(null); },
      key: function(i){ var ks = Object.keys(m); return i >= 0 && i < ks.length ? ks[i] : null; },
      get length(){ return Object.keys(m).length; }
    };
  }
  try { var t = window.localStorage; t.getItem('__bf__'); } catch (e) {
    try { Object.defineProperty(window, 'localStorage', { value: makeStorage(), configurable: true }); } catch (_) {}
  }
  try { var s = window.sessionStorage; s.getItem('__bf__'); } catch (e) {
    try { Object.defineProperty(window, 'sessionStorage', { value: makeStorage(), configurable: true }); } catch (_) {}
  }
  try { void document.cookie; } catch (e) {
    var jar = Object.create(null);
    try {
      Object.defineProperty(document, 'cookie', {
        configurable: true,
        get: function(){ return Object.keys(jar).map(function(k){ return k + '=' + jar[k]; }).join('; '); },
        set: function(v){
          var pair = String(v || '').split(';')[0];
          var idx = pair.indexOf('=');
          if (idx > 0) jar[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
        }
      });
    } catch (_) {}
  }
  try {
    if (window.history) {
      var origPush = window.history.pushState;
      var origReplace = window.history.replaceState;
      window.history.pushState = function(){ try { return origPush.apply(this, arguments); } catch (_) {} };
      window.history.replaceState = function(){ try { return origReplace.apply(this, arguments); } catch (_) {} };
    }
  } catch (_) {}
  var firstErr = null;
  function showFallback(){
    if (!firstErr) return;
    var root = document.getElementById('root') || document.getElementById('app');
    var hasUi = (root && root.children && root.children.length > 0) || (document.body && (document.body.innerText || '').trim().length > 0);
    if (hasUi || document.getElementById('__bf_err__')) return;
    var box = document.createElement('div');
    box.id = '__bf_err__';
    box.setAttribute('style', 'font-family:system-ui,sans-serif;padding:24px;margin:24px;border:1px solid #fecdd3;background:#fff1f2;color:#881337;border-radius:8px;max-width:680px;line-height:1.5;');
    var title = document.createElement('div');
    title.setAttribute('style', 'font-weight:700;font-size:14px;margin-bottom:6px;');
    title.textContent = 'Preview runtime error';
    var msg = document.createElement('pre');
    msg.setAttribute('style', 'margin:0;white-space:pre-wrap;font-size:12px;font-family:ui-monospace,monospace;color:#4c0519;');
    msg.textContent = String(firstErr).slice(0, 600);
    box.appendChild(title);
    box.appendChild(msg);
    (document.body || document.documentElement).appendChild(box);
  }
  window.addEventListener('error', function(ev){
    if (!firstErr) firstErr = (ev && (ev.message || (ev.error && ev.error.message))) || 'Failed to execute script.';
    setTimeout(showFallback, 180);
  });
  window.addEventListener('unhandledrejection', function(ev){
    if (!firstErr) firstErr = (ev && ev.reason && (ev.reason.message || String(ev.reason))) || 'Unhandled promise rejection.';
    setTimeout(showFallback, 180);
  });
})();
</script>`;

function normalizePreviewAssetKey(rawRef: string, baseKeyDir: string): string | null {
  const trimmed = rawRef.trim();
  if (!trimmed || /^(?:https?:|data:|blob:|javascript:|#|\/\/)/i.test(trimmed)) return null;
  const noQuery = trimmed.split(/[?#]/, 1)[0];
  if (!noQuery) return null;
  const isRootAbs = noQuery.startsWith('/');
  const joined = isRootAbs
    ? noQuery.replace(/^\/+/, '')
    : path.posix.normalize(path.posix.join(baseKeyDir || '.', noQuery));
  if (!joined || joined === '.' || joined.startsWith('..') || joined.includes('\0')) return null;
  return joined.replace(/^\.\//, '');
}

function escapeInlineScript(js: string): string {
  return js.replace(/<\/(script)/gi, '<\\/$1').replace(/<!--/g, '<\\!--');
}

function escapeInlineStyle(css: string): string {
  return css.replace(/<\/(style)/gi, '<\\/$1');
}

function extractAttr(attrs: string, name: string): string | null {
  const re = new RegExp(`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`, 'i');
  const m = re.exec(attrs);
  if (!m) return null;
  return m[1] ?? m[2] ?? m[3] ?? '';
}

function inlinePreviewHtmlAssets(html: string, session: PreviewSession, htmlRelPath: string, sessionId: string): string {
  const MAX_TOTAL_INLINE = 12 * 1024 * 1024;
  const MAX_SINGLE_BINARY = 512 * 1024;
  let totalInlined = 0;
  const baseDir = path.posix.dirname(htmlRelPath) === '.' ? '' : path.posix.dirname(htmlRelPath);

  const moduleDataUriCache = new Map<string, string | null>();
  let moduleCount = 0;
  const MAX_INLINE_MODULES = 60;

  const STATIC_FROM_RE = /(\b(?:import|export)\s+(?:[^;"'\n]{1,180}?\s+from\s+))["'](\.\.?\/[^"']+\.(?:m?js|cjs))["']/g;
  const BARE_SIDE_EFFECT_RE = /(\bimport\s+)["'](\.\.?\/[^"']+\.(?:m?js|cjs))["']/g;
  const DYNAMIC_IMPORT_RE = /(\bimport\s*\(\s*)(["'`])(\.\.?\/[^"'`\n]+\.(?:m?js|cjs))\2(\s*\))/g;

  const rewriteImportMeta = (js: string): string =>
    js
      .replace(
        /\bimport\.meta\.resolve\b/g,
        '((u)=>new URL(u,globalThis.document?.baseURI||globalThis.location?.href).href)',
      )
      .replace(/\bimport\.meta\.url\b/g, '(globalThis.document?.baseURI||globalThis.location?.href)');

  const resolveModuleToDataUri = (assetKey: string, stack: Set<string>): string | null => {
    if (moduleDataUriCache.has(assetKey)) return moduleDataUriCache.get(assetKey) ?? null;
    if (stack.has(assetKey) || moduleCount >= MAX_INLINE_MODULES) return null;
    const buf = session.files.get(assetKey);
    if (!buf || totalInlined + buf.length > MAX_TOTAL_INLINE) return null;
    moduleCount += 1;
    stack.add(assetKey);

    const modDir = path.posix.dirname(assetKey) === '.' ? '' : path.posix.dirname(assetKey);
    let code = buf.toString('utf-8');
    let ok = true;

    const rewriteSpec = (full: string, prefix: string, spec: string): string => {
      if (!ok) return full;
      const depKey = normalizePreviewAssetKey(spec, modDir);
      if (!depKey || !session.files.has(depKey)) return full;
      const dataUri = resolveModuleToDataUri(depKey, stack);
      if (!dataUri) {
        ok = false;
        return full;
      }
      return `${prefix}"${dataUri}"`;
    };

    const rewriteDynSpec = (full: string, prefix: string, _q: string, spec: string, suffix: string): string => {
      const depKey = normalizePreviewAssetKey(spec, modDir);
      if (!depKey || !session.files.has(depKey)) return full;
      const dataUri = resolveModuleToDataUri(depKey, stack);
      if (dataUri) return `${prefix}"${dataUri}"${suffix}`;
      return `${prefix}"/preview/${sessionId}/${depKey}"${suffix}`;
    };

    code = code.replace(STATIC_FROM_RE, rewriteSpec);
    code = code.replace(BARE_SIDE_EFFECT_RE, rewriteSpec);
    code = code.replace(DYNAMIC_IMPORT_RE, rewriteDynSpec);
    code = rewriteImportMeta(code);
    stack.delete(assetKey);

    if (!ok) {
      moduleDataUriCache.set(assetKey, null);
      return null;
    }

    const encoded = Buffer.from(code, 'utf-8');
    totalInlined += encoded.length;
    const uri = `data:text/javascript;base64,${encoded.toString('base64')}`;
    moduleDataUriCache.set(assetKey, uri);
    return uri;
  };

  // 1) Inline local <link rel="stylesheet" href="..."> and small icons
  let out = html.replace(/<link\b([^>]*)>/gi, (full, attrs: string) => {
    const rel = (extractAttr(attrs, 'rel') || '').toLowerCase();
    const href = extractAttr(attrs, 'href');
    if (!href) return full;
    const key = normalizePreviewAssetKey(href, baseDir);
    if (!key) return full;
    const buf = session.files.get(key);
    if (!buf) return full;

    if (rel.includes('stylesheet') && totalInlined + buf.length <= MAX_TOTAL_INLINE) {
      totalInlined += buf.length;
      const cssDir = path.posix.dirname(key) === '.' ? '' : path.posix.dirname(key);
      let css = buf.toString('utf-8');
      css = css.replace(/url\(\s*(['"]?)([^'")]+)\1\s*\)/gi, (uFull, q: string, rawUrl: string) => {
        const assetKey = normalizePreviewAssetKey(rawUrl, cssDir);
        if (!assetKey) return uFull;
        const assetBuf = session.files.get(assetKey);
        if (assetBuf && assetBuf.length <= MAX_SINGLE_BINARY && totalInlined + assetBuf.length <= MAX_TOTAL_INLINE) {
          totalInlined += assetBuf.length;
          return `url("data:${guessMimeType(assetKey)};base64,${assetBuf.toString('base64')}")`;
        }
        return uFull;
      });
      const safeCss = escapeInlineStyle(css);
      return `<style>${safeCss}</style>`;
    }

    if (rel.includes('icon') && buf.length <= MAX_SINGLE_BINARY && totalInlined + buf.length <= MAX_TOTAL_INLINE) {
      totalInlined += buf.length;
      const dataUri = `data:${guessMimeType(key)};base64,${buf.toString('base64')}`;
      return `<link rel="icon" href="${dataUri}" />`;
    }

    // Drop modulepreload links for inlined scripts to avoid spurious auth-blocked requests
    if (rel.includes('modulepreload')) return '';
    return full;
  });

  // 2) Inline local <script ... src="..."></script> via data: URIs so raw JS never collides with HTML parsing
  out = out.replace(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi, (full, attrs: string) => {
    const src = extractAttr(attrs, 'src');
    if (!src) return full;
    const key = normalizePreviewAssetKey(src, baseDir);
    if (!key) return full;
    const buf = session.files.get(key);
    if (!buf || totalInlined + buf.length > MAX_TOTAL_INLINE) return full;

    const typeAttr = (extractAttr(attrs, 'type') || '').toLowerCase();
    const isModule = typeAttr === 'module';
    const modDir = path.posix.dirname(key) === '.' ? '' : path.posix.dirname(key);
    let code = buf.toString('utf-8');

    if (isModule) {
      // Rewrite static and dynamic relative imports to data: URIs so multi-chunk Vite bundles boot with zero cookieless fetches
      let ok = true;
      const stack = new Set<string>([key]);
      const rewriteEntrySpec = (mFull: string, prefix: string, spec: string): string => {
        if (!ok) return mFull;
        const depKey = normalizePreviewAssetKey(spec, modDir);
        if (!depKey || !session.files.has(depKey)) return mFull;
        const uri = resolveModuleToDataUri(depKey, stack);
        if (!uri) {
          ok = false;
          return mFull;
        }
        return `${prefix}"${uri}"`;
      };
      const rewriteEntryDynSpec = (mFull: string, prefix: string, _q: string, spec: string, suffix: string): string => {
        const depKey = normalizePreviewAssetKey(spec, modDir);
        if (!depKey || !session.files.has(depKey)) return mFull;
        const uri = resolveModuleToDataUri(depKey, stack);
        if (uri) return `${prefix}"${uri}"${suffix}`;
        return `${prefix}"/preview/${sessionId}/${depKey}"${suffix}`;
      };
      const rewritten = code
        .replace(STATIC_FROM_RE, rewriteEntrySpec)
        .replace(BARE_SIDE_EFFECT_RE, rewriteEntrySpec)
        .replace(DYNAMIC_IMPORT_RE, rewriteEntryDynSpec);
      if (!ok) return full;
      code = rewriteImportMeta(rewritten);
    }

    const encoded = Buffer.from(code, 'utf-8');
    totalInlined += encoded.length;
    const typePart = typeAttr ? ` type="${typeAttr}"` : '';
    const dataUri = `data:text/javascript;base64,${encoded.toString('base64')}`;
    if (encoded.length <= MAX_TOTAL_INLINE) {
      return `<script${typePart} src="${dataUri}"></script>`;
    }
    const safeJs = escapeInlineScript(code);
    return `<script${typePart}>${safeJs}</script>`;
  });

  // 3) Inline small local <img src="..."> references inside HTML
  out = out.replace(/<img\b([^>]*)>/gi, (full, attrs: string) => {
    const src = extractAttr(attrs, 'src');
    if (!src) return full;
    const key = normalizePreviewAssetKey(src, baseDir);
    if (!key) return full;
    const buf = session.files.get(key);
    if (!buf || buf.length > MAX_SINGLE_BINARY || totalInlined + buf.length > MAX_TOTAL_INLINE) return full;
    totalInlined += buf.length;
    const dataUri = `data:${guessMimeType(key)};base64,${buf.toString('base64')}`;
    return full.replace(src, () => dataUri);
  });

  return out;
}

function injectPreviewHtmlShim(html: string, sessionId: string): string {
  const baseTag = /<base\s/i.test(html) ? '' : `<base href="/preview/${sessionId}/" />`;
  const snippet = `${baseTag}${PREVIEW_SANDBOX_SHIM}`;
  if (/<head[^>]*>/i.test(html)) {
    return html.replace(/<head[^>]*>/i, (match) => `${match}\n${snippet}`);
  }
  if (/<html[^>]*>/i.test(html)) {
    return html.replace(/<html[^>]*>/i, (match) => `${match}\n<head>${snippet}</head>`);
  }
  return `${snippet}\n${html}`;
}

app.get('/preview/:sessionId/*', (req: Request, res: Response) => {
  const sessionId = req.params.sessionId;
  if (!UUID_REGEX.test(sessionId)) {
    res.status(404).send('Invalid preview session.');
    return;
  }
  const session = previewSessions.get(sessionId);
  if (!session || session.expiresAt <= Date.now()) {
    previewSessions.delete(sessionId);
    res.status(404).send('Preview session expired. Build your app or re-upload your ZIP archive to preview again.');
    return;
  }

  const wildcard = typeof req.params[0] === 'string' ? req.params[0] : '';
  const cleanRel = resolvePreviewAssetPath(wildcard || 'index.html');
  if (!cleanRel) {
    res.status(400).send('Invalid asset path.');
    return;
  }

  let fileBuf = session.files.get(cleanRel);
  let servedPath = cleanRel;

  const acceptHeader = String(req.headers.accept || '').toLowerCase();
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const isApiPath = /^(api|trpc|graphql|socket\.io|oauth|_next\/data)(\/|$)/i.test(cleanRel);
  const wantsHtml = secFetchDest === 'document' || (acceptHeader.includes('text/html') && !acceptHeader.includes('application/json'));
  const wantsJson = isApiPath || acceptHeader.includes('application/json') || cleanRel.toLowerCase().endsWith('.json') || secFetchDest === 'empty';

  if (!fileBuf && !isApiPath && !path.extname(cleanRel) && wantsHtml) {
    fileBuf = session.files.get('index.html');
    servedPath = 'index.html';
  }

  if (!fileBuf) {
    if (wantsJson) {
      res.status(404).json({
        error: 'This API endpoint is not included in the static preview bundle.',
        path: `/${cleanRel}`,
      });
      return;
    }
    res.status(404).send('Asset not found in preview bundle.');
    return;
  }

  const isHtml = servedPath.toLowerCase().endsWith('.html');
  res.setHeader('Content-Type', guessMimeType(servedPath));
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'no-store');
  // Required so dynamic imports and fonts load inside an opaque-origin sandboxed iframe
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (isHtml) {
    res.setHeader(
      'Content-Security-Policy',
      "sandbox allow-scripts allow-forms allow-downloads allow-popups; default-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http:; script-src 'self' 'unsafe-inline' 'unsafe-eval' data: blob: https: http:; style-src 'self' 'unsafe-inline' data: https: http:; img-src 'self' data: blob: https: http:; font-src 'self' data: blob: https: http:; worker-src 'self' blob: data:; connect-src 'self' data: blob: https: http: wss: ws:; media-src 'self' data: blob: https: http:; frame-src 'self' data: blob: https: http:;",
    );
    let cached = session.cachedHtml?.get(servedPath);
    if (!cached) {
      const inlined = inlinePreviewHtmlAssets(fileBuf.toString('utf-8'), session, servedPath, sessionId);
      const htmlWithShim = injectPreviewHtmlShim(inlined, sessionId);
      const raw = Buffer.from(htmlWithShim, 'utf-8');
      const gzip = raw.length > 32 * 1024 ? zlib.gzipSync(raw, { level: 5 }) : raw;
      cached = { raw, gzip };
      if (raw.length <= 16 * 1024 * 1024) {
        if (!session.cachedHtml) session.cachedHtml = new Map();
        session.cachedHtml.set(servedPath, cached);
      }
    }
    const acceptEnc = String(req.headers['accept-encoding'] || '');
    if (cached.raw.length > 32 * 1024 && /\bgzip\b/i.test(acceptEnc)) {
      res.setHeader('Content-Encoding', 'gzip');
      res.setHeader('Vary', 'Accept-Encoding');
      res.send(cached.gzip);
      return;
    }
    res.send(cached.raw);
    return;
  }

  res.send(fileBuf);
});

const REPO_CACHE_TTL_MS = 5 * 60 * 1000;
const REPO_CACHE_MAX_ENTRIES = 60;
const repoCache = new Map<string, { expiresAt: number; payload: Record<string, unknown> }>();

function isPrivateOrReservedIp(ip: string): boolean {
  const family = net.isIP(ip);
  if (family === 4) {
    const parts = ip.split('.').map(Number);
    if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    if (a >= 224) return true;
    return false;
  }
  if (family === 6) {
    const low = ip.toLowerCase();
    if (low === '::1' || low === '::') return true;
    if (low.startsWith('fc') || low.startsWith('fd') || low.startsWith('fe80:') || low.startsWith('ff')) return true;
    if (low.startsWith('::ffff:')) {
      return isPrivateOrReservedIp(low.slice(7));
    }
    return false;
  }
  return true;
}

async function assertSafePublicWebUrl(raw: string): Promise<URL> {
  const trimmed = raw.trim();
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  let parsed: URL;
  try {
    parsed = new URL(withScheme);
  } catch {
    throw new Error('Enter a valid website URL (for example, https://excalidraw.com).');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only http:// and https:// web app URLs are supported.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    !host ||
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    host === 'metadata.google.internal'
  ) {
    throw new Error('Local or private network URLs cannot be inspected.');
  }
  if (net.isIP(host)) {
    if (isPrivateOrReservedIp(host)) {
      throw new Error('Private or reserved IP addresses are not allowed.');
    }
    return parsed;
  }
  const records = await dns.lookup(host, { all: true, verbatim: true });
  if (!records.length || records.some((r) => isPrivateOrReservedIp(r.address))) {
    throw new Error('Target domain resolves to a private or unreachable network address.');
  }
  return parsed;
}

function decodeHtmlEntitiesSimple(input: string): string {
  return input
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function titleFromHostname(hostname: string): string {
  const clean = hostname.replace(/^www\./i, '').split('.')[0] || 'WebApp';
  return clean
    .replace(/[-_]+/g, ' ')
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 60);
}

app.post('/api/inspect-url', async (req: Request, res: Response) => {
  const rawUrl = typeof req.body?.url === 'string' ? req.body.url : '';
  if (!rawUrl.trim()) {
    res.status(400).json({ error: 'Enter a website URL to convert into a desktop app.' });
    return;
  }

  let safeUrl: URL;
  try {
    safeUrl = await assertSafePublicWebUrl(rawUrl);
  } catch (err) {
    res.status(400).json({
      error: err instanceof Error ? err.message : 'Invalid website URL.',
    });
    return;
  }

  let finalUrl = safeUrl.toString();
  let pageTitle = titleFromHostname(safeUrl.hostname);
  let description = `Online web app (${safeUrl.hostname}) packaged to run in standalone desktop window mode with isolated session data.`;
  let webIconUrl: string | null = null;
  let iframeAllowed = true;

  try {
    let currentUrl = safeUrl;
    let resp: globalThis.Response | null = null;

    for (let hop = 0; hop <= 3; hop++) {
      resp = await fetch(currentUrl.toString(), {
        method: 'GET',
        redirect: 'manual',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) BloodForgeDesktopInspector/1.0',
          Accept: 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.1',
        },
        signal: AbortSignal.timeout(7000),
      });

      if (resp.status >= 300 && resp.status < 400) {
        const loc = resp.headers.get('location');
        if (!loc) break;
        const nextUrl = new URL(loc, currentUrl);
        currentUrl = await assertSafePublicWebUrl(nextUrl.toString());
        continue;
      }
      break;
    }

    finalUrl = currentUrl.toString();

    if (resp) {
      const xfo = (resp.headers.get('x-frame-options') || '').toLowerCase();
      const csp = (resp.headers.get('content-security-policy') || '').toLowerCase();
      if (xfo.includes('deny') || xfo.includes('sameorigin')) {
        iframeAllowed = false;
      }
      const faMatch = /frame-ancestors\s+([^;]+)/i.exec(csp);
      if (faMatch) {
        const val = faMatch[1].trim();
        if (val.includes("'none'") || (val.includes("'self'") && !val.includes('*'))) {
          iframeAllowed = false;
        }
      }

      const ct = (resp.headers.get('content-type') || '').toLowerCase();
      if (ct.includes('text/html') && resp.body) {
        const reader = resp.body.getReader();
        const chunks: Uint8Array[] = [];
        let total = 0;
        const MAX_HEAD_BYTES = 128 * 1024;
        while (total < MAX_HEAD_BYTES) {
          const { done, value } = await reader.read();
          if (done || !value) break;
          chunks.push(value);
          total += value.byteLength;
          if (total >= MAX_HEAD_BYTES) break;
        }
        reader.cancel().catch(() => {});
        const html = Buffer.concat(chunks.map((c) => Buffer.from(c))).toString('utf-8');

        const ogTitle =
          /<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']{1,160})["']/i.exec(html)?.[1] ||
          /<meta[^>]+content=["']([^"']{1,160})["'][^>]+property=["']og:title["']/i.exec(html)?.[1];
        const titleTag = /<title[^>]*>([^<]{1,160})<\/title>/i.exec(html)?.[1];
        const extractedTitle = decodeHtmlEntitiesSimple(ogTitle || titleTag || '');
        if (extractedTitle) pageTitle = extractedTitle.slice(0, 80);

        const descMatch =
          /<meta[^>]+name=["']description["'][^>]+content=["']([^"']{1,300})["']/i.exec(html)?.[1] ||
          /<meta[^>]+property=["']og:description["'][^>]+content=["']([^"']{1,300})["']/i.exec(html)?.[1];
        const extractedDesc = decodeHtmlEntitiesSimple(descMatch || '');
        if (extractedDesc) description = extractedDesc.slice(0, 260);

        const iconHref =
          /<link[^>]+rel=["'][^"']*icon[^"']*["'][^>]+href=["']([^"']{1,300})["']/i.exec(html)?.[1] ||
          /<link[^>]+href=["']([^"']{1,300})["'][^>]+rel=["'][^"']*icon[^"']*["']/i.exec(html)?.[1];
        if (iconHref && !iconHref.trim().toLowerCase().startsWith('data:')) {
          try {
            const resolvedIcon = new URL(iconHref.trim(), finalUrl);
            if (resolvedIcon.protocol === 'https:' || resolvedIcon.protocol === 'http:') {
              webIconUrl = resolvedIcon.toString();
            }
          } catch {
            webIconUrl = null;
          }
        }
      }
    }
  } catch {
    // Still allow packaging the live web URL into a standalone desktop app even if the site blocks bots or times out
    iframeAllowed = false;
  }

  const hostParts = safeUrl.hostname.toLowerCase().replace(/^www\./, '').split('.');
  const cleanPkgName =
    hostParts
      .slice(0, Math.max(1, hostParts.length - 1))
      .join('-')
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'web-desktop-app';

  const owner = safeUrl.hostname.replace(/^www\./i, '');
  const nowIso = new Date().toISOString();

  res.json({
    owner,
    name: cleanPkgName,
    fullName: owner,
    displayTitle: pageTitle,
    description,
    htmlUrl: finalUrl,
    homepage: finalUrl,
    defaultBranch: 'live',
    primaryLanguage: 'Web App',
    stars: 0,
    forks: 0,
    openIssues: 0,
    sizeKb: 0,
    pushedAt: nowIso,
    license: 'Online',
    topics: ['web-app', 'desktop-mode', 'standalone'],
    languages: [{ name: 'Web App', bytes: 100, share: 100 }],
    contents: [],
    readmeExcerpt: `${pageTitle}\n\nURL: ${finalUrl}\n\nThis online web application runs inside an isolated standalone desktop window with its own persistent profile, cookies, and native window dimensions.`,
    packageVersion: '1.0.0',
    sourceKind: 'url',
    sourceSessionId: null,
    previewId: null,
    previewUrl: null,
    isStaticRunnable: false,
    isSourceOnlyVite: false,
    hasBuildScript: false,
    embeddedFileCount: 0,
    iframeAllowed,
    webIconUrl,
    detected: {
      kind: 'web',
      label: 'Live Web App (Desktop Mode)',
      entryHint: finalUrl,
      buildCommand: 'Launch in standalone Chromium --app desktop window',
      runStrategy: 'webview_bundle',
      recommendedCaps: ['.Net', '.Fs', '.Clipboard'],
    },
    inspectedAt: nowIso,
  });
});

app.post('/api/agent/check-connectivity', async (req: Request, res: Response) => {
  const unrestricted = Boolean(req.body?.unrestricted);
  const scopes = (req.body?.scopes ?? {}) as {
    github?: boolean;
    webUrl?: boolean;
    pages?: boolean;
    releases?: boolean;
    aiApis?: boolean;
  };
  const rawWebUrl = typeof req.body?.webUrl === 'string' ? req.body.webUrl.trim() : '';
  const rawCustomUrls = Array.isArray(req.body?.customUrls)
    ? req.body.customUrls
        .filter((u: unknown): u is string => typeof u === 'string' && u.trim().length > 0)
        .map((u: string) => u.trim())
        .slice(0, 6)
    : [];

  const results: Array<{
    scope: 'github' | 'webUrl' | 'pages' | 'releases' | 'aiApis' | 'custom';
    target: string;
    reachable: boolean;
    status: number | null;
    latencyMs: number;
    detail: string;
  }> = [];

  const checkEndpoint = async (
    scope: 'github' | 'webUrl' | 'pages' | 'releases' | 'aiApis' | 'custom',
    target: string,
    opts?: { headers?: Record<string, string>; method?: 'GET' | 'HEAD'; validateSsrf?: boolean },
  ) => {
    const t0 = Date.now();
    try {
      let checkUrl = target;
      if (opts?.validateSsrf) {
        checkUrl = (await assertSafePublicWebUrl(target)).toString();
      }
      let resp = await fetch(checkUrl, {
        method: opts?.method ?? 'GET',
        headers: opts?.headers,
        redirect: 'manual',
        signal: AbortSignal.timeout(6000),
      });
      if (opts?.method === 'HEAD' && resp.status === 405) {
        resp = await fetch(checkUrl, {
          method: 'GET',
          headers: opts?.headers,
          redirect: 'manual',
          signal: AbortSignal.timeout(6000),
        });
      }
      // Consume/cancel body immediately to free sockets
      if (resp.body) {
        resp.body.cancel().catch(() => {});
      }
      const reachable = resp.status > 0 && resp.status < 500;
      results.push({
        scope,
        target: checkUrl,
        reachable,
        status: resp.status,
        latencyMs: Date.now() - t0,
        detail: reachable ? `HTTP ${resp.status}` : `Server returned HTTP ${resp.status}`,
      });
    } catch (err) {
      results.push({
        scope,
        target,
        reachable: false,
        status: null,
        latencyMs: Date.now() - t0,
        detail: err instanceof Error ? err.message.slice(0, 120) : 'Connection failed.',
      });
    }
  };

  const tasks: Array<Promise<void>> = [];
  if (unrestricted || scopes.github) {
    tasks.push(checkEndpoint('github', 'https://api.github.com/rate_limit', { headers: githubHeaders() }));
  }
  if (unrestricted || scopes.pages) {
    tasks.push(checkEndpoint('pages', 'https://api.github.com/', { method: 'HEAD', headers: githubHeaders() }));
  }
  if (unrestricted || scopes.releases) {
    tasks.push(checkEndpoint('releases', 'https://uploads.github.com/', { method: 'HEAD' }));
  }
  if (unrestricted || scopes.aiApis) {
    tasks.push(
      checkEndpoint('aiApis', 'https://generativelanguage.googleapis.com/', { method: 'HEAD' }),
      checkEndpoint('aiApis', 'https://api.openai.com/', { method: 'HEAD' }),
      checkEndpoint('aiApis', 'https://api.anthropic.com/', { method: 'HEAD' }),
      checkEndpoint('aiApis', 'https://openrouter.ai/api/v1/models', { method: 'HEAD' }),
      checkEndpoint('aiApis', 'https://integrate.api.nvidia.com/', { method: 'HEAD' }),
    );
  }
  if ((unrestricted || scopes.webUrl) && rawWebUrl) {
    tasks.push(
      checkEndpoint('webUrl', rawWebUrl, {
        method: 'HEAD',
        validateSsrf: true,
        headers: { 'User-Agent': 'BloodForgeAgentCheck/1.0' },
      }),
    );
  } else if (scopes.webUrl && !rawWebUrl) {
    results.push({
      scope: 'webUrl',
      target: '',
      reachable: false,
      status: null,
      latencyMs: 0,
      detail: 'No live web app URL configured.',
    });
  }

  if (unrestricted && rawCustomUrls.length > 0) {
    for (const customUrl of rawCustomUrls) {
      tasks.push(
        checkEndpoint('custom', customUrl, {
          method: 'HEAD',
          validateSsrf: true,
          headers: { 'User-Agent': 'BloodForgeAgentCheck/1.0' },
        }),
      );
    }
  }

  if (tasks.length === 0 && results.length === 0) {
    res.status(400).json({ error: 'Enable at least one network scope or unrestricted access to run a connectivity check.' });
    return;
  }

  await Promise.all(tasks);
  res.setHeader('Cache-Control', 'no-store');
  res.json({
    ok: results.every((r) => r.reachable),
    unrestricted,
    checkedAt: new Date().toISOString(),
    results,
  });
});

app.post('/api/inspect', async (req: Request, res: Response) => {
  const rawUrl = typeof req.body?.repoUrl === 'string' ? req.body.repoUrl : '';
  const target = parseGitHubTarget(rawUrl);

  if (!target) {
    res.status(400).json({
      error: 'Enter a valid public GitHub repository URL or owner/repo identifier (for example, anomalyco/blood).',
    });
    return;
  }

  const { owner, repo } = target;
  const cacheKey = `${owner.toLowerCase()}/${repo.toLowerCase()}`;
  const cached = repoCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    res.json(cached.payload);
    return;
  }

  const headers = githubHeaders();
  const baseUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;

  const fetchGh = async (url: string, timeoutMs = 20000, retries = 1): Promise<globalThis.Response> => {
    let lastErr: unknown;
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        return await fetch(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
      } catch (err) {
        lastErr = err;
        if (attempt === retries) throw err;
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    }
    throw lastErr;
  };

  try {
    const repoResp = await fetchGh(baseUrl, 20000, 1);

    if (repoResp.status === 404) {
      res.status(404).json({
        error: `Repository "${owner}/${repo}" was not found or is private.`,
      });
      return;
    }

    if (repoResp.status === 403) {
      const remaining = repoResp.headers.get('x-ratelimit-remaining');
      if (remaining === '0') {
        res.status(429).json({
          error: 'GitHub API rate limit reached. Add a GITHUB_TOKEN secret on the server or try again shortly.',
        });
        return;
      }
      res.status(403).json({ error: 'Access to this repository was denied by GitHub.' });
      return;
    }

    if (!repoResp.ok) {
      res.status(502).json({ error: `GitHub API returned HTTP ${repoResp.status}.` });
      return;
    }

    const repoData = (await repoResp.json()) as {
      name: string;
      full_name: string;
      description: string | null;
      html_url: string;
      homepage: string | null;
      default_branch: string;
      language: string | null;
      stargazers_count: number;
      forks_count: number;
      open_issues_count: number;
      size: number;
      pushed_at: string;
      license: { spdx_id?: string; name?: string } | null;
      topics?: string[];
      owner: { login: string };
    };

    const [contentsResp, languagesResp] = await Promise.all([
      fetchGh(`${baseUrl}/contents`, 18000, 1).catch(() => null),
      fetchGh(`${baseUrl}/languages`, 15000, 0).catch(() => null),
    ]);

    const contentsRaw = contentsResp && contentsResp.ok ? ((await contentsResp.json().catch(() => [])) as unknown) : [];
    const contents: GitHubContentEntry[] = Array.isArray(contentsRaw)
      ? contentsRaw.slice(0, 60).map((item: Record<string, unknown>) => ({
          name: String(item.name ?? ''),
          path: String(item.path ?? ''),
          type: item.type === 'dir' ? 'dir' : item.type === 'symlink' ? 'symlink' : item.type === 'submodule' ? 'submodule' : 'file',
          size: typeof item.size === 'number' ? item.size : 0,
        }))
      : [];

    const languagesRaw =
      languagesResp && languagesResp.ok
        ? ((await languagesResp.json().catch(() => ({}))) as Record<string, number>)
        : {};
    const totalBytes = Object.values(languagesRaw).reduce((sum, n) => sum + (typeof n === 'number' ? n : 0), 0);
    const languages = Object.entries(languagesRaw)
      .filter(([, bytes]) => typeof bytes === 'number' && bytes > 0)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 6)
      .map(([name, bytes]) => ({
        name,
        bytes,
        share: totalBytes > 0 ? Math.round((bytes / totalBytes) * 1000) / 10 : 0,
      }));

    const hasPkgJson = contents.some((c) => c.type === 'file' && c.name === 'package.json');
    const readmeEntry = contents.find((c) => c.type === 'file' && /^readme(\.[a-z]+)?$/i.test(c.name));
    const envExampleEntry = contents.find((c) => c.type === 'file' && /^\.env\.(example|sample|template)$/i.test(c.name));

    const [pkgResp, readmeResp, envResp] = await Promise.all([
      hasPkgJson ? fetchGh(`${baseUrl}/contents/package.json`, 15000, 0).catch(() => null) : Promise.resolve(null),
      readmeEntry
        ? fetchGh(`${baseUrl}/contents/${encodeURIComponent(readmeEntry.name)}`, 15000, 0).catch(() => null)
        : Promise.resolve(null),
      envExampleEntry
        ? fetchGh(`${baseUrl}/contents/${encodeURIComponent(envExampleEntry.name)}`, 15000, 0).catch(() => null)
        : Promise.resolve(null),
    ]);

    let pkgJson: Record<string, unknown> | null = null;
    if (pkgResp && pkgResp.ok) {
      const pkgMeta = (await pkgResp.json().catch(() => ({}))) as { content?: string; encoding?: string };
      if (pkgMeta.content && pkgMeta.encoding === 'base64') {
        try {
          const decoded = Buffer.from(pkgMeta.content.replace(/\n/g, ''), 'base64').toString('utf-8');
          const parsed = JSON.parse(decoded) as unknown;
          if (parsed && typeof parsed === 'object') {
            pkgJson = parsed as Record<string, unknown>;
          }
        } catch {
          pkgJson = null;
        }
      }
    }

    let rawEnvExample: string | null = null;
    if (envResp && envResp.ok) {
      const envMeta = (await envResp.json().catch(() => ({}))) as { content?: string; encoding?: string };
      if (envMeta.content && envMeta.encoding === 'base64') {
        rawEnvExample = Buffer.from(envMeta.content.replace(/\n/g, ''), 'base64').toString('utf-8').slice(0, 65536);
      }
    }

    let readmeExcerpt = '';
    if (readmeResp && readmeResp.ok) {
      const readmeMeta = (await readmeResp.json().catch(() => ({}))) as { content?: string; encoding?: string };
      if (readmeMeta.content && readmeMeta.encoding === 'base64') {
        const decoded = Buffer.from(readmeMeta.content.replace(/\n/g, ''), 'base64').toString('utf-8');
        readmeExcerpt = decoded
          .replace(/\r\n/g, '\n')
          .split('\n')
          .filter((line) => line.trim() !== '')
          .slice(0, 12)
          .join('\n')
          .slice(0, 900);
      }
    }

    const aiRequirements = detectAiRequirements({
      pkgJson,
      rawEnvExample,
      sourceSnippets: [readmeExcerpt],
    });
    const detected = detectStack(contents, repoData.language, pkgJson, aiRequirements.usesAi);

    const payload: Record<string, unknown> = {
      owner: repoData.owner.login,
      name: repoData.name,
      fullName: repoData.full_name,
      description: repoData.description || 'No description provided by repository.',
      htmlUrl: repoData.html_url,
      homepage: repoData.homepage && /^https?:\/\//i.test(repoData.homepage) ? repoData.homepage : null,
      defaultBranch: repoData.default_branch,
      primaryLanguage: repoData.language,
      stars: repoData.stargazers_count,
      forks: repoData.forks_count,
      openIssues: repoData.open_issues_count,
      sizeKb: repoData.size,
      pushedAt: repoData.pushed_at,
      license: repoData.license?.spdx_id && repoData.license.spdx_id !== 'NOASSERTION' ? repoData.license.spdx_id : repoData.license?.name || 'Unspecified',
      topics: Array.isArray(repoData.topics) ? repoData.topics.slice(0, 8) : [],
      languages,
      contents,
      readmeExcerpt,
      packageVersion: typeof pkgJson?.version === 'string' ? pkgJson.version : '0.1.0',
      hasBuildScript: Boolean(
        pkgJson &&
          typeof (pkgJson.scripts as Record<string, unknown> | undefined)?.build === 'string',
      ),
      sourceKind: 'github',
      aiRequirements,
      detected,
      inspectedAt: new Date().toISOString(),
    };

    if (repoCache.size >= REPO_CACHE_MAX_ENTRIES) {
      const oldestKey = repoCache.keys().next().value;
      if (oldestKey) repoCache.delete(oldestKey);
    }
    repoCache.set(cacheKey, { expiresAt: Date.now() + REPO_CACHE_TTL_MS, payload });

    res.json(payload);
  } catch (err) {
    const message = err instanceof Error && err.name === 'TimeoutError'
      ? 'GitHub API request timed out. Please try again.'
      : 'Unable to reach GitHub API right now. Check connectivity and try again.';
    res.status(502).json({ error: message });
  }
});

app.post(
  '/api/inspect-zip',
  express.raw({
    type: ['application/zip', 'application/x-zip-compressed', 'application/octet-stream'],
    limit: '25mb',
  }),
  async (req: Request, res: Response) => {
    const rawHeaderName = req.headers['x-zip-filename'];
    const rawFileName = typeof rawHeaderName === 'string' ? decodeURIComponent(rawHeaderName) : 'uploaded-repo.zip';
    const baseName = rawFileName
      .replace(/^.*[\\/]/, '')
      .replace(/\.zip$/i, '')
      .replace(/[^A-Za-z0-9._-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 64) || 'local-repo';

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Upload a valid non-empty .zip archive.' });
      return;
    }

    // Verify ZIP magic header (PK)
    if (req.body.length < 4 || req.body[0] !== 0x50 || req.body[1] !== 0x4b) {
      res.status(400).json({ error: 'The uploaded file is not a valid ZIP archive.' });
      return;
    }

    try {
      const zip = await JSZip.loadAsync(req.body, { createFolders: false });
      const rawEntries = Object.values(zip.files);
      if (rawEntries.length === 0) {
        res.status(400).json({ error: 'The uploaded ZIP archive is empty.' });
        return;
      }

      const safePaths: Array<{ cleanPath: string; entry: JSZip.JSZipObject }> = [];
      let totalEstimatedBytes = 0;

      for (const entry of rawEntries.slice(0, MAX_ZIP_ENTRIES)) {
        const cleanPath = sanitizeZipPath(entry.name);
        if (!cleanPath) continue;
        // Skip OS metadata noise
        if (cleanPath.startsWith('__MACOSX/') || cleanPath.endsWith('/.DS_Store')) continue;
        safePaths.push({ cleanPath, entry });
        const rawData = entry as unknown as { _data?: { uncompressedSize?: number } };
        if (typeof rawData._data?.uncompressedSize === 'number') {
          totalEstimatedBytes += rawData._data.uncompressedSize;
        }
      }

      if (totalEstimatedBytes > MAX_ZIP_TOTAL_UNCOMPRESSED) {
        res.status(413).json({
          error: 'Archive expands beyond the 64 MB inspection limit. Upload a source-only repository ZIP without node_modules or build artifacts.',
        });
        return;
      }

      if (safePaths.length === 0) {
        res.status(400).json({ error: 'No valid repository files were found in this archive.' });
        return;
      }

      // Detect and strip single common root folder (standard GitHub ZIP layout: repo-main/...)
      const topSegments = new Set(safePaths.map((p) => p.cleanPath.split('/')[0]));
      const hasSharedRoot =
        topSegments.size === 1 &&
        safePaths.some((p) => p.cleanPath.includes('/'));
      const rootPrefix = hasSharedRoot ? `${[...topSegments][0]}/` : '';

      const relativeEntries = safePaths
        .map(({ cleanPath, entry }) => ({
          rel: rootPrefix && cleanPath.startsWith(rootPrefix) ? cleanPath.slice(rootPrefix.length) : cleanPath,
          entry,
        }))
        .filter((item) => item.rel.length > 0);

      const rootMap = new Map<string, GitHubContentEntry>();
      const langCounts = new Map<string, number>();

      for (const item of relativeEntries) {
        const parts = item.rel.split('/');
        const rootName = parts[0];
        if (!rootMap.has(rootName)) {
          const isDir = parts.length > 1 || item.entry.dir;
          const rawData = item.entry as unknown as { _data?: { uncompressedSize?: number } };
          rootMap.set(rootName, {
            name: rootName,
            path: rootName,
            type: isDir ? 'dir' : 'file',
            size: !isDir && typeof rawData._data?.uncompressedSize === 'number' ? rawData._data.uncompressedSize : 0,
          });
        }

        if (!item.entry.dir) {
          const dotIdx = item.rel.lastIndexOf('.');
          if (dotIdx !== -1) {
            const ext = item.rel.slice(dotIdx).toLowerCase();
            const lang = EXT_TO_LANGUAGE[ext];
            if (lang) {
              const rawData = item.entry as unknown as { _data?: { uncompressedSize?: number } };
              const weight = typeof rawData._data?.uncompressedSize === 'number' && rawData._data.uncompressedSize > 0
                ? rawData._data.uncompressedSize
                : 100;
              langCounts.set(lang, (langCounts.get(lang) ?? 0) + weight);
            }
          }
        }
      }

      const contents = [...rootMap.values()]
        .sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1))
        .slice(0, 60);

      const totalLangBytes = [...langCounts.values()].reduce((sum, n) => sum + n, 0);
      const languages = [...langCounts.entries()]
        .sort((a, b) => b[1] - a[1])
        .slice(0, 6)
        .map(([name, bytes]) => ({
          name,
          bytes,
          share: totalLangBytes > 0 ? Math.round((bytes / totalLangBytes) * 1000) / 10 : 0,
        }));

      const primaryLanguage = languages[0]?.name ?? null;

      let pkgJson: Record<string, unknown> | null = null;
      const pkgEntry = relativeEntries.find((i) => !i.entry.dir && i.rel === 'package.json');
      if (pkgEntry) {
        const text = (await pkgEntry.entry.async('string')).slice(0, MAX_ZIP_TEXT_READ);
        try {
          const parsed = JSON.parse(text) as unknown;
          if (parsed && typeof parsed === 'object') {
            pkgJson = parsed as Record<string, unknown>;
          }
        } catch {
          pkgJson = null;
        }
      }

      let readmeExcerpt = '';
      const readmeEntry = relativeEntries.find((i) => !i.entry.dir && /^readme(\.[a-z]+)?$/i.test(i.rel));
      if (readmeEntry) {
        const text = (await readmeEntry.entry.async('string')).slice(0, MAX_ZIP_TEXT_READ);
        readmeExcerpt = text
          .replace(/\r\n/g, '\n')
          .split('\n')
          .filter((line) => line.trim() !== '')
          .slice(0, 12)
          .join('\n')
          .slice(0, 900);
      }

      const repoNameFromPkg =
        typeof pkgJson?.name === 'string' && /^[A-Za-z0-9._-]{1,64}$/.test(pkgJson.name.replace(/^@[^/]+\//, ''))
          ? pkgJson.name.replace(/^@[^/]+\//, '')
          : baseName;

      const description =
        typeof pkgJson?.description === 'string' && pkgJson.description.trim()
          ? pkgJson.description.trim()
          : `Local archive imported from ${baseName}.zip (${relativeEntries.filter((e) => !e.entry.dir).length} files inspected).`;

      let rawEnvExample: string | null = null;
      const envEntry = relativeEntries.find((i) => !i.entry.dir && /^\.env\.(example|sample|template)$/i.test(i.rel));
      if (envEntry) {
        rawEnvExample = (await envEntry.entry.async('string')).slice(0, MAX_ZIP_TEXT_READ);
      }
      const aiRequirements = detectAiRequirements({
        pkgJson,
        rawEnvExample,
        sourceSnippets: [readmeExcerpt],
      });
      const detected = detectStack(contents, primaryLanguage, pkgJson, aiRequirements.usesAi);

      // Extract web files into a bounded in-memory preview & EXE embedding session
      prunePreviewSessions();
      const hasDistIndex = relativeEntries.some(
        (i) => !i.entry.dir && i.rel.toLowerCase() === 'dist/index.html',
      );
      const hasBuildIndex = relativeEntries.some(
        (i) => !i.entry.dir && i.rel.toLowerCase() === 'build/index.html',
      );
      const hasRootIndex = relativeEntries.some(
        (i) => !i.entry.dir && i.rel.toLowerCase() === 'index.html',
      );

      let webRoot = '';
      if (hasDistIndex) webRoot = 'dist/';
      else if (hasBuildIndex) webRoot = 'build/';
      else if (hasRootIndex) webRoot = '';

      let isSourceOnlyVite = false;
      let isStaticRunnable = false;
      let previewId: string | null = null;
      let embeddedFileCount = 0;

      if (hasDistIndex || hasBuildIndex || hasRootIndex) {
        const indexEntry = relativeEntries.find(
          (i) => !i.entry.dir && i.rel.toLowerCase() === `${webRoot}index.html`,
        );
        if (indexEntry) {
          const indexHtml = (await indexEntry.entry.async('string')).slice(0, MAX_ZIP_TEXT_READ);
          const referencesTsSource = /src\s*=\s*["'][^"']*\.(tsx|ts|jsx)["']/i.test(indexHtml);
          isSourceOnlyVite = webRoot === '' && referencesTsSource;
          isStaticRunnable = !isSourceOnlyVite;

          if (isStaticRunnable) {
            const sessionFiles = new Map<string, Buffer>();
            let sessionBytes = 0;
            for (const item of relativeEntries) {
              if (item.entry.dir) continue;
              if (webRoot && !item.rel.startsWith(webRoot)) continue;
              const innerRel = webRoot ? item.rel.slice(webRoot.length) : item.rel;
              if (
                innerRel.startsWith('node_modules/') ||
                innerRel.startsWith('.git/') ||
                !innerRel
              ) {
                continue;
              }
              if (sessionFiles.size >= PREVIEW_MAX_FILES) break;
              const buf = await item.entry.async('nodebuffer');
              if (sessionBytes + buf.length > PREVIEW_MAX_BYTES) break;
              sessionFiles.set(innerRel, buf);
              sessionBytes += buf.length;
            }
            if (sessionFiles.has('index.html')) {
              previewId = crypto.randomUUID();
              embeddedFileCount = sessionFiles.size;
              previewSessions.set(previewId, {
                id: previewId,
                createdAt: Date.now(),
                expiresAt: Date.now() + PREVIEW_TTL_MS,
                webRoot,
                isStaticRunnable,
                isSourceOnlyVite,
                files: sessionFiles,
              });
            }
          }
        }
      }

      // Check metadata.json for nicer display name (e.g. AI Studio exported repos)
      let metaTitle: string | null = null;
      const metaEntry = relativeEntries.find((i) => !i.entry.dir && i.rel === 'metadata.json');
      if (metaEntry) {
        try {
          const metaRaw = JSON.parse((await metaEntry.entry.async('string')).slice(0, 16384)) as Record<string, unknown>;
          if (typeof metaRaw.name === 'string' && metaRaw.name.trim()) {
            metaTitle = metaRaw.name.trim();
          }
        } catch {
          metaTitle = null;
        }
      }

      // Store raw ZIP buffer in bounded session map so user can click "Build App" right away
      pruneSourceSessions();
      const sourceSessionId = crypto.randomUUID();
      sourceSessions.set(sourceSessionId, {
        id: sourceSessionId,
        createdAt: Date.now(),
        expiresAt: Date.now() + PREVIEW_TTL_MS,
        fileName: `${baseName}.zip`,
        zipBuffer: Buffer.from(req.body),
      });

      const hasBuildScript = Boolean(
        pkgJson &&
          typeof (pkgJson.scripts as Record<string, unknown> | undefined)?.build === 'string',
      );

      res.json({
        owner: 'local-zip',
        name: repoNameFromPkg,
        displayTitle: metaTitle,
        fullName: `local/${repoNameFromPkg}`,
        description,
        htmlUrl: `https://github.com`,
        homepage: null,
        defaultBranch: 'archive',
        primaryLanguage,
        stars: 0,
        forks: 0,
        openIssues: 0,
        sizeKb: Math.max(1, Math.round(req.body.length / 1024)),
        pushedAt: new Date().toISOString(),
        license: typeof pkgJson?.license === 'string' ? pkgJson.license : 'Unspecified',
        topics: ['zip-import'],
        languages,
        contents,
        readmeExcerpt,
        packageVersion: typeof pkgJson?.version === 'string' ? pkgJson.version : '0.1.0',
        sourceKind: 'zip',
        sourceSessionId,
        zipFileName: `${baseName}.zip`,
        previewId,
        previewUrl: previewId ? `/preview/${previewId}/index.html` : null,
        isStaticRunnable,
        isSourceOnlyVite,
        hasBuildScript,
        embeddedFileCount,
        aiRequirements,
        detected,
        inspectedAt: new Date().toISOString(),
      });
    } catch {
      res.status(400).json({ error: 'Failed to read ZIP archive. Ensure the file is a valid unencrypted .zip file.' });
    }
  },
);

interface BuildJobLogEntry {
  id: number;
  time: string;
  level: 'stdout' | 'stderr' | 'info' | 'error' | 'success';
  text: string;
}

interface BuildJobResult {
  previewId: string;
  previewUrl: string;
  fileCount: number;
  totalBytes: number;
  buildDurationMs: number;
  builtDir: string;
  hasFullStackBackend?: boolean;
  aiRequirements?: AiRequirementsInfo;
}

type BuildJobStage = 'extracting' | 'installing' | 'building' | 'packaging' | 'ready' | 'failed';
type BuildJobStatus = 'running' | 'ready' | 'failed';

interface BuildJob {
  id: string;
  status: BuildJobStatus;
  stage: BuildJobStage;
  startedAt: number;
  finishedAt: number | null;
  nextLogId: number;
  logs: BuildJobLogEntry[];
  result: BuildJobResult | null;
  error: string | null;
  abortController: AbortController;
}

const BUILD_JOB_TTL_MS = 30 * 60 * 1000;
const MAX_BUILD_JOBS = 10;
const MAX_BUILD_JOB_LOGS = 400;
const buildJobs = new Map<string, BuildJob>();

function pruneBuildJobs() {
  const now = Date.now();
  for (const [id, job] of buildJobs.entries()) {
    if (job.status !== 'running' && job.finishedAt && now - job.finishedAt > BUILD_JOB_TTL_MS) {
      buildJobs.delete(id);
    }
  }
  if (buildJobs.size > MAX_BUILD_JOBS) {
    const removable = [...buildJobs.values()]
      .filter((j) => j.status !== 'running')
      .sort((a, b) => a.startedAt - b.startedAt);
    while (buildJobs.size > MAX_BUILD_JOBS && removable.length > 0) {
      const oldest = removable.shift()!;
      buildJobs.delete(oldest.id);
    }
  }
}

app.post('/api/build-app', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');

  const sourceSessionId =
    typeof req.body?.sourceSessionId === 'string' && UUID_REGEX.test(req.body.sourceSessionId)
      ? req.body.sourceSessionId
      : null;
  const owner = typeof req.body?.owner === 'string' ? req.body.owner.trim() : '';
  const repo = typeof req.body?.repo === 'string' ? req.body.repo.trim() : '';
  const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : 'main';

  const hasValidRepo =
    OWNER_REPO_SEGMENT.test(owner) &&
    OWNER_REPO_SEGMENT.test(repo) &&
    owner !== 'local-zip';

  if (!sourceSessionId && !hasValidRepo) {
    res.status(400).json({
      error: 'Upload a repository .zip archive or inspect a public GitHub repository first.',
    });
    return;
  }

  if (sourceSessionId) {
    const stored = sourceSessions.get(sourceSessionId);
    if (!stored || stored.expiresAt <= Date.now()) {
      res.status(400).json({
        error: 'Uploaded ZIP session expired. Re-upload the .zip file and click Build App again.',
      });
      return;
    }
  }

  if (activeAppBuilds >= 1) {
    res.status(429).json({
      error: 'Another project build is already running. Please wait a moment and try again.',
    });
    return;
  }

  pruneBuildJobs();
  const jobId = crypto.randomUUID();
  const startedAt = Date.now();
  const job: BuildJob = {
    id: jobId,
    status: 'running',
    stage: 'extracting',
    startedAt,
    finishedAt: null,
    nextLogId: 1,
    logs: [],
    result: null,
    error: null,
    abortController: new AbortController(),
  };
  buildJobs.set(jobId, job);
  activeAppBuilds += 1;

  const pushLog = (level: BuildJobLogEntry['level'], text: string) => {
    job.logs.push({
      id: job.nextLogId++,
      time: new Date().toISOString(),
      level,
      text,
    });
    if (job.logs.length > MAX_BUILD_JOB_LOGS) {
      job.logs.splice(0, job.logs.length - MAX_BUILD_JOB_LOGS);
    }
  };

  const setStage = (stage: BuildJobStage, message?: string) => {
    job.stage = stage;
    if (message) pushLog('info', message);
  };

  // Run the build detached from the triggering HTTP request so proxy stream timeouts never interrupt it.
  void (async () => {
    let tempDir: string | null = null;
    try {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-build-'));
      let zipBuffer: Buffer | null = null;

      if (sourceSessionId) {
        const stored = sourceSessions.get(sourceSessionId);
        if (!stored || stored.expiresAt <= Date.now()) {
          throw new Error('Uploaded ZIP session expired. Re-upload the .zip file and click Build App again.');
        }
        zipBuffer = stored.zipBuffer;
        setStage('extracting', `Extracting ${stored.fileName}...`);

        const zip = await JSZip.loadAsync(zipBuffer, { createFolders: false });
        const rawEntries = Object.values(zip.files);
        const validEntries: Array<{ cleanPath: string; entry: JSZip.JSZipObject }> = [];
        for (const entry of rawEntries.slice(0, 3000)) {
          if (entry.dir) continue;
          const cleanPath = sanitizeZipPath(entry.name);
          if (!cleanPath) continue;
          if (
            cleanPath.startsWith('__MACOSX/') ||
            cleanPath.includes('/node_modules/') ||
            cleanPath.startsWith('node_modules/') ||
            cleanPath.includes('/.git/') ||
            cleanPath.startsWith('.git/')
          ) {
            continue;
          }
          validEntries.push({ cleanPath, entry });
        }

        const topSegments = new Set(validEntries.map((v) => v.cleanPath.split('/')[0]));
        const sharedPrefix =
          topSegments.size === 1 && validEntries.some((v) => v.cleanPath.includes('/'))
            ? `${[...topSegments][0]}/`
            : '';

        let extractedCount = 0;
        let extractedBytes = 0;
        const baseResolved = path.resolve(tempDir) + path.sep;
        for (const item of validEntries) {
          if (job.abortController.signal.aborted) {
            throw new Error('Build cancelled.');
          }
          const rel =
            sharedPrefix && item.cleanPath.startsWith(sharedPrefix)
              ? item.cleanPath.slice(sharedPrefix.length)
              : item.cleanPath;
          if (!rel) continue;
          const destPath = path.resolve(tempDir, rel);
          if (!destPath.startsWith(baseResolved)) continue;
          const buf = await item.entry.async('nodebuffer');
          if (extractedBytes + buf.length > 120 * 1024 * 1024) break;
          fs.mkdirSync(path.dirname(destPath), { recursive: true });
          fs.writeFileSync(destPath, buf);
          extractedCount += 1;
          extractedBytes += buf.length;
          if (extractedCount % 50 === 0) {
            await new Promise<void>((r) => setImmediate(r));
          }
        }

        pushLog('info', `Extracted ${extractedCount} files (${(extractedBytes / 1024).toFixed(1)} KB).`);
      } else {
        const safeBranch =
          /^[A-Za-z0-9._/-]{1,80}$/.test(branch) && !branch.startsWith('-') && !branch.includes('..')
            ? branch
            : 'main';
        const encodedBranchPath = safeBranch.split('/').map(encodeURIComponent).join('/');
        const tarCandidates = [
          `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/refs/heads/${encodedBranchPath}`,
          `https://codeload.github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}/tar.gz/${encodedBranchPath}`,
        ];

        let fetchedViaTar = false;
        const tarPath = path.join(tempDir, '.bf_repo.tar.gz');
        const MAX_TAR_BYTES = 120 * 1024 * 1024;
        setStage('extracting', `Downloading ${owner}/${repo} (${safeBranch})...`);

        try {
          let tarResp: globalThis.Response | null = null;
          for (const tarUrl of tarCandidates) {
            if (job.abortController.signal.aborted) throw new Error('Build cancelled.');
            const dlAbort = new AbortController();
            const onJobAbort = () => dlAbort.abort();
            job.abortController.signal.addEventListener('abort', onJobAbort, { once: true });
            const timer = setTimeout(() => dlAbort.abort(), 90000);
            try {
              const r = await fetch(tarUrl, {
                headers: { 'User-Agent': 'BloodForge' },
                signal: dlAbort.signal,
              });
              if (r.ok && r.body) {
                tarResp = r;
                break;
              }
              if (r.status !== 404) {
                pushLog('info', `Archive download returned HTTP ${r.status}; trying fallback...`);
                break;
              }
            } finally {
              clearTimeout(timer);
              job.abortController.signal.removeEventListener('abort', onJobAbort);
            }
          }

          if (tarResp && tarResp.body) {
            const ws = fs.createWriteStream(tarPath);
            let streamErrState: Error | null = null;
            const onStreamFatal = (err: Error) => {
              streamErrState = err;
            };
            ws.once('error', onStreamFatal);

            const waitForDrain = () =>
              new Promise<void>((resolve, reject) => {
                if (streamErrState) {
                  reject(streamErrState);
                  return;
                }
                const cleanupListeners = () => {
                  ws.off('drain', onDrain);
                  ws.off('error', onErr);
                };
                const onDrain = () => {
                  cleanupListeners();
                  resolve();
                };
                const onErr = (err: Error) => {
                  cleanupListeners();
                  reject(err);
                };
                ws.once('drain', onDrain);
                ws.once('error', onErr);
              });

            const finishWriteStream = () =>
              new Promise<void>((resolve, reject) => {
                if (streamErrState) {
                  reject(streamErrState);
                  return;
                }
                const cleanupListeners = () => {
                  ws.off('finish', onFinish);
                  ws.off('error', onErr);
                };
                const onFinish = () => {
                  cleanupListeners();
                  resolve();
                };
                const onErr = (err: Error) => {
                  cleanupListeners();
                  reject(err);
                };
                ws.once('finish', onFinish);
                ws.once('error', onErr);
                ws.end();
              });

            let downloadedBytes = 0;
            let lastProgressAt = Date.now();
            const reader = tarResp.body.getReader();
            try {
              while (true) {
                if (job.abortController.signal.aborted) {
                  await reader.cancel().catch(() => {});
                  throw new Error('Build cancelled.');
                }
                if (streamErrState) {
                  await reader.cancel().catch(() => {});
                  throw streamErrState;
                }
                const { done, value } = await reader.read();
                if (done) break;
                downloadedBytes += value.byteLength;
                if (downloadedBytes > MAX_TAR_BYTES) {
                  await reader.cancel().catch(() => {});
                  throw new Error('Repository archive exceeds the 120 MB download limit.');
                }
                if (!ws.write(value)) {
                  await waitForDrain();
                }
                const now = Date.now();
                if (now - lastProgressAt >= 2000) {
                  lastProgressAt = now;
                  pushLog('info', `Downloading repository archive... ${(downloadedBytes / (1024 * 1024)).toFixed(1)} MB`);
                }
              }
              await finishWriteStream();
            } catch (streamErr) {
              ws.destroy();
              throw streamErr;
            } finally {
              ws.off('error', onStreamFatal);
            }

            pushLog('info', `Downloaded ${(downloadedBytes / (1024 * 1024)).toFixed(2)} MB archive. Extracting...`);

            // Verify tar entry paths contain no traversal or absolute escapes before extracting
            const { stdout: entryList } = await execFileAsync('tar', ['-tzf', tarPath], {
              timeout: 30000,
              maxBuffer: 10 * 1024 * 1024,
            });
            for (const line of entryList.split('\n')) {
              const entry = line.trim();
              if (!entry) continue;
              if (entry.startsWith('/') || entry.split('/').includes('..')) {
                throw new Error('Repository archive contains an unsafe file path.');
              }
            }

            await execFileAsync(
              'tar',
              ['-xzf', tarPath, '-C', tempDir, '--strip-components=1', '--no-same-owner', '--no-same-permissions'],
              { timeout: 60000 },
            );
            fetchedViaTar = true;
          }
        } catch (tarErr) {
          if (job.abortController.signal.aborted) {
            throw new Error('Build cancelled.');
          }
          const msg = tarErr instanceof Error ? tarErr.message : 'archive fetch failed';
          if (/exceeds the 120 MB|unsafe file path/i.test(msg)) {
            throw tarErr;
          }
          pushLog('info', `Fast archive download failed (${msg}); falling back to shallow git clone...`);
          // Clear any partial extraction before fallback clone
          try {
            for (const name of fs.readdirSync(tempDir)) {
              fs.rmSync(path.join(tempDir, name), { recursive: true, force: true });
            }
          } catch {}
        } finally {
          fs.promises.rm(tarPath, { force: true }).catch(() => {});
        }

        if (!fetchedViaTar) {
          const cloneUrl = `https://github.com/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}.git`;
          setStage('extracting', `Cloning ${owner}/${repo} (${safeBranch}, shallow)...`);

          const cloneCode = await runCommandWithStream(
            'git',
            [
              '-c', 'core.symlinks=false',
              '-c', 'core.hooksPath=/dev/null',
              '-c', 'protocol.file.allow=never',
              '-c', 'protocol.http.allow=never',
              '-c', 'http.lowSpeedLimit=1024',
              '-c', 'http.lowSpeedTime=45',
              'clone',
              '--depth=1',
              '--single-branch',
              '--no-tags',
              '--branch', safeBranch,
              '--',
              cloneUrl,
              '.',
            ],
            tempDir,
            300000,
            (level, text) => pushLog(level, text),
            { GIT_TERMINAL_PROMPT: '0' },
            job.abortController.signal,
            'Cloning repository',
          );

          if (job.abortController.signal.aborted) {
            throw new Error('Build cancelled.');
          }
          if (cloneCode !== 0) {
            throw new Error(`Could not clone ${owner}/${repo} (branch "${safeBranch}"). Confirm the repository is public and try again.`);
          }

          // Remove git metadata immediately after clone
          fs.rmSync(path.join(tempDir, '.git'), { recursive: true, force: true });
        }

        // Bound extracted workspace size safely (250 MB cap)
        let fileCount = 0;
        let totalSize = 0;
        const countStack = [tempDir];
        while (countStack.length > 0) {
          const cur = countStack.pop()!;
          let entries: fs.Dirent[] = [];
          try {
            entries = fs.readdirSync(cur, { withFileTypes: true });
          } catch {
            continue;
          }
          for (const e of entries) {
            if (e.isSymbolicLink()) {
              try { fs.unlinkSync(path.join(cur, e.name)); } catch {}
              continue;
            }
            const full = path.join(cur, e.name);
            if (e.isDirectory()) {
              countStack.push(full);
            } else if (e.isFile()) {
              try {
                totalSize += fs.statSync(full).size;
                fileCount += 1;
                if (fileCount % 100 === 0) {
                  await new Promise<void>((r) => setImmediate(r));
                }
              } catch {}
            }
          }
        }

        if (totalSize > 250 * 1024 * 1024) {
          throw new Error(`Repository source exceeds the 250 MB workspace build limit (${(totalSize / (1024 * 1024)).toFixed(1)} MB).`);
        }

        pushLog('info', `Cloned ${fileCount} files (${(totalSize / (1024 * 1024)).toFixed(2)} MB).`);
      }

      // Determine if prebuilt output already exists or needs dependency install + build
      const findPrebuilt = (): string | null => {
        const staticCandidates = [
          'dist',
          'build',
          'out',
          '.output/public',
          'excalidraw-app/build',
          'apps/web/dist',
          'apps/web/build',
          'packages/app/dist',
          'packages/web/dist',
        ];
        for (const candidate of staticCandidates) {
          const idx = path.join(tempDir!, candidate, 'index.html');
          if (fs.existsSync(idx)) return candidate;
        }
        // Safe 1-level fallback scan for monorepo app output folders (e.g. my-app/dist/index.html)
        try {
          for (const entry of fs.readdirSync(tempDir!, { withFileTypes: true })) {
            if (!entry.isDirectory() || entry.name === 'node_modules' || entry.name.startsWith('.')) continue;
            for (const outSub of ['dist', 'build', 'out']) {
              const rel = `${entry.name}/${outSub}`;
              if (fs.existsSync(path.join(tempDir!, rel, 'index.html'))) return rel;
            }
          }
        } catch {
          // ignore read errors
        }
        return null;
      };

      let outputDirRel = findPrebuilt();
      const pkgPath = path.join(tempDir, 'package.json');
      let pkgJson: Record<string, unknown> | null = null;
      if (fs.existsSync(pkgPath)) {
        try {
          pkgJson = JSON.parse(fs.readFileSync(pkgPath, 'utf-8')) as Record<string, unknown>;
        } catch {
          pkgJson = null;
        }
      }
      const buildScript =
        pkgJson && typeof (pkgJson.scripts as Record<string, unknown> | undefined)?.build === 'string'
          ? String((pkgJson.scripts as Record<string, unknown>).build).trim()
          : null;

      if (!outputDirRel && buildScript) {
        const basePath = process.env.PATH || '/usr/local/bin:/usr/bin:/bin';
        const rootBinPath = path.join(tempDir, 'node_modules', '.bin');

        // Detect monorepo delegation pattern: pnpm --dir <subDir> [run] <script>
        const pnpmDirMatch = /^pnpm\s+(?:--dir|-C)\s+([A-Za-z0-9._/-]+)\s+(?:run\s+)?([A-Za-z0-9:._-]+)$/.exec(buildScript);
        let buildCwd = tempDir;
        const buildCmd = 'bun';
        let buildArgs = ['run', 'build'];
        let targetBinPath = rootBinPath;

        if (pnpmDirMatch) {
          const candidateSub = pnpmDirMatch[1];
          const candidateScript = pnpmDirMatch[2];
          const resolvedSub = path.resolve(tempDir, candidateSub);
          const tempResolved = path.resolve(tempDir) + path.sep;
          if (resolvedSub.startsWith(tempResolved) && fs.existsSync(path.join(resolvedSub, 'package.json'))) {
            buildCwd = resolvedSub;
            buildArgs = ['run', candidateScript];
            targetBinPath = `${path.join(resolvedSub, 'node_modules', '.bin')}${path.delimiter}${rootBinPath}`;
            pushLog(
              'info',
              `Detected pnpm monorepo target: running "${candidateScript}" inside ${candidateSub}/ using bun.`,
            );
          }
        }

        const bunCacheDir = path.join(tempDir, '.bf-bun-cache');
        const npmCacheDir = path.join(tempDir, '.bf-npm-cache');
        setStage('installing', 'Installing dependencies safely (--ignore-scripts)...');
        const installCode = await runCommandWithStream(
          'bun',
          ['install', '--ignore-scripts', '--no-progress', '--prefer-offline', '--network-concurrency=8'],
          tempDir,
          240000,
          (level, text) => pushLog(level, text),
          {
            NODE_ENV: 'development',
            NODE_OPTIONS: '--max-old-space-size=1024',
            UV_THREADPOOL_SIZE: '2',
            BUN_INSTALL_CACHE_DIR: bunCacheDir,
            PATH: `${rootBinPath}${path.delimiter}${basePath}`,
          },
          job.abortController.signal,
          'Installing dependencies',
        );
        // Immediately reclaim tmpfs RAM used by Bun's tarball cache before running Vite/bundler.
        await fs.promises.rm(bunCacheDir, { recursive: true, force: true }).catch(() => {});
        if (job.abortController.signal.aborted) {
          throw new Error('Build cancelled.');
        }
        if (installCode !== 0) {
          // Remove partial node_modules before falling back so we do not double disk/memory usage.
          await fs.promises.rm(path.join(tempDir, 'node_modules'), { recursive: true, force: true }).catch(() => {});
          const hasYarnLock = fs.existsSync(path.join(tempDir, 'yarn.lock'));
          const hasPkgLock = fs.existsSync(path.join(tempDir, 'package-lock.json'));
          const fallbackCmd = hasYarnLock && !hasPkgLock ? 'yarn' : 'npm';
          const fallbackArgs =
            fallbackCmd === 'yarn'
              ? ['install', '--ignore-scripts', '--non-interactive', '--network-concurrency', '6']
              : ['install', '--ignore-scripts', '--no-audit', '--no-fund', '--legacy-peer-deps', '--maxsockets=6'];
          pushLog(
            'info',
            `bun install exited with code ${installCode}; retrying with ${fallbackCmd} (--ignore-scripts)...`,
          );
          await runCommandWithStream(
            fallbackCmd,
            fallbackArgs,
            tempDir,
            240000,
            (level, text) => pushLog(level, text),
            {
              NODE_ENV: 'development',
              NODE_OPTIONS: '--max-old-space-size=1024',
              UV_THREADPOOL_SIZE: '2',
              npm_config_cache: npmCacheDir,
              PATH: `${rootBinPath}${path.delimiter}${basePath}`,
            },
            job.abortController.signal,
            `Installing with ${fallbackCmd}`,
          );
          await fs.promises.rm(npmCacheDir, { recursive: true, force: true }).catch(() => {});
          if (job.abortController.signal.aborted) {
            throw new Error('Build cancelled.');
          }
        }

        // Create a temporary, shell-safe pnpm shim inside tempDir/.bf-bin so nested calls like
        // "pnpm build:app && pnpm build:version" delegate to bun without triggering corepack pnpm
        // to re-download all packages into tmpfs RAM.
        const shimDir = path.join(tempDir, '.bf-bin');
        fs.mkdirSync(shimDir, { recursive: true });
        fs.writeFileSync(path.join(shimDir, 'package.json'), '{"type":"commonjs"}');
        const pnpmShimCode = `#!/usr/bin/env node
const { spawnSync } = require('node:child_process');
const path = require('node:path');
let args = process.argv.slice(2);
let cwd = process.cwd();
const root = process.env.BF_BUILD_ROOT ? path.resolve(process.env.BF_BUILD_ROOT) : cwd;
if ((args[0] === '--dir' || args[0] === '-C') && args[1]) {
  const candidate = path.resolve(cwd, args[1]);
  if (candidate === root || candidate.startsWith(root + path.sep)) {
    cwd = candidate;
    args = args.slice(2);
  } else {
    console.error('[BloodForge shim] Blocked path outside build workspace.');
    process.exit(1);
  }
}
if (args.length === 0) process.exit(0);
const cmd = args[0];
if (cmd === 'install' || cmd === 'i' || cmd === 'add' || cmd === 'ci') {
  console.error('[BloodForge shim] Skipping nested pnpm ' + cmd + ' during build.');
  process.exit(0);
}
const bin = cmd === 'exec' ? 'bunx' : 'bun';
const runArgs = cmd === 'exec' ? args.slice(1) : cmd === 'run' ? ['run', ...args.slice(1)] : ['run', ...args];
const res = spawnSync(bin, runArgs, { cwd, stdio: 'inherit', shell: false });
if (res.error) {
  console.error(res.error.message);
  process.exit(127);
}
process.exit(res.status ?? 1);
`;
        fs.writeFileSync(path.join(shimDir, 'pnpm'), pnpmShimCode, { mode: 0o755 });

        setStage('building', `Running build script: ${buildScript.slice(0, 80)}`);
        let recentErrors: string[] = [];
        let sawSassInitCompilerError = false;
        let sawJsHeapOom = false;
        const captureLine = (level: 'stdout' | 'stderr' | 'info', text: string) => {
          if (/sass\.initAsyncCompiler is not a function/i.test(text)) {
            sawSassInitCompilerError = true;
          }
          if (/JavaScript heap out of memory/i.test(text)) {
            sawJsHeapOom = true;
          }
          const trimmed = text.trim();
          const isStackFrame = /^\s+at\s+/.test(text) || /^\d+:\s+0x[0-9a-f]+\b/i.test(trimmed);
          const isWrapperExit = /^error:\s+script\s+["'][^"']+["']\s+exited with code/i.test(trimmed);
          if (!isStackFrame && !isWrapperExit && (level === 'stderr' || /not found|error|failed|cannot find/i.test(text))) {
            recentErrors.push(text.slice(0, 180));
            if (recentErrors.length > 3) recentErrors.shift();
          }
          pushLog(level, text);
        };

        // Optimize Vite configs strictly inside tempDir for constrained cloud builds:
        // 1) Disable sourcemaps (not needed for preview/EXE/APK; cuts Rollup heap usage dramatically).
        // 2) If Bun hoisted sass < 1.79 (no initAsyncCompiler()), switch modern-compiler -> modern upfront.
        const workspaceRoot = tempDir;
        const patchViteConfigs = (opts: { disableSourcemaps: boolean; downgradeSassCompiler: boolean }): number => {
          const configNames = [
            'vite.config.ts',
            'vite.config.mts',
            'vite.config.js',
            'vite.config.mjs',
            'vite.config.cts',
            'vite.config.cjs',
          ];
          const searchDirs = buildCwd === workspaceRoot ? [workspaceRoot] : [buildCwd, workspaceRoot];
          const tempResolved = path.resolve(workspaceRoot) + path.sep;
          let patchedCount = 0;
          for (const dir of searchDirs) {
            for (const name of configNames) {
              const cfgPath = path.resolve(dir, name);
              if (!cfgPath.startsWith(tempResolved) || !fs.existsSync(cfgPath)) continue;
              const src = fs.readFileSync(cfgPath, 'utf-8');
              let next = src;
              if (opts.disableSourcemaps) {
                next = next.replace(/(\bsourcemap\s*:\s*)true\b/g, '$1false');
              }
              if (opts.downgradeSassCompiler) {
                next = next.replace(/(api\s*:\s*)(["'])modern-compiler\2/g, '$1$2modern$2');
              }
              if (next !== src) {
                fs.writeFileSync(cfgPath, next, 'utf-8');
                patchedCount += 1;
              }
            }
          }
          return patchedCount;
        };

        let hoistedSassLacksCompilerApi = false;
        try {
          const sassPkgPath = path.join(tempDir, 'node_modules', 'sass', 'package.json');
          if (fs.existsSync(sassPkgPath)) {
            const sassPkg = JSON.parse(fs.readFileSync(sassPkgPath, 'utf-8')) as { version?: string };
            const m = /^(\d+)\.(\d+)/.exec(String(sassPkg.version || ''));
            if (m && (Number(m[1]) < 1 || (Number(m[1]) === 1 && Number(m[2]) < 79))) {
              hoistedSassLacksCompilerApi = true;
            }
          }
        } catch {
          // ignore unreadable package.json
        }

        const prePatched = patchViteConfigs({
          disableSourcemaps: true,
          downgradeSassCompiler: hoistedSassLacksCompilerApi,
        });
        if (prePatched > 0) {
          pushLog(
            'info',
            hoistedSassLacksCompilerApi
              ? 'Optimized Vite config for cloud build (disabled sourcemaps and switched sass API to "modern" for hoisted sass <1.79).'
              : 'Optimized Vite config for cloud build (disabled sourcemaps to reduce memory usage).',
          );
        }

        const buildEnv: Record<string, string> = {
          NODE_ENV: 'production',
          NODE_OPTIONS: '--max-old-space-size=1280',
          GENERATE_SOURCEMAP: 'false',
          UV_THREADPOOL_SIZE: '2',
          RAYON_NUM_THREADS: '2',
          BF_BUILD_ROOT: path.resolve(tempDir),
          npm_config_verify_deps_before_run: 'false',
          COREPACK_ENABLE_STRICT: '0',
          PATH: `${shimDir}${path.delimiter}${targetBinPath}${path.delimiter}${basePath}`,
        };

        let buildCode = await runCommandWithStream(
          buildCmd,
          buildArgs,
          buildCwd,
          180000,
          captureLine,
          buildEnv,
          job.abortController.signal,
          'Compiling bundle',
        );

        // Fallback retry if sass.initAsyncCompiler was still triggered from a nested/other config.
        if (!job.abortController.signal.aborted && buildCode !== 0 && sawSassInitCompilerError) {
          const patchedCount = patchViteConfigs({
            disableSourcemaps: true,
            downgradeSassCompiler: true,
          });
          if (patchedCount > 0) {
            pushLog(
              'info',
              'Detected older hoisted sass without initAsyncCompiler(); retrying Vite build with api: "modern"...',
            );
            recentErrors = [];
            sawSassInitCompilerError = false;
            sawJsHeapOom = false;
            buildCode = await runCommandWithStream(
              buildCmd,
              buildArgs,
              buildCwd,
              180000,
              captureLine,
              buildEnv,
              job.abortController.signal,
              'Compiling bundle (modern sass API)',
            );
          }
        }

        if (job.abortController.signal.aborted) {
          throw new Error('Build cancelled.');
        }

        if (buildCode !== 0) {
          if (sawJsHeapOom) {
            throw new Error(
              'Build ran out of JavaScript heap memory while bundling this project. Try building locally and uploading the prebuilt dist/ or build/ ZIP.',
            );
          }
          const tail = recentErrors.length > 0 ? ` — ${recentErrors.join(' | ')}` : '';
          const hint =
            buildCode === 127
              ? ' (a required CLI command was not found; check the logs above).'
              : '. Inspect the logs above for details.';
          throw new Error(`Build exited with status ${buildCode}${hint}${tail}`);
        }

        outputDirRel = findPrebuilt();
        if (!outputDirRel) {
          throw new Error('Build succeeded, but no dist/, build/, or out/ index.html was produced.');
        }
      } else if (!outputDirRel && fs.existsSync(path.join(tempDir, 'index.html'))) {
        const rootHtml = fs.readFileSync(path.join(tempDir, 'index.html'), 'utf-8');
        if (/src\s*=\s*["'][^"']*\.(tsx|ts|jsx)["']/i.test(rootHtml)) {
          throw new Error('No build script found in package.json for this TypeScript/React source archive.');
        }
        outputDirRel = '.';
        pushLog('info', 'Detected static HTML app; skipping compile step.');
      } else if (!outputDirRel) {
        throw new Error('No web app entrypoint (index.html or package.json build script) was found in this repository.');
      } else {
        pushLog('info', `Using prebuilt output folder: ${outputDirRel}/`);
      }

      setStage('packaging', 'Storing compiled app bundle for live preview and multi-format export...');
      const fullOutDir = outputDirRel === '.' ? tempDir : path.join(tempDir, outputDirRel);
      const { files: builtFiles, skippedCount } = collectOutputFiles(fullOutDir);
      if (skippedCount > 0) {
        pushLog(
          'info',
          `Skipped ${skippedCount} oversized/extra asset file(s) beyond the 64 MB / 1200-file preview cap.`,
        );
      }
      if (!builtFiles.has('index.html')) {
        throw new Error(`No index.html found in built output (${outputDirRel}).`);
      }

      const serverBundled = await tryBundleRepoServer(tempDir, pushLog);
      const aiRequirements = scanWorkspaceAiRequirements(tempDir, pkgJson);
      if (aiRequirements.usesAi) {
        const providerNames = aiRequirements.providers.map((p) => p.name).join(', ');
        const keyNames = aiRequirements.detectedEnvVars.join(', ');
        pushLog(
          'info',
          `Detected AI Model API integration (${providerNames || 'AI SDK'}). Desktop executables read ${keyNames || 'API keys'} from a local .env next to the .exe or ~/.bloodforge/.env.`,
        );
      }

      let totalBytes = 0;
      for (const buf of builtFiles.values()) totalBytes += buf.length;

      prunePreviewSessions();
      const previewId = crypto.randomUUID();
      previewSessions.set(previewId, {
        id: previewId,
        createdAt: Date.now(),
        expiresAt: Date.now() + PREVIEW_TTL_MS,
        webRoot: outputDirRel === '.' ? '' : `${outputDirRel}/`,
        isStaticRunnable: true,
        isSourceOnlyVite: false,
        files: builtFiles,
        serverBundle: serverBundled?.bundle,
        serverEntry: serverBundled?.entry,
        serverRuntimeAssets: serverBundled?.runtimeAssets,
        aiRequirements,
      });

      const durationMs = Date.now() - startedAt;
      pushLog(
        'success',
        `Build complete: ${builtFiles.size} files (${(totalBytes / 1024).toFixed(1)} KB) in ${(durationMs / 1000).toFixed(1)}s.${serverBundled ? ' Full-stack backend included.' : ''}`,
      );
      job.result = {
        previewId,
        previewUrl: `/preview/${previewId}/index.html`,
        fileCount: builtFiles.size,
        totalBytes,
        buildDurationMs: durationMs,
        builtDir: outputDirRel,
        hasFullStackBackend: Boolean(serverBundled),
        aiRequirements,
      };
      job.stage = 'ready';
      job.status = 'ready';
      job.finishedAt = Date.now();
    } catch (err) {
      const message = job.abortController.signal.aborted
        ? 'Build cancelled.'
        : err instanceof Error
          ? err.message
          : 'Unexpected build error.';
      pushLog('error', message);
      job.error = message;
      job.stage = 'failed';
      job.status = 'failed';
      job.finishedAt = Date.now();
    } finally {
      activeAppBuilds = Math.max(0, activeAppBuilds - 1);
      if (tempDir) {
        const d = tempDir;
        tempDir = null;
        fs.promises.rm(d, { recursive: true, force: true }).catch(() => {});
      }
    }
  })();

  res.status(202).json({
    jobId,
    status: job.status,
    stage: job.stage,
  });
});

app.get('/api/build-app/status/:jobId', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
  if (!UUID_REGEX.test(jobId)) {
    res.status(404).json({ error: 'Build job not found.' });
    return;
  }
  const job = buildJobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Build job not found or expired.' });
    return;
  }
  const rawSince = Number(req.query.since ?? 0);
  const since = Number.isFinite(rawSince) && rawSince > 0 ? Math.floor(rawSince) : 0;
  const logs = job.logs.filter((entry) => entry.id > since);
  const elapsedMs = (job.finishedAt ?? Date.now()) - job.startedAt;

  res.json({
    jobId: job.id,
    status: job.status,
    stage: job.stage,
    elapsedMs,
    lastLogId: job.nextLogId - 1,
    logs,
    result: job.result,
    error: job.error,
  });
});

app.post('/api/build-app/cancel/:jobId', (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const jobId = typeof req.params.jobId === 'string' ? req.params.jobId : '';
  if (!UUID_REGEX.test(jobId)) {
    res.status(404).json({ error: 'Build job not found.' });
    return;
  }
  const job = buildJobs.get(jobId);
  if (!job) {
    res.status(404).json({ error: 'Build job not found or expired.' });
    return;
  }
  if (job.status === 'running') {
    job.abortController.abort();
  }
  res.json({ ok: true, status: job.status });
});

app.post('/api/export/prepare', async (req: Request, res: Response) => {
  const target = typeof req.body?.target === 'string' ? req.body.target : 'win-x64-exe';
  const rawPkg = typeof req.body?.packageName === 'string' ? req.body.packageName : 'blood-desktop-app';
  const safePkg =
    rawPkg
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'blood-desktop-app';
  const appTitle =
    typeof req.body?.appTitle === 'string' && req.body.appTitle.trim()
      ? req.body.appTitle.trim().slice(0, 80)
      : safePkg;
  const width = Number(req.body?.width) || 1280;
  const height = Number(req.body?.height) || 820;
  const appUrl = isSafeHttpUrl(req.body?.appUrl);
  const repoUrl = isSafeHttpUrl(req.body?.repoUrl) || 'https://github.com';
  const previewSessionId =
    typeof req.body?.previewSessionId === 'string' && UUID_REGEX.test(req.body.previewSessionId)
      ? req.body.previewSessionId
      : null;

  const session =
    previewSessionId && previewSessions.get(previewSessionId)
      ? previewSessions.get(previewSessionId)!
      : null;
  const hasEmbeddedAssets = Boolean(session && session.expiresAt > Date.now() && session.files.size > 0);

  const respondArtifact = (art: ExportArtifact) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      downloadId: art.id,
      fileName: art.fileName,
      size: art.size,
      mimeType: art.mimeType,
      expiresAt: art.expiresAt,
    });
  };

  if (target === 'web-dist' || target === 'pwa-zip') {
    if (!hasEmbeddedAssets || !session) {
      res.status(400).json({ error: 'Build the app first so we can export the compiled web bundle.' });
      return;
    }
    let tempDir: string | null = null;
    try {
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-export-'));
      const zip = new JSZip();
      for (const [relPath, buf] of session.files.entries()) {
        if (target === 'pwa-zip' && relPath === 'index.html') {
          let html = buf.toString('utf-8');
          if (!html.includes('manifest.webmanifest')) {
            html = html.replace(
              '</head>',
              '  <link rel="manifest" href="./manifest.webmanifest" />\n  <script>if("serviceWorker" in navigator){navigator.serviceWorker.register("./sw.js").catch(()=>{});}</script>\n</head>',
            );
          }
          zip.file(relPath, html);
        } else {
          zip.file(relPath, buf);
        }
      }
      if (target === 'pwa-zip') {
        const manifest = {
          name: appTitle,
          short_name: appTitle.slice(0, 20),
          start_url: './index.html',
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: '#9f1239',
        };
        const swCode = `const CACHE = "${safePkg}-v1";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./index.html"])));
  self.skipWaiting();
});
self.addEventListener("fetch", (e) => {
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
`;
        zip.file('manifest.webmanifest', JSON.stringify(manifest, null, 2));
        zip.file('sw.js', swCode);
      }
      const fileName = target === 'pwa-zip' ? `${safePkg}-pwa.zip` : `${safePkg}-web-dist.zip`;
      const outPath = path.join(tempDir, fileName);
      const buffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });
      fs.writeFileSync(outPath, buffer);
      const art = storeExportArtifact({
        dir: tempDir,
        filePath: outPath,
        fileName,
        mimeType: 'application/zip',
        size: buffer.length,
      });
      tempDir = null;
      respondArtifact(art);
    } catch {
      if (tempDir) fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      res.status(500).json({ error: 'Failed to generate web bundle archive.' });
    }
    return;
  }

  if (target === 'android-apk') {
    let tempDir: string | null = null;
    try {
      const forwardReq = req;
      const captured = await new Promise<{ status: number; buffer?: Buffer; error?: string; fileName?: string }>((resolve) => {
        const chunks: Buffer[] = [];
        let status = 200;
        let fileName = `${safePkg}-android-apk.zip`;
        const mockRes = {
          status(code: number) {
            status = code;
            return mockRes;
          },
          setHeader(name: string, val: string) {
            if (name.toLowerCase() === 'content-disposition') {
              const m = /filename="([^"]+)"/i.exec(val);
              if (m?.[1]) fileName = m[1];
            }
            return mockRes;
          },
          json(obj: { error?: string }) {
            resolve({ status, error: obj?.error || 'Failed to generate Android APK project archive.' });
            return mockRes;
          },
          send(data: Buffer | string) {
            if (Buffer.isBuffer(data)) chunks.push(data);
            else chunks.push(Buffer.from(data));
            resolve({ status, buffer: Buffer.concat(chunks), fileName });
            return mockRes;
          },
        } as unknown as Response;
        void forwardToLegacyAndroidExport(forwardReq, mockRes);
      });
      if (!captured.buffer || captured.status >= 400) {
        res.status(captured.status >= 400 ? captured.status : 500).json({
          error: captured.error || 'Failed to generate Android APK project archive.',
        });
        return;
      }
      tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-export-'));
      const fileName = safeDownloadFileName(captured.fileName || `${safePkg}-android-apk.zip`);
      const outPath = path.join(tempDir, fileName);
      fs.writeFileSync(outPath, captured.buffer);
      const art = storeExportArtifact({
        dir: tempDir,
        filePath: outPath,
        fileName,
        mimeType: 'application/zip',
        size: captured.buffer.length,
      });
      tempDir = null;
      respondArtifact(art);
    } catch {
      if (tempDir) fs.promises.rm(tempDir, { recursive: true, force: true }).catch(() => {});
      res.status(500).json({ error: 'Failed to generate Android APK project archive.' });
    }
    return;
  }

  const targetMap: Record<
    string,
    { bunTarget: string; outName: string; hideConsole: boolean; portable: boolean; wrapZip: boolean }
  > = {
    'win-x64-exe': { bunTarget: 'bun-windows-x64', outName: `${safePkg}-x64.exe`, hideConsole: true, portable: false, wrapZip: false },
    'win-x64-portable': { bunTarget: 'bun-windows-x64', outName: `${safePkg}-portable-x64.exe`, hideConsole: true, portable: true, wrapZip: true },
    'linux-x64': { bunTarget: 'bun-linux-x64', outName: `${safePkg}-linux-x64`, hideConsole: false, portable: true, wrapZip: true },
    'macos-arm64': { bunTarget: 'bun-darwin-arm64', outName: `${safePkg}-macos-arm64`, hideConsole: false, portable: true, wrapZip: true },
    'macos-x64': { bunTarget: 'bun-darwin-x64', outName: `${safePkg}-macos-x64`, hideConsole: false, portable: true, wrapZip: true },
  };

  const spec = targetMap[target];
  if (!spec) {
    res.status(400).json({ error: 'Unsupported export target.' });
    return;
  }

  if (activeExeBuilds >= MAX_CONCURRENT_EXE_BUILDS) {
    res.status(429).json({
      error: 'Another desktop executable build is running right now. Please try again in a few seconds.',
    });
    return;
  }

  pruneExportArtifacts(160 * 1024 * 1024);
  activeExeBuilds += 1;
  let tempDir: string | null = null;
  const cleanup = () => {
    if (tempDir) {
      const dir = tempDir;
      tempDir = null;
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-export-'));
    const outPath = path.join(tempDir, spec.outName);
    const launcherPath = path.join(tempDir, 'launcher.ts');
    const assetsPath = path.join(tempDir, 'embedded_assets.json');

    if (hasEmbeddedAssets && session) {
      const assetsObj: Record<string, { mime: string; b64: string }> = {};
      for (const [relPath, buf] of session.files.entries()) {
        assetsObj[relPath] = {
          mime: guessMimeType(relPath),
          b64: buf.toString('base64'),
        };
      }
      fs.writeFileSync(assetsPath, JSON.stringify(assetsObj));
    }

    const hasServerBundle = Boolean(session?.serverBundle && session.serverBundle.length > 0);
    const serverBundlePath = path.join(tempDir, 'server_bundle.js');
    if (hasServerBundle && session?.serverBundle) {
      fs.writeFileSync(serverBundlePath, session.serverBundle);
    }

    const hasRuntimeAssets = Boolean(
      hasServerBundle && session?.serverRuntimeAssets && session.serverRuntimeAssets.size > 0,
    );
    const runtimeAssetsPath = path.join(tempDir, 'embedded_runtime.json');
    if (hasRuntimeAssets && session?.serverRuntimeAssets) {
      const rtObj: Record<string, string> = {};
      for (const [relPath, buf] of session.serverRuntimeAssets.entries()) {
        rtObj[relPath] = buf.toString('base64');
      }
      fs.writeFileSync(runtimeAssetsPath, JSON.stringify(rtObj));
    }

    const launcherCode = buildWindowsLauncherCode({
      appTitle,
      packageName: safePkg,
      width,
      height,
      portable: spec.portable,
      appUrl,
      repoUrl,
      hasEmbeddedAssets,
      hasServerBundle,
      hasRuntimeAssets,
      aiEnvVars: session?.aiRequirements?.detectedEnvVars,
      envExampleContent: session?.aiRequirements?.envExampleContent,
    });
    fs.writeFileSync(launcherPath, launcherCode, 'utf-8');

    if (hasServerBundle) writeDevToolStubs(tempDir);

    const compileArgs = ['build', '--compile', `--target=${spec.bunTarget}`];
    if (spec.hideConsole) compileArgs.push('--windows-hide-console');
    compileArgs.push(launcherPath, '--outfile', outPath);

    await execFileAsync('bun', compileArgs, { cwd: tempDir, timeout: 180000 });

    // Free intermediate source/assets from RAM-backed tmpfs immediately
    fs.promises.rm(assetsPath, { force: true }).catch(() => {});
    fs.promises.rm(runtimeAssetsPath, { force: true }).catch(() => {});
    fs.promises.rm(serverBundlePath, { force: true }).catch(() => {});
    fs.promises.rm(launcherPath, { force: true }).catch(() => {});

    if (!fs.existsSync(outPath)) {
      throw new Error('Compiler did not produce executable output.');
    }

    if (spec.wrapZip) {
      const zipName = `${spec.outName}.zip`;
      const zipPath = path.join(tempDir, zipName);
      const zip = new JSZip();
      const folder = zip.folder(safePkg);
      if (!folder) throw new Error('Could not initialize archive.');
      folder.file(spec.outName, fs.createReadStream(outPath), { unixPermissions: '755' });
      folder.folder('data');
      const envEx = session?.aiRequirements?.envExampleContent;
      if (envEx) {
        folder.file('.env.example', `${envEx}\n`);
      }
      folder.file(
        'README.txt',
        `${appTitle} (${target})\n\nRun ./${spec.outName} to launch your desktop app.\n${spec.portable ? 'Local settings are stored inside the data/ folder.\n' : ''}${envEx ? '\nAI & API Keys: Rename .env.example to .env next to the executable (or place .env in ~/.bloodforge/.env) and fill in your API keys.\n' : ''}`,
      );

      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(zipPath);
        const nodeStream = zip.generateNodeStream({
          type: 'nodebuffer',
          streamFiles: true,
          compression: 'DEFLATE',
          compressionOptions: { level: 3 },
        });
        ws.on('finish', resolve);
        ws.on('error', reject);
        nodeStream.on('error', reject);
        nodeStream.pipe(ws);
      });

      fs.promises.rm(outPath, { force: true }).catch(() => {});
      const stat = fs.statSync(zipPath);
      const art = storeExportArtifact({
        dir: tempDir,
        filePath: zipPath,
        fileName: zipName,
        mimeType: 'application/zip',
        size: stat.size,
      });
      tempDir = null;
      respondArtifact(art);
    } else {
      const stat = fs.statSync(outPath);
      const art = storeExportArtifact({
        dir: tempDir,
        filePath: outPath,
        fileName: spec.outName,
        mimeType: 'application/vnd.microsoft.portable-executable',
        size: stat.size,
      });
      tempDir = null;
      respondArtifact(art);
    }
  } catch (err) {
    cleanup();
    const rawMsg = err instanceof Error ? err.message : 'Export compilation failed.';
    const isOom = /SIGKILL|137|out of memory|ENOMEM/i.test(rawMsg);
    const message = isOom
      ? 'The build server ran out of memory while compiling this large executable. Try a smaller bundle or export Static Web / Portable.'
      : rawMsg.slice(0, 220);
    res.status(500).json({ error: `Export failed for ${target}: ${message}` });
  } finally {
    activeExeBuilds = Math.max(0, activeExeBuilds - 1);
  }
});

app.head('/api/export/file/:downloadId', (req: Request, res: Response) => {
  const downloadId = req.params.downloadId;
  if (!UUID_REGEX.test(downloadId)) {
    res.status(404).end();
    return;
  }
  const art = exportArtifacts.get(downloadId);
  if (!art || art.expiresAt <= Date.now() || !fs.existsSync(art.filePath)) {
    deleteExportArtifact(downloadId);
    res.status(404).end();
    return;
  }
  res.setHeader('Content-Type', art.mimeType);
  res.setHeader('Content-Length', String(art.size));
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', `attachment; filename="${art.fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.status(200).end();
});

app.get('/api/export/file/:downloadId', (req: Request, res: Response) => {
  const downloadId = req.params.downloadId;
  if (!UUID_REGEX.test(downloadId)) {
    res.status(404).json({ error: 'Download not found or expired.' });
    return;
  }
  const art = exportArtifacts.get(downloadId);
  if (!art || art.expiresAt <= Date.now() || !fs.existsSync(art.filePath)) {
    deleteExportArtifact(downloadId);
    res.status(404).json({ error: 'Download expired. Please click Export again.' });
    return;
  }
  const resolvedDir = path.resolve(art.dir) + path.sep;
  const resolvedFile = path.resolve(art.filePath);
  if (!resolvedFile.startsWith(resolvedDir)) {
    deleteExportArtifact(downloadId);
    res.status(404).json({ error: 'Invalid download path.' });
    return;
  }

  const stat = fs.statSync(resolvedFile);
  res.setHeader('Content-Type', art.mimeType);
  res.setHeader('Accept-Ranges', 'bytes');
  res.setHeader('Content-Disposition', `attachment; filename="${art.fileName}"`);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');

  const rangeHeader = typeof req.headers.range === 'string' ? req.headers.range : '';
  if (rangeHeader) {
    const match = /^bytes=(\d+)-(\d*)$/.exec(rangeHeader.trim());
    if (!match) {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      res.status(416).end();
      return;
    }
    const start = Number(match[1]);
    const end = match[2] ? Math.min(Number(match[2]), stat.size - 1) : stat.size - 1;
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= stat.size || end < start) {
      res.setHeader('Content-Range', `bytes */${stat.size}`);
      res.status(416).end();
      return;
    }
    const chunkLength = end - start + 1;
    res.status(206);
    res.setHeader('Content-Range', `bytes ${start}-${end}/${stat.size}`);
    res.setHeader('Content-Length', String(chunkLength));
    const stream = fs.createReadStream(resolvedFile, { start, end });
    stream.on('error', () => {
      if (!res.headersSent) res.status(500).end();
      else res.destroy();
    });
    stream.pipe(res);
    return;
  }

  if (stat.size <= DIRECT_CONTENT_LENGTH_LIMIT) {
    res.setHeader('Content-Length', String(stat.size));
  }
  const stream = fs.createReadStream(resolvedFile);
  stream.on('error', () => {
    if (!res.headersSent) res.status(500).end();
    else res.destroy();
  });
  stream.pipe(res);
});

app.delete('/api/export/file/:downloadId', (req: Request, res: Response) => {
  const downloadId = req.params.downloadId;
  if (!UUID_REGEX.test(downloadId)) {
    res.status(404).json({ error: 'Download not found.' });
    return;
  }
  deleteExportArtifact(downloadId);
  res.json({ ok: true });
});

async function forwardToLegacyAndroidExport(req: Request, res: Response) {
  const payload = { ...(req.body ?? {}), target: 'android-apk' };
  const fakeReq = { body: payload } as Request;
  await handleExportPost(fakeReq, res);
}

app.post('/api/export', (req: Request, res: Response) => {
  void handleExportPost(req, res);
});

async function handleExportPost(req: Request, res: Response) {
  const target = typeof req.body?.target === 'string' ? req.body.target : 'win-x64-exe';
  const rawPkg = typeof req.body?.packageName === 'string' ? req.body.packageName : 'blood-desktop-app';
  const safePkg =
    rawPkg
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'blood-desktop-app';
  const appTitle =
    typeof req.body?.appTitle === 'string' && req.body.appTitle.trim()
      ? req.body.appTitle.trim().slice(0, 80)
      : safePkg;
  const width = Number(req.body?.width) || 1280;
  const height = Number(req.body?.height) || 820;
  const appUrl = isSafeHttpUrl(req.body?.appUrl);
  const repoUrl = isSafeHttpUrl(req.body?.repoUrl) || 'https://github.com';
  const previewSessionId =
    typeof req.body?.previewSessionId === 'string' && UUID_REGEX.test(req.body.previewSessionId)
      ? req.body.previewSessionId
      : null;

  const session =
    previewSessionId && previewSessions.get(previewSessionId)
      ? previewSessions.get(previewSessionId)!
      : null;
  const hasEmbeddedAssets = Boolean(session && session.expiresAt > Date.now() && session.files.size > 0);

  // Instant static web bundle (deployable on Vercel, Netlify, GitHub Pages, etc.)
  if (target === 'web-dist' || target === 'pwa-zip') {
    if (!hasEmbeddedAssets || !session) {
      res.status(400).json({ error: 'Build the app first so we can export the compiled web bundle.' });
      return;
    }
    try {
      const zip = new JSZip();
      for (const [relPath, buf] of session.files.entries()) {
        if (target === 'pwa-zip' && relPath === 'index.html') {
          let html = buf.toString('utf-8');
          if (!html.includes('manifest.webmanifest')) {
            html = html.replace(
              '</head>',
              '  <link rel="manifest" href="./manifest.webmanifest" />\n  <script>if("serviceWorker" in navigator){navigator.serviceWorker.register("./sw.js").catch(()=>{});}</script>\n</head>',
            );
          }
          zip.file(relPath, html);
        } else {
          zip.file(relPath, buf);
        }
      }

      if (target === 'pwa-zip') {
        const manifest = {
          name: appTitle,
          short_name: appTitle.slice(0, 20),
          start_url: './index.html',
          display: 'standalone',
          background_color: '#ffffff',
          theme_color: '#9f1239',
        };
        const swCode = `const CACHE = "${safePkg}-v1";
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["./", "./index.html"])));
  self.skipWaiting();
});
self.addEventListener("fetch", (e) => {
  e.respondWith(caches.match(e.request).then((r) => r || fetch(e.request)));
});
`;
        zip.file('manifest.webmanifest', JSON.stringify(manifest, null, 2));
        zip.file('sw.js', swCode);
      }

      const buffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });
      const fileName = target === 'pwa-zip' ? `${safePkg}-pwa.zip` : `${safePkg}-web-dist.zip`;
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fileName}"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch {
      res.status(500).json({ error: 'Failed to generate web bundle archive.' });
    }
    return;
  }

  // Ready-to-compile Android APK project (Android Studio + WebViewAssetLoader + Capacitor + GitHub Actions cloud APK builder)
  if (target === 'android-apk') {
    if (!hasEmbeddedAssets && !appUrl) {
      res.status(400).json({ error: 'Build the app first (or attach a Live App URL) before exporting an Android APK project.' });
      return;
    }

    try {
      const rawVersion = typeof req.body?.version === 'string' ? req.body.version.trim() : '1.0.0';
      const versionName = /^\d+(\.\d+){0,2}$/.test(rawVersion) ? rawVersion : '1.0.0';
      const rawSuffix = safePkg.replace(/[^a-z0-9]/g, '').slice(0, 28) || 'app';
      const validSuffix = /^[a-z]/.test(rawSuffix) ? rawSuffix : `app${rawSuffix}`;
      const appId = `com.bloodforge.${validSuffix}`;
      const javaPkgPath = `com/bloodforge/${validSuffix}`;
      const escapeXml = (s: string) =>
        s
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&apos;');
      const xmlAppTitle = escapeXml(appTitle);
      const startUrl = hasEmbeddedAssets
        ? 'https://appassets.androidplatform.net/assets/public/index.html'
        : appUrl!;
      const allowedHost = hasEmbeddedAssets
        ? 'appassets.androidplatform.net'
        : new URL(appUrl!).hostname.toLowerCase();

      const zip = new JSZip();

      // 1. Copy compiled web bundle to www/ (for Capacitor) and android/app/src/main/assets/public/ (for direct Android Studio build)
      if (hasEmbeddedAssets && session) {
        for (const [relPath, buf] of session.files.entries()) {
          zip.file(`www/${relPath}`, buf);
          zip.file(`android/app/src/main/assets/public/${relPath}`, buf);
        }
      } else {
        const placeholder = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${xmlAppTitle}</title></head><body><script>location.replace(${JSON.stringify(startUrl)});</script></body></html>`;
        zip.file('www/index.html', placeholder);
        zip.file('android/app/src/main/assets/public/index.html', placeholder);
      }

      // 2. Capacitor & npm metadata
      zip.file(
        'capacitor.config.json',
        JSON.stringify(
          {
            appId,
            appName: appTitle,
            webDir: 'www',
            server: hasEmbeddedAssets
              ? { androidScheme: 'https' }
              : { url: startUrl, cleartext: startUrl.startsWith('http://') },
          },
          null,
          2,
        ),
      );
      zip.file(
        'package.json',
        JSON.stringify(
          {
            name: safePkg,
            version: versionName,
            private: true,
            scripts: {
              'cap:sync': 'npx cap sync android',
              'apk:debug': 'cd android && ./gradlew assembleDebug',
            },
            dependencies: {
              '@capacitor/core': '^6.2.0',
              '@capacitor/android': '^6.2.0',
            },
            devDependencies: {
              '@capacitor/cli': '^6.2.0',
            },
          },
          null,
          2,
        ),
      );

      // 3. Complete Android Gradle project (opens directly in Android Studio -> Build APK)
      zip.file(
        'android/settings.gradle',
        `pluginManagement {
    repositories {
        google()
        mavenCentral()
        gradlePluginPortal()
    }
}
dependencyResolutionManagement {
    repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS)
    repositories {
        google()
        mavenCentral()
    }
}
rootProject.name = ${JSON.stringify(appTitle)}
include ':app'
`,
      );
      zip.file(
        'android/build.gradle',
        `plugins {
    id 'com.android.application' version '8.5.2' apply false
}
`,
      );
      zip.file(
        'android/gradle.properties',
        `org.gradle.jvmargs=-Xmx2048m -Dfile.encoding=UTF-8
android.useAndroidX=true
android.nonTransitiveRClass=true
`,
      );
      zip.file(
        'android/app/build.gradle',
        `plugins {
    id 'com.android.application'
}

android {
    namespace '${appId}'
    compileSdk 34

    defaultConfig {
        applicationId '${appId}'
        minSdk 24
        targetSdk 34
        versionCode 1
        versionName '${versionName}'
    }

    buildTypes {
        release {
            minifyEnabled false
        }
    }

    compileOptions {
        sourceCompatibility JavaVersion.VERSION_17
        targetCompatibility JavaVersion.VERSION_17
    }
}

dependencies {
    implementation 'androidx.appcompat:appcompat:1.7.0'
    implementation 'androidx.webkit:webkit:1.12.1'
}
`,
      );
      zip.file(
        'android/app/src/main/AndroidManifest.xml',
        `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <uses-permission android:name="android.permission.INTERNET" />

    <application
        android:allowBackup="true"
        android:label="@string/app_name"
        android:supportsRtl="true"
        android:theme="@style/Theme.BloodForgeApp"
        android:usesCleartextTraffic="${startUrl.startsWith('http://') ? 'true' : 'false'}">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`,
      );
      zip.file(
        'android/app/src/main/res/values/strings.xml',
        `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <string name="app_name">${xmlAppTitle}</string>
</resources>
`,
      );
      zip.file(
        'android/app/src/main/res/values/styles.xml',
        `<?xml version="1.0" encoding="utf-8"?>
<resources>
    <style name="Theme.BloodForgeApp" parent="Theme.AppCompat.DayNight.NoActionBar">
        <item name="android:statusBarColor">#111827</item>
        <item name="android:navigationBarColor">#111827</item>
    </style>
</resources>
`,
      );
      zip.file(
        `android/app/src/main/java/${javaPkgPath}/MainActivity.java`,
        `package ${appId};

import android.annotation.SuppressLint;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import androidx.activity.OnBackPressedCallback;
import androidx.annotation.NonNull;
import androidx.annotation.Nullable;
import androidx.appcompat.app.AppCompatActivity;
import androidx.webkit.WebViewAssetLoader;

public class MainActivity extends AppCompatActivity {
    private static final String START_URL = ${JSON.stringify(startUrl)};
    private static final String ALLOWED_HOST = ${JSON.stringify(allowedHost)};
    private WebView webView;

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        webView = new WebView(this);
        setContentView(webView);

        final WebViewAssetLoader assetLoader = new WebViewAssetLoader.Builder()
            .addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this))
            .build();

        WebSettings settings = webView.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setDatabaseEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setSupportMultipleWindows(false);

        webView.setWebViewClient(new WebViewClient() {
            @Nullable
            @Override
            public WebResourceResponse shouldInterceptRequest(
                @NonNull WebView view,
                @NonNull WebResourceRequest request
            ) {
                return assetLoader.shouldInterceptRequest(request.getUrl());
            }

            @Override
            public boolean shouldOverrideUrlLoading(
                @NonNull WebView view,
                @NonNull WebResourceRequest request
            ) {
                Uri uri = request.getUrl();
                String host = uri.getHost() != null ? uri.getHost().toLowerCase() : "";
                if (host.equals(ALLOWED_HOST)) {
                    return false;
                }
                String scheme = uri.getScheme() != null ? uri.getScheme().toLowerCase() : "";
                if ("https".equals(scheme) || "http".equals(scheme)) {
                    startActivity(new Intent(Intent.ACTION_VIEW, uri));
                    return true;
                }
                return true;
            }
        });

        getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) {
            @Override
            public void handleOnBackPressed() {
                if (webView.canGoBack()) {
                    webView.goBack();
                } else {
                    finish();
                }
            }
        });

        webView.loadUrl(START_URL);
    }

    @Override
    protected void onDestroy() {
        if (webView != null) {
            webView.destroy();
        }
        super.onDestroy();
    }
}
`,
      );

      // 4. GitHub Actions cloud APK workflow (zero local setup required)
      zip.file(
        '.github/workflows/build-apk.yml',
        `name: Build Android APK

on:
  workflow_dispatch:
  push:
    branches: [ main, master ]

jobs:
  build-apk:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4

      - name: Set up JDK 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: '17'

      - name: Set up Android SDK
        uses: android-actions/setup-android@v3

      - name: Set up Gradle
        uses: gradle/actions/setup-gradle@v4
        with:
          gradle-version: '8.7'

      - name: Build Debug APK
        working-directory: android
        run: gradle assembleDebug

      - name: Upload APK artifact
        uses: actions/upload-artifact@v4
        with:
          name: ${safePkg}-debug-apk
          path: android/app/build/outputs/apk/debug/app-debug.apk
`,
      );

      // 5. Local build scripts + clear README
      zip.file(
        'build-apk.bat',
        `@echo off
setlocal
echo Building Android APK for ${appTitle} (${appId})...
cd /d "%~dp0android"
if exist gradlew.bat (
  call gradlew.bat assembleDebug
) else (
  gradle assembleDebug
)
if errorlevel 1 (
  echo Build failed. Open the android/ folder in Android Studio or push this repo to GitHub Actions.
  pause
  exit /b 1
)
echo Done! APK generated at: android\\app\\build\\outputs\\apk\\debug\\app-debug.apk
pause
`,
      );
      zip.file(
        'build-apk.sh',
        `#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/android"
if [ -x "./gradlew" ]; then
  ./gradlew assembleDebug
else
  gradle assembleDebug
fi
echo "APK ready at android/app/build/outputs/apk/debug/app-debug.apk"
`,
        { unixPermissions: '755' },
      );
      zip.file(
        'README.md',
        `# ${appTitle} — Android APK Project

- **Package ID:** \`${appId}\`
- **Version:** \`${versionName}\`
- **Mode:** ${hasEmbeddedAssets ? 'Embedded offline web bundle (WebViewAssetLoader)' : `Live URL wrapper (${startUrl})`}

## Option 1: Build APK in the Cloud (No Android Studio Needed)
1. Push this folder to a new GitHub repository.
2. Open the **Actions** tab and wait for **Build Android APK** to finish.
3. Download the compiled **\`${safePkg}-debug-apk\`** artifact (\`app-debug.apk\`) and install it on your Android phone.

## Option 2: Build Locally in Android Studio
1. Open the \`android/\` folder in **Android Studio**.
2. Wait for Gradle sync to complete.
3. Click **Build -> Build Bundle(s) / APK(s) -> Build APK(s)**.

## Option 3: Capacitor CLI
\`\`\`bash
npm install
npx cap sync android
\`\`\`
`,
      );

      const buffer = await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
        compressionOptions: { level: 6 },
      });
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safePkg}-android-apk.zip"`);
      res.setHeader('Cache-Control', 'no-store');
      res.send(buffer);
    } catch {
      res.status(500).json({ error: 'Failed to generate Android APK project archive.' });
    }
    return;
  }

  // Compiled native desktop executables across Windows / Linux / macOS
  const targetMap: Record<string, { bunTarget: string; outName: string; hideConsole: boolean; portable: boolean; wrapZip: boolean }> = {
    'win-x64-exe': { bunTarget: 'bun-windows-x64', outName: `${safePkg}-x64.exe`, hideConsole: true, portable: false, wrapZip: false },
    'win-x64-portable': { bunTarget: 'bun-windows-x64', outName: `${safePkg}-portable-x64.exe`, hideConsole: true, portable: true, wrapZip: true },
    'linux-x64': { bunTarget: 'bun-linux-x64', outName: `${safePkg}-linux-x64`, hideConsole: false, portable: true, wrapZip: true },
    'macos-arm64': { bunTarget: 'bun-darwin-arm64', outName: `${safePkg}-macos-arm64`, hideConsole: false, portable: true, wrapZip: true },
    'macos-x64': { bunTarget: 'bun-darwin-x64', outName: `${safePkg}-macos-x64`, hideConsole: false, portable: true, wrapZip: true },
  };

  const spec = targetMap[target];
  if (!spec) {
    res.status(400).json({ error: 'Unsupported export target.' });
    return;
  }

  if (activeExeBuilds >= MAX_CONCURRENT_EXE_BUILDS) {
    res.status(429).json({
      error: 'Another desktop executable build is running right now. Please try again in a few seconds.',
    });
    return;
  }

  activeExeBuilds += 1;
  let tempDir: string | null = null;
  const cleanup = () => {
    if (tempDir) {
      const dir = tempDir;
      tempDir = null;
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-export-'));
    const outPath = path.join(tempDir, spec.outName);
    const launcherPath = path.join(tempDir, 'launcher.ts');

    if (hasEmbeddedAssets && session) {
      const assetsObj: Record<string, { mime: string; b64: string }> = {};
      for (const [relPath, buf] of session.files.entries()) {
        assetsObj[relPath] = {
          mime: guessMimeType(relPath),
          b64: buf.toString('base64'),
        };
      }
      fs.writeFileSync(path.join(tempDir, 'embedded_assets.json'), JSON.stringify(assetsObj));
    }

    const hasServerBundle = Boolean(session?.serverBundle && session.serverBundle.length > 0);
    if (hasServerBundle && session?.serverBundle) {
      fs.writeFileSync(path.join(tempDir, 'server_bundle.js'), session.serverBundle);
    }

    const hasRuntimeAssets = Boolean(
      hasServerBundle && session?.serverRuntimeAssets && session.serverRuntimeAssets.size > 0,
    );
    if (hasRuntimeAssets && session?.serverRuntimeAssets) {
      const rtObj: Record<string, string> = {};
      for (const [relPath, buf] of session.serverRuntimeAssets.entries()) {
        rtObj[relPath] = buf.toString('base64');
      }
      fs.writeFileSync(path.join(tempDir, 'embedded_runtime.json'), JSON.stringify(rtObj));
    }

    const launcherCode = buildWindowsLauncherCode({
      appTitle,
      packageName: safePkg,
      width,
      height,
      portable: spec.portable,
      appUrl,
      repoUrl,
      hasEmbeddedAssets,
      hasServerBundle,
      hasRuntimeAssets,
      aiEnvVars: session?.aiRequirements?.detectedEnvVars,
      envExampleContent: session?.aiRequirements?.envExampleContent,
    });
    fs.writeFileSync(launcherPath, launcherCode, 'utf-8');

    if (hasServerBundle) writeDevToolStubs(tempDir);

    const compileArgs = ['build', '--compile', `--target=${spec.bunTarget}`];
    if (spec.hideConsole) compileArgs.push('--windows-hide-console');
    compileArgs.push(launcherPath, '--outfile', outPath);

    await execFileAsync('bun', compileArgs, { cwd: tempDir, timeout: 180000 });

    if (!fs.existsSync(outPath)) {
      throw new Error('Compiler did not produce executable output.');
    }

    if (spec.wrapZip) {
      const zipName = `${spec.outName}.zip`;
      const zip = new JSZip();
      const folder = zip.folder(safePkg);
      if (!folder) throw new Error('Could not initialize archive.');
      folder.file(spec.outName, fs.createReadStream(outPath), { unixPermissions: '755' });
      folder.folder('data');
      const envEx = session?.aiRequirements?.envExampleContent;
      if (envEx) {
        folder.file('.env.example', `${envEx}\n`);
      }
      folder.file(
        'README.txt',
        `${appTitle} (${target})\n\nRun ./${spec.outName} to launch your desktop app.\n${spec.portable ? 'Local settings are stored inside the data/ folder.\n' : ''}${envEx ? '\nAI & API Keys: Rename .env.example to .env next to the executable (or place .env in ~/.bloodforge/.env) and fill in your API keys.\n' : ''}`,
      );

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${zipName}"`);
      res.setHeader('Cache-Control', 'no-store');

      const nodeStream = zip.generateNodeStream({
        type: 'nodebuffer',
        streamFiles: true,
        compression: 'DEFLATE',
        compressionOptions: { level: 3 },
      });
      res.on('close', cleanup);
      nodeStream.on('error', () => {
        cleanup();
        if (!res.headersSent) res.status(500).json({ error: 'Archive stream failed.' });
      });
      nodeStream.pipe(res);
    } else {
      const stat = fs.statSync(outPath);
      res.setHeader('Content-Type', 'application/vnd.microsoft.portable-executable');
      res.setHeader('Content-Disposition', `attachment; filename="${spec.outName}"`);
      if (stat.size <= DIRECT_CONTENT_LENGTH_LIMIT) {
        res.setHeader('Content-Length', String(stat.size));
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const stream = fs.createReadStream(outPath);
      res.on('close', cleanup);
      stream.on('error', () => {
        cleanup();
        if (!res.headersSent) res.status(500).json({ error: 'Download stream failed.' });
      });
      stream.pipe(res);
    }
  } catch (err) {
    cleanup();
    const message = err instanceof Error ? err.message.slice(0, 220) : 'Export compilation failed.';
    res.status(500).json({ error: `Export failed for ${target}: ${message}` });
  } finally {
    activeExeBuilds = Math.max(0, activeExeBuilds - 1);
  }
}

app.post('/api/build-exe', async (req: Request, res: Response) => {
  if (activeExeBuilds >= MAX_CONCURRENT_EXE_BUILDS) {
    res.status(429).json({
      error: 'Another Windows executable build is running right now. Please try again in a few seconds.',
    });
    return;
  }

  const rawPkg = typeof req.body?.packageName === 'string' ? req.body.packageName : 'blood-desktop-app';
  const safePkg =
    rawPkg
      .toLowerCase()
      .replace(/[^a-z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 48) || 'blood-desktop-app';
  const appTitle =
    typeof req.body?.appTitle === 'string' && req.body.appTitle.trim()
      ? req.body.appTitle.trim().slice(0, 80)
      : safePkg;
  const width = Number(req.body?.width) || 1280;
  const height = Number(req.body?.height) || 820;
  const portable = Boolean(req.body?.portable);
  const outputMode: 'exe' | 'portable_zip' =
    req.body?.outputMode === 'portable_zip' ? 'portable_zip' : 'exe';
  const appUrl = isSafeHttpUrl(req.body?.appUrl);
  const repoUrl = isSafeHttpUrl(req.body?.repoUrl) || 'https://github.com';
  const previewSessionId =
    typeof req.body?.previewSessionId === 'string' && UUID_REGEX.test(req.body.previewSessionId)
      ? req.body.previewSessionId
      : null;

  const session =
    previewSessionId && previewSessions.get(previewSessionId)
      ? previewSessions.get(previewSessionId)!
      : null;
  const hasEmbeddedAssets = Boolean(session && session.expiresAt > Date.now() && session.files.size > 0);

  activeExeBuilds += 1;
  let tempDir: string | null = null;
  const cleanup = () => {
    if (tempDir) {
      const dir = tempDir;
      tempDir = null;
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  try {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-exe-'));
    const exeName = portable ? `${safePkg}-portable-x64.exe` : `${safePkg}-x64.exe`;
    const exePath = path.join(tempDir, exeName);
    const launcherPath = path.join(tempDir, 'launcher.ts');

    if (hasEmbeddedAssets && session) {
      const assetsObj: Record<string, { mime: string; b64: string }> = {};
      for (const [relPath, buf] of session.files.entries()) {
        assetsObj[relPath] = {
          mime: guessMimeType(relPath),
          b64: buf.toString('base64'),
        };
      }
      fs.writeFileSync(path.join(tempDir, 'embedded_assets.json'), JSON.stringify(assetsObj));
    }

    const hasServerBundle = Boolean(session?.serverBundle && session.serverBundle.length > 0);
    if (hasServerBundle && session?.serverBundle) {
      fs.writeFileSync(path.join(tempDir, 'server_bundle.js'), session.serverBundle);
    }

    const hasRuntimeAssets = Boolean(
      hasServerBundle && session?.serverRuntimeAssets && session.serverRuntimeAssets.size > 0,
    );
    if (hasRuntimeAssets && session?.serverRuntimeAssets) {
      const rtObj: Record<string, string> = {};
      for (const [relPath, buf] of session.serverRuntimeAssets.entries()) {
        rtObj[relPath] = buf.toString('base64');
      }
      fs.writeFileSync(path.join(tempDir, 'embedded_runtime.json'), JSON.stringify(rtObj));
    }

    const launcherCode = buildWindowsLauncherCode({
      appTitle,
      packageName: safePkg,
      width,
      height,
      portable,
      appUrl,
      repoUrl,
      hasEmbeddedAssets,
      hasServerBundle,
      hasRuntimeAssets,
      aiEnvVars: session?.aiRequirements?.detectedEnvVars,
      envExampleContent: session?.aiRequirements?.envExampleContent,
    });
    fs.writeFileSync(launcherPath, launcherCode, 'utf-8');

    if (hasServerBundle) writeDevToolStubs(tempDir);

    const exeArgs = [
      'build',
      '--compile',
      '--target=bun-windows-x64',
      '--windows-hide-console',
      launcherPath,
      '--outfile',
      exePath,
    ];

    await execFileAsync('bun', exeArgs, { cwd: tempDir, timeout: 180000 });

    if (!fs.existsSync(exePath)) {
      throw new Error('Compiler did not produce executable output.');
    }

    if (outputMode === 'portable_zip') {
      const zip = new JSZip();
      const folder = zip.folder(`${safePkg}-portable-x64`);
      if (!folder) throw new Error('Could not initialize portable archive.');
      folder.file(exeName, fs.createReadStream(exePath));
      folder.folder('data');
      const envEx = session?.aiRequirements?.envExampleContent;
      if (envEx) {
        folder.file('.env.example', `${envEx}\n`);
      }
      folder.file(
        'README.txt',
        `${appTitle} — Portable Windows 64-bit Desktop App\n\nDouble-click ${exeName} to launch.\nSettings and session cache are stored inside the local data\\ folder.\n${envEx ? '\nAI & API Keys: Rename .env.example to .env next to the .exe (or inside data\\.env) and add your API keys.\n' : ''}`,
      );

      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${safePkg}-portable-x64.zip"`);
      res.setHeader('Cache-Control', 'no-store');

      const nodeStream = zip.generateNodeStream({
        type: 'nodebuffer',
        streamFiles: true,
        compression: 'DEFLATE',
        compressionOptions: { level: 3 },
      });
      res.on('close', cleanup);
      nodeStream.on('error', () => {
        cleanup();
        if (!res.headersSent) res.status(500).json({ error: 'Portable ZIP stream failed.' });
      });
      nodeStream.pipe(res);
    } else {
      const stat = fs.statSync(exePath);
      res.setHeader('Content-Type', 'application/vnd.microsoft.portable-executable');
      res.setHeader('Content-Disposition', `attachment; filename="${exeName}"`);
      if (stat.size <= DIRECT_CONTENT_LENGTH_LIMIT) {
        res.setHeader('Content-Length', String(stat.size));
      }
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('X-Content-Type-Options', 'nosniff');

      const stream = fs.createReadStream(exePath);
      res.on('close', cleanup);
      stream.on('error', () => {
        cleanup();
        if (!res.headersSent) res.status(500).json({ error: 'Executable download stream failed.' });
      });
      stream.pipe(res);
    }
  } catch (err) {
    cleanup();
    const message =
      err instanceof Error ? err.message.slice(0, 220) : 'Failed to compile Windows executable.';
    res.status(500).json({ error: `Windows EXE compilation failed: ${message}` });
  } finally {
    activeExeBuilds = Math.max(0, activeExeBuilds - 1);
  }
});

app.post('/api/bundle', async (req: Request, res: Response) => {
  const rawName = typeof req.body?.bundleName === 'string' ? req.body.bundleName : 'blood-windows-app';
  const safeBase = rawName.replace(/[^A-Za-z0-9._-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'blood-windows-app';
  const bundleFolder = SAFE_BUNDLE_NAME.test(safeBase) ? safeBase : 'blood-windows-app';

  const rawFiles = req.body?.files;
  if (!Array.isArray(rawFiles) || rawFiles.length === 0 || rawFiles.length > 40) {
    res.status(400).json({ error: 'Invalid file bundle payload.' });
    return;
  }

  try {
    const zip = new JSZip();
    const root = zip.folder(bundleFolder);
    if (!root) {
      res.status(500).json({ error: 'Failed to initialize archive container.' });
      return;
    }

    let added = 0;
    for (const entry of rawFiles) {
      if (!entry || typeof entry.path !== 'string' || typeof entry.content !== 'string') continue;
      const safePath = sanitizeZipPath(entry.path);
      if (!safePath) continue;
      if (entry.content.length > 512 * 1024) continue;
      root.file(safePath, entry.content);
      added += 1;
    }

    if (added === 0) {
      res.status(400).json({ error: 'No valid files were provided for packaging.' });
      return;
    }

    const buffer = await zip.generateAsync({
      type: 'nodebuffer',
      compression: 'DEFLATE',
      compressionOptions: { level: 6 },
    });

    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${bundleFolder}.zip"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buffer);
  } catch {
    res.status(500).json({ error: 'Failed to generate ZIP archive.' });
  }
});

const RELEASE_TAG_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const ALLOWED_RELEASE_TARGETS = new Set([
  'win-x64-exe',
  'win-x64-portable',
  'android-apk',
  'linux-x64',
  'macos-arm64',
  'macos-x64',
  'web-dist',
  'pwa-zip',
]);

function readBearerToken(req: Request): string | null {
  const auth = req.headers.authorization;
  if (typeof auth !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
  if (!match) return null;
  const token = match[1];
  if (token.length < 10 || token.length > 256 || /[\r\n\s]/.test(token)) return null;
  return token;
}

function userGitHubHeaders(token: string): Record<string, string> {
  return {
    Accept: 'application/vnd.github+json',
    'User-Agent': 'BloodForge-Release-Publisher/1.0',
    'X-GitHub-Api-Version': '2022-11-28',
    Authorization: `Bearer ${token}`,
  };
}

function parseGitHubUploadUrl(rawTemplate: string, fileName: string): string | null {
  const base = rawTemplate.replace(/\{[^}]*\}/g, '');
  try {
    const parsed = new URL(base);
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'uploads.github.com') {
      return null;
    }
    parsed.searchParams.set('name', fileName);
    return parsed.toString();
  } catch {
    return null;
  }
}

async function verifyGitHubTokenAndRepo(token: string, rawRepo: string) {
  const target = parseGitHubTarget(rawRepo);
  if (!target) {
    return { ok: false as const, status: 400, error: 'Enter a valid GitHub repository (owner/repo or full URL).' };
  }

  const headers = userGitHubHeaders(token);
  const userResp = await fetch('https://api.github.com/user', {
    headers,
    signal: AbortSignal.timeout(10000),
  });

  if (userResp.status === 401) {
    return { ok: false as const, status: 401, error: 'GitHub rejected this Personal Access Token (invalid or expired).' };
  }
  if (!userResp.ok) {
    return { ok: false as const, status: 502, error: `Could not verify token with GitHub (HTTP ${userResp.status}).` };
  }

  const userData = (await userResp.json()) as { login?: string; avatar_url?: string };
  const scopesHeader = userResp.headers.get('x-oauth-scopes');
  const tokenKind: 'classic' | 'fine-grained' =
    scopesHeader !== null ? 'classic' : 'fine-grained';
  const scopes =
    scopesHeader !== null
      ? scopesHeader
          .split(',')
          .map((s) => s.trim())
          .filter(Boolean)
      : [];

  const repoResp = await fetch(
    `https://api.github.com/repos/${encodeURIComponent(target.owner)}/${encodeURIComponent(target.repo)}`,
    { headers, signal: AbortSignal.timeout(10000) },
  );

  if (repoResp.status === 404) {
    return {
      ok: false as const,
      status: 404,
      error: `Repository "${target.owner}/${target.repo}" was not found or this token cannot access it.`,
    };
  }
  if (repoResp.status === 403) {
    return {
      ok: false as const,
      status: 403,
      error: 'GitHub denied access to this repository for the provided token.',
    };
  }
  if (!repoResp.ok) {
    return { ok: false as const, status: 502, error: `GitHub API returned HTTP ${repoResp.status}.` };
  }

  const repoData = (await repoResp.json()) as {
    full_name: string;
    html_url: string;
    private: boolean;
    default_branch: string;
    permissions?: { admin?: boolean; maintain?: boolean; push?: boolean; triage?: boolean; pull?: boolean };
  };

  const permissions = {
    admin: Boolean(repoData.permissions?.admin),
    maintain: Boolean(repoData.permissions?.maintain),
    push: Boolean(repoData.permissions?.push),
    pull: Boolean(repoData.permissions?.pull),
  };

  const hasClassicWriteScope =
    tokenKind === 'fine-grained' ||
    scopes.includes('repo') ||
    (!repoData.private && scopes.includes('public_repo'));

  const canPublishRelease =
    (permissions.push || permissions.maintain || permissions.admin) && hasClassicWriteScope;

  let scopeHint = '';
  if (tokenKind === 'classic' && !hasClassicWriteScope) {
    scopeHint = repoData.private
      ? 'Classic token is missing the "repo" scope required for private repositories.'
      : 'Classic token needs "public_repo" (or "repo") scope to create releases.';
  } else if (tokenKind === 'fine-grained') {
    scopeHint = 'Fine-grained token detected. Ensure "Contents: Read and write" is enabled for this repository.';
  } else if (!permissions.push && !permissions.maintain && !permissions.admin) {
    scopeHint = 'This account has read-only access to this repository.';
  }

  return {
    ok: true as const,
    login: String(userData.login || 'unknown'),
    tokenKind,
    scopes,
    repo: {
      owner: target.owner,
      name: target.repo,
      fullName: repoData.full_name,
      htmlUrl: repoData.html_url,
      private: Boolean(repoData.private),
      defaultBranch: repoData.default_branch,
    },
    permissions,
    canPublishRelease,
    scopeHint,
  };
}

async function buildArtifactInMemory(params: {
  target: string;
  safePkg: string;
  appTitle: string;
  versionName: string;
  width: number;
  height: number;
  appUrl: string | null;
  repoUrl: string;
  session: PreviewSession | null;
  hasEmbeddedAssets: boolean;
}): Promise<{ fileName: string; contentType: string; filePath?: string; buffer?: Buffer; cleanup: () => void }> {
  const { target, safePkg, appTitle, versionName, width, height, appUrl, repoUrl, session, hasEmbeddedAssets } = params;

  if (target === 'web-dist' || target === 'pwa-zip') {
    if (!hasEmbeddedAssets || !session) {
      throw new Error('Build the app first before publishing a web/PWA release asset.');
    }
    const zip = new JSZip();
    for (const [relPath, buf] of session.files.entries()) {
      if (target === 'pwa-zip' && relPath === 'index.html') {
        let html = buf.toString('utf-8');
        if (!html.includes('manifest.webmanifest')) {
          html = html.replace(
            '</head>',
            '  <link rel="manifest" href="./manifest.webmanifest" />\n  <script>if("serviceWorker" in navigator){navigator.serviceWorker.register("./sw.js").catch(()=>{});}</script>\n</head>',
          );
        }
        zip.file(relPath, html);
      } else {
        zip.file(relPath, buf);
      }
    }
    if (target === 'pwa-zip') {
      zip.file(
        'manifest.webmanifest',
        JSON.stringify(
          {
            name: appTitle,
            short_name: appTitle.slice(0, 20),
            start_url: './index.html',
            display: 'standalone',
            background_color: '#ffffff',
            theme_color: '#9f1239',
          },
          null,
          2,
        ),
      );
      zip.file(
        'sw.js',
        `const CACHE="${safePkg}-v1";self.addEventListener("install",e=>{e.waitUntil(caches.open(CACHE).then(c=>c.addAll(["./","./index.html"])));self.skipWaiting();});self.addEventListener("fetch",e=>{e.respondWith(caches.match(e.request).then(r=>r||fetch(e.request)));});`,
      );
    }
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    return {
      fileName: target === 'pwa-zip' ? `${safePkg}-pwa.zip` : `${safePkg}-web-dist.zip`,
      contentType: 'application/zip',
      buffer,
      cleanup: () => {},
    };
  }

  if (target === 'android-apk') {
    if (!hasEmbeddedAssets && !appUrl) {
      throw new Error('Build the app first (or attach a Live App URL) before publishing an Android APK project.');
    }
    const rawSuffix = safePkg.replace(/[^a-z0-9]/g, '').slice(0, 28) || 'app';
    const validSuffix = /^[a-z]/.test(rawSuffix) ? rawSuffix : `app${rawSuffix}`;
    const appId = `com.bloodforge.${validSuffix}`;
    const escapeXml = (s: string) =>
      s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
    const xmlTitle = escapeXml(appTitle);
    const startUrl = hasEmbeddedAssets ? 'https://appassets.androidplatform.net/assets/public/index.html' : appUrl!;
    const allowedHost = hasEmbeddedAssets ? 'appassets.androidplatform.net' : new URL(appUrl!).hostname.toLowerCase();

    const zip = new JSZip();
    if (hasEmbeddedAssets && session) {
      for (const [relPath, buf] of session.files.entries()) {
        zip.file(`www/${relPath}`, buf);
        zip.file(`android/app/src/main/assets/public/${relPath}`, buf);
      }
    }
    zip.file(
      'capacitor.config.json',
      JSON.stringify({ appId, appName: appTitle, webDir: 'www', server: hasEmbeddedAssets ? { androidScheme: 'https' } : { url: startUrl } }, null, 2),
    );
    zip.file(
      'android/settings.gradle',
      `pluginManagement{repositories{google();mavenCentral();gradlePluginPortal()}}\ndependencyResolutionManagement{repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS);repositories{google();mavenCentral()}}\nrootProject.name=${JSON.stringify(appTitle)}\ninclude ':app'\n`,
    );
    zip.file('android/build.gradle', `plugins { id 'com.android.application' version '8.5.2' apply false }\n`);
    zip.file(
      'android/app/build.gradle',
      `plugins { id 'com.android.application' }\nandroid { namespace '${appId}'; compileSdk 34; defaultConfig { applicationId '${appId}'; minSdk 24; targetSdk 34; versionCode 1; versionName '${versionName}' }; compileOptions { sourceCompatibility JavaVersion.VERSION_17; targetCompatibility JavaVersion.VERSION_17 } }\ndependencies { implementation 'androidx.appcompat:appcompat:1.7.0'; implementation 'androidx.webkit:webkit:1.12.1' }\n`,
    );
    zip.file(
      'android/app/src/main/AndroidManifest.xml',
      `<?xml version="1.0" encoding="utf-8"?><manifest xmlns:android="http://schemas.android.com/apk/res/android"><uses-permission android:name="android.permission.INTERNET" /><application android:label="@string/app_name" android:supportsRtl="true" android:theme="@style/Theme.AppCompat.DayNight.NoActionBar"><activity android:name=".MainActivity" android:exported="true" android:configChanges="orientation|screenSize|keyboardHidden"><intent-filter><action android:name="android.intent.action.MAIN" /><category android:name="android.intent.category.LAUNCHER" /></intent-filter></activity></application></manifest>`,
    );
    zip.file('android/app/src/main/res/values/strings.xml', `<?xml version="1.0" encoding="utf-8"?><resources><string name="app_name">${xmlTitle}</string></resources>`);
    zip.file(
      `android/app/src/main/java/com/bloodforge/${validSuffix}/MainActivity.java`,
      `package ${appId};\nimport android.annotation.SuppressLint;\nimport android.content.Intent;\nimport android.net.Uri;\nimport android.os.Bundle;\nimport android.webkit.*;\nimport androidx.activity.OnBackPressedCallback;\nimport androidx.annotation.*;\nimport androidx.appcompat.app.AppCompatActivity;\nimport androidx.webkit.WebViewAssetLoader;\npublic class MainActivity extends AppCompatActivity {\n  private static final String START_URL = ${JSON.stringify(startUrl)};\n  private static final String ALLOWED_HOST = ${JSON.stringify(allowedHost)};\n  private WebView webView;\n  @SuppressLint("SetJavaScriptEnabled") @Override protected void onCreate(Bundle b) {\n    super.onCreate(b); webView = new WebView(this); setContentView(webView);\n    final WebViewAssetLoader loader = new WebViewAssetLoader.Builder().addPathHandler("/assets/", new WebViewAssetLoader.AssetsPathHandler(this)).build();\n    WebSettings s = webView.getSettings(); s.setJavaScriptEnabled(true); s.setDomStorageEnabled(true);\n    webView.setWebViewClient(new WebViewClient() {\n      @Nullable @Override public WebResourceResponse shouldInterceptRequest(@NonNull WebView v, @NonNull WebResourceRequest r) { return loader.shouldInterceptRequest(r.getUrl()); }\n      @Override public boolean shouldOverrideUrlLoading(@NonNull WebView v, @NonNull WebResourceRequest r) { Uri u = r.getUrl(); String h = u.getHost() != null ? u.getHost().toLowerCase() : ""; if (h.equals(ALLOWED_HOST)) return false; String sc = u.getScheme() != null ? u.getScheme().toLowerCase() : ""; if ("https".equals(sc) || "http".equals(sc)) startActivity(new Intent(Intent.ACTION_VIEW, u)); return true; }\n    });\n    getOnBackPressedDispatcher().addCallback(this, new OnBackPressedCallback(true) { @Override public void handleOnBackPressed() { if (webView.canGoBack()) webView.goBack(); else finish(); } });\n    webView.loadUrl(START_URL);\n  }\n}\n`,
    );
    zip.file(
      '.github/workflows/build-apk.yml',
      `name: Build Android APK\non:\n  workflow_dispatch:\n  push:\n    branches: [ main, master ]\njobs:\n  build-apk:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@v4\n      - uses: actions/setup-java@v4\n        with: { distribution: temurin, java-version: '17' }\n      - uses: android-actions/setup-android@v3\n      - uses: gradle/actions/setup-gradle@v4\n        with: { gradle-version: '8.7' }\n      - working-directory: android\n        run: gradle assembleDebug\n      - uses: actions/upload-artifact@v4\n        with: { name: ${safePkg}-debug-apk, path: android/app/build/outputs/apk/debug/app-debug.apk }\n`,
    );
    const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } });
    return { fileName: `${safePkg}-android-apk.zip`, contentType: 'application/zip', buffer, cleanup: () => {} };
  }

  // Native compiled executables (no user token ever touches the compiler environment or tempDir)
  const targetMap: Record<string, { bunTarget: string; outName: string; hideConsole: boolean; portable: boolean; wrapZip: boolean }> = {
    'win-x64-exe': { bunTarget: 'bun-windows-x64', outName: `${safePkg}-x64.exe`, hideConsole: true, portable: false, wrapZip: false },
    'win-x64-portable': { bunTarget: 'bun-windows-x64', outName: `${safePkg}-portable-x64.exe`, hideConsole: true, portable: true, wrapZip: true },
    'linux-x64': { bunTarget: 'bun-linux-x64', outName: `${safePkg}-linux-x64`, hideConsole: false, portable: true, wrapZip: true },
    'macos-arm64': { bunTarget: 'bun-darwin-arm64', outName: `${safePkg}-macos-arm64`, hideConsole: false, portable: true, wrapZip: true },
    'macos-x64': { bunTarget: 'bun-darwin-x64', outName: `${safePkg}-macos-x64`, hideConsole: false, portable: true, wrapZip: true },
  };
  const spec = targetMap[target];
  if (!spec) throw new Error('Unsupported release asset format.');

  let tempDir: string | null = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-rel-'));
  const cleanup = () => {
    if (tempDir) {
      const dir = tempDir;
      tempDir = null;
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  try {
    const outPath = path.join(tempDir, spec.outName);
    const launcherPath = path.join(tempDir, 'launcher.ts');
    if (hasEmbeddedAssets && session) {
      const assetsObj: Record<string, { mime: string; b64: string }> = {};
      for (const [relPath, buf] of session.files.entries()) {
        assetsObj[relPath] = { mime: guessMimeType(relPath), b64: buf.toString('base64') };
      }
      fs.writeFileSync(path.join(tempDir, 'embedded_assets.json'), JSON.stringify(assetsObj));
    }
    const hasServerBundle = Boolean(session?.serverBundle && session.serverBundle.length > 0);
    if (hasServerBundle && session?.serverBundle) {
      fs.writeFileSync(path.join(tempDir, 'server_bundle.js'), session.serverBundle);
    }
    const hasRuntimeAssets = Boolean(
      hasServerBundle && session?.serverRuntimeAssets && session.serverRuntimeAssets.size > 0,
    );
    if (hasRuntimeAssets && session?.serverRuntimeAssets) {
      const rtObj: Record<string, string> = {};
      for (const [relPath, buf] of session.serverRuntimeAssets.entries()) {
        rtObj[relPath] = buf.toString('base64');
      }
      fs.writeFileSync(path.join(tempDir, 'embedded_runtime.json'), JSON.stringify(rtObj));
    }
    fs.writeFileSync(
      launcherPath,
      buildWindowsLauncherCode({
        appTitle,
        packageName: safePkg,
        width,
        height,
        portable: spec.portable,
        appUrl,
        repoUrl,
        hasEmbeddedAssets,
        hasServerBundle,
        hasRuntimeAssets,
        aiEnvVars: session?.aiRequirements?.detectedEnvVars,
        envExampleContent: session?.aiRequirements?.envExampleContent,
      }),
      'utf-8',
    );
    if (hasServerBundle) writeDevToolStubs(tempDir);

    const args = ['build', '--compile', `--target=${spec.bunTarget}`];
    if (spec.hideConsole) args.push('--windows-hide-console');
    args.push(launcherPath, '--outfile', outPath);
    await execFileAsync('bun', args, { cwd: tempDir, timeout: 180000 });
    if (!fs.existsSync(outPath)) throw new Error('Compiler did not produce executable output.');

    if (spec.wrapZip) {
      const zip = new JSZip();
      const folder = zip.folder(safePkg);
      if (!folder) throw new Error('Could not initialize release archive.');
      folder.file(spec.outName, fs.readFileSync(outPath), { unixPermissions: '755' });
      folder.folder('data');
      const envEx = session?.aiRequirements?.envExampleContent;
      if (envEx) {
        folder.file('.env.example', `${envEx}\n`);
      }
      folder.file('README.txt', `${appTitle} (${target})\n\nRun ./${spec.outName} to launch your app.\n${envEx ? '\nAI & API Keys: Rename .env.example to .env next to the executable.\n' : ''}`);
      const buffer = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 3 } });
      cleanup();
      return { fileName: `${spec.outName}.zip`, contentType: 'application/zip', buffer, cleanup: () => {} };
    }

    return {
      fileName: spec.outName,
      contentType: 'application/vnd.microsoft.portable-executable',
      filePath: outPath,
      cleanup,
    };
  } catch (err) {
    cleanup();
    throw err;
  }
}

app.post('/api/github-release/verify', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Provide a valid GitHub Personal Access Token in the Authorization header.' });
    return;
  }
  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  try {
    const result = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!result.ok) {
      res.status(result.status).json({ error: result.error });
      return;
    }
    res.json(result);
  } catch {
    res.status(502).json({ error: 'Unable to reach GitHub API right now.' });
  }
});

app.post('/api/github-release/publish', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Provide a valid GitHub Personal Access Token.' });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Explicit confirmation is required before publishing a release.' });
    return;
  }

  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const target = typeof req.body?.target === 'string' ? req.body.target : '';
  if (!ALLOWED_RELEASE_TARGETS.has(target)) {
    res.status(400).json({ error: 'Unsupported release artifact format.' });
    return;
  }

  const rawTag = typeof req.body?.tagName === 'string' ? req.body.tagName.trim() : '';
  if (!RELEASE_TAG_REGEX.test(rawTag)) {
    res.status(400).json({ error: 'Invalid release tag. Use letters, numbers, dots, underscores, or hyphens (e.g., v1.0.0).' });
    return;
  }

  const releaseName =
    typeof req.body?.releaseName === 'string' && req.body.releaseName.trim()
      ? req.body.releaseName.trim().slice(0, 120)
      : rawTag;
  const releaseBody = typeof req.body?.body === 'string' ? req.body.body.slice(0, 4000) : '';
  const draft = req.body?.draft !== false;
  const prerelease = Boolean(req.body?.prerelease);

  const rawPkg = typeof req.body?.packageName === 'string' ? req.body.packageName : 'blood-desktop-app';
  const safePkg = rawPkg.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 48) || 'blood-desktop-app';
  const appTitle = typeof req.body?.appTitle === 'string' && req.body.appTitle.trim() ? req.body.appTitle.trim().slice(0, 80) : safePkg;
  const rawVersion = typeof req.body?.version === 'string' ? req.body.version.trim() : '1.0.0';
  const versionName = /^\d+(\.\d+){0,2}$/.test(rawVersion) ? rawVersion : '1.0.0';
  const width = Number(req.body?.width) || 1280;
  const height = Number(req.body?.height) || 820;
  const appUrl = isSafeHttpUrl(req.body?.appUrl);
  const previewSessionId =
    typeof req.body?.previewSessionId === 'string' && UUID_REGEX.test(req.body.previewSessionId)
      ? req.body.previewSessionId
      : null;
  const session =
    previewSessionId && previewSessions.get(previewSessionId) ? previewSessions.get(previewSessionId)! : null;
  const hasEmbeddedAssets = Boolean(session && session.expiresAt > Date.now() && session.files.size > 0);

  if (activeExeBuilds >= MAX_CONCURRENT_EXE_BUILDS) {
    res.status(429).json({ error: 'Another build is running right now. Please wait a few seconds and retry.' });
    return;
  }

  let artifactCleanup = () => {};
  let incrementedBuild = false;

  try {
    // 1. Re-verify token and write permissions server-side before doing any work
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    if (!verification.canPublishRelease) {
      res.status(403).json({
        error: verification.scopeHint || 'Your token does not have write permission to publish releases on this repository.',
      });
      return;
    }

    // 2. Build the selected artifact locally (never exposes user token to compiler)
    activeExeBuilds += 1;
    incrementedBuild = true;
    const artifact = await buildArtifactInMemory({
      target,
      safePkg,
      appTitle,
      versionName,
      width,
      height,
      appUrl,
      repoUrl: verification.repo.htmlUrl,
      session,
      hasEmbeddedAssets,
    });
    artifactCleanup = artifact.cleanup;
    const assetBytes = artifact.buffer ? artifact.buffer : fs.readFileSync(artifact.filePath!);

    const headers = userGitHubHeaders(token);
    const repoApiBase = `https://api.github.com/repos/${encodeURIComponent(verification.repo.owner)}/${encodeURIComponent(verification.repo.name)}`;

    // 3. Find existing release for tag or create a new one
    let releaseData: { id?: number; html_url?: string; upload_url?: string; draft?: boolean; prerelease?: boolean } | null = null;
    const existingResp = await fetch(`${repoApiBase}/releases/tags/${encodeURIComponent(rawTag)}`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (existingResp.ok) {
      releaseData = (await existingResp.json()) as { id?: number; html_url?: string; upload_url?: string; draft?: boolean; prerelease?: boolean };
    } else {
      const createResp = await fetch(`${repoApiBase}/releases`, {
        method: 'POST',
        headers: { ...headers, 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tag_name: rawTag,
          target_commitish: verification.repo.defaultBranch,
          name: releaseName,
          body: releaseBody,
          draft,
          prerelease,
        }),
        signal: AbortSignal.timeout(15000),
      });
      if (!createResp.ok) {
        res.status(createResp.status === 403 || createResp.status === 401 ? createResp.status : 502).json({
          error: `GitHub could not create the release (HTTP ${createResp.status}). Ensure your token has Contents: Read & write permission.`,
        });
        return;
      }
      releaseData = (await createResp.json()) as { id?: number; html_url?: string; upload_url?: string; draft?: boolean; prerelease?: boolean };
    }

    if (!releaseData?.upload_url || !releaseData?.html_url) {
      res.status(502).json({ error: 'GitHub release response did not include an upload URL.' });
      return;
    }

    // 4. Strictly allowlist uploads.github.com before transmitting token + asset bytes
    const uploadUrl = parseGitHubUploadUrl(releaseData.upload_url, artifact.fileName);
    if (!uploadUrl) {
      res.status(502).json({ error: 'Rejected unexpected GitHub asset upload host.' });
      return;
    }

    const uploadResp = await fetch(uploadUrl, {
      method: 'POST',
      headers: {
        ...headers,
        'Content-Type': artifact.contentType,
        'Content-Length': String(assetBytes.length),
      },
      body: new Uint8Array(assetBytes),
      signal: AbortSignal.timeout(180000),
    });

    if (!uploadResp.ok) {
      res.status(uploadResp.status === 422 ? 409 : 502).json({
        error:
          uploadResp.status === 422
            ? `Asset "${artifact.fileName}" already exists on release "${rawTag}". Choose a new tag version.`
            : `Asset upload failed on GitHub (HTTP ${uploadResp.status}).`,
      });
      return;
    }

    const assetData = (await uploadResp.json()) as { name?: string; size?: number; browser_download_url?: string };
    res.json({
      ok: true,
      repoFullName: verification.repo.fullName,
      tagName: rawTag,
      draft: Boolean(releaseData.draft),
      prerelease: Boolean(releaseData.prerelease),
      releaseUrl: releaseData.html_url,
      assetName: String(assetData.name || artifact.fileName),
      assetSizeBytes: Number(assetData.size || assetBytes.length),
      assetDownloadUrl: typeof assetData.browser_download_url === 'string' ? assetData.browser_download_url : null,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 220) : 'Failed to publish GitHub Release.';
    res.status(500).json({ error: message });
  } finally {
    if (incrementedBuild) activeExeBuilds = Math.max(0, activeExeBuilds - 1);
    artifactCleanup();
  }
});

function safeDecodeHeader(raw: string | string[] | undefined, maxLen: number): string {
  const str = typeof raw === 'string' ? raw : '';
  if (!str) return '';
  try {
    return decodeURIComponent(str).slice(0, maxLen);
  } catch {
    return str.slice(0, maxLen);
  }
}

app.post(
  '/api/github-release/upload-local',
  express.raw({
    type: ['application/octet-stream'],
    limit: '100mb',
  }),
  async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const token = readBearerToken(req);
    if (!token) {
      res.status(401).json({ error: 'Provide a valid GitHub Personal Access Token.' });
      return;
    }

    if (req.headers['x-release-confirmed'] !== 'true') {
      res.status(400).json({ error: 'Explicit confirmation is required before publishing a release.' });
      return;
    }

    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      res.status(400).json({ error: 'Upload a non-empty file from your computer.' });
      return;
    }

    const rawRepo = safeDecodeHeader(req.headers['x-release-repo'], 200).trim();
    const rawTag = safeDecodeHeader(req.headers['x-release-tag'], 64).trim();
    if (!RELEASE_TAG_REGEX.test(rawTag)) {
      res.status(400).json({
        error: 'Invalid release tag. Use letters, numbers, dots, underscores, or hyphens (e.g., v1.0.0).',
      });
      return;
    }

    const rawNameHeader = safeDecodeHeader(req.headers['x-release-filename'], 140);
    const baseName = path.basename(rawNameHeader || 'release-asset.bin');
    const safeFileName =
      baseName
        .replace(/[^A-Za-z0-9._-]/g, '-')
        .replace(/^\.+/, '')
        .slice(0, 120) || 'release-asset.bin';

    const releaseName =
      safeDecodeHeader(req.headers['x-release-name'], 120).trim() || rawTag;
    const releaseBody = safeDecodeHeader(req.headers['x-release-body'], 4000);
    const draft = req.headers['x-release-draft'] !== 'false';
    const prerelease = req.headers['x-release-prerelease'] === 'true';

    try {
      // 1. Re-verify token and write permissions server-side
      const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
      if (!verification.ok) {
        res.status(verification.status).json({ error: verification.error });
        return;
      }
      if (!verification.canPublishRelease) {
        res.status(403).json({
          error:
            verification.scopeHint ||
            'Your token does not have write permission to publish releases on this repository.',
        });
        return;
      }

      const headers = userGitHubHeaders(token);
      const repoApiBase = `https://api.github.com/repos/${encodeURIComponent(verification.repo.owner)}/${encodeURIComponent(verification.repo.name)}`;

      // 2. Reuse existing release for tag (for multi-file uploads) or create a new one
      let releaseData: { html_url?: string; upload_url?: string; draft?: boolean; prerelease?: boolean } | null = null;
      const existingResp = await fetch(`${repoApiBase}/releases/tags/${encodeURIComponent(rawTag)}`, {
        headers,
        signal: AbortSignal.timeout(10000),
      });
      if (existingResp.ok) {
        releaseData = (await existingResp.json()) as {
          html_url?: string;
          upload_url?: string;
          draft?: boolean;
          prerelease?: boolean;
        };
      } else {
        const createResp = await fetch(`${repoApiBase}/releases`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            tag_name: rawTag,
            target_commitish: verification.repo.defaultBranch,
            name: releaseName,
            body: releaseBody,
            draft,
            prerelease,
          }),
          signal: AbortSignal.timeout(15000),
        });
        if (!createResp.ok) {
          res.status(createResp.status === 403 || createResp.status === 401 ? createResp.status : 502).json({
            error: `GitHub could not create the release (HTTP ${createResp.status}). Ensure your token has Contents: Read & write permission.`,
          });
          return;
        }
        releaseData = (await createResp.json()) as {
          html_url?: string;
          upload_url?: string;
          draft?: boolean;
          prerelease?: boolean;
        };
      }

      if (!releaseData?.upload_url || !releaseData?.html_url) {
        res.status(502).json({ error: 'GitHub release response did not include an upload URL.' });
        return;
      }

      // 3. Strictly allowlist uploads.github.com before transmitting token + file bytes
      const uploadUrl = parseGitHubUploadUrl(releaseData.upload_url, safeFileName);
      if (!uploadUrl) {
        res.status(502).json({ error: 'Rejected unexpected GitHub asset upload host.' });
        return;
      }

      const contentType = guessMimeType(safeFileName);
      const uploadResp = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          ...headers,
          'Content-Type': contentType,
          'Content-Length': String(req.body.length),
        },
        body: new Uint8Array(req.body),
        signal: AbortSignal.timeout(180000),
      });

      if (!uploadResp.ok) {
        res.status(uploadResp.status === 422 ? 409 : 502).json({
          error:
            uploadResp.status === 422
              ? `Asset "${safeFileName}" already exists on release "${rawTag}". Use a new tag version.`
              : `Asset upload failed on GitHub (HTTP ${uploadResp.status}).`,
        });
        return;
      }

      const assetData = (await uploadResp.json()) as {
        name?: string;
        size?: number;
        browser_download_url?: string;
      };

      res.json({
        ok: true,
        repoFullName: verification.repo.fullName,
        tagName: rawTag,
        draft: Boolean(releaseData.draft),
        prerelease: Boolean(releaseData.prerelease),
        releaseUrl: releaseData.html_url,
        assetName: String(assetData.name || safeFileName),
        assetSizeBytes: Number(assetData.size || req.body.length),
        assetDownloadUrl:
          typeof assetData.browser_download_url === 'string'
            ? assetData.browser_download_url
            : null,
      });
    } catch (err) {
      const message =
        err instanceof Error ? err.message.slice(0, 220) : 'Failed to upload local file to GitHub Release.';
      res.status(500).json({ error: message });
    }
  },
);

const SAFE_WORKFLOW_FILENAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,60}\.(ya?ml)$/;
const SAFE_BRANCH_REGEX = /^[A-Za-z0-9._/-]{1,80}$/;
const SAFE_DOMAIN_REGEX = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/i;
const SAFE_REPO_NAME_REGEX = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const ALLOWED_REPO_FILES = new Set([
  'README.md',
  '.nojekyll',
  'CNAME',
  'LICENSE',
  '.github/dependabot.yml',
]);

function isSafeBranch(branch: string): boolean {
  return SAFE_BRANCH_REGEX.test(branch) && !branch.startsWith('-') && !branch.includes('..') && !branch.endsWith('/');
}

async function upsertGitHubRepoFile(params: {
  headers: Record<string, string>;
  owner: string;
  repo: string;
  filePath: string;
  content: string;
  message: string;
  branch: string;
}): Promise<{ ok: true; htmlUrl: string; sha: string; updated: boolean } | { ok: false; status: number; error: string }> {
  const encodedPath = params.filePath.split('/').map(encodeURIComponent).join('/');
  const apiUrl = `https://api.github.com/repos/${encodeURIComponent(params.owner)}/${encodeURIComponent(params.repo)}/contents/${encodedPath}`;

  let existingSha: string | undefined;
  const getResp = await fetch(`${apiUrl}?ref=${encodeURIComponent(params.branch)}`, {
    headers: params.headers,
    signal: AbortSignal.timeout(10000),
  });
  if (getResp.ok) {
    const existing = (await getResp.json().catch(() => ({}))) as { sha?: string };
    if (typeof existing.sha === 'string') existingSha = existing.sha;
  }

  const body: Record<string, unknown> = {
    message: params.message.slice(0, 140),
    content: Buffer.from(params.content, 'utf-8').toString('base64'),
    branch: params.branch,
  };
  if (existingSha) body.sha = existingSha;

  const putResp = await fetch(apiUrl, {
    method: 'PUT',
    headers: { ...params.headers, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });

  if (!putResp.ok) {
    const errBody = (await putResp.json().catch(() => ({}))) as { message?: string };
    const hint =
      putResp.status === 403 || putResp.status === 404
        ? params.filePath.startsWith('.github/workflows/')
          ? ' Token requires the "workflow" scope (classic) or "Workflows: Read and write" (fine-grained).'
          : ' Check that your token has Contents write permission on this repository.'
        : '';
    return {
      ok: false,
      status: putResp.status === 401 ? 401 : putResp.status === 403 ? 403 : 502,
      error: `${errBody.message || `GitHub returned HTTP ${putResp.status}.`}${hint}`,
    };
  }

  const result = (await putResp.json()) as { content?: { html_url?: string; sha?: string } };
  return {
    ok: true,
    htmlUrl:
      typeof result.content?.html_url === 'string'
        ? result.content.html_url
        : `https://github.com/${params.owner}/${params.repo}/blob/${encodeURIComponent(params.branch)}/${encodedPath}`,
    sha: String(result.content?.sha || ''),
    updated: Boolean(existingSha),
  };
}

function defaultPagesUrl(owner: string, repo: string): string {
  const isUserSite = repo.toLowerCase() === `${owner.toLowerCase()}.github.io`;
  return isUserSite ? `https://${owner.toLowerCase()}.github.io/` : `https://${owner.toLowerCase()}.github.io/${repo}/`;
}

app.post('/api/github-hub/status', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }

    const headers = userGitHubHeaders(token);
    const { owner, name } = verification.repo;
    const repoBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

    const [pagesResp, branchesResp, workflowsResp, runsResp] = await Promise.all([
      fetch(`${repoBase}/pages`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null),
      fetch(`${repoBase}/branches?per_page=30`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null),
      fetch(`${repoBase}/actions/workflows?per_page=30`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null),
      fetch(`${repoBase}/actions/runs?per_page=8`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null),
    ]);

    let pages: {
      enabled: boolean;
      htmlUrl: string | null;
      buildType: 'workflow' | 'legacy' | null;
      sourceBranch: string | null;
      sourcePath: string | null;
      status: string | null;
      cname: string | null;
      httpsEnforced: boolean;
    } = {
      enabled: false,
      htmlUrl: null,
      buildType: null,
      sourceBranch: null,
      sourcePath: null,
      status: null,
      cname: null,
      httpsEnforced: false,
    };

    if (pagesResp && pagesResp.ok) {
      const pData = (await pagesResp.json().catch(() => ({}))) as {
        html_url?: string;
        build_type?: 'workflow' | 'legacy';
        status?: string | null;
        cname?: string | null;
        https_enforced?: boolean;
        source?: { branch?: string; path?: string };
      };
      pages = {
        enabled: true,
        htmlUrl: typeof pData.html_url === 'string' ? pData.html_url : defaultPagesUrl(owner, name),
        buildType: pData.build_type === 'workflow' ? 'workflow' : 'legacy',
        sourceBranch: typeof pData.source?.branch === 'string' ? pData.source.branch : null,
        sourcePath: typeof pData.source?.path === 'string' ? pData.source.path : null,
        status: typeof pData.status === 'string' ? pData.status : null,
        cname: typeof pData.cname === 'string' ? pData.cname : null,
        httpsEnforced: Boolean(pData.https_enforced),
      };
    }

    let branches: string[] = [verification.repo.defaultBranch];
    if (branchesResp && branchesResp.ok) {
      const bData = (await branchesResp.json().catch(() => [])) as Array<{ name?: string }>;
      if (Array.isArray(bData) && bData.length > 0) {
        branches = bData.map((b) => String(b.name || '')).filter(Boolean);
      }
    }

    let workflows: Array<{ id: number; name: string; path: string; state: string; htmlUrl: string }> = [];
    if (workflowsResp && workflowsResp.ok) {
      const wData = (await workflowsResp.json().catch(() => ({}))) as {
        workflows?: Array<{ id?: number; name?: string; path?: string; state?: string; html_url?: string }>;
      };
      workflows = (wData.workflows || []).slice(0, 30).map((w) => ({
        id: Number(w.id || 0),
        name: String(w.name || 'Workflow'),
        path: String(w.path || ''),
        state: String(w.state || 'active'),
        htmlUrl: String(w.html_url || verification.repo.htmlUrl),
      }));
    }

    let runs: Array<{
      id: number;
      name: string;
      status: string;
      conclusion: string | null;
      event: string;
      headBranch: string;
      htmlUrl: string;
      createdAt: string;
    }> = [];
    if (runsResp && runsResp.ok) {
      const rData = (await runsResp.json().catch(() => ({}))) as {
        workflow_runs?: Array<{
          id?: number;
          name?: string;
          status?: string;
          conclusion?: string | null;
          event?: string;
          head_branch?: string;
          html_url?: string;
          created_at?: string;
        }>;
      };
      runs = (rData.workflow_runs || []).slice(0, 8).map((r) => ({
        id: Number(r.id || 0),
        name: String(r.name || 'Run'),
        status: String(r.status || 'queued'),
        conclusion: typeof r.conclusion === 'string' ? r.conclusion : null,
        event: String(r.event || 'push'),
        headBranch: String(r.head_branch || ''),
        htmlUrl: String(r.html_url || verification.repo.htmlUrl),
        createdAt: String(r.created_at || ''),
      }));
    }

    const hasWorkflowScope =
      verification.tokenKind === 'fine-grained' ||
      verification.scopes.includes('workflow');

    res.json({
      ...verification,
      hasWorkflowScope,
      predictedPagesUrl: defaultPagesUrl(owner, name),
      pages,
      branches,
      workflows,
      runs,
    });
  } catch {
    res.status(502).json({ error: 'Unable to reach GitHub API right now.' });
  }
});

app.post('/api/github-hub/create-repo', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Please confirm repository creation before continuing.' });
    return;
  }
  const repoName = typeof req.body?.name === 'string' ? req.body.name.trim() : '';
  const description = typeof req.body?.description === 'string' ? req.body.description.trim().slice(0, 240) : '';
  const isPrivate = req.body?.isPrivate === true;

  if (!SAFE_REPO_NAME_REGEX.test(repoName)) {
    res.status(400).json({ error: 'Invalid repository name. Use letters, numbers, dots, underscores, or hyphens.' });
    return;
  }

  try {
    const headers = userGitHubHeaders(token);
    const createResp = await fetch('https://api.github.com/user/repos', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: repoName,
        description,
        private: isPrivate,
        auto_init: true,
        homepage: '',
      }),
      signal: AbortSignal.timeout(15000),
    });

    const data = (await createResp.json().catch(() => ({}))) as {
      full_name?: string;
      html_url?: string;
      default_branch?: string;
      private?: boolean;
      message?: string;
    };

    if (!createResp.ok || !data.full_name) {
      const status = createResp.status === 401 ? 401 : createResp.status === 422 ? 409 : 502;
      res.status(status).json({
        error: data.message || `Failed to create repository on GitHub (HTTP ${createResp.status}).`,
      });
      return;
    }

    const [ownerPart, namePart] = data.full_name.split('/');
    res.status(201).json({
      ok: true,
      fullName: data.full_name,
      htmlUrl: String(data.html_url || `https://github.com/${data.full_name}`),
      defaultBranch: String(data.default_branch || 'main'),
      private: Boolean(data.private),
      predictedPagesUrl: ownerPart && namePart ? defaultPagesUrl(ownerPart, namePart) : null,
    });
  } catch {
    res.status(502).json({ error: 'Unable to reach GitHub API right now.' });
  }
});

app.post('/api/github-hub/pages/configure', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Please confirm this GitHub Pages change before applying.' });
    return;
  }

  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const action = typeof req.body?.action === 'string' ? req.body.action : 'enable';
  const buildType = req.body?.buildType === 'workflow' ? 'workflow' : 'legacy';
  const sourceBranch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : 'gh-pages';
  const sourcePath = req.body?.path === '/docs' ? '/docs' : '/';
  const rawCname = typeof req.body?.cname === 'string' ? req.body.cname.trim().toLowerCase() : '';
  const httpsEnforced = req.body?.httpsEnforced === true;

  if (buildType === 'legacy' && action !== 'disable' && !isSafeBranch(sourceBranch)) {
    res.status(400).json({ error: 'Invalid Pages source branch name.' });
    return;
  }
  if (rawCname && !SAFE_DOMAIN_REGEX.test(rawCname)) {
    res.status(400).json({ error: 'Enter a valid custom domain name (for example: app.example.com).' });
    return;
  }

  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    if (!verification.canPublishRelease) {
      res.status(403).json({ error: verification.scopeHint || 'Write permission is required to configure GitHub Pages.' });
      return;
    }

    const headers = userGitHubHeaders(token);
    const { owner, name } = verification.repo;
    const pagesUrl = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/pages`;

    if (action === 'disable') {
      const delResp = await fetch(pagesUrl, {
        method: 'DELETE',
        headers,
        signal: AbortSignal.timeout(12000),
      });
      if (!delResp.ok && delResp.status !== 404) {
        res.status(502).json({ error: `Could not disable GitHub Pages (HTTP ${delResp.status}).` });
        return;
      }
      res.json({ ok: true, enabled: false });
      return;
    }

    const checkResp = await fetch(pagesUrl, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    const exists = checkResp.ok;

    const payload: Record<string, unknown> = { build_type: buildType };
    if (buildType === 'legacy') {
      payload.source = { branch: sourceBranch, path: sourcePath };
    }
    if (exists) {
      payload.cname = rawCname || null;
      if (httpsEnforced) payload.https_enforced = true;
    }

    const resp = await fetch(pagesUrl, {
      method: exists ? 'PUT' : 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(15000),
    });

    if (!resp.ok && resp.status !== 204) {
      const errBody = (await resp.json().catch(() => ({}))) as { message?: string };
      res.status(resp.status === 403 ? 403 : 502).json({
        error: `${errBody.message || `GitHub Pages API returned HTTP ${resp.status}.`} Ensure your token has Pages/Admin write access (classic "repo" or fine-grained "Pages: Read and write").`,
      });
      return;
    }

    const refreshed = await fetch(pagesUrl, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null);
    const rData = refreshed && refreshed.ok ? ((await refreshed.json().catch(() => ({}))) as { html_url?: string; status?: string | null; cname?: string | null }) : {};

    res.json({
      ok: true,
      enabled: true,
      buildType,
      sourceBranch: buildType === 'legacy' ? sourceBranch : null,
      sourcePath: buildType === 'legacy' ? sourcePath : null,
      cname: typeof rData.cname === 'string' ? rData.cname : rawCname || null,
      status: typeof rData.status === 'string' ? rData.status : 'building',
      htmlUrl: typeof rData.html_url === 'string' ? rData.html_url : defaultPagesUrl(owner, name),
    });
  } catch {
    res.status(502).json({ error: 'Unable to configure GitHub Pages right now.' });
  }
});

app.post('/api/github-hub/pages/deploy-built', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Please confirm deploying your built app to GitHub Pages.' });
    return;
  }

  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const targetBranch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : 'gh-pages';
  const rawCname = typeof req.body?.cname === 'string' ? req.body.cname.trim().toLowerCase() : '';
  const spaFallback = req.body?.spaFallback !== false;
  const previewSessionId =
    typeof req.body?.previewSessionId === 'string' && UUID_REGEX.test(req.body.previewSessionId)
      ? req.body.previewSessionId
      : null;

  if (!isSafeBranch(targetBranch)) {
    res.status(400).json({ error: 'Invalid target branch name.' });
    return;
  }
  if (rawCname && !SAFE_DOMAIN_REGEX.test(rawCname)) {
    res.status(400).json({ error: 'Enter a valid custom domain name.' });
    return;
  }

  const session = previewSessionId ? previewSessions.get(previewSessionId) : undefined;
  if (!session || session.expiresAt <= Date.now() || !session.files.has('index.html')) {
    res.status(400).json({ error: 'Build the app first (or wait for the build to complete) before deploying to GitHub Pages.' });
    return;
  }

  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    if (!verification.canPublishRelease) {
      res.status(403).json({ error: verification.scopeHint || 'Write permission is required to deploy to GitHub Pages.' });
      return;
    }

    const headers = userGitHubHeaders(token);
    const { owner, name } = verification.repo;
    const repoBase = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}`;

    // Prepare files list (skip source maps to stay compact; add .nojekyll, optional 404.html SPA fallback & CNAME)
    const entries: Array<{ path: string; buf: Buffer }> = [];
    let totalBytes = 0;
    const MAX_PAGES_FILES = 500;
    const MAX_PAGES_BYTES = 35 * 1024 * 1024;
    for (const [relPath, buf] of session.files.entries()) {
      if (relPath.endsWith('.map')) continue;
      if (entries.length >= MAX_PAGES_FILES) break;
      if (totalBytes + buf.length > MAX_PAGES_BYTES) break;
      entries.push({ path: relPath, buf });
      totalBytes += buf.length;
    }
    entries.push({ path: '.nojekyll', buf: Buffer.from('', 'utf-8') });
    if (spaFallback && !session.files.has('404.html')) {
      const idxBuf = session.files.get('index.html');
      if (idxBuf) entries.push({ path: '404.html', buf: idxBuf });
    }
    if (rawCname) {
      entries.push({ path: 'CNAME', buf: Buffer.from(`${rawCname}\n`, 'utf-8') });
    }

    // Check if branch already exists to chain parent commit
    let parentSha: string | null = null;
    const refResp = await fetch(`${repoBase}/git/ref/heads/${encodeURIComponent(targetBranch)}`, {
      headers,
      signal: AbortSignal.timeout(10000),
    });
    if (refResp.ok) {
      const refData = (await refResp.json().catch(() => ({}))) as { object?: { sha?: string } };
      if (typeof refData.object?.sha === 'string') parentSha = refData.object.sha;
    }

    // Upload blobs with bounded concurrency (6)
    const treeItems: Array<{ path: string; mode: '100644'; type: 'blob'; sha: string }> = [];
    const CONCURRENCY = 6;
    for (let i = 0; i < entries.length; i += CONCURRENCY) {
      const batch = entries.slice(i, i + CONCURRENCY);
      const created = await Promise.all(
        batch.map(async (item) => {
          const blobResp = await fetch(`${repoBase}/git/blobs`, {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
              content: item.buf.toString('base64'),
              encoding: 'base64',
            }),
            signal: AbortSignal.timeout(25000),
          });
          if (!blobResp.ok) {
            throw new Error(`Failed uploading "${item.path}" to GitHub (HTTP ${blobResp.status}).`);
          }
          const blobData = (await blobResp.json()) as { sha: string };
          return { path: item.path, mode: '100644' as const, type: 'blob' as const, sha: blobData.sha };
        }),
      );
      treeItems.push(...created);
    }

    // Create tree
    const treeResp = await fetch(`${repoBase}/git/trees`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ tree: treeItems }),
      signal: AbortSignal.timeout(25000),
    });
    if (!treeResp.ok) {
      throw new Error(`Failed creating Git tree on GitHub (HTTP ${treeResp.status}).`);
    }
    const treeData = (await treeResp.json()) as { sha: string };

    // Create commit
    const commitResp = await fetch(`${repoBase}/git/commits`, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        message: `Deploy built site to GitHub Pages via BloodForge (${entries.length} files)`,
        tree: treeData.sha,
        parents: parentSha ? [parentSha] : [],
      }),
      signal: AbortSignal.timeout(20000),
    });
    if (!commitResp.ok) {
      throw new Error(`Failed creating Git commit on GitHub (HTTP ${commitResp.status}).`);
    }
    const commitData = (await commitResp.json()) as { sha: string; html_url?: string };

    // Update or create branch ref
    const refMutResp = parentSha
      ? await fetch(`${repoBase}/git/refs/heads/${encodeURIComponent(targetBranch)}`, {
          method: 'PATCH',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ sha: commitData.sha, force: true }),
          signal: AbortSignal.timeout(15000),
        })
      : await fetch(`${repoBase}/git/refs`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify({ ref: `refs/heads/${targetBranch}`, sha: commitData.sha }),
          signal: AbortSignal.timeout(15000),
        });

    if (!refMutResp.ok) {
      throw new Error(`Failed updating branch "${targetBranch}" (HTTP ${refMutResp.status}).`);
    }

    // Automatically enable/update GitHub Pages to serve targetBranch /
    let pagesEnabled = false;
    let pagesUrl = rawCname ? `https://${rawCname}/` : defaultPagesUrl(owner, name);
    const pagesCheck = await fetch(`${repoBase}/pages`, { headers, signal: AbortSignal.timeout(10000) }).catch(() => null);
    const exists = Boolean(pagesCheck && pagesCheck.ok);
    const pagesBody: Record<string, unknown> = {
      build_type: 'legacy',
      source: { branch: targetBranch, path: '/' },
    };
    if (exists && rawCname) pagesBody.cname = rawCname;

    const pagesMut = await fetch(`${repoBase}/pages`, {
      method: exists ? 'PUT' : 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify(pagesBody),
      signal: AbortSignal.timeout(15000),
    }).catch(() => null);

    if (pagesMut && (pagesMut.ok || pagesMut.status === 204)) {
      pagesEnabled = true;
      const pJson = (await pagesMut.json().catch(() => ({}))) as { html_url?: string };
      if (typeof pJson.html_url === 'string') pagesUrl = pJson.html_url;
    }

    res.json({
      ok: true,
      branch: targetBranch,
      commitSha: commitData.sha,
      commitUrl: commitData.html_url || `https://github.com/${owner}/${name}/commit/${commitData.sha}`,
      fileCount: entries.length,
      pagesEnabled,
      pagesUrl,
    });
  } catch (err) {
    const message = err instanceof Error ? err.message.slice(0, 220) : 'Failed to deploy built app to GitHub Pages.';
    res.status(502).json({ error: message });
  }
});

app.post('/api/github-hub/workflow', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Please confirm committing this GitHub Actions workflow.' });
    return;
  }

  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
  const content = typeof req.body?.content === 'string' ? req.body.content : '';
  const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : '';
  const commitMessage =
    typeof req.body?.message === 'string' && req.body.message.trim()
      ? req.body.message.trim()
      : `Add GitHub Actions workflow ${fileName}`;

  if (!SAFE_WORKFLOW_FILENAME.test(fileName)) {
    res.status(400).json({ error: 'Workflow filename must end with .yml or .yaml and contain only safe characters.' });
    return;
  }
  if (!content.trim() || content.length > 128 * 1024) {
    res.status(400).json({ error: 'Workflow YAML must be non-empty and under 128 KB.' });
    return;
  }

  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    if (!verification.canPublishRelease) {
      res.status(403).json({ error: verification.scopeHint || 'Write access is required to add workflows.' });
      return;
    }

    const targetBranch = branch && isSafeBranch(branch) ? branch : verification.repo.defaultBranch;
    const saved = await upsertGitHubRepoFile({
      headers: userGitHubHeaders(token),
      owner: verification.repo.owner,
      repo: verification.repo.name,
      filePath: `.github/workflows/${fileName}`,
      content,
      message: commitMessage,
      branch: targetBranch,
    });

    if (!saved.ok) {
      res.status(saved.status).json({ error: saved.error });
      return;
    }

    res.json({
      ok: true,
      filePath: `.github/workflows/${fileName}`,
      branch: targetBranch,
      updated: saved.updated,
      htmlUrl: saved.htmlUrl,
    });
  } catch {
    res.status(502).json({ error: 'Unable to commit workflow file to GitHub.' });
  }
});

app.post('/api/github-hub/dispatch', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const workflowId = req.body?.workflowId;
  const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : '';

  const validWfId =
    (typeof workflowId === 'number' && Number.isSafeInteger(workflowId) && workflowId > 0) ||
    (typeof workflowId === 'string' && SAFE_WORKFLOW_FILENAME.test(workflowId));
  if (!validWfId) {
    res.status(400).json({ error: 'Invalid workflow identifier.' });
    return;
  }

  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    const targetBranch = branch && isSafeBranch(branch) ? branch : verification.repo.defaultBranch;
    const url = `https://api.github.com/repos/${encodeURIComponent(verification.repo.owner)}/${encodeURIComponent(verification.repo.name)}/actions/workflows/${encodeURIComponent(String(workflowId))}/dispatches`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: { ...userGitHubHeaders(token), 'Content-Type': 'application/json' },
      body: JSON.stringify({ ref: targetBranch }),
      signal: AbortSignal.timeout(12000),
    });

    if (resp.status !== 204 && !resp.ok) {
      const errBody = (await resp.json().catch(() => ({}))) as { message?: string };
      res.status(resp.status === 403 ? 403 : 400).json({
        error: `${errBody.message || `Could not trigger workflow (HTTP ${resp.status}).`} Make sure the workflow has "workflow_dispatch:" enabled.`,
      });
      return;
    }

    res.json({ ok: true, branch: targetBranch });
  } catch {
    res.status(502).json({ error: 'Unable to trigger workflow on GitHub.' });
  }
});

app.post('/api/github-hub/rerun', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const runId = Number(req.body?.runId);
  if (!Number.isSafeInteger(runId) || runId <= 0) {
    res.status(400).json({ error: 'Invalid workflow run ID.' });
    return;
  }
  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    const url = `https://api.github.com/repos/${encodeURIComponent(verification.repo.owner)}/${encodeURIComponent(verification.repo.name)}/actions/runs/${runId}/rerun`;
    const resp = await fetch(url, {
      method: 'POST',
      headers: userGitHubHeaders(token),
      signal: AbortSignal.timeout(12000),
    });
    if (resp.status !== 201 && !resp.ok) {
      const errBody = (await resp.json().catch(() => ({}))) as { message?: string };
      res.status(resp.status === 403 ? 403 : 400).json({
        error: errBody.message || `Could not re-run workflow (HTTP ${resp.status}).`,
      });
      return;
    }
    res.json({ ok: true, runId });
  } catch {
    res.status(502).json({ error: 'Unable to re-run workflow on GitHub.' });
  }
});

app.post('/api/github-hub/repo-file', async (req: Request, res: Response) => {
  res.setHeader('Cache-Control', 'no-store');
  const token = readBearerToken(req);
  if (!token) {
    res.status(401).json({ error: 'Missing or invalid GitHub Personal Access Token.' });
    return;
  }
  if (req.body?.confirmed !== true) {
    res.status(400).json({ error: 'Please confirm committing this file to your repository.' });
    return;
  }

  const rawRepo = typeof req.body?.repo === 'string' ? req.body.repo : '';
  const filePath = typeof req.body?.filePath === 'string' ? req.body.filePath.trim() : '';
  const content = typeof req.body?.content === 'string' ? req.body.content : '';
  const branch = typeof req.body?.branch === 'string' ? req.body.branch.trim() : '';

  if (!ALLOWED_REPO_FILES.has(filePath)) {
    res.status(400).json({ error: 'Unsupported repository file path.' });
    return;
  }
  if (content.length > 128 * 1024) {
    res.status(400).json({ error: 'File content exceeds the 128 KB limit.' });
    return;
  }

  try {
    const verification = await verifyGitHubTokenAndRepo(token, rawRepo);
    if (!verification.ok) {
      res.status(verification.status).json({ error: verification.error });
      return;
    }
    if (!verification.canPublishRelease) {
      res.status(403).json({ error: verification.scopeHint || 'Write permission is required.' });
      return;
    }

    const targetBranch = branch && isSafeBranch(branch) ? branch : verification.repo.defaultBranch;
    const saved = await upsertGitHubRepoFile({
      headers: userGitHubHeaders(token),
      owner: verification.repo.owner,
      repo: verification.repo.name,
      filePath,
      content,
      message: `Add or update ${filePath} via BloodForge`,
      branch: targetBranch,
    });

    if (!saved.ok) {
      res.status(saved.status).json({ error: saved.error });
      return;
    }

    res.json({
      ok: true,
      filePath,
      branch: targetBranch,
      updated: saved.updated,
      htmlUrl: saved.htmlUrl,
    });
  } catch {
    res.status(502).json({ error: 'Unable to commit file to GitHub.' });
  }
});

app.post('/api/export/self-prepare', async (req: Request, res: Response) => {
  const targetRaw = typeof req.body?.target === 'string' ? req.body.target : 'win-x64-exe';
  const targetMap: Record<
    string,
    { bunTarget: string; outName: string; hideConsole: boolean; portable: boolean; wrapZip: boolean }
  > = {
    'win-x64-exe': { bunTarget: 'bun-windows-x64', outName: 'bloodforge-x64.exe', hideConsole: true, portable: false, wrapZip: false },
    'win-x64-portable': { bunTarget: 'bun-windows-x64', outName: 'bloodforge-portable-x64.exe', hideConsole: true, portable: true, wrapZip: true },
    'linux-x64': { bunTarget: 'bun-linux-x64', outName: 'bloodforge-linux-x64', hideConsole: false, portable: true, wrapZip: true },
    'macos-arm64': { bunTarget: 'bun-darwin-arm64', outName: 'bloodforge-macos-arm64', hideConsole: false, portable: true, wrapZip: true },
    'macos-x64': { bunTarget: 'bun-darwin-x64', outName: 'bloodforge-macos-x64', hideConsole: false, portable: true, wrapZip: true },
  };
  const spec = targetMap[targetRaw];
  if (!spec) {
    res.status(400).json({ error: 'Unsupported self-export desktop target.' });
    return;
  }

  if (activeExeBuilds >= MAX_CONCURRENT_EXE_BUILDS) {
    res.status(429).json({
      error: 'Another desktop executable build is running right now. Please try again in a few seconds.',
    });
    return;
  }

  pruneExportArtifacts(160 * 1024 * 1024);
  activeExeBuilds += 1;
  let tempDir: string | null = null;
  const cleanup = () => {
    if (tempDir) {
      const dir = tempDir;
      tempDir = null;
      fs.promises.rm(dir, { recursive: true, force: true }).catch(() => {});
    }
  };

  try {
    const distDir = path.resolve(__dirname, 'dist');
    if (!fs.existsSync(path.join(distDir, 'index.html'))) {
      await execFileAsync('npm', ['run', 'build'], { cwd: __dirname, timeout: 120000 });
    }
    const { files } = collectOutputFiles(distDir);
    if (!files.has('index.html')) {
      throw new Error('Could not locate compiled frontend dist/index.html for self-export.');
    }

    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bf-self-'));
    const assetsPath = path.join(tempDir, 'embedded_assets.json');
    const serverBundlePath = path.join(tempDir, 'server_bundle.js');
    const launcherPath = path.join(tempDir, 'launcher.ts');
    const outPath = path.join(tempDir, spec.outName);

    const assetsObj: Record<string, { mime: string; b64: string }> = {};
    for (const [relPath, buf] of files.entries()) {
      assetsObj[relPath] = { mime: guessMimeType(relPath), b64: buf.toString('base64') };
    }
    fs.writeFileSync(assetsPath, JSON.stringify(assetsObj));

    await execFileAsync(
      'bun',
      [
        'build',
        path.resolve(__dirname, 'server.ts'),
        '--target=bun',
        '--define',
        'process.env.NODE_ENV="production"',
        ...FULLSTACK_EXTERNAL_FLAGS,
        '--outfile',
        serverBundlePath,
      ],
      { cwd: __dirname, timeout: 60000 },
    );

    const selfEnvExPath = path.resolve(__dirname, '.env.example');
    const selfEnvExample = fs.existsSync(selfEnvExPath)
      ? sanitizeEnvExampleText(fs.readFileSync(selfEnvExPath, 'utf-8'))
      : 'GEMINI_API_KEY="MY_GEMINI_API_KEY"\nGITHUB_TOKEN=""';

    const launcherCode = buildWindowsLauncherCode({
      appTitle: 'BloodForge',
      packageName: 'bloodforge',
      width: 1320,
      height: 860,
      portable: spec.portable,
      appUrl: null,
      repoUrl: 'https://github.com',
      hasEmbeddedAssets: true,
      hasServerBundle: true,
      aiEnvVars: ['GEMINI_API_KEY', 'GITHUB_TOKEN'],
      envExampleContent: selfEnvExample,
    });
    fs.writeFileSync(launcherPath, launcherCode, 'utf-8');

    writeDevToolStubs(tempDir);

    const compileArgs = [
      'build',
      '--compile',
      `--target=${spec.bunTarget}`,
      ...(spec.hideConsole ? ['--windows-hide-console'] : []),
      launcherPath,
      '--outfile',
      outPath,
    ];
    await execFileAsync('bun', compileArgs, { cwd: tempDir, timeout: 180000 });

    fs.promises.rm(assetsPath, { force: true }).catch(() => {});
    fs.promises.rm(serverBundlePath, { force: true }).catch(() => {});
    fs.promises.rm(launcherPath, { force: true }).catch(() => {});

    if (!fs.existsSync(outPath)) {
      throw new Error('Compiler did not produce executable output.');
    }

    if (spec.wrapZip) {
      const zipName = `${spec.outName}.zip`;
      const zipPath = path.join(tempDir, zipName);
      const zip = new JSZip();
      const folder = zip.folder('bloodforge');
      if (!folder) throw new Error('Could not initialize archive.');
      folder.file(spec.outName, fs.createReadStream(outPath), { unixPermissions: '755' });
      folder.folder('data');
      folder.file('.env.example', `${selfEnvExample}\n`);
      folder.file(
        'README.txt',
        `BloodForge Full-Stack Desktop (${targetRaw})\n\nRuns the complete BloodForge frontend and Express API server locally on 127.0.0.1.\nRename .env.example to .env next to the executable (or place .env in ~/.bloodforge/.env) to supply GITHUB_TOKEN or AI keys for packaged apps.\n`,
      );
      await new Promise<void>((resolve, reject) => {
        const ws = fs.createWriteStream(zipPath);
        const zs = zip.generateNodeStream({
          type: 'nodebuffer',
          streamFiles: true,
          compression: 'DEFLATE',
          compressionOptions: { level: 3 },
        });
        ws.on('finish', resolve);
        ws.on('error', reject);
        zs.on('error', reject);
        zs.pipe(ws);
      });
      fs.promises.rm(outPath, { force: true }).catch(() => {});
      const stat = fs.statSync(zipPath);
      const art = storeExportArtifact({
        dir: tempDir,
        filePath: zipPath,
        fileName: zipName,
        mimeType: 'application/zip',
        size: stat.size,
      });
      tempDir = null;
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        ok: true,
        downloadId: art.id,
        fileName: art.fileName,
        size: art.size,
        mimeType: art.mimeType,
        expiresAt: art.expiresAt,
      });
      return;
    }

    const stat = fs.statSync(outPath);
    const art = storeExportArtifact({
      dir: tempDir,
      filePath: outPath,
      fileName: spec.outName,
      mimeType: 'application/vnd.microsoft.portable-executable',
      size: stat.size,
    });
    tempDir = null;
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      downloadId: art.id,
      fileName: art.fileName,
      size: art.size,
      mimeType: art.mimeType,
      expiresAt: art.expiresAt,
    });
  } catch (err) {
    cleanup();
    const message = err instanceof Error ? err.message.slice(0, 220) : 'Self-export compilation failed.';
    res.status(500).json({ error: `BloodForge self-export failed: ${message}` });
  } finally {
    activeExeBuilds = Math.max(0, activeExeBuilds - 1);
  }
});

app.all('/api/*', (req: Request, res: Response) => {
  res.status(404).json({
    error: `API endpoint not found: ${req.method} ${req.path}`,
  });
});

async function startServer() {
  const isProduction = process.env.NODE_ENV === 'production';

  if (isProduction) {
    const embeddedMap = (
      globalThis as { __BF_EMBEDDED_ASSETS__?: Record<string, { mime: string; b64: string }> }
    ).__BF_EMBEDDED_ASSETS__;

    if (embeddedMap && Object.keys(embeddedMap).length > 0) {
      const indexEntry = embeddedMap['index.html'];
      app.get('*', (req: Request, res: Response) => {
        let reqPath = '';
        try {
          reqPath = decodeURIComponent(req.path).replace(/\\/g, '/').replace(/^\/+/, '');
        } catch {
          res.status(400).send('Bad Request');
          return;
        }
        if (!reqPath || reqPath.endsWith('/')) reqPath += 'index.html';
        const hit = embeddedMap[reqPath];
        if (hit) {
          res.setHeader('Content-Type', hit.mime || guessMimeType(reqPath));
          res.setHeader('Cache-Control', 'no-store');
          res.send(Buffer.from(hit.b64, 'base64'));
          return;
        }
        if (!path.extname(reqPath) && indexEntry) {
          res.setHeader('Content-Type', indexEntry.mime || 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.send(Buffer.from(indexEntry.b64, 'base64'));
          return;
        }
        res.status(404).send('Not Found');
      });
    } else {
      const distCandidates = [
        process.env.BF_DIST_DIR ? path.resolve(process.env.BF_DIST_DIR) : '',
        path.resolve(__dirname, 'dist'),
        path.resolve(process.cwd(), 'dist'),
      ].filter(Boolean);
      const distPath =
        distCandidates.find((dir) => fs.existsSync(path.join(dir, 'index.html'))) ||
        distCandidates[0];
      const indexHtmlPath = path.join(distPath, 'index.html');
      app.use(express.static(distPath));
      app.get('*', (_req: Request, res: Response) => {
        try {
          const html = fs.readFileSync(indexHtmlPath);
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader('Cache-Control', 'no-store');
          res.send(html);
        } catch {
          res.status(500).send('Application assets could not be loaded.');
        }
      });
    }
  } else {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const port = Number(process.env.PORT) || 3000;
  const host = process.env.BF_HOST || '0.0.0.0';
  const server = app.listen(port, host, () => {
    console.log(`BloodForge server running on http://${host === '0.0.0.0' ? 'localhost' : host}:${port}`);
  });
  server.requestTimeout = 600000;
  server.headersTimeout = 605000;
}

process.on('unhandledRejection', (err) => {
  console.error('[BloodForge] Unhandled rejection:', err);
});

process.on('uncaughtException', (err) => {
  console.error('[BloodForge] Uncaught exception:', err);
});

startServer().catch((err) => {
  console.error('Failed to start BloodForge server:', err);
  process.exit(1);
});
