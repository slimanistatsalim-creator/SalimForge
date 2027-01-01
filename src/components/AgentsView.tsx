import { useEffect, useState } from 'react';
import {
  Activity,
  Bot,
  CheckCircle2,
  ExternalLink,
  Globe,
  Loader2,
  Play,
  Plus,
  ShieldCheck,
  Trash2,
  XCircle,
} from 'lucide-react';
import type {
  AgentLogEntry,
  AgentNetworkPolicy,
  AgentNetworkScope,
  AgentTaskItem,
  AgentTaskKind,
  DesktopConfig,
  ExportTargetId,
  InspectedRepo,
  UiLanguage,
} from '../types';
import { fetchWithRetry, friendlyFetchError, readJsonSafe } from '../lib/net';

const POLICY_STORAGE_KEY = 'bloodforge_agent_policy_v1';
const QUEUE_STORAGE_KEY = 'bloodforge_agent_queue_v1';

const DEFAULT_POLICY: AgentNetworkPolicy = {
  unrestricted: true,
  github: true,
  webUrl: true,
  pages: true,
  releases: true,
  aiApis: true,
};

const EXPORT_OPTIONS: Array<{ id: ExportTargetId; en: string; ar: string }> = [
  { id: 'win-x64-exe', en: 'Windows 64-bit (.EXE)', ar: 'ويندوز 64 بت (EXE)' },
  { id: 'win-x64-portable', en: 'Windows Portable (.ZIP)', ar: 'ويندوز بورتابل (ZIP)' },
  { id: 'android-apk', en: 'Android APK Project (.ZIP)', ar: 'مشروع أندرويد APK (ZIP)' },
  { id: 'linux-x64', en: 'Linux 64-bit Binary', ar: 'لينكس 64 بت' },
  { id: 'macos-arm64', en: 'macOS Apple Silicon', ar: 'ماك (Apple Silicon)' },
  { id: 'macos-x64', en: 'macOS Intel (x64)', ar: 'ماك (Intel x64)' },
  { id: 'web-dist', en: 'Static Web App (dist/)', ar: 'تطبيق ويب ثابت (dist)' },
  { id: 'pwa-zip', en: 'Installable PWA (.ZIP)', ar: 'تطبيق PWA قابل للتثبيت' },
];

const SCOPE_META: Record<
  AgentNetworkScope,
  { host: string; labelEn: string; labelAr: string; descEn: string; descAr: string }
> = {
  github: {
    host: 'api.github.com · github.com',
    labelEn: 'GitHub API & Repo Clone',
    labelAr: 'واجهة غيت هاب واستنساخ المستودع',
    descEn: 'Used to inspect repositories and clone source code during builds.',
    descAr: 'يُستخدم لفحص المستودعات واستنساخ الشفرة المصدرية أثناء البناء.',
  },
  webUrl: {
    host: 'Active appUrl host only',
    labelEn: 'Live Web App URL',
    labelAr: 'رابط تطبيق الويب النشط',
    descEn: 'Used only for the web app URL configured in your desktop window.',
    descAr: 'يُستخدم فقط للرابط المباشر المضاف في إعدادات نافذة الديسكتوب.',
  },
  pages: {
    host: 'api.github.com · *.github.io',
    labelEn: 'GitHub Pages & Actions',
    labelAr: 'صفحات github.io و Actions',
    descEn: 'Used to deploy github.io sites, workflows, and run GitHub Actions.',
    descAr: 'يُستخدم لنشر صفحات github.io وتشغيل ملفات Actions.',
  },
  releases: {
    host: 'uploads.github.com',
    labelEn: 'GitHub Releases',
    labelAr: 'إصدارات غيت هاب',
    descEn: 'Used to publish compiled desktop or mobile files as GitHub Releases.',
    descAr: 'يُستخدم لنشر الملفات المبنية كإصدارات على غيت هاب.',
  },
  aiApis: {
    host: 'generativelanguage.googleapis.com · api.openai.com · api.anthropic.com · openrouter.ai · integrate.api.nvidia.com',
    labelEn: 'AI Model APIs (Gemini / OpenAI / NVIDIA / etc.)',
    labelAr: 'واجهات نماذج الذكاء الاصطناعي (Gemini / OpenAI / وغيرها)',
    descEn: 'Allows AI-powered desktop apps to connect directly to external AI inference APIs using your local .env credentials.',
    descAr: 'يسمح لتطبيقات سطح المكتب المدعومة بالذكاء الاصطناعي بالاتصال مباشرة بواجهات النماذج عبر HTTPS باستخدام ملف .env المحلي.',
  },
};

