import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Download,
  ExternalLink,
  FileArchive,
  Globe,
  Loader2,
  Moon,
  Play,
  Search,
  ShieldCheck,
  Sun,
  Upload,
} from 'lucide-react';
import type {
  AiRequirementsInfo,
  BloodCapability,
  BloodDialect,
  BuildLogLine,
  BuildStage,
  DesktopConfig,
  ExportTargetId,
  GeneratedFile,
  HistoryRecord,
  InspectedRepo,
  PackageFormat,
  SourceKind,
  UiLanguage,
  WindowChrome,
  WindowsArch,
} from './types';
import { ALL_CAPABILITIES, CAPABILITY_META, getCopy } from './lib/i18n';
import {
  archShortLabel,
  buildDefaultConfig,
  generateProjectFiles,
  outputArtifactFile,
  targetTriple,
} from './lib/bloodGenerator';
import { BLOODFORGE_ENGINE_FILES } from './lib/engineSource';
import { fetchWithRetry, friendlyFetchError, readJsonSafe } from './lib/net';
import { CodeInspector } from './components/CodeInspector';
import { WindowsPreview } from './components/WindowsPreview';
import { BuildConsole } from './components/BuildConsole';
import { ExportsView } from './components/ExportsView';
import { GitHubReleaseModal } from './components/GitHubReleaseModal';
import { GitHubPagesModal } from './components/GitHubPagesModal';
import { HistoryView } from './components/HistoryView';
import { AgentsView } from './components/AgentsView';

type ActiveView = 'converter' | 'blueprint' | 'agents' | 'engine' | 'history';
type InspectorTab = 'preview' | 'logs' | 'code';

const HISTORY_STORAGE_KEY = 'bloodforge_history_v1';
const THEME_STORAGE_KEY = 'bloodforge_theme_v1';
const EXAMPLE_REPOS = ['anomalyco/blood', 'excalidraw/excalidraw', 'BurntSushi/ripgrep'];

function formatCompact(n: number): string {
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(n);
}

function loadHistory(): HistoryRecord[] {
  try {
    const raw = window.localStorage.getItem(HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as HistoryRecord[]).slice(0, 20) : [];
  } catch {
    return [];
  }
}

