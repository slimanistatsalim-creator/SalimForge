import { useState } from 'react';
import { Download, Loader2, Monitor, Globe, Smartphone, Terminal, Code2, Play, Upload, Cpu } from 'lucide-react';
import type { DesktopConfig, ExportTargetId, InspectedRepo, UiLanguage } from '../types';
import { getCopy } from '../lib/i18n';
import { GitHubReleaseModal } from './GitHubReleaseModal';
import { GitHubPagesModal } from './GitHubPagesModal';

interface ExportsViewProps {
  repo: InspectedRepo;
  config: DesktopConfig;
  lang: UiLanguage;
  hasBuiltApp: boolean;
  exportingTarget: ExportTargetId | null;
  exportProgress?: { target: ExportTargetId; percent: number; loadedBytes: number; totalBytes: number } | null;
  onExport: (target: ExportTargetId) => void;
  onExportSelfDesktop?: (target: ExportTargetId) => void;
  onStartBuild: () => void;
  buildingApp: boolean;
}

interface TargetCardDef {
  id: ExportTargetId;
  titleEn: string;
  titleAr: string;
  categoryEn: string;
  categoryAr: string;
  descEn: string;
  descAr: string;
  fileExt: string;
  mode: 'binary' | 'bundle' | 'kit';
  icon: typeof Monitor;
}

const TARGETS: TargetCardDef[] = [
  {
    id: 'win-x64-exe',
    titleEn: 'Windows 64-bit (.EXE)',
    titleAr: 'ويندوز 64 بت (EXE)',
    categoryEn: 'Native Desktop',
    categoryAr: 'سطح مكتب أصلي',
    descEn: 'Standalone PE32+ executable with hidden console window and your built app embedded offline.',
    descAr: 'ملف EXE مستقل بدون شاشة طرفية يضمّن تطبيقك المبني ويعمل أوفلاين.',
    fileExt: '-x64.exe',
    mode: 'binary',
    icon: Monitor,
  },
  {
    id: 'win-x64-portable',
    titleEn: 'Windows Portable (.ZIP)',
    titleAr: 'ويندوز بورتابل (ZIP)',
    categoryEn: 'Portable Desktop',
    categoryAr: 'نسخة محمولة',
    descEn: 'Compiled 64-bit .exe paired with a local data/ folder. Run from any folder or USB drive.',
    descAr: 'ملف EXE مجمّع مع مجلد data/ محلي يعمل من أي مجلد أو فلاشة.',
    fileExt: '-portable-x64.exe.zip',
    mode: 'binary',
    icon: Monitor,
  },
  {
    id: 'android-apk',
    titleEn: 'Android APK Project (.ZIP)',
    titleAr: 'مشروع أندرويد APK (ZIP)',
    categoryEn: 'Mobile App',
    categoryAr: 'تطبيق هاتف',
    descEn: 'Android Studio WebView project with your built app embedded offline, Capacitor config, and a GitHub Actions cloud APK builder.',
    descAr: 'مشروع أندرويد جاهز لبناء APK يضمّن تطبيقك أوفلاين مع إعدادات Capacitor وملف بناء سحابي عبر GitHub Actions.',
    fileExt: '-android-apk.zip',
    mode: 'binary',
    icon: Smartphone,
  },
  {
    id: 'linux-x64',
    titleEn: 'Linux 64-bit Binary',
    titleAr: 'لينكس 64 بت',
    categoryEn: 'Native Desktop',
    categoryAr: 'سطح مكتب أصلي',
    descEn: 'Compiled Linux ELF executable embedding your built app with local Chromium/browser launch.',
    descAr: 'ملف تنفيذي أصلي للينكس يضمّن تطبيقك المبني ويفتحه بنافذة مستقلة.',
    fileExt: '-linux-x64.zip',
    mode: 'binary',
    icon: Terminal,
  },
  {
    id: 'macos-arm64',
    titleEn: 'macOS Apple Silicon',
    titleAr: 'ماك (Apple Silicon)',
    categoryEn: 'Native Desktop',
    categoryAr: 'سطح مكتب أصلي',
    descEn: 'Compiled arm64 binary for M1/M2/M3/M4 Macs with your built app embedded inside.',
    descAr: 'ملف تنفيذي لمعمارية arm64 لأجهزة ماك الحديثة مع تضمين التطبيق.',
    fileExt: '-macos-arm64.zip',
    mode: 'binary',
    icon: Monitor,
  },
  {
    id: 'macos-x64',
    titleEn: 'macOS Intel (x64)',
    titleAr: 'ماك (Intel x64)',
    categoryEn: 'Native Desktop',
    categoryAr: 'سطح مكتب أصلي',
    descEn: 'Compiled x86_64 binary for Intel-based Macs with offline embedded assets.',
    descAr: 'ملف تنفيذي لأجهزة ماك بمعالج Intel مع تضمين ملفات التطبيق.',
    fileExt: '-macos-x64.zip',
    mode: 'binary',
    icon: Monitor,
  },
  {
    id: 'web-dist',
    titleEn: 'Static Web App (dist/)',
    titleAr: 'تطبيق ويب ثابت (dist)',
    categoryEn: 'Web Deploy',
    categoryAr: 'نشر للويب',
    descEn: 'Clean compiled HTML/JS/CSS bundle ready to drop into Vercel, Netlify, GitHub Pages, or Nginx.',
    descAr: 'حزمة HTML/JS/CSS مبنية جاهزة للرفع على Vercel أو Netlify أو أي خادم.',
    fileExt: '-web-dist.zip',
    mode: 'bundle',
    icon: Globe,
  },
  {
    id: 'pwa-zip',
    titleEn: 'Installable PWA (.ZIP)',
    titleAr: 'تطبيق PWA قابل للتثبيت',
    categoryEn: 'Cross-Platform',
    categoryAr: 'متعدد المنصات',
    descEn: 'Adds manifest.webmanifest and an offline Service Worker so users install it on desktop or mobile.',
    descAr: 'يضيف manifest و Service Worker لتثبيت التطبيق على الحاسوب أو الهاتف.',
    fileExt: '-pwa.zip',
    mode: 'bundle',
    icon: Smartphone,
  },
  {
    id: 'win-x86-blood-kit',
    titleEn: 'Windows 32-bit Blood Kit',
    titleAr: 'مشروع Blood (32 بت)',
    categoryEn: 'Source Kit',
    categoryAr: 'حزمة مصدرية',
    descEn: 'Complete Blood desktop wrapper, Win32 x86 manifest, NSIS installer script, and build-windows.bat.',
    descAr: 'شفرة Blood الكاملة مع manifest لنظام 32 بت و NSIS وسكربت بناء ويندوز.',
    fileExt: '-win32-blood-kit.zip',
    mode: 'kit',
    icon: Code2,
  },
];

