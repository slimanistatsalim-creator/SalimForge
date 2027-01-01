import { useState, useEffect, useRef } from 'react';
import JSZip from 'jszip';
import {
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FileArchive,
  File as FileIcon,
  Loader2,
  ShieldCheck,
  Trash2,
  Upload,
  AlertTriangle,
  X,
} from 'lucide-react';
import type { DesktopConfig, ExportTargetId, InspectedRepo, UiLanguage } from '../types';
import { getCopy } from '../lib/i18n';
import { fetchWithRetry, friendlyFetchError } from '../lib/net';

interface GitHubReleaseModalProps {
  open: boolean;
  onClose: () => void;
  repo: InspectedRepo;
  config: DesktopConfig;
  lang: UiLanguage;
  hasBuiltApp: boolean;
  initialMode?: 'built' | 'local';
}

interface VerificationState {
  login: string;
  tokenKind: 'classic' | 'fine-grained';
  scopes: string[];
  repo: {
    fullName: string;
    htmlUrl: string;
    private: boolean;
    defaultBranch: string;
  };
  permissions: {
    admin: boolean;
    maintain: boolean;
    push: boolean;
    pull: boolean;
  };
  canPublishRelease: boolean;
  scopeHint: string;
}

interface PublishedAssetSummary {
  name: string;
  sizeBytes: number;
}

interface PublishedResult {
  repoFullName: string;
  tagName: string;
  draft: boolean;
  prerelease: boolean;
  releaseUrl: string;
  assets: PublishedAssetSummary[];
}

const MAX_LOCAL_FILE_BYTES = 100 * 1024 * 1024;