export default function App() {
  const [lang, setLang] = useState<UiLanguage>('en');
  const [isDark, setIsDark] = useState<boolean>(() => {
    try {
      return window.localStorage.getItem(THEME_STORAGE_KEY) === 'dark';
    } catch {
      return false;
    }
  });
  const [activeView, setActiveView] = useState<ActiveView>('converter');
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>('preview');
  const [sourceMode, setSourceMode] = useState<SourceKind>('github');
  const [dragOverZip, setDragOverZip] = useState(false);

  const [repoInput, setRepoInput] = useState('https://github.com/excalidraw/excalidraw');
  const [webUrlInput, setWebUrlInput] = useState('https://excalidraw.com');
  const [inspecting, setInspecting] = useState(false);
  const [inspectError, setInspectError] = useState<string | null>(null);
  const [repo, setRepo] = useState<InspectedRepo | null>(null);
  const [config, setConfig] = useState<DesktopConfig | null>(null);
  const [activeFilePath, setActiveFilePath] = useState('package.blood');
  const [engineFilePath, setEngineFilePath] = useState('package.blood');
  const [downloading, setDownloading] = useState(false);
  const [buildingExe, setBuildingExe] = useState(false);
  const [exportingTarget, setExportingTarget] = useState<ExportTargetId | null>(null);
  const [exportProgress, setExportProgress] = useState<{
    target: ExportTargetId;
    percent: number;
    loadedBytes: number;
    totalBytes: number;
  } | null>(null);
  const [buildStage, setBuildStage] = useState<BuildStage>('idle');
  const [buildLogs, setBuildLogs] = useState<BuildLogLine[]>([]);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [releaseModalOpen, setReleaseModalOpen] = useState(false);
  const [releaseModalMode, setReleaseModalMode] = useState<'built' | 'local'>('built');
  const [hubModalOpen, setHubModalOpen] = useState(false);
  const [history, setHistory] = useState<HistoryRecord[]>(() => loadHistory());

  const initialFetchRef = useRef(false);
  const zipInputRef = useRef<HTMLInputElement | null>(null);
  const previewSectionRef = useRef<HTMLElement | null>(null);
  const logIdRef = useRef(1);
  const buildPollTimerRef = useRef<number | null>(null);
  const buildRunTokenRef = useRef(0);
  const t = getCopy(lang);

  const stopBuildPolling = useCallback(() => {
    buildRunTokenRef.current += 1;
    if (buildPollTimerRef.current !== null) {
      window.clearTimeout(buildPollTimerRef.current);
      buildPollTimerRef.current = null;
    }
  }, []);

  useEffect(() => stopBuildPolling, [stopBuildPolling]);

  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
  }, [lang]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', isDark);
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, isDark ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [isDark]);

  useEffect(() => {
    try {
      window.localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(history));
    } catch {
      // ignore storage errors
    }
  }, [history]);

  const generatedFiles: GeneratedFile[] = useMemo(() => {
    if (!repo || !config) return [];
    return generateProjectFiles(repo, config);
  }, [repo, config]);

  useEffect(() => {
    if (generatedFiles.length > 0 && !generatedFiles.some((f) => f.path === activeFilePath)) {
      setActiveFilePath(generatedFiles[0].path);
    }
  }, [generatedFiles, activeFilePath]);

  const handleInspect = useCallback(
    async (rawTarget?: string) => {
      const target = (rawTarget ?? repoInput).trim();
      if (!target) return;

      setRepoInput(target);
      setInspecting(true);
      setInspectError(null);
      setDownloadError(null);

      try {
        const resp = await fetchWithRetry('/api/inspect', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ repoUrl: target }),
        });

        const payload = await readJsonSafe<InspectedRepo & { error?: string }>(
          resp,
          lang,
          'Could not inspect this repository.',
        );
        if (!resp.ok) {
          throw new Error(payload.error || 'Could not inspect this repository.');
        }

        const nextDialect: BloodDialect = config?.dialect ?? 'anomaly';
        const nextConfig = buildDefaultConfig(payload, nextDialect);

        setRepo(payload);
        setConfig(nextConfig);
        setSourceMode('github');
        setActiveFilePath('package.blood');
        stopBuildPolling();
        setBuildStage(payload.previewId ? 'ready' : 'idle');
        setBuildLogs([]);
        setInspectorTab('preview');
        setActiveView('converter');

        const filesCount = generateProjectFiles(payload, nextConfig).length;
        setHistory((prev) => {
          const filtered = prev.filter((item) => item.repo.fullName !== payload.fullName);
          const entry: HistoryRecord = {
            id: `${payload.fullName}-${Date.now()}`,
            repo: payload,
            config: nextConfig,
            savedAt: new Date().toISOString(),
            fileCount: filesCount,
          };
          return [entry, ...filtered].slice(0, 16);
        });
      } catch (err) {
        setInspectError(friendlyFetchError(err, lang, 'Unable to reach GitHub API right now.'));
      } finally {
        setInspecting(false);
      }
    },
    [repoInput, config?.dialect, stopBuildPolling, lang],
  );

  const handleInspectUrl = useCallback(
    async (rawTarget?: string) => {
      const target = (rawTarget ?? webUrlInput).trim();
      if (!target) return;

      setWebUrlInput(target);
      setInspecting(true);
      setInspectError(null);
      setDownloadError(null);

      try {
        const resp = await fetchWithRetry('/api/inspect-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: target }),
        });

        const payload = await readJsonSafe<InspectedRepo & { error?: string }>(
          resp,
          lang,
          'Could not load this website URL.',
        );
        if (!resp.ok) {
          throw new Error(payload.error || 'Could not load this website URL.');
        }

        const nextDialect: BloodDialect = config?.dialect ?? 'anomaly';
        const nextConfig: DesktopConfig = {
          ...buildDefaultConfig(payload, nextDialect),
          appTitle: payload.displayTitle || payload.name,
          appUrl: payload.homepage || payload.htmlUrl,
          capabilities: ['.Net', '.Fs', '.Clipboard'],
        };

        setRepo(payload);
        setConfig(nextConfig);
        setSourceMode('url');
        setActiveFilePath('package.blood');
        stopBuildPolling();
        setBuildStage('idle');
        setBuildLogs([]);
        setInspectorTab('preview');
        setActiveView('converter');

        const filesCount = generateProjectFiles(payload, nextConfig).length;
        setHistory((prev) => {
          const filtered = prev.filter((item) => item.repo.htmlUrl !== payload.htmlUrl);
          const entry: HistoryRecord = {
            id: `${payload.fullName}-${Date.now()}`,
            repo: payload,
            config: nextConfig,
            savedAt: new Date().toISOString(),
            fileCount: filesCount,
          };
          return [entry, ...filtered].slice(0, 16);
        });

        window.requestAnimationFrame(() => {
          window.setTimeout(() => {
            previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }, 80);
        });
      } catch (err) {
        setInspectError(friendlyFetchError(err, lang, 'Unable to open this website URL right now.'));
      } finally {
        setInspecting(false);
      }
    },
    [webUrlInput, config?.dialect, stopBuildPolling, lang],
  );

  const handleZipUpload = useCallback(
    async (file: File | undefined | null) => {
      if (!file) return;
      if (!file.name.toLowerCase().endsWith('.zip')) {
        setInspectError('Please choose a .zip repository archive.');
        return;
      }
      if (file.size > 25 * 1024 * 1024) {
        setInspectError('ZIP file exceeds the 25 MB limit. Remove node_modules or build folders and try again.');
        return;
      }

      setInspecting(true);
      setInspectError(null);
      setDownloadError(null);

      try {
        const buffer = await file.arrayBuffer();
        const resp = await fetch('/api/inspect-zip', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/zip',
            'X-Zip-Filename': encodeURIComponent(file.name),
          },
          body: buffer,
        });

        const payload = await readJsonSafe<InspectedRepo & { error?: string }>(
          resp,
          lang,
          'Could not read this ZIP archive.',
        );
        if (!resp.ok) {
          throw new Error(payload.error || 'Could not read this ZIP archive.');
        }

        const nextDialect: BloodDialect = config?.dialect ?? 'anomaly';
        const nextConfig = buildDefaultConfig(payload, nextDialect);
        setRepo(payload);
        setConfig(nextConfig);
        setActiveFilePath('package.blood');
        stopBuildPolling();
        setBuildStage(payload.previewId ? 'ready' : 'idle');
        setBuildLogs([]);
        setInspectorTab('preview');
        setActiveView('converter');

        const filesCount = generateProjectFiles(payload, nextConfig).length;
        setHistory((prev) => {
          const filtered = prev.filter((item) => item.repo.fullName !== payload.fullName);
          const entry: HistoryRecord = {
            id: `${payload.fullName}-${Date.now()}`,
            repo: payload,
            config: nextConfig,
            savedAt: new Date().toISOString(),
            fileCount: filesCount,
          };
          return [entry, ...filtered].slice(0, 16);
        });
      } catch (err) {
        setInspectError(friendlyFetchError(err, lang, 'Unable to inspect uploaded ZIP file.'));
      } finally {
        setInspecting(false);
        if (zipInputRef.current) zipInputRef.current.value = '';
      }
    },
    [config?.dialect],
  );

  useEffect(() => {
    if (initialFetchRef.current) return;
    initialFetchRef.current = true;
    void handleInspect('excalidraw/excalidraw');
  }, [handleInspect]);

  async function downloadArchive(bundleName: string, files: GeneratedFile[]) {
    if (files.length === 0) return;
    setDownloading(true);
    setDownloadError(null);
    try {
      const resp = await fetch('/api/bundle', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          bundleName,
          files: files.map((f) => ({ path: f.path, content: f.content })),
        }),
      });
      if (!resp.ok) {
        const errPayload = (await resp.json().catch(() => ({}))) as { error?: string };
        throw new Error(errPayload.error || 'Archive generation failed.');
      }
      const blob = await resp.blob();
      const url = URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `${bundleName}.zip`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      URL.revokeObjectURL(url);
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed.');
    } finally {
      setDownloading(false);
    }
  }

  const appendBuildLog = useCallback((level: BuildLogLine['level'], text: string) => {
    const time = new Date().toLocaleTimeString('en-US', { hour12: false });
    const id = logIdRef.current++;
    setBuildLogs((prev) => [...prev.slice(-240), { id, time, level, text }]);
  }, []);

  async function handleBuildApp() {
    if (!repo) return;
    stopBuildPolling();
    const runToken = buildRunTokenRef.current;

    setBuildStage('extracting');
    setBuildLogs([]);
    setDownloadError(null);
    setActiveView('converter');
    setInspectorTab('logs');

    try {
      const resp = await fetch('/api/build-app', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          sourceSessionId: repo.sourceKind === 'zip' ? repo.sourceSessionId ?? null : null,
          owner: repo.owner,
          repo: repo.name,
          branch: repo.defaultBranch,
        }),
      });

      const startPayload = (await resp.json().catch(() => ({}))) as {
        jobId?: string;
        stage?: BuildStage;
        error?: string;
      };

      if (!resp.ok || !startPayload.jobId) {
        throw new Error(startPayload.error || `Build server returned HTTP ${resp.status}.`);
      }

      if (buildRunTokenRef.current !== runToken) return;

      const jobId = startPayload.jobId;
      let lastLogId = 0;
      let consecutiveErrors = 0;
      let loggedTransientNotice = false;
      const MAX_TRANSIENT_ERRORS = 10;

      const retryDelayFor = (attempt: number) =>
        attempt <= 2 ? 2000 : attempt <= 5 ? 3000 : 4000;

      const schedulePoll = (delayMs: number) => {
        if (buildRunTokenRef.current !== runToken) return;
        buildPollTimerRef.current = window.setTimeout(() => {
          void pollStatus();
        }, delayMs);
      };

      const pollStatus = async () => {
        if (buildRunTokenRef.current !== runToken) return;
        try {
          const statusResp = await fetch(
            `/api/build-app/status/${encodeURIComponent(jobId)}?since=${lastLogId}`,
            { cache: 'no-store' },
          );

          if (buildRunTokenRef.current !== runToken) return;

          if (statusResp.status === 404) {
            const msg = 'Build job expired or was cleared by a server restart. Please click Build App to retry.';
            setBuildStage('failed');
            appendBuildLog('error', msg);
            setDownloadError(msg);
            return;
          }

          if (!statusResp.ok) {
            consecutiveErrors += 1;
            const isGatewayError = statusResp.status === 502 || statusResp.status === 503 || statusResp.status === 504;
            if (!loggedTransientNotice && isGatewayError) {
              loggedTransientNotice = true;
              appendBuildLog('info', `Build server is busy or reconnecting (HTTP ${statusResp.status}). Retrying...`);
            }
            if (consecutiveErrors >= MAX_TRANSIENT_ERRORS) {
              throw new Error(
                isGatewayError
                  ? `The build server went offline or hit its memory limit while building this project (HTTP ${statusResp.status}). Wait a few seconds and click Build App to retry, or upload a prebuilt dist/ or build/ ZIP for very large monorepos.`
                  : `Lost contact with build status endpoint (HTTP ${statusResp.status}).`,
              );
            }
            schedulePoll(retryDelayFor(consecutiveErrors));
            return;
          }

          const data = await readJsonSafe<{
            status: 'running' | 'ready' | 'failed';
            stage?: BuildStage;
            lastLogId?: number;
            logs?: Array<{
              id: number;
              level: BuildLogLine['level'];
              text: string;
            }>;
            result?: {
              previewId: string;
              previewUrl: string;
              fileCount?: number;
              hasFullStackBackend?: boolean;
              aiRequirements?: AiRequirementsInfo;
            } | null;
            error?: string | null;
          }>(statusResp, lang, 'Could not read build status.');

          if (buildRunTokenRef.current !== runToken) return;
          consecutiveErrors = 0;
          loggedTransientNotice = false;

          if (Array.isArray(data.logs) && data.logs.length > 0) {
            for (const entry of data.logs) {
              if (entry.id > lastLogId) lastLogId = entry.id;
              appendBuildLog(entry.level || 'stdout', entry.text);
            }
          } else if (typeof data.lastLogId === 'number' && data.lastLogId > lastLogId) {
            lastLogId = data.lastLogId;
          }

          if (data.stage) {
            setBuildStage(data.stage);
          }

          if (data.status === 'ready' && data.result?.previewId && data.result?.previewUrl) {
            buildPollTimerRef.current = null;
            setBuildStage('ready');
            setRepo((prev) =>
              prev
                ? {
                    ...prev,
                    previewId: data.result!.previewId,
                    previewUrl: data.result!.previewUrl,
                    isStaticRunnable: true,
                    isSourceOnlyVite: false,
                    embeddedFileCount: data.result!.fileCount ?? prev.embeddedFileCount,
                    hasFullStackBackend: Boolean(data.result!.hasFullStackBackend),
                    aiRequirements: data.result!.aiRequirements ?? prev.aiRequirements,
                  }
                : prev,
            );
            setActiveView('converter');
            setInspectorTab('preview');
            window.requestAnimationFrame(() => {
              window.setTimeout(() => {
                previewSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
              }, 80);
            });
            return;
          }

          if (data.status === 'failed') {
            buildPollTimerRef.current = null;
            setBuildStage('failed');
            setDownloadError(data.error || 'Build pipeline failed.');
            return;
          }

          schedulePoll(1200);
        } catch (pollErr) {
          if (buildRunTokenRef.current !== runToken) return;
          consecutiveErrors += 1;
          if (consecutiveErrors >= MAX_TRANSIENT_ERRORS) {
            buildPollTimerRef.current = null;
            const msg =
              pollErr instanceof Error
                ? pollErr.message
                : 'Lost connection to the build server. Please click Build App to retry.';
            setBuildStage('failed');
            appendBuildLog('error', msg);
            setDownloadError(msg);
            return;
          }
          schedulePoll(2000);
        }
      };

      schedulePoll(500);
    } catch (err) {
      if (buildRunTokenRef.current !== runToken) return;
      const msg = friendlyFetchError(err, lang, 'Build pipeline failed.');
      setBuildStage('failed');
      appendBuildLog('error', msg);
      setDownloadError(msg);
    }
  }

  async function handleExportTarget(target: ExportTargetId) {
    if (!repo || !config) return;
    if (target === 'win-x86-blood-kit') {
      handleDownloadKit();
      return;
    }

    setExportingTarget(target);
    setExportProgress(null);
    if (target === 'win-x64-exe' || target === 'win-x64-portable') {
      setBuildingExe(true);
    }
    setDownloadError(null);

    let downloadId: string | null = null;
    try {
      const prepareResp = await fetchWithRetry('/api/export/prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          target,
          packageName: config.packageName,
          appTitle: config.appTitle,
          version: config.version,
          width: config.width,
          height: config.height,
          appUrl: config.appUrl,
          repoUrl: repo.htmlUrl,
          previewSessionId: repo.previewId ?? null,
        }),
      });

      if (!prepareResp.ok) {
        const rawText = await prepareResp.text().catch(() => '');
        let serverError: string | undefined;
        try {
          const parsed = JSON.parse(rawText) as { error?: string };
          if (parsed && typeof parsed.error === 'string' && parsed.error.trim()) {
            serverError = parsed.error.trim();
          }
        } catch {
          // non-JSON response from proxy
        }
        if (serverError) {
          throw new Error(serverError);
        }
        const isGateway =
          prepareResp.status === 502 || prepareResp.status === 503 || prepareResp.status === 504;
        throw new Error(
          isGateway
            ? lang === 'ar'
              ? `تعذّر تجهيز ملف التصدير لأن الخادم كان مزدحماً أو أعاد التشغيل (HTTP ${prepareResp.status}). أعد المحاولة بعد ثوانٍ.`
              : `Export server was busy or restarted while preparing ${target} (HTTP ${prepareResp.status}). Please retry in a few seconds.`
            : `Export failed for ${target} (HTTP ${prepareResp.status}).`,
        );
      }

      const meta = await readJsonSafe<{
        downloadId: string;
        fileName: string;
        size: number;
        mimeType: string;
      }>(prepareResp, lang, `Export failed for ${target}.`);
      if (!meta.downloadId || !meta.fileName) {
        throw new Error(`Export server returned incomplete metadata for ${target}.`);
      }
      downloadId = meta.downloadId;
      const totalBytes = Math.max(0, Number(meta.size) || 0);
      const mimeType = meta.mimeType || 'application/octet-stream';
      const CHUNK_SIZE = 8 * 1024 * 1024;
      const fileUrl = `/api/export/file/${encodeURIComponent(downloadId)}`;

      let finalBlob: Blob;
      if (totalBytes <= 12 * 1024 * 1024) {
        const dlResp = await fetchWithRetry(fileUrl, { cache: 'no-store' }, 2);
        if (!dlResp.ok) {
          throw new Error(`Failed to download ${meta.fileName} (HTTP ${dlResp.status}).`);
        }
        finalBlob = await dlResp.blob();
        setExportProgress({ target, percent: 100, loadedBytes: totalBytes, totalBytes });
      } else {
        const parts: BlobPart[] = [];
        let offset = 0;
        while (offset < totalBytes) {
          const end = Math.min(offset + CHUNK_SIZE - 1, totalBytes - 1);
          let chunkResp: Response | null = null;
          let lastErr: unknown = null;

          for (let attempt = 0; attempt <= 3; attempt++) {
            try {
              const r = await fetch(fileUrl, {
                cache: 'no-store',
                headers: { Range: `bytes=${offset}-${end}` },
              });
              if (r.ok) {
                chunkResp = r;
                break;
              }
              if (r.status === 502 || r.status === 503 || r.status === 504 || r.status === 429) {
                lastErr = new Error(`Download interrupted (HTTP ${r.status}).`);
              } else {
                throw new Error(`Failed to download ${meta.fileName} (HTTP ${r.status}).`);
              }
            } catch (err) {
              lastErr = err;
              if (err instanceof Error && /^Failed to download /i.test(err.message)) {
                throw err;
              }
            }
            if (attempt < 3) {
              await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
            }
          }

          if (!chunkResp) {
            throw lastErr instanceof Error
              ? lastErr
              : new Error(`Failed to download ${meta.fileName}.`);
          }

          if (chunkResp.status === 200) {
            // Proxy ignored Range and returned the full file cleanly
            parts.length = 0;
            parts.push(await chunkResp.blob());
            offset = totalBytes;
            setExportProgress({ target, percent: 100, loadedBytes: totalBytes, totalBytes });
            break;
          }

          const buf = await chunkResp.arrayBuffer();
          parts.push(buf);
          offset += buf.byteLength;
          if (buf.byteLength === 0) {
            throw new Error(`Download stream ended early for ${meta.fileName}.`);
          }
          const percent = Math.min(100, Math.round((offset / totalBytes) * 100));
          setExportProgress({ target, percent, loadedBytes: offset, totalBytes });
        }
        finalBlob = new Blob(parts, { type: mimeType });
      }

      const url = URL.createObjectURL(finalBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = meta.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setDownloadError(friendlyFetchError(err, lang, `Export failed for ${target}.`));
    } finally {
      if (downloadId) {
        void fetch(`/api/export/file/${encodeURIComponent(downloadId)}`, {
          method: 'DELETE',
          keepalive: true,
        }).catch(() => {});
      }
      setExportingTarget(null);
      setExportProgress(null);
      setBuildingExe(false);
    }
  }

  async function handleExportSelfDesktop(target: ExportTargetId) {
    setExportingTarget(target);
    setExportProgress(null);
    if (target === 'win-x64-exe' || target === 'win-x64-portable') {
      setBuildingExe(true);
    }
    setDownloadError(null);

    let downloadId: string | null = null;
    try {
      const prepareResp = await fetchWithRetry('/api/export/self-prepare', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ target }),
      });

      if (!prepareResp.ok) {
        const errPayload = await readJsonSafe<{ error?: string }>(
          prepareResp,
          lang,
          `BloodForge self-export failed (${target}).`,
        ).catch(() => ({ error: undefined }));
        throw new Error(errPayload.error || `BloodForge self-export failed (HTTP ${prepareResp.status}).`);
      }

      const meta = await readJsonSafe<{
        downloadId: string;
        fileName: string;
        size: number;
        mimeType: string;
      }>(prepareResp, lang, `BloodForge self-export failed (${target}).`);
      if (!meta.downloadId || !meta.fileName) {
        throw new Error('Self-export server returned incomplete metadata.');
      }
      downloadId = meta.downloadId;
      const totalBytes = Math.max(0, Number(meta.size) || 0);
      const mimeType = meta.mimeType || 'application/octet-stream';
      const CHUNK_SIZE = 8 * 1024 * 1024;
      const fileUrl = `/api/export/file/${encodeURIComponent(downloadId)}`;

      const parts: BlobPart[] = [];
      let offset = 0;
      while (offset < totalBytes) {
        const end = Math.min(offset + CHUNK_SIZE - 1, totalBytes - 1);
        let chunkResp: Response | null = null;
        let lastErr: unknown = null;

        for (let attempt = 0; attempt <= 3; attempt++) {
          try {
            const r = await fetch(fileUrl, {
              cache: 'no-store',
              headers: { Range: `bytes=${offset}-${end}` },
            });
            if (r.ok) {
              chunkResp = r;
              break;
            }
            if (r.status === 502 || r.status === 503 || r.status === 504 || r.status === 429) {
              lastErr = new Error(`Download interrupted (HTTP ${r.status}).`);
            } else {
              throw new Error(`Failed to download ${meta.fileName} (HTTP ${r.status}).`);
            }
          } catch (err) {
            lastErr = err;
            if (err instanceof Error && /^Failed to download /i.test(err.message)) {
              throw err;
            }
          }
          if (attempt < 3) {
            await new Promise((resolve) => setTimeout(resolve, 600 * (attempt + 1)));
          }
        }

        if (!chunkResp) {
          throw lastErr instanceof Error
            ? lastErr
            : new Error(`Failed to download ${meta.fileName}.`);
        }

        if (chunkResp.status === 200) {
          parts.length = 0;
          parts.push(await chunkResp.blob());
          offset = totalBytes;
          setExportProgress({ target, percent: 100, loadedBytes: totalBytes, totalBytes });
          break;
        }

        const buf = await chunkResp.arrayBuffer();
        parts.push(buf);
        offset += buf.byteLength;
        if (buf.byteLength === 0) {
          throw new Error(`Download stream ended early for ${meta.fileName}.`);
        }
        const percent = Math.min(100, Math.round((offset / totalBytes) * 100));
        setExportProgress({ target, percent, loadedBytes: offset, totalBytes });
      }

      const finalBlob = new Blob(parts, { type: mimeType });
      const url = URL.createObjectURL(finalBlob);
      const link = document.createElement('a');
      link.href = url;
      link.download = meta.fileName;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (err) {
      setDownloadError(friendlyFetchError(err, lang, `BloodForge self-export failed for ${target}.`));
    } finally {
      if (downloadId) {
        void fetch(`/api/export/file/${encodeURIComponent(downloadId)}`, {
          method: 'DELETE',
          keepalive: true,
        }).catch(() => {});
      }
      setExportingTarget(null);
      setExportProgress(null);
      setBuildingExe(false);
    }
  }

  async function handleBuildExe() {
    if (!repo || !config) return;
    if (config.arch === 'x86') {
      handleDownloadKit();
      return;
    }
    const target: ExportTargetId =
      config.packageFormat === 'portable' ? 'win-x64-portable' : 'win-x64-exe';
    await handleExportTarget(target);
  }

  function handleDownloadKit() {
    if (!repo || !config) return;
    const archTag = config.arch === 'x86' ? 'win32' : config.arch === 'aarch64' ? 'arm64' : 'win64';
    const formatTag = config.packageFormat === 'portable' ? '-portable' : '';
    void downloadArchive(`${config.packageName}-${archTag}${formatTag}-blood-kit`, generatedFiles);
  }

  function handlePrimaryDownload() {
    if (activeView === 'engine') {
      void downloadArchive('bloodforge-engine-blood', BLOODFORGE_ENGINE_FILES);
      return;
    }
    if (!repo || !config) return;
    if (config.arch === 'x86') {
      handleDownloadKit();
      return;
    }
    void handleBuildExe();
  }

  function applyBuildPreset(preset: 'exe32' | 'exe64' | 'portable') {
    setConfig((prev) => {
      if (!prev) return prev;
      if (preset === 'exe32') {
        return { ...prev, arch: 'x86', packageFormat: 'exe', portableDataDir: false };
      }
      if (preset === 'exe64') {
        return { ...prev, arch: 'x86_64', packageFormat: 'exe', portableDataDir: false };
      }
      return { ...prev, packageFormat: 'portable', portableDataDir: true };
    });
  }

  function toggleCapability(cap: BloodCapability) {
    setConfig((prev) => {
      if (!prev) return prev;
      const exists = prev.capabilities.includes(cap);
      const next = exists
        ? prev.capabilities.filter((c) => c !== cap)
        : [...prev.capabilities, cap];
      return { ...prev, capabilities: next };
    });
  }

  function updateConfig<K extends keyof DesktopConfig>(key: K, value: DesktopConfig[K]) {
    setConfig((prev) => (prev ? { ...prev, [key]: value } : prev));
  }

  function handleLoadHistory(record: HistoryRecord) {
    setRepo(record.repo);
    setConfig({
      ...record.config,
      appUrl: record.config.appUrl ?? record.repo.homepage ?? '',
      portableDataDir: record.config.portableDataDir ?? record.config.packageFormat === 'portable',
    });
    if (record.repo.sourceKind === 'zip') {
      setSourceMode('zip');
    } else if (record.repo.sourceKind === 'url') {
      setSourceMode('url');
      setWebUrlInput(record.repo.homepage || record.repo.htmlUrl);
    } else {
      setSourceMode('github');
      setRepoInput(record.repo.htmlUrl);
    }
    setActiveFilePath('package.blood');
    setInspectorTab('preview');
    setActiveView('converter');
  }

  function handleRemoveHistory(id: string) {
    setHistory((prev) => prev.filter((item) => item.id !== id));
  }

  const navItems: Array<{ id: ActiveView; label: string }> = [
    { id: 'converter', label: t.navConverter },
    { id: 'blueprint', label: t.navBlueprint },
    { id: 'agents', label: t.navAgents },
    { id: 'engine', label: t.navEngine },
    { id: 'history', label: t.navHistory },
  ];

  const primaryDisabled =
    downloading || (activeView !== 'engine' && (!repo || !config || generatedFiles.length === 0));

  return (
    <div className="min-h-screen flex flex-col bg-[#F6F7F9] dark:bg-[#0D1016] text-[#111827] dark:text-[#F1F3F7]">
      {/* Strict 3-Zone Top Bar Contract */}
      <header className="sticky top-0 z-30 h-16 bg-white/95 dark:bg-[#11151E]/95 backdrop-blur border-b border-[#E2E6EC] dark:border-[#222836]">
        <div className="max-w-[1440px] mx-auto h-full px-5 md:px-8 flex items-center justify-between gap-8">
          {/* Zone 1: Single text element wordmark */}
          <button
            type="button"
            onClick={() => setActiveView('converter')}
            className="font-display text-lg font-bold tracking-tight text-[#111827] dark:text-[#F8FAFC] whitespace-nowrap shrink-0 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9F1239]"
          >
            {t.brand}
          </button>

          {/* Zone 2: 4 concise single-line text nav links */}
          <nav className="hidden md:flex items-center gap-7 text-sm font-medium">
            {navItems.map((item) => {
              const active = activeView === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setActiveView(item.id)}
                  className={`py-1 whitespace-nowrap shrink-0 transition-colors border-b-2 ${
                    active
                      ? 'border-[#9F1239] dark:border-[#FB7185] text-[#111827] dark:text-[#F8FAFC]'
                      : 'border-transparent text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                  }`}
                >
                  {item.label}
                </button>
              );
            })}
          </nav>

          {/* Zone 3: 1 primary action */}
          <div className="flex items-center shrink-0">
            <button
              type="button"
              disabled={primaryDisabled || buildingExe}
              onClick={handlePrimaryDownload}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#9F1239] text-white hover:bg-[#881337] dark:bg-[#BE123C] dark:hover:bg-[#E11D48] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap shrink-0"
            >
              {downloading || buildingExe ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Download className="w-3.5 h-3.5" />
              )}
              {buildingExe
                ? t.buildingExe
                : downloading
                  ? t.downloading
                  : activeView === 'engine' || config?.arch === 'x86'
                    ? t.buildKitBtn
                    : t.buildExeBtn}
            </button>
          </div>
        </div>
      </header>

      {/* Workspace Toolbar (repo input, dialect switch, EN/AR toggle, theme toggle) */}
      <div className="border-b border-[#E2E6EC] dark:border-[#222836] bg-[#FAFBFD] dark:bg-[#10141C]">
        <div className="max-w-[1440px] mx-auto px-5 md:px-8 py-3 flex flex-col lg:flex-row lg:items-center gap-3">
          {/* Mobile nav tabs */}
          <div className="flex md:hidden items-center gap-4 overflow-x-auto pb-1 text-xs font-medium border-b border-[#E2E6EC] dark:border-[#222836]">
            {navItems.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveView(item.id)}
                className={`py-1.5 whitespace-nowrap shrink-0 border-b-2 ${
                  activeView === item.id
                    ? 'border-[#9F1239] dark:border-[#FB7185] text-[#111827] dark:text-[#F8FAFC]'
                    : 'border-transparent text-[#6B7280] dark:text-[#9CA3AF]'
                }`}
              >
                {item.label}
              </button>
            ))}
          </div>

          {/* Source Mode Switch: GitHub | Web URL | Upload ZIP */}
          <div className="inline-flex items-center p-0.5 rounded-md bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D] shrink-0 self-start lg:self-auto">
            <button
              type="button"
              onClick={() => setSourceMode('github')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                sourceMode === 'github'
                  ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                  : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
              }`}
            >
              {t.modeUrl}
            </button>
            <button
              type="button"
              onClick={() => setSourceMode('url')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                sourceMode === 'url'
                  ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                  : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
              }`}
            >
              <Globe className="w-3 h-3" />
              {t.modeWebUrl}
            </button>
            <button
              type="button"
              onClick={() => setSourceMode('zip')}
              className={`px-3 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5 ${
                sourceMode === 'zip'
                  ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                  : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
              }`}
            >
              <Upload className="w-3 h-3" />
              {t.modeZip}
            </button>
          </div>

          {sourceMode === 'github' ? (
            <form
              className="flex-1 flex items-center gap-2 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                void handleInspect();
              }}
            >
              <div className="relative flex-1 min-w-0">
                <Search className="w-4 h-4 text-[#9CA3AF] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  dir="ltr"
                  value={repoInput}
                  onChange={(e) => setRepoInput(e.target.value)}
                  placeholder={t.repoPlaceholder}
                  aria-label="GitHub repository URL"
                  className="w-full h-10 ps-9 pe-3 rounded-md bg-white dark:bg-[#131720] border border-[#D7DCE5] dark:border-[#2A3140] text-sm font-mono text-[#111827] dark:text-[#F1F3F7] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185] transition-colors"
                />
              </div>
              <button
                type="submit"
                disabled={inspecting || !repoInput.trim()}
                className="h-10 px-4 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
              >
                {inspecting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                {inspecting ? t.inspecting : t.inspect}
              </button>
            </form>
          ) : sourceMode === 'url' ? (
            <form
              className="flex-1 flex items-center gap-2 min-w-0"
              onSubmit={(e) => {
                e.preventDefault();
                void handleInspectUrl();
              }}
            >
              <div className="relative flex-1 min-w-0">
                <Globe className="w-4 h-4 text-[#9CA3AF] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="text"
                  dir="ltr"
                  value={webUrlInput}
                  onChange={(e) => setWebUrlInput(e.target.value)}
                  placeholder={t.webUrlPlaceholder}
                  aria-label="Online web app URL"
                  className="w-full h-10 ps-9 pe-3 rounded-md bg-white dark:bg-[#131720] border border-[#D7DCE5] dark:border-[#2A3140] text-sm font-mono text-[#111827] dark:text-[#F1F3F7] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185] transition-colors"
                />
              </div>
              <button
                type="submit"
                disabled={inspecting || !webUrlInput.trim()}
                className="h-10 px-4 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
              >
                {inspecting ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
                {inspecting ? t.convertingWebUrl : t.convertDesktopBtn}
              </button>
            </form>
          ) : (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setDragOverZip(true);
              }}
              onDragLeave={() => setDragOverZip(false)}
              onDrop={(e) => {
                e.preventDefault();
                setDragOverZip(false);
                void handleZipUpload(e.dataTransfer.files?.[0]);
              }}
              className={`flex-1 min-w-0 h-10 px-3 rounded-md border border-dashed flex items-center justify-between gap-3 transition-colors ${
                dragOverZip
                  ? 'border-[#9F1239] bg-[#FFF1F2] dark:border-[#FB7185] dark:bg-[#2A1215]'
                  : 'border-[#CBD5E1] dark:border-[#333D52] bg-white dark:bg-[#131720]'
              }`}
            >
              <input
                ref={zipInputRef}
                type="file"
                accept=".zip,application/zip"
                className="hidden"
                onChange={(e) => void handleZipUpload(e.target.files?.[0])}
              />
              <div className="flex items-center gap-2 min-w-0 text-xs text-[#4B5563] dark:text-[#A3ADBD]">
                <FileArchive className="w-4 h-4 shrink-0 text-[#9F1239] dark:text-[#FB7185]" />
                <span className="truncate">
                  {inspecting
                    ? t.zipUploading
                    : repo?.sourceKind === 'zip' && repo.zipFileName
                      ? repo.zipFileName
                      : t.zipPrompt}
                </span>
                <span className="hidden xl:inline text-[11px] text-[#9CA3AF] whitespace-nowrap">
                  · {t.zipLimitNote}
                </span>
              </div>
              <button
                type="button"
                disabled={inspecting}
                onClick={() => zipInputRef.current?.click()}
                className="h-7 px-3 rounded bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap shrink-0 inline-flex items-center gap-1.5"
              >
                {inspecting ? <Loader2 className="w-3 h-3 animate-spin" /> : <Upload className="w-3 h-3" />}
                {t.zipBrowse}
              </button>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Dialect Segmented Control */}
            <div className="inline-flex items-center p-0.5 rounded-md bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D]">
              <button
                type="button"
                onClick={() => updateConfig('dialect', 'anomaly')}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                  (config?.dialect ?? 'anomaly') === 'anomaly'
                    ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                }`}
              >
                {t.dialectAnomaly}
              </button>
              <button
                type="button"
                onClick={() => updateConfig('dialect', 'jkindrix')}
                className={`px-2.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                  config?.dialect === 'jkindrix'
                    ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                }`}
              >
                {t.dialectJkindrix}
              </button>
            </div>

            {/* UI Language Segmented Control (Default EN) */}
            <div className="inline-flex items-center p-0.5 rounded-md bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D]">
              <button
                type="button"
                onClick={() => setLang('en')}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'en'
                    ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF]'
                }`}
              >
                EN
              </button>
              <button
                type="button"
                onClick={() => setLang('ar')}
                className={`px-2.5 py-1.5 text-xs font-semibold rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                  lang === 'ar'
                    ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF]'
                }`}
              >
                AR
              </button>
            </div>

            {/* Theme Switch */}
            <button
              type="button"
              onClick={() => setIsDark((d) => !d)}
              aria-label={isDark ? t.themeLight : t.themeDark}
              title={isDark ? t.themeLight : t.themeDark}
              className="w-9 h-9 rounded-md border border-[#E2E6EC] dark:border-[#262E3D] bg-white dark:bg-[#131720] text-[#374151] dark:text-[#D1D5DB] hover:bg-[#F3F4F6] dark:hover:bg-[#1C2230] flex items-center justify-center transition-colors shrink-0"
            >
              {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Example quick links */}
        <div className="max-w-[1440px] mx-auto px-5 md:px-8 pb-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[#6B7280] dark:text-[#8690A0]">
          {sourceMode === 'url' ? (
            <>
              <span>{t.webUrlExamples}:</span>
              {['https://excalidraw.com', 'https://www.photopea.com', 'https://tldraw.com'].map((url) => (
                <button
                  key={url}
                  type="button"
                  dir="ltr"
                  onClick={() => void handleInspectUrl(url)}
                  className="font-mono hover:text-[#9F1239] dark:hover:text-[#FB7185] underline-offset-4 hover:underline transition-colors"
                >
                  {url.replace(/^https?:\/\/(www\.)?/, '')}
                </button>
              ))}
            </>
          ) : (
            <>
              <span>{t.examplesLabel}:</span>
              {EXAMPLE_REPOS.map((slug) => (
                <button
                  key={slug}
                  type="button"
                  dir="ltr"
                  onClick={() => void handleInspect(slug)}
                  className="font-mono hover:text-[#9F1239] dark:hover:text-[#FB7185] underline-offset-4 hover:underline transition-colors"
                >
                  {slug}
                </button>
              ))}
            </>
          )}
        </div>
      </div>

      {/* Main Content Viewport */}
      <main className="flex-1 max-w-[1440px] w-full mx-auto px-5 md:px-8 py-6">
        {(inspectError || downloadError) && (
          <div
            role="alert"
            className="mb-5 px-4 py-3 rounded-md border border-[#FECACA] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#2A1215] text-sm text-[#991B1B] dark:text-[#FCA5A5] flex items-center gap-2.5"
          >
            <AlertCircle className="w-4 h-4 shrink-0" />
            <span>{inspectError || downloadError}</span>
          </div>
        )}

        {/* Engine Source View */}
        {activeView === 'engine' && (
          <div className="space-y-5">
            <div className="flex flex-wrap items-end justify-between gap-4">
              <div>
                <h1 className="font-display text-2xl font-semibold text-[#111827] dark:text-[#F8FAFC]">
                  {t.engineTitle}
                </h1>
                <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1 max-w-2xl">
                  {t.engineSubtitle}
                </p>
              </div>
              <button
                type="button"
                disabled={downloading}
                onClick={() => void downloadArchive('bloodforge-engine-blood', BLOODFORGE_ENGINE_FILES)}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1B2230] transition-colors whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                {t.downloadEngine}
              </button>
            </div>
            <CodeInspector
              files={BLOODFORGE_ENGINE_FILES}
              activePath={engineFilePath}
              onSelectPath={setEngineFilePath}
              lang={lang}
            />
          </div>
        )}

        {/* History View */}
        {activeView === 'history' && (
          <HistoryView
            records={history}
            onLoad={handleLoadHistory}
            onRemove={handleRemoveHistory}
            onClear={() => setHistory([])}
            lang={lang}
          />
        )}

        {/* Empty / Initial Loading State for Converter & Blueprint */}
        {(activeView === 'converter' || activeView === 'blueprint') && (!repo || !config) && (
          <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] px-8 py-20 text-center">
            {inspecting ? (
              <div className="flex flex-col items-center gap-3">
                <Loader2 className="w-7 h-7 animate-spin text-[#9F1239] dark:text-[#FB7185]" />
                <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF]">
                  {t.inspecting}
                </p>
              </div>
            ) : (
              <div className="max-w-xl mx-auto">
                <h1 className="font-display text-2xl font-semibold text-[#111827] dark:text-[#F8FAFC] text-balance">
                  {t.emptyRepoTitle}
                </h1>
                <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-3 leading-relaxed">
                  {t.emptyRepoBody}
                </p>
                <div className="mt-6 flex flex-wrap justify-center gap-2">
                  {EXAMPLE_REPOS.map((slug) => (
                    <button
                      key={slug}
                      type="button"
                      onClick={() => void handleInspect(slug)}
                      className="px-3.5 py-2 text-xs font-mono font-medium rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-[#FAFBFD] dark:bg-[#181D27] text-[#111827] dark:text-[#F1F3F7] hover:border-[#9F1239] dark:hover:border-[#FB7185] transition-colors"
                    >
                      {slug}
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}

        {/* Exports Hub View (All Formats) */}
        {activeView === 'blueprint' && repo && config && (
          <ExportsView
            repo={repo}
            config={config}
            lang={lang}
            hasBuiltApp={Boolean(repo.previewUrl)}
            exportingTarget={exportingTarget}
            exportProgress={exportProgress}
            onExport={(target) => void handleExportTarget(target)}
            onExportSelfDesktop={(target) => void handleExportSelfDesktop(target)}
            onStartBuild={() => void handleBuildApp()}
            buildingApp={
              buildStage === 'extracting' ||
              buildStage === 'installing' ||
              buildStage === 'building' ||
              buildStage === 'packaging'
            }
          />
        )}

        {/* In-App Agents & Tasks View */}
        {activeView === 'agents' && (
          <AgentsView
            repo={repo}
            config={config}
            lang={lang}
            onInspectRepo={(target) => handleInspect(target)}
            onInspectWebUrl={(target) => handleInspectUrl(target)}
            onBuildApp={() => handleBuildApp()}
            onExportTarget={(target) => handleExportTarget(target)}
            onOpenGitHubPages={() => setHubModalOpen(true)}
            onOpenGitHubRelease={() => {
              setReleaseModalMode('built');
              setReleaseModalOpen(true);
            }}
          />
        )}

        {/* Converter Workspace */}
        {activeView === 'converter' && repo && config && (
          <div className="grid grid-cols-1 lg:grid-cols-[360px_1fr] gap-6 items-start">
            {/* Left Configuration Rail */}
            <aside className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] divide-y divide-[#EEF1F5] dark:divide-[#1F2532]">
              {/* Repository Summary */}
              <div className="p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-[#6B7280] dark:text-[#7F8999]">
                      {t.sectionRepo}
                    </div>
                    <h1
                      dir="ltr"
                      className="font-display text-lg font-semibold text-[#111827] dark:text-[#F8FAFC] mt-0.5 truncate"
                    >
                      {repo.fullName}
                    </h1>
                  </div>
                  {repo.sourceKind === 'zip' ? (
                    <span className="p-1.5 rounded-md text-[#9F1239] dark:text-[#FB7185] shrink-0" title={t.zipSourceLabel}>
                      <FileArchive className="w-4 h-4" />
                    </span>
                  ) : (
                    <a
                      href={repo.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      aria-label={t.openOnGitHub}
                      title={t.openOnGitHub}
                      className="p-1.5 rounded-md text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F8FAFC] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors shrink-0"
                    >
                      <ExternalLink className="w-4 h-4" />
                    </a>
                  )}
                </div>
                <p className="text-xs text-[#4B5563] dark:text-[#A3ADBD] mt-2 leading-relaxed">
                  {repo.description}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-[#6B7280] dark:text-[#8690A0] tabular-nums">
                  <span>{repo.detected.label}</span>
                  <span aria-hidden="true">·</span>
                  {repo.sourceKind === 'zip' ? (
                    <span>
                      {t.zipSourceLabel} · {repo.sizeKb} KB
                    </span>
                  ) : repo.sourceKind === 'url' ? (
                    <span>{t.webAppSourceLabel}</span>
                  ) : (
                    <>
                      <span>
                        {formatCompact(repo.stars)} {t.starsLabel}
                      </span>
                      <span aria-hidden="true">·</span>
                      <span>
                        {formatCompact(repo.forks)} {t.forksLabel}
                      </span>
                    </>
                  )}
                  <span aria-hidden="true">·</span>
                  <span>{repo.license}</span>
                </div>
              </div>

              {/* Quick Build Target Presets: EXE 32-bit | EXE 64-bit | Portable */}
              <div className="p-5 space-y-2.5">
                <div className="text-xs font-semibold text-[#374151] dark:text-[#C5CBD6]">
                  {t.buildPresetLabel}
                </div>
                <div className="grid grid-cols-3 gap-1.5 p-1 rounded-md bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D]">
                  <button
                    type="button"
                    onClick={() => applyBuildPreset('exe32')}
                    className={`py-2 px-2 text-xs font-semibold rounded-sm transition-colors whitespace-nowrap ${
                      config.arch === 'x86' && config.packageFormat !== 'portable'
                        ? 'bg-[#9F1239] text-white shadow-2xs'
                        : 'text-[#374151] dark:text-[#C5CBD6] hover:bg-white/70 dark:hover:bg-[#232A3A]'
                    }`}
                  >
                    {t.presetExe32}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBuildPreset('exe64')}
                    className={`py-2 px-2 text-xs font-semibold rounded-sm transition-colors whitespace-nowrap ${
                      config.arch === 'x86_64' && config.packageFormat !== 'portable'
                        ? 'bg-[#9F1239] text-white shadow-2xs'
                        : 'text-[#374151] dark:text-[#C5CBD6] hover:bg-white/70 dark:hover:bg-[#232A3A]'
                    }`}
                  >
                    {t.presetExe64}
                  </button>
                  <button
                    type="button"
                    onClick={() => applyBuildPreset('portable')}
                    className={`py-2 px-2 text-xs font-semibold rounded-sm transition-colors whitespace-nowrap ${
                      config.packageFormat === 'portable'
                        ? 'bg-[#9F1239] text-white shadow-2xs'
                        : 'text-[#374151] dark:text-[#C5CBD6] hover:bg-white/70 dark:hover:bg-[#232A3A]'
                    }`}
                  >
                    {t.presetPortable}
                  </button>
                </div>
                <p className="text-[11px] text-[#6B7280] dark:text-[#7F8999] leading-relaxed">
                  {t.buildNote}
                </p>

                <div className="space-y-2 pt-1">
                  {repo.sourceKind === 'url' ? (
                    <a
                      href={config.appUrl || repo.htmlUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="w-full h-9 px-3 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] dark:hover:bg-white transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      {t.webAppOpenStandalone}
                    </a>
                  ) : (
                    <button
                      type="button"
                      disabled={
                        buildStage === 'extracting' ||
                        buildStage === 'installing' ||
                        buildStage === 'building' ||
                        buildStage === 'packaging'
                      }
                      onClick={() => void handleBuildApp()}
                      className="w-full h-9 px-3 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-50 transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      {buildStage === 'extracting' ||
                      buildStage === 'installing' ||
                      buildStage === 'building' ||
                      buildStage === 'packaging' ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Play className="w-3.5 h-3.5" />
                      )}
                      {buildStage === 'extracting' ||
                      buildStage === 'installing' ||
                      buildStage === 'building' ||
                      buildStage === 'packaging'
                        ? t.buildingApp
                        : repo.previewUrl
                          ? t.rebuildAppBtn
                          : t.buildAppBtn}
                    </button>
                  )}

                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      disabled={buildingExe || config.arch === 'x86'}
                      onClick={() => void handleBuildExe()}
                      className="h-9 px-3 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-40 disabled:cursor-not-allowed transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      {buildingExe ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <Download className="w-3.5 h-3.5" />
                      )}
                      {buildingExe
                        ? exportProgress &&
                          (exportProgress.target === 'win-x64-exe' ||
                            exportProgress.target === 'win-x64-portable') &&
                          exportProgress.totalBytes > 0
                          ? lang === 'ar'
                            ? `جارٍ التنزيل ${exportProgress.percent}%`
                            : `Downloading ${exportProgress.percent}%`
                          : t.buildingExe
                        : t.buildExeBtn}
                    </button>
                    <button
                      type="button"
                      onClick={() => setActiveView('blueprint')}
                      className="h-9 px-3 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] text-xs font-semibold hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                    >
                      {t.buildKitBtn}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => {
                      setReleaseModalMode('built');
                      setReleaseModalOpen(true);
                    }}
                    className="w-full h-9 px-3 rounded-md border border-[#9F1239]/35 dark:border-[#FB7185]/40 bg-[#FFF1F2] dark:bg-[#2A1219] text-[#9F1239] dark:text-[#FDA4AF] text-xs font-semibold hover:bg-[#FFE4E6] dark:hover:bg-[#3A1721] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <ShieldCheck className="w-3.5 h-3.5" />
                    {t.releasePublishBtn}
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      setReleaseModalMode('local');
                      setReleaseModalOpen(true);
                    }}
                    className="w-full h-9 px-3 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] text-xs font-semibold hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5" />
                    {t.releaseImportBtn}
                  </button>

                  <button
                    type="button"
                    onClick={() => setHubModalOpen(true)}
                    className="w-full h-9 px-3 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] text-xs font-semibold hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
                  >
                    <Globe className="w-3.5 h-3.5" />
                    {t.githubHubBtn}
                  </button>
                </div>
              </div>

              {/* Window Settings */}
              <div className="p-5 space-y-3.5">
                <div className="text-xs font-semibold text-[#374151] dark:text-[#C5CBD6]">
                  {t.sectionWindow}
                </div>

                <label className="block">
                  <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.appTitle}</span>
                  <input
                    type="text"
                    value={config.appTitle}
                    onChange={(e) => updateConfig('appTitle', e.target.value)}
                    className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-sm text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                  />
                </label>

                <label className="block">
                  <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.appUrlLabel}</span>
                  <input
                    type="url"
                    dir="ltr"
                    value={config.appUrl}
                    onChange={(e) => updateConfig('appUrl', e.target.value)}
                    placeholder={t.appUrlPlaceholder}
                    className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] placeholder:text-[#9CA3AF] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                  />
                  <span className="block mt-1 text-[11px] text-[#6B7280] dark:text-[#7F8999] leading-snug">
                    {t.appUrlHint}
                  </span>
                </label>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.packageName}</span>
                    <input
                      type="text"
                      dir="ltr"
                      value={config.packageName}
                      onChange={(e) => updateConfig('packageName', e.target.value)}
                      className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.version}</span>
                    <input
                      type="text"
                      dir="ltr"
                      value={config.version}
                      onChange={(e) => updateConfig('version', e.target.value)}
                      className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono tabular-nums text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                    />
                  </label>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.width}</span>
                    <input
                      type="number"
                      min={360}
                      max={3840}
                      value={config.width}
                      onChange={(e) => updateConfig('width', Number(e.target.value) || 1040)}
                      className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono tabular-nums text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                    />
                  </label>
                  <label className="block">
                    <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.height}</span>
                    <input
                      type="number"
                      min={280}
                      max={2160}
                      value={config.height}
                      onChange={(e) => updateConfig('height', Number(e.target.value) || 680)}
                      className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono tabular-nums text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                    />
                  </label>
                </div>
              </div>

              {/* Packaging & Flags */}
              <div className="p-5 space-y-3.5">
                <div className="text-xs font-semibold text-[#374151] dark:text-[#C5CBD6]">
                  {t.sectionPackaging}
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <label className="block">
                    <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.architecture}</span>
                    <select
                      value={config.arch}
                      onChange={(e) => updateConfig('arch', e.target.value as WindowsArch)}
                      className="mt-1 w-full h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7]"
                    >
                      <option value="x86">{t.archX86}</option>
                      <option value="x86_64">{t.archX64}</option>
                      <option value="aarch64">{t.archArm64}</option>
                    </select>
                  </label>
                  <label className="block">
                    <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.format}</span>
                    <select
                      value={config.packageFormat}
                      onChange={(e) => {
                        const fmt = e.target.value as PackageFormat;
                        setConfig((prev) =>
                          prev
                            ? {
                                ...prev,
                                packageFormat: fmt,
                                portableDataDir: fmt === 'portable' ? true : prev.portableDataDir,
                              }
                            : prev,
                        );
                      }}
                      className="mt-1 w-full h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
                    >
                      <option value="exe">{t.formatExe}</option>
                      <option value="portable">{t.formatPortable}</option>
                      <option value="nsis">{t.formatNsis}</option>
                      <option value="msix">{t.formatMsix}</option>
                    </select>
                  </label>
                </div>

                <label className="block">
                  <span className="text-xs text-[#6B7280] dark:text-[#8690A0]">{t.chrome}</span>
                  <select
                    value={config.chrome}
                    onChange={(e) => updateConfig('chrome', e.target.value as WindowChrome)}
                    className="mt-1 w-full h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
                  >
                    <option value="native">{t.chromeNative}</option>
                    <option value="frameless">{t.chromeFrameless}</option>
                    <option value="tray">{t.chromeTray}</option>
                  </select>
                </label>

                <div className="space-y-2 pt-1">
                  {(
                    [
                      ['portableDataDir', t.portableDataDir],
                      ['dpiAware', t.dpiAware],
                      ['singleInstance', t.singleInstance],
                      ['autoUpdater', t.autoUpdater],
                      ['devTools', t.devTools],
                    ] as const
                  ).map(([key, label]) => (
                    <label
                      key={key}
                      className="flex items-center justify-between gap-3 text-xs text-[#374151] dark:text-[#D1D5DB] cursor-pointer py-0.5"
                    >
                      <span>{label}</span>
                      <input
                        type="checkbox"
                        checked={config[key]}
                        onChange={(e) => updateConfig(key, e.target.checked)}
                        className="w-4 h-4 accent-[#9F1239] rounded cursor-pointer"
                      />
                    </label>
                  ))}
                </div>
              </div>

              {/* Blood Capabilities */}
              <div className="p-5 space-y-2.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#374151] dark:text-[#C5CBD6]">
                    {t.sectionCapabilities}
                  </span>
                  <span className="text-xs font-mono tabular-nums text-[#6B7280] dark:text-[#8690A0]">
                    {config.capabilities.length}/{ALL_CAPABILITIES.length}
                  </span>
                </div>
                <div className="space-y-1.5">
                  {ALL_CAPABILITIES.map((cap) => {
                    const meta = CAPABILITY_META[cap];
                    const checked = config.capabilities.includes(cap);
                    return (
                      <label
                        key={cap}
                        className="flex items-start justify-between gap-3 py-1.5 cursor-pointer"
                      >
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 text-xs">
                            <span className="font-mono font-medium text-[#111827] dark:text-[#F1F3F7]">
                              {cap}
                            </span>
                            <span className="text-[#6B7280] dark:text-[#8690A0]">
                              {lang === 'ar' ? meta.labelAr : meta.labelEn}
                            </span>
                          </div>
                          <p className="text-[11px] text-[#6B7280] dark:text-[#7F8999] mt-0.5 leading-snug">
                            {lang === 'ar' ? meta.descAr : meta.descEn}
                          </p>
                        </div>
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleCapability(cap)}
                          className="mt-0.5 w-4 h-4 accent-[#9F1239] rounded cursor-pointer shrink-0"
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </aside>

            {/* Right Dominant Viewport */}
            <section ref={previewSectionRef} className="space-y-4 min-w-0 scroll-mt-20">
              {/* Sub-toolbar: Inspector Tab Switch + Compact Summary Figures */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="inline-flex items-center p-1 rounded-md bg-[#ECEFF4] dark:bg-[#161B25] border border-[#E2E6EC] dark:border-[#232936]">
                  <button
                    type="button"
                    onClick={() => setInspectorTab('preview')}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                      inspectorTab === 'preview'
                        ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                        : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                    }`}
                  >
                    {t.previewTab}
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectorTab('logs')}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                      inspectorTab === 'logs'
                        ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                        : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                    }`}
                  >
                    {t.buildLogsTab}
                  </button>
                  <button
                    type="button"
                    onClick={() => setInspectorTab('code')}
                    className={`px-3.5 py-1.5 text-xs font-medium rounded-sm transition-colors whitespace-nowrap shrink-0 ${
                      inspectorTab === 'code'
                        ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                        : 'text-[#4B5563] dark:text-[#9CA3AF] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                    }`}
                  >
                    {t.codeTab}
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs text-[#6B7280] dark:text-[#8690A0] font-mono tabular-nums">
                  <span>
                    {generatedFiles.length} {t.filesGenerated}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>
                    {archShortLabel(config.arch)}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span className="text-[#111827] dark:text-[#E5E9F0]">
                    {outputArtifactFile(config)}
                  </span>
                  <span aria-hidden="true" className="hidden xl:inline">·</span>
                  <span className="hidden xl:inline">
                    {targetTriple(config.arch)}
                  </span>
                </div>
              </div>

              {inspectorTab === 'code' ? (
                <CodeInspector
                  files={generatedFiles}
                  activePath={activeFilePath}
                  onSelectPath={setActiveFilePath}
                  lang={lang}
                />
              ) : inspectorTab === 'logs' ? (
                <BuildConsole
                  stage={buildStage}
                  logs={buildLogs}
                  canBuild={Boolean(repo)}
                  onStartBuild={() => void handleBuildApp()}
                  lang={lang}
                />
              ) : (
                <WindowsPreview
                  repo={repo}
                  config={config}
                  lang={lang}
                  onStartBuild={() => void handleBuildApp()}
                  buildingApp={
                    buildStage === 'extracting' ||
                    buildStage === 'installing' ||
                    buildStage === 'building' ||
                    buildStage === 'packaging'
                  }
                  onBuildExe={() => void handleBuildExe()}
                  onDownloadKit={handleDownloadKit}
                  buildingExe={buildingExe}
                  onAppUrlChange={(url) => updateConfig('appUrl', url)}
                />
              )}
            </section>
          </div>
        )}
      </main>

      <footer className="border-t border-[#E2E6EC] dark:border-[#222836] bg-white dark:bg-[#11151E]">
        <div className="max-w-[1440px] mx-auto px-5 md:px-8 py-4 flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#8690A0]">
          <span>BloodForge · GitHub-to-Windows Desktop Packager for Blood</span>
          <span>
            {lang === 'ar'
              ? 'اللغة الافتراضية: الإنجليزية · استهداف تجريبي لويندوز x86_64'
              : 'Default language: English · Experimental Windows x86_64 target'}
          </span>
        </div>
      </footer>
      {repo && config && (
        <>
          <GitHubReleaseModal
            open={releaseModalOpen}
            onClose={() => setReleaseModalOpen(false)}
            repo={repo}
            config={config}
            lang={lang}
            hasBuiltApp={Boolean(repo.previewUrl)}
            initialMode={releaseModalMode}
          />
          <GitHubPagesModal
            open={hubModalOpen}
            onClose={() => setHubModalOpen(false)}
            repo={repo}
            config={config}
            lang={lang}
            hasBuiltApp={Boolean(repo.previewUrl)}
          />
        </>
      )}
    </div>
  );
}