export function ExportsView({
  repo,
  config,
  lang,
  hasBuiltApp,
  exportingTarget,
  exportProgress = null,
  onExport,
  onExportSelfDesktop,
  onStartBuild,
  buildingApp,
}: ExportsViewProps) {
  const t = getCopy(lang);
  const [releaseModalOpen, setReleaseModalOpen] = useState(false);
  const [releaseModalMode, setReleaseModalMode] = useState<'built' | 'local'>('built');
  const [hubModalOpen, setHubModalOpen] = useState(false);
  const hasAppUrl = /^https?:\/\//i.test(config.appUrl.trim());
  const readyForDesktop = hasBuiltApp || hasAppUrl;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-semibold text-[#111827] dark:text-[#F8FAFC]">
            {t.exportsTitle}
          </h1>
          <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1 max-w-2xl">
            {t.exportsSubtitle}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {repo.sourceKind !== 'url' && (
            <button
              type="button"
              disabled={buildingApp}
              onClick={onStartBuild}
              className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] hover:bg-[#1F2937] dark:hover:bg-white disabled:opacity-50 transition-colors whitespace-nowrap"
            >
              {buildingApp ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5" />}
              {buildingApp ? t.buildingApp : hasBuiltApp ? t.rebuildAppBtn : t.buildAppBtn}
            </button>
          )}

          <button
            type="button"
            onClick={() => {
              setReleaseModalMode('local');
              setReleaseModalOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 rotate-180" />
            {t.releaseImportBtn}
          </button>

          <button
            type="button"
            onClick={() => setHubModalOpen(true)}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors whitespace-nowrap"
          >
            <Globe className="w-3.5 h-3.5" />
            {t.githubHubBtn}
          </button>

          <button
            type="button"
            onClick={() => {
              setReleaseModalMode('built');
              setReleaseModalOpen(true);
            }}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#9F1239] text-white hover:bg-[#881337] transition-colors whitespace-nowrap"
          >
            <Upload className="w-3.5 h-3.5" />
            {t.releasePublishBtn}
          </button>
        </div>
      </div>

      {!readyForDesktop && (
        <div className="px-4 py-3 rounded-md border border-[#FDE68A] dark:border-[#78350F] bg-[#FFFBEB] dark:bg-[#271C0B] text-xs text-[#92400E] dark:text-[#FCD34D]">
          {t.exportNeedsBuild}
        </div>
      )}

      {repo.aiRequirements?.usesAi && (
        <div className="px-4 py-3.5 rounded-md border border-[#C7D2FE] dark:border-[#312E81] bg-[#EEF2FF]/70 dark:bg-[#171B30]/70 text-xs text-[#1E1B4B] dark:text-[#E0E7FF] space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 font-semibold">
              <Cpu className="w-4 h-4 text-[#4338CA] dark:text-[#818CF8] shrink-0" />
              <span>
                {lang === 'ar'
                  ? 'هذا التطبيق يعتمد على واجهات نماذج الذكاء الاصطناعي (AI Model APIs)'
                  : 'AI Model API Integration Detected'}
              </span>
            </div>
            {repo.aiRequirements.providers.length > 0 && (
              <span className="font-mono text-[11px] text-[#4338CA] dark:text-[#A5B4FC]" dir="ltr">
                {repo.aiRequirements.providers.map((p) => p.name).join(' · ')}
              </span>
            )}
          </div>
          <p className="text-[11px] leading-relaxed text-[#312E81] dark:text-[#C7D2FE]">
            {lang === 'ar'
              ? 'يتصل ملف سطح المكتب الناتج مباشرة بواجهات الذكاء الاصطناعي عبر HTTPS، ويقرأ تلقائياً ملف .env أو .env.local الموجود بجانب ملف EXE أو داخل مجلد data/.env أو في %USERPROFILE%\\.bloodforge\\.env (يتم إرفاق قالب .env.example آمن بدون أي مفاتيح سرية).'
              : 'Exported desktop binaries connect directly to AI Model APIs over HTTPS and automatically load .env / .env.local from next to the executable, data/.env, or ~/.bloodforge/.env (%USERPROFILE%\\.bloodforge\\.env). A sanitized .env.example template is bundled; no secrets are embedded.'}
          </p>
          {repo.aiRequirements.detectedEnvVars.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]" dir="ltr">
              <span className="text-[#4338CA] dark:text-[#A5B4FC] font-medium">
                {lang === 'ar' ? 'المتغيرات المطلوبة في .env:' : 'Required .env keys:'}
              </span>
              <code className="px-2 py-0.5 rounded bg-white/80 dark:bg-[#0E121A] border border-[#C7D2FE] dark:border-[#3730A3] font-mono text-[#1E1B4B] dark:text-[#E0E7FF]">
                {repo.aiRequirements.detectedEnvVars.join(', ')}
              </code>
            </div>
          )}
        </div>
      )}

      {/* Format Matrix */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
        {TARGETS.map((target) => {
          const Icon = target.icon;
          const isExporting = exportingTarget === target.id;
          const disabled =
            exportingTarget !== null ||
            (target.mode === 'bundle' && !hasBuiltApp) ||
            (target.mode === 'binary' && !readyForDesktop);
          const fileName = `${config.packageName}${target.fileExt}`;

          return (
            <div
              key={target.id}
              className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] p-5 flex flex-col justify-between gap-4"
            >
              <div>
                <div className="flex items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#8690A0]">
                  <span>{lang === 'ar' ? target.categoryAr : target.categoryEn}</span>
                  <Icon className="w-4 h-4 shrink-0" />
                </div>

                <h3 className="font-display text-base font-semibold text-[#111827] dark:text-[#F8FAFC] mt-2">
                  {lang === 'ar' ? target.titleAr : target.titleEn}
                </h3>

                <p className="text-xs text-[#4B5563] dark:text-[#A3ADBD] mt-1.5 leading-relaxed">
                  {lang === 'ar' ? target.descAr : target.descEn}
                </p>

                <div className="mt-3 text-[11px] font-mono text-[#6B7280] dark:text-[#7F8999] truncate" dir="ltr">
                  {fileName}
                </div>
              </div>

              <button
                type="button"
                disabled={disabled}
                onClick={() => onExport(target.id)}
                className={`w-full h-9 px-3 rounded-md text-xs font-semibold inline-flex items-center justify-center gap-1.5 transition-colors whitespace-nowrap ${
                  target.id === 'win-x64-exe' || target.id === 'android-apk'
                    ? 'bg-[#9F1239] text-white hover:bg-[#881337] disabled:opacity-40'
                    : 'border border-[#D7DCE5] dark:border-[#2A3140] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] disabled:opacity-40'
                } disabled:cursor-not-allowed`}
              >
                {isExporting ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                {isExporting
                  ? exportProgress &&
                    exportProgress.target === target.id &&
                    exportProgress.totalBytes > 0
                    ? lang === 'ar'
                      ? `جارٍ التنزيل ${exportProgress.percent}%`
                      : `Downloading ${exportProgress.percent}%`
                    : t.exportingBtn
                  : t.exportBtn}
              </button>
            </div>
          );
        })}
      </div>

      {/* Built Artifact Summary Strip */}
      <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3 text-xs text-[#4B5563] dark:text-[#A3ADBD]">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-mono">
          <span className="text-[#111827] dark:text-[#F1F3F7] font-medium">
            {repo.fullName}
          </span>
          <span aria-hidden="true">·</span>
          <span>{repo.detected.label}</span>
          <span aria-hidden="true">·</span>
          <span>
            {hasBuiltApp
              ? `${t.exportReadyLabel} (${repo.embeddedFileCount ?? 0} files${repo.hasFullStackBackend ? (lang === 'ar' ? ' · خادم خلفي مدمج' : ' · full-stack backend') : ''})`
              : hasAppUrl
                ? config.appUrl
                : t.exportBuildKitLabel}
          </span>
        </div>
        <span className="font-mono tabular-nums text-[#6B7280] dark:text-[#8690A0]">
          {config.width} × {config.height} px
        </span>
      </div>

      {/* Self-Export Full-Stack BloodForge Desktop */}
      {onExportSelfDesktop && (
        <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] p-5 flex flex-wrap items-center justify-between gap-4">
          <div className="min-w-0">
            <h3 className="font-display text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
              {lang === 'ar'
                ? 'تصدير BloodForge نفسه كـ تطبيق سطح مكتب كامل'
                : 'Export BloodForge Itself (Full-Stack Desktop)'}
            </h3>
            <p className="text-xs text-[#4B5563] dark:text-[#A3ADBD] mt-1 max-w-2xl">
              {lang === 'ar'
                ? 'يضمّن الواجهة الأمامية والخادم الخلفي الكامل (/api/*) داخل ملف تنفيذي واحد يعمل محلياً على 127.0.0.1 دون خطأ المسارات المفقودة.'
                : 'Bundles both the frontend and the full Express /api/* backend inside one standalone desktop executable running locally on 127.0.0.1.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {([
              { id: 'win-x64-exe' as ExportTargetId, en: 'Windows .EXE', ar: 'ويندوز EXE' },
              { id: 'win-x64-portable' as ExportTargetId, en: 'Windows Portable', ar: 'ويندوز بورتابل' },
              { id: 'linux-x64' as ExportTargetId, en: 'Linux x64', ar: 'لينكس' },
            ]).map((item) => {
              const active = exportingTarget === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  disabled={exportingTarget !== null}
                  onClick={() => onExportSelfDesktop(item.id)}
                  className={`h-8 px-3 rounded-md text-xs font-semibold inline-flex items-center gap-1.5 transition-colors whitespace-nowrap disabled:opacity-40 disabled:cursor-not-allowed ${
                    item.id === 'win-x64-exe'
                      ? 'bg-[#9F1239] text-white hover:bg-[#881337]'
                      : 'border border-[#D7DCE5] dark:border-[#2A3140] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330]'
                  }`}
                >
                  {active ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
                  {active && exportProgress && exportProgress.target === item.id && exportProgress.totalBytes > 0
                    ? `${exportProgress.percent}%`
                    : lang === 'ar'
                      ? item.ar
                      : item.en}
                </button>
              );
            })}
          </div>
        </div>
      )}
      <GitHubReleaseModal
        open={releaseModalOpen}
        onClose={() => setReleaseModalOpen(false)}
        repo={repo}
        config={config}
        lang={lang}
        hasBuiltApp={hasBuiltApp}
        initialMode={releaseModalMode}
      />
      <GitHubPagesModal
        open={hubModalOpen}
        onClose={() => setHubModalOpen(false)}
        repo={repo}
        config={config}
        lang={lang}
        hasBuiltApp={hasBuiltApp}
      />
    </div>
  );
}
