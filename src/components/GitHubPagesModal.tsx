import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  Eye,
  EyeOff,
  FileCode2,
  FolderPlus,
  Globe,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
  Workflow,
  Wrench,
  X,
} from 'lucide-react';
import type { DesktopConfig, InspectedRepo, UiLanguage } from '../types';
import {
  WORKFLOW_TEMPLATES,
  generateQuickRepoFile,
  type QuickRepoFileId,
} from '../lib/githubWorkflowTemplates';
import { fetchWithRetry, friendlyFetchError } from '../lib/net';

interface GitHubPagesModalProps {
  open: boolean;
  onClose: () => void;
  repo: InspectedRepo;
  config: DesktopConfig;
  lang: UiLanguage;
  hasBuiltApp: boolean;
  initialTab?: HubTab;
}

export type HubTab = 'pages' | 'actions' | 'tools';

interface HubStatus {
  login: string;
  tokenKind: 'classic' | 'fine-grained';
  scopes: string[];
  hasWorkflowScope: boolean;
  predictedPagesUrl: string;
  repo: {
    owner: string;
    name: string;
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
  pages: {
    enabled: boolean;
    htmlUrl: string | null;
    buildType: 'workflow' | 'legacy' | null;
    sourceBranch: string | null;
    sourcePath: string | null;
    status: string | null;
    cname: string | null;
    httpsEnforced: boolean;
  };
  branches: string[];
  workflows: Array<{
    id: number;
    name: string;
    path: string;
    state: string;
    htmlUrl: string;
  }>;
  runs: Array<{
    id: number;
    name: string;
    status: string;
    conclusion: string | null;
    event: string;
    headBranch: string;
    htmlUrl: string;
    createdAt: string;
  }>;
}

const QUICK_FILES: Array<{ id: QuickRepoFileId; labelEn: string; labelAr: string }> = [
  { id: 'README.md', labelEn: 'README.md', labelAr: 'README.md' },
  { id: '.nojekyll', labelEn: '.nojekyll (Pages assets fix)', labelAr: '.nojekyll (إصلاح ملفات Pages)' },
  { id: 'CNAME', labelEn: 'CNAME (Custom domain)', labelAr: 'CNAME (نطاق مخصص)' },
  { id: 'LICENSE', labelEn: 'LICENSE (MIT)', labelAr: 'LICENSE (رخصة MIT)' },
  { id: '.github/dependabot.yml', labelEn: 'Dependabot (Auto updates)', labelAr: 'Dependabot (تحديث تلقائي)' },
];

export function GitHubPagesModal({
  open,
  onClose,
  repo,
  config,
  lang,
  hasBuiltApp,
  initialTab = 'pages',
}: GitHubPagesModalProps) {
  const isAr = lang === 'ar';
  const [tab, setTab] = useState<HubTab>(initialTab);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [targetRepo, setTargetRepo] = useState(repo.sourceKind === 'github' ? repo.fullName : '');
  const [verifying, setVerifying] = useState(false);
  const [status, setStatus] = useState<HubStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; url?: string | null } | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  // Pages controls
  const [deployBranch, setDeployBranch] = useState('gh-pages');
  const [spaFallback, setSpaFallback] = useState(true);
  const [pagesBuildType, setPagesBuildType] = useState<'workflow' | 'legacy'>('workflow');
  const [pagesBranch, setPagesBranch] = useState('gh-pages');
  const [pagesPath, setPagesPath] = useState<'/' | '/docs'>('/');
  const [customDomain, setCustomDomain] = useState('');
  const [httpsEnforced, setHttpsEnforced] = useState(true);
  const [confirmPages, setConfirmPages] = useState(false);

  // Create new *.github.io repo
  const [showCreateRepo, setShowCreateRepo] = useState(false);
  const [newRepoName, setNewRepoName] = useState('');
  const [newRepoDesc, setNewRepoDesc] = useState(repo.description || `Site for ${config.appTitle}`);
  const [newRepoPrivate, setNewRepoPrivate] = useState(false);
  const [confirmCreateRepo, setConfirmCreateRepo] = useState(false);

  // Actions workflows
  const [selectedTemplateId, setSelectedTemplateId] = useState(WORKFLOW_TEMPLATES[0].id);
  const [wfFileName, setWfFileName] = useState(WORKFLOW_TEMPLATES[0].fileName);
  const [wfBranch, setWfBranch] = useState(repo.defaultBranch || 'main');
  const [wfOutputDir, setWfOutputDir] = useState('dist');
  const [wfYaml, setWfYaml] = useState('');
  const [confirmWf, setConfirmWf] = useState(false);

  // Quick repo files
  const [selectedQuickFile, setSelectedQuickFile] = useState<QuickRepoFileId>('README.md');
  const [quickFileContent, setQuickFileContent] = useState('');
  const [quickFileBranch, setQuickFileBranch] = useState(repo.defaultBranch || 'main');
  const [confirmQuickFile, setConfirmQuickFile] = useState(false);