const TASK_REQUIRED_SCOPE: Record<AgentTaskKind, AgentNetworkScope | null> = {
  check_connectivity: null,
  inspect_repo: 'github',
  inspect_web_url: 'webUrl',
  build_app: 'github',
  export_target: null,
  open_github_pages: 'pages',
  open_github_release: 'releases',
};

interface ConnectivityResult {
  scope: AgentNetworkScope | 'custom';
  target: string;
  reachable: boolean;
  status: number | null;
  latencyMs: number;
  detail: string;
}

interface AgentsViewProps {
  repo: InspectedRepo | null;
  config: DesktopConfig | null;
  lang: UiLanguage;
  onInspectRepo: (target?: string) => Promise<void>;
  onInspectWebUrl: (target?: string) => Promise<void>;
  onBuildApp: () => Promise<void>;
  onExportTarget: (target: ExportTargetId) => Promise<void>;
  onOpenGitHubPages: () => void;
  onOpenGitHubRelease: () => void;
}

function loadPolicy(): AgentNetworkPolicy {
  try {
    const raw = window.localStorage.getItem(POLICY_STORAGE_KEY);
    if (!raw) return DEFAULT_POLICY;
    const parsed = JSON.parse(raw) as Partial<AgentNetworkPolicy>;
    return {
      unrestricted: parsed.unrestricted !== false,
      github: parsed.github !== false,
      webUrl: parsed.webUrl !== false,
      pages: parsed.pages !== false,
      releases: parsed.releases !== false,
      aiApis: parsed.aiApis !== false,
    };
  } catch {
    return DEFAULT_POLICY;
  }
}