const RELEASE_ASSETS: Array<{ id: Exclude<ExportTargetId, 'win-x86-blood-kit'>; label: string; requiresBuild?: boolean }> = [
  { id: 'win-x64-exe', label: 'Windows 64-bit (.EXE)' },
  { id: 'win-x64-portable', label: 'Windows Portable (.ZIP)' },
  { id: 'android-apk', label: 'Android APK Project (.ZIP)' },
  { id: 'linux-x64', label: 'Linux 64-bit Binary (.ZIP)' },
  { id: 'macos-arm64', label: 'macOS Apple Silicon (.ZIP)' },
  { id: 'macos-x64', label: 'macOS Intel x64 (.ZIP)' },
  { id: 'web-dist', label: 'Static Web App dist/ (.ZIP)', requiresBuild: true },
  { id: 'pwa-zip', label: 'Installable PWA (.ZIP)', requiresBuild: true },
];

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function GitHubReleaseModal({
  open,
  onClose,
  repo,
  config,
  lang,
  hasBuiltApp,
  initialMode = 'built',
}: GitHubReleaseModalProps) {
  const t = getCopy(lang);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [mode, setMode] = useState<'built' | 'local'>(initialMode);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [targetRepo, setTargetRepo] = useState(repo.sourceKind === 'github' ? repo.fullName : '');
  const [tagName, setTagName] = useState(`v${config.version || '1.0.0'}`);
  const [releaseName, setReleaseName] = useState(`${config.appTitle} v${config.version || '1.0.0'}`);
  const [releaseNotes, setReleaseNotes] = useState(`Built from ${repo.fullName} with BloodForge.`);
  const [assetTarget, setAssetTarget] = useState<Exclude<ExportTargetId, 'win-x86-blood-kit'>>('win-x64-exe');
  const [localFiles, setLocalFiles] = useState<File[]>([]);
  const [bundleAsZip, setBundleAsZip] = useState(false);
  const [dragActive, setDragActive] = useState(false);
  const [draft, setDraft] = useState(true);
  const [prerelease, setPrerelease] = useState(false);
  const [confirmed, setConfirmed] = useState(false);

  const [verifying, setVerifying] = useState(false);
  const [verification, setVerification] = useState<VerificationState | null>(null);
  const [publishing, setPublishing] = useState(false);
  const [uploadStatus, setUploadStatus] = useState<string | null>(null);
  const [published, setPublished] = useState<PublishedResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
    }
  }, [open, initialMode]);

  useEffect(() => {
    setToken('');
    setShowToken(false);
    setVerification(null);
    setPublished(null);
    setConfirmed(false);
    setError(null);
    setUploadStatus(null);
    setLocalFiles([]);
    setTargetRepo(repo.sourceKind === 'github' ? repo.fullName : '');
    setTagName(`v${config.version || '1.0.0'}`);
    setReleaseName(`${config.appTitle} v${config.version || '1.0.0'}`);
    setReleaseNotes(`Built from ${repo.fullName} with BloodForge.`);
  }, [repo.fullName, repo.sourceKind, config.appTitle, config.version]);

  if (!open) return null;

  const handleClose = () => {
    setToken('');
    setShowToken(false);
    setConfirmed(false);
    setError(null);
    setUploadStatus(null);
    onClose();
  };

  const handleClearToken = () => {
    setToken('');
    setShowToken(false);
    setVerification(null);
    setConfirmed(false);
  };

  const addLocalFiles = (incoming: FileList | File[]) => {
    const list = Array.from(incoming);
    if (list.length === 0) return;
    const oversized = list.find((f) => f.size > MAX_LOCAL_FILE_BYTES);
    if (oversized) {
      setError(`"${oversized.name}" exceeds the 100 MB per-file upload limit.`);
      return;
    }
    setError(null);
    setLocalFiles((prev) => {
      const existingKeys = new Set(prev.map((f) => `${f.name}:${f.size}`));
      const next = [...prev];
      for (const file of list) {
        const key = `${file.name}:${file.size}`;
        if (!existingKeys.has(key)) {
          existingKeys.add(key);
          next.push(file);
        }
      }
      return next.slice(0, 20);
    });
  };

  async function handleVerify() {
    const cleanToken = token.trim();
    if (!cleanToken || !targetRepo.trim()) {
      setError('Enter both the target repository and your GitHub Personal Access Token.');
      return;
    }
    if (!/^[\x21-\x7E]+$/.test(cleanToken)) {
      setError('Personal Access Token contains invalid characters or spaces. Re-paste it cleanly.');
      return;
    }
    setVerifying(true);
    setError(null);
    setVerification(null);
    setPublished(null);

    try {
      const resp = await fetchWithRetry('/api/github-release/verify', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify({ repo: targetRepo.trim() }),
      });
      const data = (await resp.json().catch(() => ({}))) as VerificationState & { error?: string };
      if (!resp.ok) {
        throw new Error(data.error || `Verification failed (HTTP ${resp.status}).`);
      }
      setVerification(data);
    } catch (err) {
      setError(friendlyFetchError(err, lang, 'Unable to verify permissions.'));
    } finally {
      setVerifying(false);
    }
  }

  async function uploadSingleLocalBlob(fileName: string, blob: Blob, repoFullName: string) {
    const resp = await fetch('/api/github-release/upload-local', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/octet-stream',
        Authorization: `Bearer ${token.trim()}`,
        'X-Release-Repo': encodeURIComponent(repoFullName),
        'X-Release-Tag': encodeURIComponent(tagName.trim()),
        'X-Release-Name': encodeURIComponent(releaseName.trim()),
        'X-Release-Body': encodeURIComponent(releaseNotes),
        'X-Release-Filename': encodeURIComponent(fileName),
        'X-Release-Draft': draft ? 'true' : 'false',
        'X-Release-Prerelease': prerelease ? 'true' : 'false',
        'X-Release-Confirmed': 'true',
      },
      body: blob,
    });
    const data = (await resp.json().catch(() => ({}))) as {
      error?: string;
      repoFullName: string;
      tagName: string;
      draft: boolean;
      prerelease: boolean;
      releaseUrl: string;
      assetName: string;
      assetSizeBytes: number;
    };
    if (!resp.ok) {
      throw new Error(data.error || `Upload failed for ${fileName} (HTTP ${resp.status}).`);
    }
    return data;
  }

  async function handlePublish() {
    if (!verification?.canPublishRelease || !confirmed || !token.trim()) return;
    if (mode === 'local' && localFiles.length === 0) {
      setError(t.releaseNoFilesError);
      return;
    }

    setPublishing(true);
    setError(null);
    setUploadStatus(null);

    try {
      if (mode === 'built') {
        setUploadStatus(t.releasePublishing);
        const resp = await fetch('/api/github-release/publish', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token.trim()}`,
          },
          body: JSON.stringify({
            repo: verification.repo.fullName,
            target: assetTarget,
            tagName: tagName.trim(),
            releaseName: releaseName.trim(),
            body: releaseNotes,
            draft,
            prerelease,
            confirmed: true,
            packageName: config.packageName,
            appTitle: config.appTitle,
            version: config.version,
            width: config.width,
            height: config.height,
            appUrl: config.appUrl,
            previewSessionId: repo.previewId ?? null,
          }),
        });
        const data = (await resp.json().catch(() => ({}))) as {
          error?: string;
          repoFullName: string;
          tagName: string;
          draft: boolean;
          prerelease: boolean;
          releaseUrl: string;
          assetName: string;
          assetSizeBytes: number;
        };
        if (!resp.ok) {
          throw new Error(data.error || `Release publish failed (HTTP ${resp.status}).`);
        }
        setPublished({
          repoFullName: data.repoFullName,
          tagName: data.tagName,
          draft: data.draft,
          prerelease: data.prerelease,
          releaseUrl: data.releaseUrl,
          assets: [{ name: data.assetName, sizeBytes: data.assetSizeBytes }],
        });
      } else if (bundleAsZip && localFiles.length > 0) {
        setUploadStatus('Bundling selected files into .zip...');
        const zip = new JSZip();
        for (const f of localFiles) {
          zip.file(f.name, await f.arrayBuffer());
        }
        const zipBlob = await zip.generateAsync({
          type: 'blob',
          compression: 'DEFLATE',
          compressionOptions: { level: 5 },
        });
        if (zipBlob.size > MAX_LOCAL_FILE_BYTES) {
          throw new Error('Combined ZIP archive exceeds the 100 MB upload limit.');
        }
        const safeTag = tagName.trim().replace(/[^A-Za-z0-9._-]/g, '-') || 'release';
        const zipFileName = `${config.packageName || 'app'}-${safeTag}-bundle.zip`;
        setUploadStatus(`Uploading ${zipFileName} (${formatBytes(zipBlob.size)})...`);
        const res = await uploadSingleLocalBlob(zipFileName, zipBlob, verification.repo.fullName);
        setPublished({
          repoFullName: res.repoFullName,
          tagName: res.tagName,
          draft: res.draft,
          prerelease: res.prerelease,
          releaseUrl: res.releaseUrl,
          assets: [{ name: res.assetName, sizeBytes: res.assetSizeBytes }],
        });
      } else {
        const uploaded: PublishedAssetSummary[] = [];
        let lastMeta: { repoFullName: string; tagName: string; draft: boolean; prerelease: boolean; releaseUrl: string } | null = null;
        for (let i = 0; i < localFiles.length; i++) {
          const f = localFiles[i];
          setUploadStatus(`Uploading ${i + 1}/${localFiles.length}: ${f.name}...`);
          const res = await uploadSingleLocalBlob(f.name, f, verification.repo.fullName);
          uploaded.push({ name: res.assetName, sizeBytes: res.assetSizeBytes });
          lastMeta = {
            repoFullName: res.repoFullName,
            tagName: res.tagName,
            draft: res.draft,
            prerelease: res.prerelease,
            releaseUrl: res.releaseUrl,
          };
        }
        if (lastMeta) {
          setPublished({ ...lastMeta, assets: uploaded });
        }
      }

      // Wipe PAT immediately after a successful publish
      setToken('');
      setShowToken(false);
      setConfirmed(false);
      setUploadStatus(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to publish GitHub Release.');
      setUploadStatus(null);
    } finally {
      setPublishing(false);
    }
  }

  const safeReleaseUrl =
    published?.releaseUrl && /^https:\/\/github\.com\//i.test(published.releaseUrl)
      ? published.releaseUrl
      : null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
      aria-label={t.releaseModalTitle}
    >
      <div className="w-full max-w-xl max-h-[92vh] overflow-y-auto rounded-xl bg-white dark:bg-[#131720] border border-[#E2E6EC] dark:border-[#252C3B] shadow-2xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#E2E6EC] dark:border-[#232936] flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-lg font-semibold text-[#111827] dark:text-[#F8FAFC] flex items-center gap-2">
              <ShieldCheck className="w-5 h-5 text-[#9F1239] dark:text-[#FB7185]" />
              {t.releaseModalTitle}
            </h2>
            <p className="text-xs text-[#4B5563] dark:text-[#9CA3AF] mt-1">
              {t.releaseModalSubtitle}
            </p>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="p-1.5 rounded-md text-[#6B7280] hover:bg-[#F3F4F6] dark:hover:bg-[#1E2433]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="p-6 space-y-4">
          {published && safeReleaseUrl ? (
            <div className="rounded-lg border border-[#BBF7D0] dark:border-[#14532D] bg-[#F0FDF4] dark:bg-[#0D2115] p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-[#166534] dark:text-[#4ADE80]">
                <CheckCircle2 className="w-5 h-5" />
                {t.releaseSuccessTitle}
              </div>
              <div className="text-xs text-[#166534] dark:text-[#BBF7D0] space-y-1 font-mono" dir="ltr">
                <div>{published.repoFullName} · {published.tagName} {published.draft ? '(Draft)' : ''}</div>
                {published.assets.map((a) => (
                  <div key={a.name}>• {a.name} · {formatBytes(a.sizeBytes)}</div>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1">
                <a
                  href={safeReleaseUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-md bg-[#166534] text-white text-xs font-semibold hover:bg-[#14532D]"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  {t.releaseOpenOnGitHub}
                </a>
                <button
                  type="button"
                  onClick={handleClose}
                  className="px-4 py-2 rounded-md border border-[#BBF7D0] dark:border-[#166534] text-xs font-semibold text-[#166534] dark:text-[#86EFAC]"
                >
                  Done
                </button>
              </div>
            </div>
          ) : (
            <>
              {/* Source Mode Switch */}
              <div className="grid grid-cols-2 gap-1 p-1 rounded-md bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D]">
                <button
                  type="button"
                  onClick={() => {
                    setMode('built');
                    setError(null);
                  }}
                  className={`py-2 px-3 rounded-sm text-xs font-semibold transition-colors whitespace-nowrap ${
                    mode === 'built'
                      ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                      : 'text-[#4B5563] dark:text-[#9CA3AF]'
                  }`}
                >
                  {t.releaseModeBuilt}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMode('local');
                    setError(null);
                  }}
                  className={`py-2 px-3 rounded-sm text-xs font-semibold transition-colors whitespace-nowrap inline-flex items-center justify-center gap-1.5 ${
                    mode === 'local'
                      ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                      : 'text-[#4B5563] dark:text-[#9CA3AF]'
                  }`}
                >
                  <FileArchive className="w-3.5 h-3.5" />
                  {t.releaseModeLocal}
                </button>
              </div>

              {/* Security Notice */}
              <div className="px-3.5 py-2.5 rounded-md bg-[#F8FAFC] dark:bg-[#0E121A] border border-[#E2E6EC] dark:border-[#232936] text-[11px] text-[#4B5563] dark:text-[#A3ADBD] leading-relaxed">
                {t.releaseTokenSecurity}
              </div>

              {/* Target Repo */}
              <div className="space-y-1.5">
                <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                  {t.releaseRepoLabel}
                </label>
                <input
                  type="text"
                  dir="ltr"
                  value={targetRepo}
                  onChange={(e) => {
                    setTargetRepo(e.target.value);
                    setVerification(null);
                    setConfirmed(false);
                  }}
                  placeholder="username/my-app"
                  className="w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                />
              </div>

              {/* PAT Field */}
              <div className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                    {t.releaseTokenLabel}
                  </label>
                  {token && (
                    <button
                      type="button"
                      onClick={handleClearToken}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-[#9F1239] dark:text-[#FB7185] hover:underline"
                    >
                      <Trash2 className="w-3 h-3" />
                      {t.releaseClearToken}
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-2">
                  <div className="relative flex-1">
                    <input
                      type={showToken ? 'text' : 'password'}
                      dir="ltr"
                      autoComplete="off"
                      spellCheck={false}
                      value={token}
                      onChange={(e) => {
                        setToken(e.target.value);
                        setVerification(null);
                        setConfirmed(false);
                      }}
                      placeholder={t.releaseTokenPlaceholder}
                      className="w-full h-9 ps-3 pe-9 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                    />
                    <button
                      type="button"
                      onClick={() => setShowToken((s) => !s)}
                      aria-label={showToken ? 'Hide token' : 'Show token'}
                      className="absolute end-2.5 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#111827] dark:hover:text-[#F1F3F7]"
                    >
                      {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                    </button>
                  </div>
                  <button
                    type="button"
                    disabled={verifying || !token.trim() || !targetRepo.trim()}
                    onClick={() => void handleVerify()}
                    className="h-9 px-3.5 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap"
                  >
                    {verifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                    {verifying ? t.releaseVerifying : t.releaseVerifyBtn}
                  </button>
                </div>
              </div>

              {/* Permission Audit Checklist */}
              {verification && (
                <div
                  className={`rounded-md border p-3.5 text-xs space-y-1.5 ${
                    verification.canPublishRelease
                      ? 'border-[#BBF7D0] dark:border-[#14532D] bg-[#F0FDF4] dark:bg-[#0D2115] text-[#166534] dark:text-[#86EFAC]'
                      : 'border-[#FDE68A] dark:border-[#78350F] bg-[#FFFBEB] dark:bg-[#271C0B] text-[#92400E] dark:text-[#FCD34D]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{t.releasePermAccount}</span>
                    <span className="font-mono" dir="ltr">@{verification.login}</span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{t.releasePermRepo}</span>
                    <span className="font-mono" dir="ltr">
                      {verification.repo.fullName} ({verification.repo.private ? 'Private' : 'Public'})
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{t.releasePermWrite}</span>
                    <span className="font-semibold inline-flex items-center gap-1">
                      {verification.canPublishRelease ? (
                        <>
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {t.releasePermGranted}
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="w-3.5 h-3.5" />
                          {t.releasePermDenied}
                        </>
                      )}
                    </span>
                  </div>
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-medium">{t.releasePermScopes}</span>
                    <span className="font-mono" dir="ltr">
                      {verification.tokenKind === 'classic'
                        ? verification.scopes.join(', ') || 'none'
                        : 'Fine-grained PAT'}
                    </span>
                  </div>
                  {verification.scopeHint && (
                    <p className="pt-1 text-[11px] opacity-90">{verification.scopeHint}</p>
                  )}
                </div>
              )}

              {/* Local All-Format File Importer */}
              {mode === 'local' && (
                <div className="space-y-2.5">
                  <input
                    ref={fileInputRef}
                    type="file"
                    multiple
                    className="hidden"
                    onChange={(e) => {
                      if (e.target.files) addLocalFiles(e.target.files);
                      e.target.value = '';
                    }}
                  />
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setDragActive(true);
                    }}
                    onDragLeave={() => setDragActive(false)}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragActive(false);
                      if (e.dataTransfer.files) addLocalFiles(e.dataTransfer.files);
                    }}
                    className={`rounded-lg border border-dashed p-5 text-center transition-colors ${
                      dragActive
                        ? 'border-[#9F1239] bg-[#FFF1F2] dark:bg-[#2A1219]'
                        : 'border-[#CBD5E1] dark:border-[#2E3647] bg-[#FAFBFD] dark:bg-[#0E121A]'
                    }`}
                  >
                    <Upload className="w-5 h-5 mx-auto text-[#6B7280] dark:text-[#9CA3AF]" />
                    <p className="text-xs font-medium text-[#111827] dark:text-[#F1F3F7] mt-2">
                      {t.releaseDropTitle}
                    </p>
                    <p className="text-[11px] text-[#6B7280] dark:text-[#8690A0] mt-1">
                      {t.releaseDropSubtitle}
                    </p>
                    <button
                      type="button"
                      onClick={() => fileInputRef.current?.click()}
                      className="mt-3 h-8 px-3.5 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#171C26] text-xs font-semibold text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1E2534]"
                    >
                      {t.releaseBrowseFiles}
                    </button>
                  </div>

                  {localFiles.length > 0 && (
                    <div className="space-y-2">
                      <div className="flex items-center justify-between text-[11px] text-[#6B7280] dark:text-[#8690A0]">
                        <span>{localFiles.length} file(s) selected</span>
                        <button
                          type="button"
                          onClick={() => setLocalFiles([])}
                          className="text-[#9F1239] dark:text-[#FB7185] hover:underline"
                        >
                          {t.releaseClearFiles}
                        </button>
                      </div>
                      <div className="max-h-36 overflow-y-auto rounded-md border border-[#E2E6EC] dark:border-[#232936] divide-y divide-[#F1F5F9] dark:divide-[#1F2532]">
                        {localFiles.map((f, idx) => (
                          <div key={`${f.name}-${f.size}-${idx}`} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                            <span className="flex items-center gap-2 font-mono text-[#111827] dark:text-[#F1F3F7] truncate" dir="ltr">
                              <FileIcon className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                              <span className="truncate">{f.name}</span>
                            </span>
                            <span className="flex items-center gap-2 shrink-0">
                              <span className="text-[11px] font-mono tabular-nums text-[#6B7280] dark:text-[#8690A0]">
                                {formatBytes(f.size)}
                              </span>
                              <button
                                type="button"
                                aria-label={`Remove ${f.name}`}
                                onClick={() => setLocalFiles((prev) => prev.filter((_, i) => i !== idx))}
                                className="text-[#9CA3AF] hover:text-[#9F1239]"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </span>
                          </div>
                        ))}
                      </div>
                      <label className="inline-flex items-center gap-2 text-xs text-[#374151] dark:text-[#C5CBD6] cursor-pointer">
                        <input
                          type="checkbox"
                          checked={bundleAsZip}
                          onChange={(e) => setBundleAsZip(e.target.checked)}
                          className="rounded border-[#CBD5E1] text-[#9F1239] focus:ring-[#9F1239]"
                        />
                        {t.releaseBundleZipLabel}
                      </label>
                    </div>
                  )}
                </div>
              )}

              {/* Release Metadata */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                    {t.releaseTagLabel}
                  </label>
                  <input
                    type="text"
                    dir="ltr"
                    value={tagName}
                    onChange={(e) => setTagName(e.target.value)}
                    placeholder="v1.0.0"
                    className="w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
                  />
                </div>
                {mode === 'built' ? (
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                      {t.releaseAssetLabel}
                    </label>
                    <select
                      value={assetTarget}
                      onChange={(e) => setAssetTarget(e.target.value as Exclude<ExportTargetId, 'win-x86-blood-kit'>)}
                      className="w-full h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
                    >
                      {RELEASE_ASSETS.map((item) => (
                        <option
                          key={item.id}
                          value={item.id}
                          disabled={Boolean(item.requiresBuild && !hasBuiltApp)}
                        >
                          {item.label}{item.requiresBuild && !hasBuiltApp ? ' (build first)' : ''}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <div className="space-y-1">
                    <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                      {t.releaseNameLabel}
                    </label>
                    <input
                      type="text"
                      value={releaseName}
                      onChange={(e) => setReleaseName(e.target.value)}
                      className="w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
                    />
                  </div>
                )}
              </div>

              {mode === 'built' && (
                <div className="space-y-1">
                  <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                    {t.releaseNameLabel}
                  </label>
                  <input
                    type="text"
                    value={releaseName}
                    onChange={(e) => setReleaseName(e.target.value)}
                    className="w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
                  />
                </div>
              )}

              <div className="space-y-1">
                <label className="block text-xs font-medium text-[#111827] dark:text-[#E5E7EB]">
                  {t.releaseNotesLabel}
                </label>
                <textarea
                  rows={2}
                  value={releaseNotes}
                  onChange={(e) => setReleaseNotes(e.target.value)}
                  className="w-full px-3 py-2 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
                />
              </div>

              <div className="flex flex-wrap items-center gap-5 text-xs text-[#374151] dark:text-[#C5CBD6]">
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={draft}
                    onChange={(e) => setDraft(e.target.checked)}
                    className="rounded border-[#CBD5E1] text-[#9F1239] focus:ring-[#9F1239]"
                  />
                  {t.releaseDraftLabel}
                </label>
                <label className="inline-flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={prerelease}
                    onChange={(e) => setPrerelease(e.target.checked)}
                    className="rounded border-[#CBD5E1] text-[#9F1239] focus:ring-[#9F1239]"
                  />
                  {t.releasePrereleaseLabel}
                </label>
              </div>

              {/* Explicit Confirmation */}
              <label className="flex items-start gap-2.5 p-3 rounded-md bg-[#F8FAFC] dark:bg-[#0E121A] border border-[#E2E6EC] dark:border-[#232936] text-xs text-[#1F2937] dark:text-[#D5DCE6] cursor-pointer">
                <input
                  type="checkbox"
                  checked={confirmed}
                  disabled={!verification?.canPublishRelease}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="mt-0.5 rounded border-[#CBD5E1] text-[#9F1239] focus:ring-[#9F1239] disabled:opacity-40"
                />
                <span>{t.releaseConfirmLabel}</span>
              </label>

              {uploadStatus && (
                <div className="px-3.5 py-2.5 rounded-md border border-[#E2E6EC] dark:border-[#232936] bg-[#F8FAFC] dark:bg-[#0E121A] text-xs text-[#374151] dark:text-[#C5CBD6] inline-flex items-center gap-2 w-full">
                  <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
                  <span>{uploadStatus}</span>
                </div>
              )}

              {error && (
                <div className="px-3.5 py-2.5 rounded-md border border-[#FECACA] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#2A1215] text-xs text-[#991B1B] dark:text-[#FCA5A5]">
                  {error}
                </div>
              )}

              {/* Footer Actions */}
              <div className="flex items-center justify-end gap-2.5 pt-2 border-t border-[#E2E6EC] dark:border-[#232936]">
                <button
                  type="button"
                  onClick={handleClose}
                  className="h-9 px-4 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-semibold text-[#374151] dark:text-[#C5CBD6] hover:bg-[#F3F4F6] dark:hover:bg-[#1E2433]"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={
                    publishing ||
                    !verification?.canPublishRelease ||
                    !confirmed ||
                    !tagName.trim() ||
                    (mode === 'local' && localFiles.length === 0)
                  }
                  onClick={() => void handlePublish()}
                  className="h-9 px-4 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap"
                >
                  {publishing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Upload className="w-3.5 h-3.5" />}
                  {publishing ? t.releasePublishing : t.releaseSubmitBtn}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