  useEffect(() => {
    if (open) {
      setTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    setToken('');
    setShowToken(false);
    setStatus(null);
    setError(null);
    setNotice(null);
    setConfirmPages(false);
    setConfirmCreateRepo(false);
    setConfirmWf(false);
    setConfirmQuickFile(false);
    setTargetRepo(repo.sourceKind === 'github' ? repo.fullName : '');
    setWfBranch(repo.defaultBranch || 'main');
    setQuickFileBranch(repo.defaultBranch || 'main');
    setNewRepoDesc(repo.description || `Site for ${config.appTitle}`);
  }, [repo.fullName, repo.sourceKind, repo.defaultBranch, repo.description, config.appTitle]);

  useEffect(() => {
    const tpl = WORKFLOW_TEMPLATES.find((item) => item.id === selectedTemplateId) || WORKFLOW_TEMPLATES[0];
    setWfFileName(tpl.fileName);
    setWfYaml(
      tpl.yaml({
        branch: wfBranch || 'main',
        appTitle: config.appTitle,
        outputDir: wfOutputDir.trim() || 'dist',
        packageName: config.packageName,
      }),
    );
  }, [selectedTemplateId, wfBranch, wfOutputDir, config.appTitle, config.packageName]);

  useEffect(() => {
    const ownerPart = status?.repo.owner || (repo.sourceKind === 'github' ? repo.owner : 'username');
    const namePart = status?.repo.name || repo.name;
    const pagesUrl = status?.pages.htmlUrl || status?.predictedPagesUrl || `https://${ownerPart.toLowerCase()}.github.io/${namePart}/`;
    setQuickFileContent(
      generateQuickRepoFile(selectedQuickFile, {
        owner: ownerPart,
        repoName: namePart,
        appTitle: config.appTitle,
        pagesUrl,
        cname: customDomain,
        description: repo.description || '',
      }),
    );
  }, [selectedQuickFile, status?.repo.owner, status?.repo.name, status?.pages.htmlUrl, status?.predictedPagesUrl, repo.owner, repo.name, repo.sourceKind, repo.description, config.appTitle, customDomain]);

  if (!open) return null;

  const handleClose = () => {
    setToken('');
    setShowToken(false);
    setConfirmPages(false);
    setConfirmCreateRepo(false);
    setConfirmWf(false);
    setConfirmQuickFile(false);
    setError(null);
    setNotice(null);
    onClose();
  };

  async function fetchHubStatus(overrideRepo?: string) {
    const repoToCheck = (overrideRepo ?? targetRepo).trim();
    const cleanToken = token.trim();
    if (!cleanToken || !repoToCheck) {
      setError(
        isAr
          ? 'أدخل المستودع المستهدف ورمز الوصول الشخصي (PAT).'
          : 'Enter both the target repository and your GitHub Personal Access Token.',
      );
      return;
    }
    if (!/^[\x21-\x7E]+$/.test(cleanToken)) {
      setError(
        isAr
          ? 'رمز الوصول الشخصي يحتوي على مسافات أو أحرف غير صالحة. انسخه بدون مسافات إضافية.'
          : 'Personal Access Token contains invalid characters or spaces. Re-paste it cleanly.',
      );
      return;
    }
    setVerifying(true);
    setError(null);
    try {
      const resp = await fetchWithRetry('/api/github-hub/status', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${cleanToken}`,
        },
        body: JSON.stringify({ repo: repoToCheck }),
      });
      const data = (await resp.json().catch(() => ({}))) as HubStatus & { error?: string };
      if (!resp.ok) {
        throw new Error(data.error || `Verification failed (HTTP ${resp.status}).`);
      }
      setStatus(data);
      setTargetRepo(data.repo.fullName);
      setWfBranch(data.repo.defaultBranch);
      setQuickFileBranch(data.repo.defaultBranch);
      if (data.pages.enabled) {
        setPagesBuildType(data.pages.buildType || 'workflow');
        if (data.pages.sourceBranch) setPagesBranch(data.pages.sourceBranch);
        if (data.pages.sourcePath === '/docs' || data.pages.sourcePath === '/') {
          setPagesPath(data.pages.sourcePath);
        }
        setCustomDomain(data.pages.cname || '');
        setHttpsEnforced(data.pages.httpsEnforced);
      }
      if (!newRepoName) {
        setNewRepoName(`${data.login}.github.io`);
      }
    } catch (err) {
      setStatus(null);
      setError(friendlyFetchError(err, lang, 'Could not verify repository access.'));
    } finally {
      setVerifying(false);
    }
  }

  async function handleCreateRepo() {
    if (!token.trim() || !confirmCreateRepo || !newRepoName.trim()) return;
    setBusy('create-repo');
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/create-repo', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          name: newRepoName.trim(),
          description: newRepoDesc.trim(),
          isPrivate: newRepoPrivate,
          confirmed: true,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        fullName?: string;
        htmlUrl?: string;
        predictedPagesUrl?: string;
      };
      if (!resp.ok || !data.fullName) {
        throw new Error(data.error || 'Repository creation failed.');
      }
      setNotice({
        text: isAr
          ? `تم إنشاء المستودع ${data.fullName} بنجاح.`
          : `Created repository ${data.fullName}.`,
        url: data.htmlUrl,
      });
      setShowCreateRepo(false);
      setConfirmCreateRepo(false);
      setTargetRepo(data.fullName);
      await fetchHubStatus(data.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not create repository.');
    } finally {
      setBusy(null);
    }
  }

  async function handleDeployBuiltToPages() {
    if (!status?.canPublishRelease || !confirmPages || !repo.previewId || !token.trim()) return;
    setBusy('deploy-pages');
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/pages/deploy-built', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          repo: status.repo.fullName,
          branch: deployBranch.trim() || 'gh-pages',
          cname: customDomain.trim(),
          spaFallback,
          previewSessionId: repo.previewId,
          confirmed: true,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        fileCount?: number;
        branch?: string;
        pagesUrl?: string;
        pagesEnabled?: boolean;
      };
      if (!resp.ok) {
        throw new Error(data.error || 'Failed to deploy to GitHub Pages.');
      }
      setNotice({
        text: isAr
          ? `تم رفع ${data.fileCount ?? 0} ملفاً إلى فرع ${data.branch}${data.pagesEnabled ? ' وتفعيل GitHub Pages.' : '.'}`
          : `Deployed ${data.fileCount ?? 0} files to "${data.branch}"${data.pagesEnabled ? ' and enabled GitHub Pages.' : '.'}`,
        url: data.pagesUrl,
      });
      setConfirmPages(false);
      await fetchHubStatus(status.repo.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Deployment failed.');
    } finally {
      setBusy(null);
    }
  }

  async function handleConfigurePages(action: 'enable' | 'disable') {
    if (!status?.canPublishRelease || !confirmPages || !token.trim()) return;
    setBusy(action === 'disable' ? 'disable-pages' : 'config-pages');
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/pages/configure', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          repo: status.repo.fullName,
          action,
          buildType: pagesBuildType,
          branch: pagesBranch.trim() || 'gh-pages',
          path: pagesPath,
          cname: customDomain.trim(),
          httpsEnforced,
          confirmed: true,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        enabled?: boolean;
        htmlUrl?: string;
      };
      if (!resp.ok) {
        throw new Error(data.error || 'Could not update GitHub Pages settings.');
      }
      setNotice({
        text:
          action === 'disable'
            ? isAr
              ? 'تم إيقاف GitHub Pages لهذا المستودع.'
              : 'GitHub Pages has been disabled for this repository.'
            : isAr
              ? 'تم تحديث وتفعيل إعدادات GitHub Pages بنجاح.'
              : 'GitHub Pages settings saved and enabled.',
        url: data.htmlUrl,
      });
      setConfirmPages(false);
      await fetchHubStatus(status.repo.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to update Pages.');
    } finally {
      setBusy(null);
    }
  }

  async function handleCommitWorkflow() {
    if (!status?.canPublishRelease || !confirmWf || !token.trim()) return;
    setBusy('commit-wf');
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/workflow', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          repo: status.repo.fullName,
          fileName: wfFileName.trim(),
          branch: wfBranch.trim() || status.repo.defaultBranch,
          content: wfYaml,
          confirmed: true,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        filePath?: string;
        updated?: boolean;
        htmlUrl?: string;
      };
      if (!resp.ok) {
        throw new Error(data.error || 'Could not commit workflow.');
      }
      setNotice({
        text: isAr
          ? `تم ${data.updated ? 'تحديث' : 'إنشاء'} ${data.filePath} بنجاح.`
          : `${data.updated ? 'Updated' : 'Created'} ${data.filePath} on GitHub.`,
        url: data.htmlUrl,
      });
      setConfirmWf(false);
      await fetchHubStatus(status.repo.fullName);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Workflow commit failed.');
    } finally {
      setBusy(null);
    }
  }

  async function handleDispatchWorkflow(workflowId: number) {
    if (!status || !token.trim()) return;
    setBusy(`dispatch-${workflowId}`);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/dispatch', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          repo: status.repo.fullName,
          workflowId,
          branch: status.repo.defaultBranch,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string; branch?: string };
      if (!resp.ok) {
        throw new Error(data.error || 'Could not trigger workflow.');
      }
      setNotice({
        text: isAr
          ? `تم تشغيل الـ Action يدوياً على فرع ${data.branch}.`
          : `Triggered workflow dispatch on branch "${data.branch}".`,
        url: `${status.repo.htmlUrl}/actions`,
      });
      setTimeout(() => void fetchHubStatus(status.repo.fullName), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Dispatch failed.');
    } finally {
      setBusy(null);
    }
  }

  async function handleRerun(runId: number) {
    if (!status || !token.trim()) return;
    setBusy(`rerun-${runId}`);
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/rerun', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({ repo: status.repo.fullName, runId }),
      });
      const data = (await resp.json().catch(() => ({}))) as { error?: string };
      if (!resp.ok) {
        throw new Error(data.error || 'Could not re-run workflow.');
      }
      setNotice({
        text: isAr ? `تم إعادة تشغيل Run #${runId}.` : `Re-run requested for workflow run #${runId}.`,
        url: `${status.repo.htmlUrl}/actions/runs/${runId}`,
      });
      setTimeout(() => void fetchHubStatus(status.repo.fullName), 1500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Re-run failed.');
    } finally {
      setBusy(null);
    }
  }

  async function handleCommitQuickFile() {
    if (!status?.canPublishRelease || !confirmQuickFile || !token.trim()) return;
    setBusy('quick-file');
    setError(null);
    setNotice(null);
    try {
      const resp = await fetch('/api/github-hub/repo-file', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token.trim()}`,
        },
        body: JSON.stringify({
          repo: status.repo.fullName,
          filePath: selectedQuickFile,
          branch: quickFileBranch.trim() || status.repo.defaultBranch,
          content: quickFileContent,
          confirmed: true,
        }),
      });
      const data = (await resp.json().catch(() => ({}))) as {
        error?: string;
        filePath?: string;
        updated?: boolean;
        htmlUrl?: string;
      };
      if (!resp.ok) {
        throw new Error(data.error || 'Could not commit file.');
      }
      setNotice({
        text: isAr
          ? `تم ${data.updated ? 'تحديث' : 'إضافة'} ${data.filePath} بنجاح.`
          : `${data.updated ? 'Updated' : 'Committed'} ${data.filePath} to the repository.`,
        url: data.htmlUrl,
      });
      setConfirmQuickFile(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'File commit failed.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 backdrop-blur-[2px] p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-xl border border-[#E2E6EC] dark:border-[#262E3D] bg-white dark:bg-[#131720] shadow-2xl overflow-hidden">
        {/* Header */}
        <div className="px-6 py-4 border-b border-[#E2E6EC] dark:border-[#232936] flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            <Globe className="w-5 h-5 text-[#9F1239] dark:text-[#FB7185] shrink-0" />
            <div className="min-w-0">
              <h2 className="font-display text-base font-semibold text-[#111827] dark:text-[#F8FAFC] truncate">
                {isAr ? 'مركز صفحات GitHub Pages و Actions' : 'GitHub Pages (github.io) & Actions Hub'}
              </h2>
              <p className="text-xs text-[#6B7280] dark:text-[#8690A0] truncate">
                {isAr
                  ? 'انشر موقعك على github.io، أنشئ ملفات Actions، شغّل المهام وأدر ملفات المستودع بأمان.'
                  : 'Deploy live github.io sites, create Actions workflows, trigger runs, and automate repo files securely.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={handleClose}
            aria-label="Close"
            className="w-8 h-8 rounded-md inline-flex items-center justify-center text-[#6B7280] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330]"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-auto p-6 space-y-5">
          {/* Security + Token Verification Bar */}
          <div className="rounded-lg border border-[#E2E6EC] dark:border-[#232936] bg-[#FAFBFD] dark:bg-[#0E121A] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-[#374151] dark:text-[#C5CBD6]">
              <span className="inline-flex items-center gap-1.5 font-semibold">
                <ShieldCheck className="w-4 h-4 text-[#15803D] dark:text-[#4ADE80]" />
                {isAr
                  ? 'التوكن يُستخدم في الذاكرة فقط ولا يُحفظ أو يُسجّل أبداً'
                  : 'Token stays in memory only — never saved, logged, or echoed'}
              </span>
              <span className="text-[11px] text-[#6B7280] dark:text-[#8690A0]">
                {isAr
                  ? 'الصلاحيات: repo + workflow (أو Pages / Workflows / Contents Write)'
                  : 'Scopes: repo + workflow (or Pages / Workflows / Contents write)'}
              </span>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-12 gap-2.5">
              <input
                type="text"
                dir="ltr"
                value={targetRepo}
                onChange={(e) => {
                  setTargetRepo(e.target.value);
                  setStatus(null);
                }}
                placeholder="owner/repo (e.g. user/user.github.io)"
                className="md:col-span-5 h-9 px-3 rounded-md bg-white dark:bg-[#131720] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
              />
              <div className="md:col-span-5 relative">
                <input
                  type={showToken ? 'text' : 'password'}
                  dir="ltr"
                  autoComplete="off"
                  value={token}
                  onChange={(e) => {
                    setToken(e.target.value);
                    if (status) setStatus(null);
                  }}
                  placeholder="ghp_... or github_pat_..."
                  className="w-full h-9 pl-3 pr-9 rounded-md bg-white dark:bg-[#131720] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239]"
                />
                <button
                  type="button"
                  onClick={() => setShowToken((v) => !v)}
                  aria-label="Toggle token visibility"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[#6B7280] hover:text-[#111827] dark:hover:text-white"
                >
                  {showToken ? <EyeOff className="w-3.5 h-3.5" /> : <Eye className="w-3.5 h-3.5" />}
                </button>
              </div>
              <button
                type="button"
                disabled={verifying || !token.trim() || !targetRepo.trim()}
                onClick={() => void fetchHubStatus()}
                className="md:col-span-2 h-9 px-3 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] disabled:opacity-45 inline-flex items-center justify-center gap-1.5 whitespace-nowrap"
              >
                {verifying ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <ShieldCheck className="w-3.5 h-3.5" />}
                {isAr ? 'تحقق واتصال' : 'Connect'}
              </button>
            </div>

            {status && (
              <div className="pt-2 border-t border-[#E2E6EC] dark:border-[#232936] flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-3 text-[#374151] dark:text-[#C5CBD6]">
                  <span>
                    <strong className="font-mono">@{status.login}</strong> ·{' '}
                    <span className="font-mono">{status.repo.fullName}</span>
                  </span>
                  <span className={status.canPublishRelease ? 'text-[#15803D] dark:text-[#4ADE80] font-semibold' : 'text-[#B91C1C] dark:text-[#F87171] font-semibold'}>
                    {status.canPublishRelease
                      ? isAr ? 'صلاحية الكتابة متاحة' : 'Write access verified'
                      : isAr ? 'قراءة فقط' : 'Read-only access'}
                  </span>
                  <span className="text-[#6B7280] dark:text-[#8690A0]">
                    Pages:{' '}
                    {status.pages.enabled ? (
                      <a
                        href={status.pages.htmlUrl || status.predictedPagesUrl}
                        target="_blank"
                        rel="noreferrer"
                        className="text-[#9F1239] dark:text-[#FB7185] underline inline-flex items-center gap-1"
                      >
                        {isAr ? 'مفعّلة' : 'Live'}
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    ) : (
                      <span>{isAr ? 'غير مفعّلة' : 'Off'}</span>
                    )}
                  </span>
                </div>

                <button
                  type="button"
                  onClick={() => setShowCreateRepo((v) => !v)}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-[#9F1239] dark:text-[#FB7185] hover:underline"
                >
                  <FolderPlus className="w-3.5 h-3.5" />
                  {isAr ? 'إنشاء مستودع github.io جديد' : 'New github.io repo'}
                </button>
              </div>
            )}

            {/* Create new repo inline drawer */}
            {showCreateRepo && token.trim() && (
              <div className="pt-3 border-t border-[#E2E6EC] dark:border-[#232936] space-y-2.5">
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  <input
                    type="text"
                    dir="ltr"
                    value={newRepoName}
                    onChange={(e) => setNewRepoName(e.target.value)}
                    placeholder="username.github.io"
                    className="h-9 px-3 rounded-md bg-white dark:bg-[#131720] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7]"
                  />
                  <input
                    type="text"
                    value={newRepoDesc}
                    onChange={(e) => setNewRepoDesc(e.target.value)}
                    placeholder={isAr ? 'وصف المستودع' : 'Repository description'}
                    className="h-9 px-3 rounded-md bg-white dark:bg-[#131720] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
                  />
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <div className="flex flex-wrap items-center gap-4">
                    <label className="inline-flex items-center gap-1.5 text-[#374151] dark:text-[#C5CBD6]">
                      <input
                        type="checkbox"
                        checked={newRepoPrivate}
                        onChange={(e) => setNewRepoPrivate(e.target.checked)}
                      />
                      {isAr ? 'مستودع خاص' : 'Private repository'}
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-[#374151] dark:text-[#C5CBD6]">
                      <input
                        type="checkbox"
                        checked={confirmCreateRepo}
                        onChange={(e) => setConfirmCreateRepo(e.target.checked)}
                      />
                      {isAr ? 'أؤكد إنشاء هذا المستودع على حسابي' : 'Confirm creating this repository'}
                    </label>
                  </div>
                  <button
                    type="button"
                    disabled={!confirmCreateRepo || !newRepoName.trim() || busy === 'create-repo'}
                    onClick={() => void handleCreateRepo()}
                    className="h-8 px-3 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-45 inline-flex items-center gap-1.5"
                  >
                    {busy === 'create-repo' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FolderPlus className="w-3.5 h-3.5" />}
                    {isAr ? 'إنشاء المستودع' : 'Create Repo'}
                  </button>
                </div>
              </div>
            )}
          </div>

          {/* Alerts */}
          {error && (
            <div className="px-4 py-3 rounded-md border border-[#FECACA] dark:border-[#7F1D1D] bg-[#FEF2F2] dark:bg-[#2A1215] text-xs text-[#B91C1C] dark:text-[#FCA5A5] flex items-start gap-2">
              <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div className="px-4 py-3 rounded-md border border-[#BBF7D0] dark:border-[#14532D] bg-[#F0FDF4] dark:bg-[#0D2115] text-xs text-[#15803D] dark:text-[#86EFAC] flex flex-wrap items-center justify-between gap-2">
              <span className="inline-flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                {notice.text}
              </span>
              {notice.url && (
                <a
                  href={notice.url}
                  target="_blank"
                  rel="noreferrer"
                  className="font-semibold underline inline-flex items-center gap-1"
                >
                  {isAr ? 'فتح الرابط' : 'Open'}
                  <ExternalLink className="w-3 h-3" />
                </a>
              )}
            </div>
          )}

          {/* Mode Tabs */}
          <div className="flex items-center gap-1 border-b border-[#E2E6EC] dark:border-[#232936]">
            {([
              { id: 'pages', labelEn: 'GitHub Pages (github.io)', labelAr: 'صفحات GitHub Pages', icon: Globe },
              { id: 'actions', labelEn: 'Actions Workflows', labelAr: 'ملفات Actions', icon: Workflow },
              { id: 'tools', labelEn: 'Runs & Repo Tools', labelAr: 'التشغيلات وأدوات المستودع', icon: Wrench },
            ] as const).map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setTab(item.id)}
                  className={`px-4 py-2.5 text-xs font-semibold border-b-2 -mb-px inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                    active
                      ? 'border-[#9F1239] text-[#9F1239] dark:text-[#FB7185]'
                      : 'border-transparent text-[#6B7280] dark:text-[#8690A0] hover:text-[#111827] dark:hover:text-[#F1F3F7]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {isAr ? item.labelAr : item.labelEn}
                </button>
              );
            })}
          </div>

          {/* Tab 1: GitHub Pages */}
          {tab === 'pages' && (
            <div className="space-y-4">
              {/* Deploy built app directly */}
              <div className="rounded-lg border border-[#E2E6EC] dark:border-[#232936] p-4 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
                      {isAr ? 'نشر التطبيق المبني مباشرة إلى GitHub Pages' : 'Deploy Built App Directly to github.io'}
                    </h3>
                    <p className="text-xs text-[#6B7280] dark:text-[#8690A0] mt-0.5">
                      {isAr
                        ? 'يرفع الملفات المبنية إلى فرع gh-pages مع إضافة .nojekyll و 404.html تلقائياً ويُفعّل Pages.'
                        : 'Commits your built dist/ bundle to a dedicated branch with .nojekyll & SPA 404.html and enables Pages.'}
                    </p>
                  </div>
                  <span className="text-xs font-mono text-[#6B7280] dark:text-[#8690A0]" dir="ltr">
                    {status?.pages.htmlUrl || status?.predictedPagesUrl || 'https://<owner>.github.io/<repo>/'}
                  </span>
                </div>

                {!hasBuiltApp && (
                  <div className="px-3 py-2 rounded-md border border-[#FDE68A] dark:border-[#78350F] bg-[#FFFBEB] dark:bg-[#271C0B] text-xs text-[#92400E] dark:text-[#FCD34D]">
                    {isAr
                      ? 'اضغط Build App أولاً لتجهيز التطبيق قبل نشره مباشرة إلى gh-pages، أو استخدم تبويب Actions.'
                      : 'Click Build App first to deploy directly to gh-pages, or use the Actions tab to build automatically on GitHub.'}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <label className="block text-xs">
                    <span className="text-[#6B7280] dark:text-[#8690A0]">
                      {isAr ? 'فرع النشر' : 'Target Branch'}
                    </span>
                    <input
                      type="text"
                      dir="ltr"
                      value={deployBranch}
                      onChange={(e) => setDeployBranch(e.target.value)}
                      className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                    />
                  </label>
                  <label className="block text-xs">
                    <span className="text-[#6B7280] dark:text-[#8690A0]">
                      {isAr ? 'نطاق مخصص اختياري (CNAME)' : 'Optional Custom Domain (CNAME)'}
                    </span>
                    <input
                      type="text"
                      dir="ltr"
                      value={customDomain}
                      onChange={(e) => setCustomDomain(e.target.value)}
                      placeholder="app.example.com"
                      className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                    />
                  </label>
                </div>

                <label className="inline-flex items-center gap-2 text-xs text-[#374151] dark:text-[#C5CBD6]">
                  <input
                    type="checkbox"
                    checked={spaFallback}
                    onChange={(e) => setSpaFallback(e.target.checked)}
                  />
                  {isAr
                    ? 'إضافة نسخة 404.html من index.html لدعم مسارات SPA'
                    : 'Include 404.html copy of index.html for SPA routing'}
                </label>

                <div className="pt-2 flex flex-wrap items-center justify-between gap-3 border-t border-[#E2E6EC] dark:border-[#232936]">
                  <label className="inline-flex items-center gap-2 text-xs text-[#374151] dark:text-[#C5CBD6]">
                    <input
                      type="checkbox"
                      checked={confirmPages}
                      onChange={(e) => setConfirmPages(e.target.checked)}
                    />
                    {isAr
                      ? 'أؤكد تطبيق تغييرات GitHub Pages على هذا المستودع'
                      : 'I confirm applying GitHub Pages changes to this repository'}
                  </label>
                  <button
                    type="button"
                    disabled={!status?.canPublishRelease || !hasBuiltApp || !confirmPages || busy !== null}
                    onClick={() => void handleDeployBuiltToPages()}
                    className="h-9 px-4 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-40 inline-flex items-center gap-1.5"
                  >
                    {busy === 'deploy-pages' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Globe className="w-3.5 h-3.5" />}
                    {isAr ? 'نشر إلى github.io الآن' : 'Deploy to github.io'}
                  </button>
                </div>
              </div>

              {/* Configure Pages settings */}
              <div className="rounded-lg border border-[#E2E6EC] dark:border-[#232936] p-4 space-y-3">
                <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
                  {isAr ? 'إعدادات مصدر GitHub Pages' : 'Configure Pages Source & Settings'}
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                  <label className="block">
                    <span className="text-[#6B7280] dark:text-[#8690A0]">{isAr ? 'طريقة البناء' : 'Build Source'}</span>
                    <select
                      value={pagesBuildType}
                      onChange={(e) => setPagesBuildType(e.target.value as 'workflow' | 'legacy')}
                      className="mt-1 w-full h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
                    >
                      <option value="workflow">GitHub Actions (workflow)</option>
                      <option value="legacy">{isAr ? 'فرع (Branch)' : 'Deploy from a branch'}</option>
                    </select>
                  </label>

                  {pagesBuildType === 'legacy' && (
                    <>
                      <label className="block">
                        <span className="text-[#6B7280] dark:text-[#8690A0]">{isAr ? 'الفرع' : 'Branch'}</span>
                        <input
                          type="text"
                          dir="ltr"
                          value={pagesBranch}
                          onChange={(e) => setPagesBranch(e.target.value)}
                          className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                        />
                      </label>
                      <label className="block">
                        <span className="text-[#6B7280] dark:text-[#8690A0]">{isAr ? 'المجلد' : 'Folder'}</span>
                        <select
                          value={pagesPath}
                          onChange={(e) => setPagesPath(e.target.value as '/' | '/docs')}
                          className="mt-1 w-full h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                        >
                          <option value="/">/ (root)</option>
                          <option value="/docs">/docs</option>
                        </select>
                      </label>
                    </>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-[#374151] dark:text-[#C5CBD6]">
                    <input
                      type="checkbox"
                      checked={httpsEnforced}
                      onChange={(e) => setHttpsEnforced(e.target.checked)}
                    />
                    {isAr ? 'فرض HTTPS' : 'Enforce HTTPS'}
                  </label>
                  <div className="flex items-center gap-2">
                    {status?.pages.enabled && (
                      <button
                        type="button"
                        disabled={!status.canPublishRelease || !confirmPages || busy !== null}
                        onClick={() => void handleConfigurePages('disable')}
                        className="h-8 px-3 rounded-md border border-[#FECACA] dark:border-[#7F1D1D] text-xs font-semibold text-[#B91C1C] dark:text-[#FCA5A5] hover:bg-[#FEF2F2] disabled:opacity-40"
                      >
                        {isAr ? 'إيقاف Pages' : 'Disable Pages'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!status?.canPublishRelease || !confirmPages || busy !== null}
                      onClick={() => void handleConfigurePages('enable')}
                      className="h-8 px-3.5 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-semibold text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] disabled:opacity-40 inline-flex items-center gap-1.5"
                    >
                      {busy === 'config-pages' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                      {isAr ? 'حفظ وتفعيل الإعدادات' : 'Save & Enable Pages'}
                    </button>
                  </div>
                </div>
              </div>
            </div>
          )}

          {/* Tab 2: Actions Workflows */}
          {tab === 'actions' && (
            <div className="space-y-4">
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                {WORKFLOW_TEMPLATES.map((tpl) => {
                  const selected = tpl.id === selectedTemplateId;
                  return (
                    <button
                      key={tpl.id}
                      type="button"
                      onClick={() => setSelectedTemplateId(tpl.id)}
                      className={`text-left p-3 rounded-lg border transition-colors ${
                        selected
                          ? 'border-[#9F1239] bg-[#FFF1F2] dark:bg-[#2A1219]'
                          : 'border-[#E2E6EC] dark:border-[#232936] bg-white dark:bg-[#10141C] hover:bg-[#FAFBFD] dark:hover:bg-[#171C27]'
                      }`}
                    >
                      <div className="text-xs font-semibold text-[#111827] dark:text-[#F8FAFC]">
                        {isAr ? tpl.titleAr : tpl.titleEn}
                      </div>
                      <div className="text-[11px] text-[#6B7280] dark:text-[#8690A0] mt-1 leading-snug">
                        {isAr ? tpl.descAr : tpl.descEn}
                      </div>
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs">
                <label className="block">
                  <span className="text-[#6B7280] dark:text-[#8690A0]">
                    {isAr ? 'اسم الملف داخل .github/workflows/' : 'Filename (.github/workflows/)'}
                  </span>
                  <input
                    type="text"
                    dir="ltr"
                    value={wfFileName}
                    onChange={(e) => setWfFileName(e.target.value)}
                    className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                  />
                </label>
                <label className="block">
                  <span className="text-[#6B7280] dark:text-[#8690A0]">{isAr ? 'الفرع' : 'Target Branch'}</span>
                  <input
                    type="text"
                    dir="ltr"
                    value={wfBranch}
                    onChange={(e) => setWfBranch(e.target.value)}
                    className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                  />
                </label>
                <label className="block">
                  <span className="text-[#6B7280] dark:text-[#8690A0]">{isAr ? 'مجلد الإخراج' : 'Build Output Dir'}</span>
                  <input
                    type="text"
                    dir="ltr"
                    value={wfOutputDir}
                    onChange={(e) => setWfOutputDir(e.target.value)}
                    placeholder="dist"
                    className="mt-1 w-full h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                  />
                </label>
              </div>

              <textarea
                dir="ltr"
                value={wfYaml}
                onChange={(e) => setWfYaml(e.target.value)}
                rows={13}
                spellCheck={false}
                className="w-full p-3 rounded-lg bg-[#0E121A] text-[#E5E9F0] border border-[#232936] font-mono text-[12px] leading-relaxed focus:outline-none focus:border-[#9F1239]"
              />

              <div className="flex flex-wrap items-center justify-between gap-3">
                <label className="inline-flex items-center gap-2 text-xs text-[#374151] dark:text-[#C5CBD6]">
                  <input
                    type="checkbox"
                    checked={confirmWf}
                    onChange={(e) => setConfirmWf(e.target.checked)}
                  />
                  {isAr
                    ? `أؤكد حفظ .github/workflows/${wfFileName} في المستودع`
                    : `I confirm committing .github/workflows/${wfFileName} to the repository`}
                </label>
                <button
                  type="button"
                  disabled={!status?.canPublishRelease || !confirmWf || busy !== null}
                  onClick={() => void handleCommitWorkflow()}
                  className="h-9 px-4 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-40 inline-flex items-center gap-1.5"
                >
                  {busy === 'commit-wf' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <FileCode2 className="w-3.5 h-3.5" />}
                  {isAr ? 'حفظ الـ Workflow في GitHub' : 'Commit Workflow'}
                </button>
              </div>
            </div>
          )}

          {/* Tab 3: Runs & Repo Tools */}
          {tab === 'tools' && (
            <div className="space-y-4">
              {/* Workflows list with manual dispatch */}
              <div className="rounded-lg border border-[#E2E6EC] dark:border-[#232936] overflow-hidden">
                <div className="px-4 py-2.5 bg-[#FAFBFD] dark:bg-[#10141C] border-b border-[#E2E6EC] dark:border-[#232936] flex items-center justify-between">
                  <span className="text-xs font-semibold text-[#111827] dark:text-[#F8FAFC]">
                    {isAr ? 'ملفات Actions الموجودة في المستودع' : 'Repository Workflows'}
                  </span>
                  <button
                    type="button"
                    disabled={!status || verifying}
                    onClick={() => void fetchHubStatus()}
                    className="inline-flex items-center gap-1 text-xs text-[#6B7280] hover:text-[#111827] dark:hover:text-white disabled:opacity-40"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${verifying ? 'animate-spin' : ''}`} />
                    {isAr ? 'تحديث' : 'Refresh'}
                  </button>
                </div>
                {!status ? (
                  <div className="p-4 text-xs text-[#6B7280] dark:text-[#8690A0]">
                    {isAr ? 'تحقق من التوكن أولاً لعرض ملفات Actions.' : 'Connect your token above to view workflows and runs.'}
                  </div>
                ) : status.workflows.length === 0 ? (
                  <div className="p-4 text-xs text-[#6B7280] dark:text-[#8690A0]">
                    {isAr ? 'لا توجد ملفات Actions بعد. يمكنك إضافتها من تبويب Actions.' : 'No workflows found yet. Add one from the Actions Workflows tab.'}
                  </div>
                ) : (
                  <div className="divide-y divide-[#E2E6EC] dark:divide-[#232936]">
                    {status.workflows.map((wf) => (
                      <div key={wf.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                        <div className="min-w-0">
                          <div className="font-semibold text-[#111827] dark:text-[#F8FAFC] truncate">{wf.name}</div>
                          <div className="font-mono text-[11px] text-[#6B7280] dark:text-[#8690A0] truncate" dir="ltr">
                            {wf.path}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          <a
                            href={wf.htmlUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[#6B7280] hover:text-[#111827] dark:hover:text-white"
                          >
                            <ExternalLink className="w-3.5 h-3.5" />
                          </a>
                          <button
                            type="button"
                            disabled={busy !== null}
                            onClick={() => void handleDispatchWorkflow(wf.id)}
                            className="h-7 px-2.5 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-semibold inline-flex items-center gap-1 hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] disabled:opacity-40"
                          >
                            {busy === `dispatch-${wf.id}` ? <Loader2 className="w-3 h-3 animate-spin" /> : <Play className="w-3 h-3" />}
                            {isAr ? 'تشغيل' : 'Run'}
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Recent Runs */}
              {status && status.runs.length > 0 && (
                <div className="rounded-lg border border-[#E2E6EC] dark:border-[#232936] overflow-hidden">
                  <div className="px-4 py-2.5 bg-[#FAFBFD] dark:bg-[#10141C] border-b border-[#E2E6EC] dark:border-[#232936] text-xs font-semibold text-[#111827] dark:text-[#F8FAFC]">
                    {isAr ? 'آخر التشغيلات' : 'Recent Runs'}
                  </div>
                  <div className="divide-y divide-[#E2E6EC] dark:divide-[#232936]">
                    {status.runs.map((run) => {
                      const ok = run.conclusion === 'success';
                      const bad = run.conclusion === 'failure' || run.conclusion === 'cancelled';
                      return (
                        <div key={run.id} className="px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex items-center gap-2 min-w-0">
                            <span
                              className={`font-semibold ${
                                ok
                                  ? 'text-[#15803D] dark:text-[#4ADE80]'
                                  : bad
                                    ? 'text-[#B91C1C] dark:text-[#F87171]'
                                    : 'text-[#B45309] dark:text-[#FCD34D]'
                              }`}
                            >
                              {run.conclusion || run.status}
                            </span>
                            <span className="text-[#111827] dark:text-[#F8FAFC] truncate">{run.name}</span>
                            <span className="font-mono text-[11px] text-[#6B7280] dark:text-[#8690A0]">
                              ({run.headBranch})
                            </span>
                          </div>
                          <div className="flex items-center gap-2">
                            <button
                              type="button"
                              disabled={busy !== null}
                              onClick={() => void handleRerun(run.id)}
                              className="h-7 px-2.5 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-medium inline-flex items-center gap-1 hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] disabled:opacity-40"
                            >
                              <RotateCcw className="w-3 h-3" />
                              {isAr ? 'إعادة' : 'Re-run'}
                            </button>
                            <a
                              href={run.htmlUrl}
                              target="_blank"
                              rel="noreferrer"
                              className="text-[#6B7280] hover:text-[#111827] dark:hover:text-white"
                            >
                              <ExternalLink className="w-3.5 h-3.5" />
                            </a>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* Quick Repo Files */}
              <div className="rounded-lg border border-[#E2E6EC] dark:border-[#232936] p-4 space-y-3">
                <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
                  {isAr ? 'أدوات وملفات المستودع السريعة' : 'Quick Repository Automation Files'}
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
                  <select
                    value={selectedQuickFile}
                    onChange={(e) => setSelectedQuickFile(e.target.value as QuickRepoFileId)}
                    className="h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
                  >
                    {QUICK_FILES.map((f) => (
                      <option key={f.id} value={f.id}>
                        {isAr ? f.labelAr : f.labelEn}
                      </option>
                    ))}
                  </select>
                  <input
                    type="text"
                    dir="ltr"
                    value={quickFileBranch}
                    onChange={(e) => setQuickFileBranch(e.target.value)}
                    placeholder="main"
                    className="h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] font-mono text-xs text-[#111827] dark:text-[#F1F3F7]"
                  />
                </div>
                <textarea
                  dir="ltr"
                  value={quickFileContent}
                  onChange={(e) => setQuickFileContent(e.target.value)}
                  rows={6}
                  spellCheck={false}
                  className="w-full p-3 rounded-lg bg-[#0E121A] text-[#E5E9F0] border border-[#232936] font-mono text-[12px] leading-relaxed"
                />
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <label className="inline-flex items-center gap-2 text-xs text-[#374151] dark:text-[#C5CBD6]">
                    <input
                      type="checkbox"
                      checked={confirmQuickFile}
                      onChange={(e) => setConfirmQuickFile(e.target.checked)}
                    />
                    {isAr
                      ? `أؤكد حفظ ${selectedQuickFile} في المستودع`
                      : `I confirm committing ${selectedQuickFile} to the repository`}
                  </label>
                  <button
                    type="button"
                    disabled={!status?.canPublishRelease || !confirmQuickFile || busy !== null}
                    onClick={() => void handleCommitQuickFile()}
                    className="h-9 px-4 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] disabled:opacity-40 inline-flex items-center gap-1.5"
                  >
                    {busy === 'quick-file' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                    {isAr ? 'حفظ الملف في GitHub' : 'Commit File'}
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