function loadQueue(): AgentTaskItem[] {
  try {
    const raw = window.localStorage.getItem(QUEUE_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    return Array.isArray(parsed) ? (parsed as AgentTaskItem[]).slice(0, 20) : [];
  } catch {
    return [];
  }
}

export function AgentsView({
  repo,
  config,
  lang,
  onInspectRepo,
  onInspectWebUrl,
  onBuildApp,
  onExportTarget,
  onOpenGitHubPages,
  onOpenGitHubRelease,
}: AgentsViewProps) {
  const isAr = lang === 'ar';
  const [policy, setPolicy] = useState<AgentNetworkPolicy>(() => loadPolicy());
  const [queue, setQueue] = useState<AgentTaskItem[]>(() => loadQueue());
  const [logs, setLogs] = useState<AgentLogEntry[]>([]);
  const [running, setRunning] = useState(false);
  const [checkingNet, setCheckingNet] = useState(false);
  const [netResults, setNetResults] = useState<ConnectivityResult[] | null>(null);

  const [newTaskKind, setNewTaskKind] = useState<AgentTaskKind>('check_connectivity');
  const [newTaskValue, setNewTaskValue] = useState('');
  const [newTaskExport, setNewTaskExport] = useState<ExportTargetId>('win-x64-exe');
  const [customCheckUrl, setCustomCheckUrl] = useState('');

  useEffect(() => {
    try {
      window.localStorage.setItem(POLICY_STORAGE_KEY, JSON.stringify(policy));
    } catch {
      // ignore storage errors
    }
  }, [policy]);

  useEffect(() => {
    try {
      window.localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(queue));
    } catch {
      // ignore storage errors
    }
  }, [queue]);

  const appendLog = (level: AgentLogEntry['level'], text: string) => {
    const time = new Date().toLocaleTimeString([], {
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    setLogs((prev) => [{ id: `${Date.now()}-${Math.random()}`, time, level, text }, ...prev].slice(0, 80));
  };

  const runConnectivityCheck = async (
    customScopes?: Partial<Record<AgentNetworkScope, boolean>>,
    extraUrl?: string,
  ): Promise<boolean> => {
    const isUnrestricted = policy.unrestricted;
    const activeScopes = {
      github: customScopes?.github ?? policy.github,
      webUrl: (customScopes?.webUrl ?? policy.webUrl) && Boolean(config?.appUrl?.trim()),
      pages: customScopes?.pages ?? policy.pages,
      releases: customScopes?.releases ?? policy.releases,
      aiApis: customScopes?.aiApis ?? policy.aiApis,
    };
    const customUrls = (extraUrl ?? customCheckUrl).trim() ? [(extraUrl ?? customCheckUrl).trim()] : [];

    if (
      !isUnrestricted &&
      !activeScopes.github &&
      !activeScopes.webUrl &&
      !activeScopes.pages &&
      !activeScopes.releases &&
      !activeScopes.aiApis
    ) {
      appendLog(
        'blocked',
        isAr
          ? 'تم إيقاف فحص الاتصال: فعّل الاتصال المفتوح أو نطاق شبكة واحد على الأقل.'
          : 'Connectivity check blocked: enable unrestricted internet or at least one network scope.',
      );
      return false;
    }

    setCheckingNet(true);
    try {
      const resp = await fetchWithRetry('/api/agent/check-connectivity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          unrestricted: isUnrestricted,
          scopes: activeScopes,
          webUrl: config?.appUrl?.trim() || '',
          customUrls,
        }),
      });
      const data = await readJsonSafe<{
        ok?: boolean;
        results?: ConnectivityResult[];
        error?: string;
      }>(resp, lang, 'Connectivity check failed.');
      if (!resp.ok) {
        throw new Error(data.error || `HTTP ${resp.status}`);
      }
      const list = data.results || [];
      setNetResults(list);
      for (const item of list) {
        appendLog(
          item.reachable ? 'success' : 'error',
          `${item.scope} → ${item.detail} (${item.latencyMs}ms)`,
        );
      }
      return Boolean(data.ok);
    } catch (err) {
      const msg = friendlyFetchError(err, lang, 'Connectivity check failed.');
      appendLog('error', msg);
      return false;
    } finally {
      setCheckingNet(false);
    }
  };

  const executeSingleTask = async (task: AgentTaskItem): Promise<boolean> => {
    const requiredScope = TASK_REQUIRED_SCOPE[task.kind];
    if (!policy.unrestricted && requiredScope && !policy[requiredScope]) {
      const meta = SCOPE_META[requiredScope];
      appendLog(
        'blocked',
        isAr
          ? `تم منع المهمة "${task.label}" لأن صلاحية (${meta.labelAr}) معطّلة في سياسة الشبكة.`
          : `Blocked "${task.label}": (${meta.labelEn}) is disabled in App Network Policy.`,
      );
      return false;
    }

    if (task.kind === 'check_connectivity') {
      appendLog('info', isAr ? 'جارٍ فحص الاتصال عبر التطبيق...' : 'Checking allowed endpoints through the app...');
      return runConnectivityCheck();
    }

    if (task.kind === 'inspect_repo') {
      const slug = task.value?.trim() || (repo?.sourceKind === 'github' ? repo.htmlUrl : '');
      if (!slug) {
        appendLog('error', isAr ? 'أدخل رابط مستودع GitHub لهذه المهمة.' : 'Provide a GitHub repo URL for this task.');
        return false;
      }
      appendLog('info', isAr ? `فحص المستودع: ${slug}` : `Inspecting repository: ${slug}`);
      await onInspectRepo(slug);
      appendLog('success', isAr ? 'اكتمل فحص المستودع.' : 'Repository inspection completed.');
      return true;
    }

    if (task.kind === 'inspect_web_url') {
      const targetUrl = task.value?.trim() || config?.appUrl?.trim() || '';
      if (!targetUrl) {
        appendLog('error', isAr ? 'أدخل رابط تطبيق الويب لهذه المهمة.' : 'Provide a live web app URL for this task.');
        return false;
      }
      appendLog('info', isAr ? `تجهيز موقع الويب للديسكتوب: ${targetUrl}` : `Preparing web app for desktop mode: ${targetUrl}`);
      await onInspectWebUrl(targetUrl);
      appendLog('success', isAr ? 'تم تجهيز التطبيق في وضع الديسكتوب.' : 'Web app ready in desktop mode.');
      return true;
    }

    if (task.kind === 'build_app') {
      if (!repo) {
        appendLog('error', isAr ? 'افحص مستودعاً أو ارفع ZIP أولاً قبل البناء.' : 'Inspect a repository or upload a ZIP before building.');
        return false;
      }
      if (repo.sourceKind === 'url') {
        appendLog('info', isAr ? 'تم تجاوز البناء لأن هذا التطبيق يعمل مباشرةً عبر الويب.' : 'Skipped compile step: this is already a live web app.');
        return true;
      }
      appendLog('info', isAr ? 'تم بدء مهمة البناء داخل التطبيق...' : 'Started in-app build task...');
      await onBuildApp();
      appendLog('success', isAr ? 'أُرسل أمر البناء ويمكن متابعته في سجل البناء.' : 'Build job launched. Live preview will appear automatically when ready.');
      return true;
    }

    if (task.kind === 'export_target') {
      if (!repo || !config) {
        appendLog('error', isAr ? 'افتح مشروعاً أولاً قبل التصدير.' : 'Load a project before exporting.');
        return false;
      }
      const target = task.target || 'win-x64-exe';
      appendLog('info', isAr ? `بدء التصدير: ${target}` : `Starting export: ${target}`);
      await onExportTarget(target);
      appendLog('success', isAr ? `اكتمل التصدير: ${target}` : `Export finished: ${target}`);
      return true;
    }

    if (task.kind === 'open_github_pages') {
      if (!repo) {
        appendLog('error', isAr ? 'افتح مستودعاً أولاً.' : 'Load a repository first.');
        return false;
      }
      onOpenGitHubPages();
      appendLog('success', isAr ? 'تم فتح لوحة صفحات github.io و Actions.' : 'Opened GitHub Pages & Actions Hub.');
      return true;
    }

    if (task.kind === 'open_github_release') {
      if (!repo) {
        appendLog('error', isAr ? 'افتح مستودعاً أولاً.' : 'Load a repository first.');
        return false;
      }
      onOpenGitHubRelease();
      appendLog('success', isAr ? 'تم فتح نافذة نشر الإصدار على GitHub.' : 'Opened GitHub Release publisher.');
      return true;
    }

    return false;
  };

  const runSequence = async (title: string, steps: AgentTaskItem[]) => {
    if (running || steps.length === 0) return;
    setRunning(true);
    appendLog('info', isAr ? `تشغيل الوكيل: ${title}` : `Running agent: ${title}`);
    try {
      for (const step of steps) {
        const ok = await executeSingleTask(step);
        if (!ok) {
          appendLog('blocked', isAr ? `توقف الوكيل "${title}" عند خطوة "${step.label}".` : `Agent "${title}" stopped at "${step.label}".`);
          break;
        }
      }
    } finally {
      setRunning(false);
    }
  };

  const handleAddTask = () => {
    const labelMap: Record<AgentTaskKind, { en: string; ar: string }> = {
      check_connectivity: { en: 'Check App Connectivity', ar: 'فحص الاتصال عبر التطبيق' },
      inspect_repo: { en: `Inspect Repo${newTaskValue.trim() ? `: ${newTaskValue.trim()}` : ''}`, ar: `فحص مستودع${newTaskValue.trim() ? `: ${newTaskValue.trim()}` : ''}` },
      inspect_web_url: { en: `Web to Desktop${newTaskValue.trim() ? `: ${newTaskValue.trim()}` : ''}`, ar: `موقع إلى ديسكتوب${newTaskValue.trim() ? `: ${newTaskValue.trim()}` : ''}` },
      build_app: { en: 'Build Active App', ar: 'بناء التطبيق النشط' },
      export_target: { en: `Export ${newTaskExport}`, ar: `تصدير ${newTaskExport}` },
      open_github_pages: { en: 'Open GitHub Pages & Actions', ar: 'فتح صفحات github.io و Actions' },
      open_github_release: { en: 'Open GitHub Release Publisher', ar: 'فتح نشر إصدار GitHub' },
    };

    const item: AgentTaskItem = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      kind: newTaskKind,
      label: isAr ? labelMap[newTaskKind].ar : labelMap[newTaskKind].en,
      target: newTaskKind === 'export_target' ? newTaskExport : undefined,
      value:
        newTaskKind === 'inspect_repo' || newTaskKind === 'inspect_web_url'
          ? newTaskValue.trim() || undefined
          : undefined,
    };
    setQueue((prev) => [...prev, item].slice(0, 20));
    setNewTaskValue('');
  };

  const agentPresets: Array<{
    id: string;
    title: string;
    desc: string;
    scopes: AgentNetworkScope[];
    steps: AgentTaskItem[];
  }> = [
    {
      id: 'web-desktop',
      title: isAr ? 'وكيل تحويل تطبيق ويب لديسكتوب' : 'Web-to-Desktop Agent',
      desc: isAr
        ? 'يتحقق من اتصال رابط الويب عبر التطبيق ثم يفتحه في وضع الديسكتوب ويجهّز ملف EXE.'
        : 'Checks the active web URL through the app, opens it in Desktop Mode, and exports a Windows .EXE.',
      scopes: ['webUrl'],
      steps: [
        { id: 'w1', kind: 'check_connectivity', label: isAr ? 'فحص الاتصال' : 'Check Connectivity' },
        { id: 'w2', kind: 'inspect_web_url', label: isAr ? 'تجهيز وضع الديسكتوب' : 'Prepare Desktop Mode' },
        { id: 'w3', kind: 'export_target', target: 'win-x64-exe', label: isAr ? 'تصدير EXE' : 'Export .EXE' },
      ],
    },
    {
      id: 'desktop-export',
      title: isAr ? 'وكيل التصدير السريع لسطح المكتب' : 'Desktop Export Agent',
      desc: isAr
        ? 'يتحقق من جاهزية الاتصال ثم يصدر نسخة Windows .EXE ونسخة Portable .ZIP.'
        : 'Verifies connectivity through the app, then exports both Windows .EXE and Portable .ZIP.',
      scopes: ['github'],
      steps: [
        { id: 'd1', kind: 'check_connectivity', label: isAr ? 'فحص الاتصال' : 'Check Connectivity' },
        { id: 'd2', kind: 'export_target', target: 'win-x64-exe', label: isAr ? 'تصدير EXE' : 'Export .EXE' },
        { id: 'd3', kind: 'export_target', target: 'win-x64-portable', label: isAr ? 'تصدير Portable' : 'Export Portable' },
      ],
    },
    {
      id: 'build-repo',
      title: isAr ? 'وكيل بناء المستودع' : 'Repository Build Agent',
      desc: isAr
        ? 'يتحقق من اتصال GitHub ثم يبدأ بناء المستودع النشط وتشغيل المعاينة الحية.'
        : 'Verifies GitHub access through the app, then launches the cloud build pipeline for the active repo.',
      scopes: ['github'],
      steps: [
        { id: 'b1', kind: 'check_connectivity', label: isAr ? 'فحص اتصال GitHub' : 'Check GitHub Access' },
        { id: 'b2', kind: 'build_app', label: isAr ? 'بناء التطبيق' : 'Build App' },
      ],
    },
    {
      id: 'github-ops',
      title: isAr ? 'وكيل صفحات github.io والإصدارات' : 'Pages & Releases Agent',
      desc: isAr
        ? 'يتحقق من وصول GitHub وPages وReleases ثم يفتح لوحة النشر (التوكن يبقى بالذاكرة فقط).'
        : 'Verifies GitHub Pages & Releases connectivity through the app, then opens the Pages & Actions hub.',
      scopes: ['github', 'pages', 'releases'],
      steps: [
        { id: 'g1', kind: 'check_connectivity', label: isAr ? 'فحص الاتصال' : 'Check Connectivity' },
        { id: 'g2', kind: 'open_github_pages', label: isAr ? 'فتح صفحات github.io' : 'Open Pages & Actions' },
      ],
    },
    {
      id: 'ai-apis-readiness',
      title: isAr ? 'وكيل جاهزية واجهات الذكاء الاصطناعي' : 'AI Model APIs Readiness Agent',
      desc: isAr
        ? 'يفحص الاتصال المباشر بواجهات نماذج الذكاء الاصطناعي (Gemini وOpenAI وAnthropic وOpenRouter وNVIDIA) لتأكد من عمل تطبيقات سطح المكتب الذكية.'
        : 'Tests live HTTPS connectivity to Gemini, OpenAI, Anthropic, OpenRouter, and NVIDIA NIM endpoints for AI-powered desktop apps.',
      scopes: ['aiApis'],
      steps: [
        { id: 'a1', kind: 'check_connectivity', label: isAr ? 'فحص واجهات الذكاء الاصطناعي' : 'Check AI Model APIs' },
      ],
    },
  ];

  const activeHostLabel = (() => {
    if (!config?.appUrl) return isAr ? 'غير محدد بعد' : 'Not set yet';
    try {
      return new URL(config.appUrl).hostname;
    } catch {
      return config.appUrl;
    }
  })();

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#111827] dark:text-[#F8FAFC] flex items-center gap-2.5">
            <Bot className="w-6 h-6 text-[#9F1239] dark:text-[#FB7185]" />
            {isAr ? 'الوكلاء والمهام داخل التطبيق' : 'In-App Agents & Tasks'}
          </h1>
          <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1 max-w-3xl">
            {policy.unrestricted
              ? isAr
                ? 'الاتصال بالإنترنت مفتوح بدون قيود لكل ما يحتاجه التطبيق والوكلاء للاتصال بأي موقع أو خدمة عامة.'
                : 'Unrestricted public internet access is enabled so every task, agent, and packaged app can connect freely to any public website or service.'
              : isAr
                ? 'وضع التقييد مفعّل: يقتصر اتصال المهام والوكلاء بالإنترنت على النطاقات المفعّلة بالأسفل فقط.'
                : 'Restricted mode is enabled: tasks and agents can only connect to the specific network scopes toggled on below.'}
          </p>
        </div>

        <button
          type="button"
          disabled={checkingNet || running}
          onClick={() => void runConnectivityCheck()}
          className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap"
        >
          {checkingNet ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Activity className="w-3.5 h-3.5" />}
          {isAr ? 'فحص الاتصال عبر التطبيق' : 'Test Connectivity via App'}
        </button>
      </div>

      {/* Section 1: App-Routed Network Policy */}
      <section className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <ShieldCheck className="w-4 h-4 text-[#9F1239] dark:text-[#FB7185]" />
            <h2 className="font-display text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
              {isAr ? 'صلاحيات الاتصال بالإنترنت' : 'Internet Access Policy'}
            </h2>
          </div>
          <span className="text-xs font-mono text-[#6B7280] dark:text-[#8690A0]" dir="ltr">
            appUrl: {activeHostLabel}
          </span>
        </div>

        {/* Unrestricted Public Internet Master Toggle */}
        <label className="flex flex-wrap items-center justify-between gap-4 p-4 rounded-md border border-[#9F1239]/30 dark:border-[#FB7185]/35 bg-[#FFF1F2]/70 dark:bg-[#2A1219]/60 cursor-pointer">
          <div className="min-w-0 space-y-0.5">
            <div className="text-xs font-semibold text-[#9F1239] dark:text-[#FDA4AF]">
              {isAr
                ? 'اتصال مفتوح بالإنترنت بدون قيود (الجميع)'
                : 'Unrestricted Internet Access (All Public Hosts)'}
            </div>
            <p className="text-[11px] text-[#4B5563] dark:text-[#C5CBD6] leading-snug">
              {isAr
                ? 'يسمح لجميع الوظائف والمهام والوكلاء بالاتصال بأي موقع أو API عام على الإنترنت بدون قيود نطاقات.'
                : 'Allows every in-app task, agent, and desktop feature to connect to any public HTTPS/HTTP host without domain restrictions.'}
            </p>
          </div>
          <input
            type="checkbox"
            checked={policy.unrestricted}
            onChange={(e) => setPolicy((prev) => ({ ...prev, unrestricted: e.target.checked }))}
            className="w-4 h-4 accent-[#9F1239] rounded cursor-pointer shrink-0"
          />
        </label>

        {policy.unrestricted && (
          <form
            className="flex flex-wrap items-center gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if (customCheckUrl.trim()) {
                void runConnectivityCheck(undefined, customCheckUrl.trim());
              }
            }}
          >
            <input
              type="text"
              dir="ltr"
              value={customCheckUrl}
              onChange={(e) => setCustomCheckUrl(e.target.value)}
              placeholder={
                isAr
                  ? 'اختبر الاتصال بأي رابط عام مثل https://npmjs.org أو https://google.com'
                  : 'Test any public URL (e.g., https://npmjs.org or https://google.com)'
              }
              className="flex-1 min-w-[220px] h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7]"
            />
            <button
              type="submit"
              disabled={checkingNet || !customCheckUrl.trim()}
              className="h-9 px-3.5 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-45 whitespace-nowrap"
            >
              {isAr ? 'فحص الرابط' : 'Test URL'}
            </button>
          </form>
        )}

        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {(Object.keys(SCOPE_META) as AgentNetworkScope[]).map((scope) => {
            const meta = SCOPE_META[scope];
            const netHit = netResults?.find((r) => r.scope === scope);
            const effectiveEnabled = policy.unrestricted || policy[scope];
            return (
              <label
                key={scope}
                className={`flex items-start justify-between gap-3 p-3.5 rounded-md border border-[#E2E6EC] dark:border-[#262E3D] bg-[#FAFBFD] dark:bg-[#0E121A] ${
                  policy.unrestricted ? 'opacity-80' : 'cursor-pointer'
                }`}
              >
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-semibold text-[#111827] dark:text-[#F1F3F7]">
                      {isAr ? meta.labelAr : meta.labelEn}
                    </span>
                    {netHit && (
                      <span
                        className={`inline-flex items-center gap-1 text-[11px] font-mono tabular-nums ${
                          netHit.reachable
                            ? 'text-[#15803D] dark:text-[#4ADE80]'
                            : 'text-[#B91C1C] dark:text-[#FCA5A5]'
                        }`}
                      >
                        {netHit.reachable ? (
                          <CheckCircle2 className="w-3 h-3" />
                        ) : (
                          <XCircle className="w-3 h-3" />
                        )}
                        {netHit.detail} · {netHit.latencyMs}ms
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#4B5563] dark:text-[#9CA3AF] leading-snug">
                    {isAr ? meta.descAr : meta.descEn}
                  </p>
                  <div className="text-[11px] font-mono text-[#6B7280] dark:text-[#7F8999]" dir="ltr">
                    {scope === 'webUrl' ? activeHostLabel : meta.host}
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={effectiveEnabled}
                  disabled={policy.unrestricted}
                  onChange={(e) => setPolicy((prev) => ({ ...prev, [scope]: e.target.checked }))}
                  className="mt-1 w-4 h-4 accent-[#9F1239] rounded cursor-pointer disabled:cursor-not-allowed shrink-0"
                />
              </label>
            );
          })}
        </div>

        {netResults?.some((r) => r.scope === 'custom') && (
          <div className="pt-2 border-t border-[#EEF1F5] dark:border-[#1F2532] space-y-1.5">
            {netResults
              .filter((r) => r.scope === 'custom')
              .map((r) => (
                <div key={r.target} className="flex flex-wrap items-center justify-between gap-2 text-xs font-mono" dir="ltr">
                  <span className="text-[#374151] dark:text-[#C5CBD6] truncate">{r.target}</span>
                  <span className={r.reachable ? 'text-[#15803D] dark:text-[#4ADE80]' : 'text-[#B91C1C] dark:text-[#FCA5A5]'}>
                    {r.detail} · {r.latencyMs}ms
                  </span>
                </div>
              ))}
          </div>
        )}
      </section>

      {/* Section 2: Built-in Agents */}
      <section className="space-y-3">
        <h2 className="font-display text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
          {isAr ? 'الوكلاء الجاهزون' : 'Built-in Agents'}
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {agentPresets.map((agent) => {
            const missingScope = policy.unrestricted ? undefined : agent.scopes.find((s) => !policy[s]);
            return (
              <div
                key={agent.id}
                className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] p-5 flex flex-col justify-between gap-4"
              >
                <div>
                  <h3 className="font-display text-base font-semibold text-[#111827] dark:text-[#F8FAFC]">
                    {agent.title}
                  </h3>
                  <p className="text-xs text-[#4B5563] dark:text-[#A3ADBD] mt-1.5 leading-relaxed">
                    {agent.desc}
                  </p>
                  <div className="mt-3 flex flex-wrap items-center gap-1.5 text-[11px] font-mono text-[#6B7280] dark:text-[#8690A0]">
                    {agent.steps.map((s, idx) => (
                      <span key={s.id} className="inline-flex items-center gap-1.5">
                        {idx > 0 && <span aria-hidden="true">→</span>}
                        <span>{s.label}</span>
                      </span>
                    ))}
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[11px] text-[#6B7280] dark:text-[#7F8999] truncate">
                    {missingScope
                      ? isAr
                        ? `يتطلب تفعيل: ${SCOPE_META[missingScope].labelAr}`
                        : `Requires: ${SCOPE_META[missingScope].labelEn}`
                      : isAr
                        ? 'متوافق مع سياسة الشبكة'
                        : 'Allowed by network policy'}
                  </span>
                  <button
                    type="button"
                    disabled={running}
                    onClick={() => void runSequence(agent.title, agent.steps)}
                    className="h-8 px-3.5 rounded-md bg-[#9F1239] text-white text-xs font-semibold hover:bg-[#881337] disabled:opacity-45 inline-flex items-center gap-1.5 transition-colors whitespace-nowrap shrink-0"
                  >
                    {running ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
                    {isAr ? 'تشغيل الوكيل' : 'Run Agent'}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      {/* Section 3: Custom Task Queue + Live Log */}
      <div className="grid grid-cols-1 lg:grid-cols-[1.15fr_1fr] gap-5 items-start">
        <section className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] p-5 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="font-display text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
              {isAr ? 'قائمة المهام المخصّصة' : 'Custom Task Queue'}
            </h2>
            <button
              type="button"
              disabled={running || queue.length === 0}
              onClick={() => void runSequence(isAr ? 'قائمة المهام' : 'Custom Task Queue', queue)}
              className="h-8 px-3 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-45 inline-flex items-center gap-1.5 whitespace-nowrap"
            >
              <Play className="w-3 h-3" />
              {isAr ? 'تشغيل القائمة' : 'Run Queue'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              aria-label="Task kind"
              value={newTaskKind}
              onChange={(e) => setNewTaskKind(e.target.value as AgentTaskKind)}
              className="h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
            >
              <option value="check_connectivity">{isAr ? 'فحص الاتصال' : 'Check Connectivity'}</option>
              <option value="inspect_repo">{isAr ? 'فحص مستودع GitHub' : 'Inspect GitHub Repo'}</option>
              <option value="inspect_web_url">{isAr ? 'رابط ويب لوضع الديسكتوب' : 'Web URL to Desktop'}</option>
              <option value="build_app">{isAr ? 'بناء التطبيق النشط' : 'Build Active App'}</option>
              <option value="export_target">{isAr ? 'تصدير صيغة' : 'Export Target'}</option>
              <option value="open_github_pages">{isAr ? 'صفحات github.io و Actions' : 'GitHub Pages & Actions'}</option>
              <option value="open_github_release">{isAr ? 'نشر إصدار GitHub' : 'GitHub Release Publisher'}</option>
            </select>

            {(newTaskKind === 'inspect_repo' || newTaskKind === 'inspect_web_url') && (
              <input
                type="text"
                dir="ltr"
                value={newTaskValue}
                onChange={(e) => setNewTaskValue(e.target.value)}
                placeholder={newTaskKind === 'inspect_repo' ? 'owner/repo' : 'https://excalidraw.com'}
                className="flex-1 min-w-[160px] h-9 px-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7]"
              />
            )}

            {newTaskKind === 'export_target' && (
              <select
                aria-label="Export target"
                value={newTaskExport}
                onChange={(e) => setNewTaskExport(e.target.value as ExportTargetId)}
                className="h-9 px-2.5 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs text-[#111827] dark:text-[#F1F3F7]"
              >
                {EXPORT_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {isAr ? opt.ar : opt.en}
                  </option>
                ))}
              </select>
            )}

            <button
              type="button"
              onClick={handleAddTask}
              className="h-9 px-3 rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] text-xs font-semibold inline-flex items-center gap-1 whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              {isAr ? 'إضافة' : 'Add'}
            </button>
          </div>

          {queue.length === 0 ? (
            <p className="text-xs text-[#6B7280] dark:text-[#8690A0] py-4">
              {isAr
                ? 'لا توجد مهام مضافة بعد. اختر مهمة بالأعلى ثم اضغط إضافة.'
                : 'No custom tasks queued yet. Pick a task above and click Add.'}
            </p>
          ) : (
            <div className="divide-y divide-[#EEF1F5] dark:divide-[#1F2532]">
              {queue.map((item) => {
                const reqScope = TASK_REQUIRED_SCOPE[item.kind];
                return (
                  <div key={item.id} className="py-2.5 flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="text-xs font-medium text-[#111827] dark:text-[#F1F3F7] truncate">
                        {item.label}
                      </div>
                      {reqScope && (
                        <div className="text-[11px] font-mono text-[#6B7280] dark:text-[#7F8999] inline-flex items-center gap-1">
                          <Globe className="w-3 h-3" />
                          {reqScope}
                        </div>
                      )}
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => void runSequence(item.label, [item])}
                        className="p-1.5 rounded text-[#374151] dark:text-[#C5CBD6] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] disabled:opacity-40"
                        title={isAr ? 'تشغيل' : 'Run'}
                      >
                        <Play className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        disabled={running}
                        onClick={() => setQueue((prev) => prev.filter((q) => q.id !== item.id))}
                        className="p-1.5 rounded text-[#6B7280] hover:text-[#B91C1C] hover:bg-[#FEF2F2] dark:hover:bg-[#2A1215] disabled:opacity-40"
                        title={isAr ? 'حذف' : 'Remove'}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {config?.appUrl && (
            <div className="pt-2 border-t border-[#EEF1F5] dark:border-[#1F2532] flex items-center justify-between text-xs">
              <span className="text-[#6B7280] dark:text-[#8690A0] truncate" dir="ltr">
                {config.appUrl}
              </span>
              <a
                href={config.appUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[#9F1239] dark:text-[#FB7185] font-medium hover:underline shrink-0"
              >
                <ExternalLink className="w-3 h-3" />
                {isAr ? 'فتح' : 'Open'}
              </a>
            </div>
          )}
        </section>

        <section className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-[#0F131B] text-[#E5E9F0] p-5 space-y-3 min-h-[280px] flex flex-col">
          <div className="flex items-center justify-between">
            <h2 className="font-display text-sm font-semibold text-white">
              {isAr ? 'سجل تنفيذ الوكلاء' : 'Agent Activity Log'}
            </h2>
            {logs.length > 0 && (
              <button
                type="button"
                onClick={() => setLogs([])}
                className="text-[11px] text-[#9CA3AF] hover:text-white"
              >
                {isAr ? 'مسح' : 'Clear'}
              </button>
            )}
          </div>
          {logs.length === 0 ? (
            <p className="text-xs text-[#8690A0] my-auto text-center">
              {isAr
                ? 'شغّل أي وكيل أو فحص اتصال لمتابعة الخطوات هنا.'
                : 'Run any agent or connectivity check to see step-by-step output here.'}
            </p>
          ) : (
            <div className="space-y-1.5 font-mono text-[11px] leading-relaxed overflow-y-auto max-h-[320px]" dir="ltr">
              {logs.map((entry) => (
                <div key={entry.id} className="flex items-start gap-2">
                  <span className="text-[#6B7280] tabular-nums shrink-0">{entry.time}</span>
                  <span
                    className={
                      entry.level === 'success'
                        ? 'text-[#4ADE80]'
                        : entry.level === 'error'
                          ? 'text-[#FCA5A5]'
                          : entry.level === 'blocked'
                            ? 'text-[#FCD34D]'
                            : 'text-[#CBD5E1]'
                    }
                  >
                    {entry.text}
                  </span>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
