import { useEffect, useState } from 'react';
import {
  Battery,
  Download,
  ExternalLink,
  Folder,
  FileText,
  Globe,
  Loader2,
  Minus,
  Monitor,
  Play,
  RotateCw,
  Signal,
  Smartphone,
  Square,
  Wifi,
  X,
} from 'lucide-react';
import type { DesktopConfig, InspectedRepo, UiLanguage } from '../types';
import { getCopy } from '../lib/i18n';
import { archShortLabel, targetTriple } from '../lib/bloodGenerator';

interface WindowsPreviewProps {
  repo: InspectedRepo;
  config: DesktopConfig;
  lang: UiLanguage;
  onStartBuild: () => void;
  buildingApp: boolean;
  onBuildExe: () => void;
  onDownloadKit: () => void;
  buildingExe: boolean;
  onAppUrlChange: (url: string) => void;
}

type PreviewSubTab = 'app' | 'readme' | 'files';
type DeviceMode = 'desktop' | 'phone';
type PhonePresetId = 'android' | 'compact' | 'iphone' | 'tablet';

const PHONE_PRESETS: Record<PhonePresetId, { w: number; h: number; radius: string; chrome: 'android' | 'iphone' | 'tablet' }> = {
  android: { w: 390, h: 844, radius: 'rounded-[36px]', chrome: 'android' },
  compact: { w: 360, h: 740, radius: 'rounded-[32px]', chrome: 'android' },
  iphone: { w: 393, h: 852, radius: 'rounded-[42px]', chrome: 'iphone' },
  tablet: { w: 768, h: 1024, radius: 'rounded-[22px]', chrome: 'tablet' },
};

const APP_ICON_URL = '/src/assets/images/windows_app_icon_1798573675519.jpg';

function validateSafeUrl(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

export function WindowsPreview({
  repo,
  config,
  lang,
  onStartBuild,
  buildingApp,
  onBuildExe,
  onDownloadKit,
  buildingExe,
  onAppUrlChange,
}: WindowsPreviewProps) {
  const t = getCopy(lang);
  const [iconError, setIconError] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [minimized, setMinimized] = useState(false);
  const [subTab, setSubTab] = useState<PreviewSubTab>('app');
  const [deviceMode, setDeviceMode] = useState<DeviceMode>('desktop');
  const [phonePreset, setPhonePreset] = useState<PhonePresetId>('android');
  const [landscape, setLandscape] = useState(false);
  const [localUrlDraft, setLocalUrlDraft] = useState('');
  const [reloadNonce, setReloadNonce] = useState(0);
  const [webIconError, setWebIconError] = useState(false);

  const safeAppUrl = validateSafeUrl(config.appUrl);
  const safeWebIconUrl = repo.webIconUrl ? validateSafeUrl(repo.webIconUrl) : null;
  const hasEmbeddedPreview = Boolean(repo.previewUrl);
  const liveSrc = hasEmbeddedPreview ? repo.previewUrl! : safeAppUrl;

  useEffect(() => {
    setWebIconError(false);
  }, [repo.webIconUrl]);

  useEffect(() => {
    if (repo.previewUrl) {
      setSubTab('app');
      setMinimized(false);
      setReloadNonce((n) => n + 1);
    }
  }, [repo.previewUrl]);

  const canDirectCompile = config.arch !== 'x86';

  const activePreset = PHONE_PRESETS[phonePreset];
  const simW = landscape ? activePreset.h : activePreset.w;
  const simH = landscape ? activePreset.w : activePreset.h;
  // Scale the real mobile viewport cleanly so media queries fire at true phone widths inside our preview stage
  const maxStageW = deviceMode === 'phone' ? 760 : 960;
  const maxStageH = 515;
  const phoneScale = Math.min(1, maxStageW / simW, maxStageH / simH);
  const outerW = Math.round(simW * phoneScale);
  const outerH = Math.round(simH * phoneScale);

  const renderInnerContent = (compact = false) => (
    <div className="flex-1 min-h-0 flex flex-col bg-white dark:bg-[#171C26]">
      {subTab === 'app' && hasEmbeddedPreview && (
        <iframe
          key={`${repo.previewUrl!}#${reloadNonce}`}
          title={`${config.appTitle} ${deviceMode} preview`}
          src={repo.previewUrl!}
          sandbox="allow-scripts allow-forms allow-downloads allow-popups"
          className="w-full flex-1 border-0 bg-white"
        />
      )}

      {subTab === 'app' && !hasEmbeddedPreview && safeAppUrl && repo.iframeAllowed === false && (
        <div className={`flex-1 overflow-auto ${compact ? 'p-5' : 'p-6 md:p-8'} flex flex-col items-center justify-center text-center`}>
          <div className="max-w-lg w-full space-y-4">
            <div className="flex justify-center">
              {safeWebIconUrl && !webIconError ? (
                <img
                  src={safeWebIconUrl}
                  alt={config.appTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setWebIconError(true)}
                  className="w-14 h-14 rounded-xl object-contain bg-[#F3F4F6] dark:bg-[#1E2534] p-2 border border-[#E2E6EC] dark:border-[#2A3140]"
                />
              ) : (
                <div className="w-14 h-14 rounded-xl bg-[#9F1239] text-white flex items-center justify-center">
                  <Globe className="w-7 h-7" />
                </div>
              )}
            </div>

            <div>
              <h3 className={`font-display ${compact ? 'text-lg' : 'text-xl'} font-semibold text-[#111827] dark:text-[#F8FAFC]`}>
                {config.appTitle}
              </h3>
              <p className="text-xs font-mono text-[#6B7280] dark:text-[#8690A0] mt-1 truncate" dir="ltr">
                {safeAppUrl}
              </p>
              <p className="text-xs font-semibold text-[#1D4ED8] dark:text-[#93C5FD] mt-2">
                {t.webAppIframeBlockedTitle}
              </p>
              <p className="text-xs text-[#4B5563] dark:text-[#A3ADBD] mt-1.5 leading-relaxed">
                {t.webAppIframeBlockedBody}
              </p>
            </div>

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              {canDirectCompile && (
                <button
                  type="button"
                  disabled={buildingExe}
                  onClick={onBuildExe}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#9F1239] text-white hover:bg-[#881337] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {buildingExe ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {buildingExe ? t.buildingExe : t.buildExeBtn}
                </button>
              )}
              <a
                href={safeAppUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#D7DCE5] dark:border-[#2A3140] bg-white dark:bg-[#131720] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1E2534] transition-colors whitespace-nowrap"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                {t.webAppOpenStandalone}
              </a>
            </div>
          </div>
        </div>
      )}

      {subTab === 'app' && !hasEmbeddedPreview && safeAppUrl && repo.iframeAllowed !== false && (
        <iframe
          key={`${safeAppUrl}#${reloadNonce}`}
          title={`${config.appTitle} live preview`}
          src={safeAppUrl}
          sandbox="allow-scripts allow-same-origin allow-forms allow-popups allow-downloads"
          className="w-full flex-1 border-0 bg-white"
        />
      )}

      {subTab === 'app' && !hasEmbeddedPreview && !safeAppUrl && (
        <div className={`flex-1 overflow-auto ${compact ? 'p-5' : 'p-6 md:p-8'} flex flex-col items-center justify-center text-center`}>
          <div className="max-w-lg w-full space-y-4">
            <div className="flex justify-center">
              {iconError ? (
                <div className="w-14 h-14 rounded-xl bg-[#9F1239] text-white font-display font-bold text-2xl flex items-center justify-center">
                  B
                </div>
              ) : (
                <img
                  src={APP_ICON_URL}
                  alt={config.appTitle}
                  referrerPolicy="no-referrer"
                  onError={() => setIconError(true)}
                  className="w-14 h-14 rounded-xl object-cover"
                />
              )}
            </div>

            <div>
              <h3 className={`font-display ${compact ? 'text-lg' : 'text-xl'} font-semibold text-[#111827] dark:text-[#F8FAFC]`}>
                {config.appTitle}
              </h3>
              <p className="text-xs font-semibold text-[#B45309] dark:text-[#FBBF24] mt-1">
                {repo.isSourceOnlyVite ? t.previewSourceOnlyTitle : repo.detected.label}
              </p>
              <p className="text-xs text-[#4B5563] dark:text-[#A3ADBD] mt-2 leading-relaxed">
                {repo.isSourceOnlyVite ? t.previewSourceOnlyBody : repo.description}
              </p>
            </div>

            <form
              className={`flex items-center gap-2 pt-1 ${compact ? 'flex-col' : ''}`}
              onSubmit={(e) => {
                e.preventDefault();
                if (localUrlDraft.trim()) {
                  onAppUrlChange(localUrlDraft.trim());
                }
              }}
            >
              <div className="relative flex-1 w-full">
                <Globe className="w-3.5 h-3.5 text-[#9CA3AF] absolute start-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  type="url"
                  dir="ltr"
                  value={localUrlDraft}
                  onChange={(e) => setLocalUrlDraft(e.target.value)}
                  placeholder={t.appUrlPlaceholder}
                  className="w-full h-9 ps-8 pe-3 rounded-md bg-[#FAFBFD] dark:bg-[#0E121A] border border-[#D7DCE5] dark:border-[#2A3140] text-xs font-mono text-[#111827] dark:text-[#F1F3F7] focus:outline-none focus:border-[#9F1239] dark:focus:border-[#FB7185]"
                />
              </div>
              <button
                type="submit"
                disabled={!localUrlDraft.trim()}
                className={`${compact ? 'w-full' : ''} h-9 px-3.5 rounded-md bg-[#111827] dark:bg-[#F1F3F7] text-white dark:text-[#0D1016] text-xs font-semibold disabled:opacity-45 whitespace-nowrap`}
              >
                {t.previewLiveTab}
              </button>
            </form>

            <div className="flex flex-wrap items-center justify-center gap-2.5 pt-2">
              <button
                type="button"
                disabled={buildingApp}
                onClick={onStartBuild}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md bg-[#9F1239] text-white hover:bg-[#881337] disabled:opacity-50 transition-colors whitespace-nowrap"
              >
                {buildingApp ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Play className="w-3.5 h-3.5" />
                )}
                {buildingApp ? t.buildingApp : t.buildAppBtn}
              </button>
              {!compact && canDirectCompile && (
                <button
                  type="button"
                  disabled={buildingExe}
                  onClick={onBuildExe}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#D7DCE5] dark:border-[#2A3140] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1E2534] disabled:opacity-50 transition-colors whitespace-nowrap"
                >
                  {buildingExe ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Download className="w-3.5 h-3.5" />
                  )}
                  {buildingExe ? t.buildingExe : t.buildExeBtn}
                </button>
              )}
              <button
                type="button"
                onClick={onDownloadKit}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-md border border-[#D7DCE5] dark:border-[#2A3140] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1E2534] transition-colors whitespace-nowrap"
              >
                {t.buildKitBtn}
              </button>
            </div>
          </div>
        </div>
      )}

      {subTab === 'readme' && (
        <div className="flex-1 overflow-auto p-5">
          <pre className="whitespace-pre-wrap font-mono text-xs leading-relaxed text-[#374151] dark:text-[#C5CBD6]" dir="ltr">
            {repo.readmeExcerpt || 'No README found in this repository.'}
          </pre>
        </div>
      )}

      {subTab === 'files' && (
        <div className="flex-1 overflow-auto p-4">
          <div className={`grid ${compact ? 'grid-cols-1' : 'grid-cols-1 sm:grid-cols-2 gap-x-6'}`}>
            {repo.contents.map((entry) => (
              <div
                key={entry.path}
                className="flex items-center justify-between py-2 border-b border-[#F1F5F9] dark:border-[#1F2532] text-xs gap-2"
              >
                <span className="flex items-center gap-2 text-[#1F2937] dark:text-[#D5DCE6] font-mono truncate">
                  {entry.type === 'dir' ? (
                    <Folder className="w-3.5 h-3.5 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
                  ) : (
                    <FileText className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                  )}
                  <span className="truncate">{entry.name}</span>
                </span>
                <span className="text-[11px] font-mono tabular-nums text-[#6B7280] dark:text-[#7F8999] shrink-0">
                  {entry.type === 'dir'
                    ? 'dir'
                    : entry.size < 1024
                      ? `${entry.size} B`
                      : `${(entry.size / 1024).toFixed(1)} KB`}
                </span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );

  return (
    <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-[#E9EEF5] dark:bg-[#10141C] overflow-hidden flex flex-col min-h-[600px]">
      {/* Preview Caption, Device Switcher & Inner Mode Switch */}
      <div className="px-4 py-2 bg-white dark:bg-[#131720] border-b border-[#E2E6EC] dark:border-[#232936] flex flex-wrap items-center justify-between gap-2 text-xs text-[#6B7280] dark:text-[#8690A0]">
        <div className="flex flex-wrap items-center gap-2">
          {/* Desktop vs Phone Simulator Switch */}
          <div className="inline-flex items-center p-0.5 rounded bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D]">
            <button
              type="button"
              onClick={() => setDeviceMode('desktop')}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-sm inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                deviceMode === 'desktop'
                  ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                  : 'text-[#4B5563] dark:text-[#9CA3AF]'
              }`}
            >
              <Monitor className="w-3 h-3" />
              {t.deviceDesktop}
            </button>
            <button
              type="button"
              onClick={() => setDeviceMode('phone')}
              className={`px-2.5 py-1 text-[11px] font-medium rounded-sm inline-flex items-center gap-1.5 transition-colors whitespace-nowrap ${
                deviceMode === 'phone'
                  ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                  : 'text-[#4B5563] dark:text-[#9CA3AF]'
              }`}
            >
              <Smartphone className="w-3 h-3" />
              {t.devicePhone}
            </button>
          </div>

          <div className="inline-flex items-center p-0.5 rounded bg-[#ECEFF4] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D]">
            {(
              [
                ['app', t.previewLiveTab],
                ['readme', t.previewReadmeTab],
                ['files', t.previewFilesTab],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                onClick={() => setSubTab(id)}
                className={`px-2.5 py-1 text-[11px] font-medium rounded-sm transition-colors whitespace-nowrap ${
                  subTab === id
                    ? 'bg-white dark:bg-[#232A3A] text-[#111827] dark:text-[#F8FAFC] shadow-2xs'
                    : 'text-[#4B5563] dark:text-[#9CA3AF]'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {deviceMode === 'phone' && (
            <div className="flex items-center gap-1.5">
              <select
                aria-label="Phone device preset"
                value={phonePreset}
                onChange={(e) => setPhonePreset(e.target.value as PhonePresetId)}
                className="h-7 px-2 rounded bg-[#FAFBFD] dark:bg-[#181D27] border border-[#E2E6EC] dark:border-[#262E3D] text-[11px] font-medium text-[#111827] dark:text-[#F1F3F7] focus:outline-none"
              >
                <option value="android">{t.deviceAndroid} (390×844)</option>
                <option value="compact">{t.deviceCompact} (360×740)</option>
                <option value="iphone">{t.deviceIphone} (393×852)</option>
                <option value="tablet">{t.deviceTablet} (768×1024)</option>
              </select>
              <button
                type="button"
                onClick={() => setLandscape((l) => !l)}
                title={t.deviceRotate}
                className="h-7 px-2 rounded border border-[#E2E6EC] dark:border-[#262E3D] bg-[#FAFBFD] dark:bg-[#181D27] text-[#374151] dark:text-[#C5CBD6] hover:text-[#9F1239] dark:hover:text-[#FB7185] inline-flex items-center gap-1 text-[11px] whitespace-nowrap"
              >
                <RotateCw className="w-3 h-3" />
                <span className="hidden sm:inline">{t.deviceRotate}</span>
              </button>
            </div>
          )}

          {hasEmbeddedPreview ? (
            <span className="text-[11px] font-medium text-[#15803D] dark:text-[#4ADE80] whitespace-nowrap">
              {t.previewEmbeddedBadge}
            </span>
          ) : safeAppUrl ? (
            <span className="text-[11px] font-medium text-[#1D4ED8] dark:text-[#93C5FD] whitespace-nowrap">
              {t.previewRemoteBadge}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-3">
          {liveSrc && (
            <>
              <button
                type="button"
                onClick={() => {
                  setSubTab('app');
                  setMinimized(false);
                  setReloadNonce((n) => n + 1);
                }}
                title={lang === 'ar' ? 'إعادة تحميل المعاينة' : 'Reload preview'}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#374151] dark:text-[#C5CBD6] hover:text-[#9F1239] dark:hover:text-[#FB7185] whitespace-nowrap"
              >
                <RotateCw className="w-3 h-3" />
                {lang === 'ar' ? 'تحديث' : 'Reload'}
              </button>
              <a
                href={liveSrc}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 text-[11px] font-medium text-[#374151] dark:text-[#C5CBD6] hover:text-[#9F1239] dark:hover:text-[#FB7185] whitespace-nowrap"
              >
                <ExternalLink className="w-3 h-3" />
                {t.openInNewTab}
              </a>
            </>
          )}
          <span className="font-mono tabular-nums whitespace-nowrap hidden sm:inline">
            {deviceMode === 'phone'
              ? `${simW} × ${simH} px · ${landscape ? 'Landscape' : 'Portrait'}`
              : `${config.width} × ${config.height} px · ${targetTriple(config.arch)}`}
          </span>
        </div>
      </div>

      {/* Simulated Stage */}
      {deviceMode === 'phone' ? (
        <div
          className="relative flex-1 flex flex-col items-center justify-center bg-gradient-to-br from-[#DCE5F2] via-[#E8EDF5] to-[#CFD9E8] dark:from-[#161C28] dark:via-[#121722] dark:to-[#1E1B24] p-4 md:p-6 overflow-hidden min-h-[580px]"
          dir="ltr"
        >
          {/* Outer hardware shell scaled to fit cleanly while inner iframe uses true mobile px dimensions */}
          <div
            className={`relative bg-[#11151E] border-[8px] border-[#1F2532] shadow-[0_28px_64px_-20px_rgba(15,23,42,0.55)] ${activePreset.radius} overflow-hidden shrink-0`}
            style={{ width: outerW + 16, height: outerH + 16 }}
          >
            <div
              className="bg-white dark:bg-[#171C26] flex flex-col origin-top-left overflow-hidden"
              style={{
                width: simW,
                height: simH,
                transform: `scale(${phoneScale})`,
              }}
            >
              {/* Mobile Status Bar */}
              <div className="h-7 px-5 bg-[#11151E] text-white flex items-center justify-between text-[11px] font-medium select-none shrink-0">
                <span className="tabular-nums">9:41</span>
                {activePreset.chrome === 'iphone' && !landscape ? (
                  <span className="w-24 h-4 rounded-full bg-black border border-white/10" aria-hidden="true" />
                ) : activePreset.chrome === 'android' ? (
                  <span className="w-2.5 h-2.5 rounded-full bg-black ring-1 ring-white/20" aria-hidden="true" />
                ) : null}
                <span className="flex items-center gap-1.5">
                  <Signal className="w-3 h-3" />
                  <Wifi className="w-3 h-3" />
                  <Battery className="w-3.5 h-3.5" />
                </span>
              </div>

              {/* Actual App Viewport */}
              {renderInnerContent(phonePreset !== 'tablet')}

              {/* System Gesture / Home Indicator Bar */}
              <div className="h-5 bg-[#F8FAFC] dark:bg-[#11151E] border-t border-[#E2E6EC] dark:border-[#232936] flex items-center justify-center shrink-0">
                <span className="w-28 h-1 rounded-full bg-[#9CA3AF]/70 dark:bg-[#4B5563]" aria-hidden="true" />
              </div>
            </div>
          </div>

          <p className="mt-3 text-[11px] text-[#4B5563] dark:text-[#9CA3AF] font-mono">
            {t.phoneSimHint} · {phonePreset.toUpperCase()} · {simW}×{simH} · {Math.round(phoneScale * 100)}% zoom
          </p>
        </div>
      ) : (
      <div
        className={`relative flex-1 flex flex-col items-center justify-center bg-gradient-to-br from-[#DCE5F2] via-[#E8EDF5] to-[#CFD9E8] dark:from-[#161C28] dark:via-[#121722] dark:to-[#1E1B24] transition-all duration-200 pb-12 ${
          maximized ? 'p-2 pb-12' : 'p-4 md:p-6 pb-14'
        }`}
      >
        {minimized ? (
          <button
            type="button"
            onClick={() => setMinimized(false)}
            className="px-4 py-2.5 rounded-lg bg-white/90 dark:bg-[#1A202C]/90 border border-[#CBD5E1] dark:border-[#2E3647] text-xs font-medium text-[#111827] dark:text-[#F1F3F7] shadow-sm hover:bg-white dark:hover:bg-[#232A3A] transition-colors"
          >
            Restore “{config.appTitle}” from taskbar
          </button>
        ) : (
          <div
            className={`w-full rounded-lg overflow-hidden bg-white dark:bg-[#171C26] border border-[#CBD5E1]/90 dark:border-[#30394B] shadow-[0_24px_56px_-18px_rgba(15,23,42,0.28)] flex flex-col transition-all duration-200 ${
              maximized ? 'max-w-full h-[680px]' : 'max-w-[960px] h-[560px]'
            }`}
          >
            {/* Win32 / Frameless Titlebar */}
            {config.chrome !== 'frameless' ? (
              <div
                className="h-9 px-3 bg-[#F3F5F8] dark:bg-[#11151E] border-b border-[#E2E6EC] dark:border-[#262E3D] flex items-center justify-between gap-4 select-none shrink-0"
                dir="ltr"
              >
                <div className="flex items-center gap-2 min-w-0">
                  {iconError ? (
                    <span className="w-4 h-4 rounded-sm bg-[#9F1239] text-white text-[9px] font-bold flex items-center justify-center shrink-0">
                      B
                    </span>
                  ) : (
                    <img
                      src={APP_ICON_URL}
                      alt={`${config.appTitle} desktop icon`}
                      referrerPolicy="no-referrer"
                      onError={() => setIconError(true)}
                      className="w-4 h-4 rounded-sm object-cover shrink-0"
                    />
                  )}
                  <span className="text-xs font-medium text-[#111827] dark:text-[#F1F3F7] truncate">
                    {config.appTitle}
                  </span>
                </div>

                <div className="flex items-center shrink-0 -me-3">
                  <button
                    type="button"
                    aria-label="Minimize window"
                    onClick={() => setMinimized(true)}
                    className="w-10 h-9 flex items-center justify-center text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#E5E7EB] dark:hover:bg-[#232A3A] transition-colors"
                  >
                    <Minus className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    aria-label="Maximize window"
                    onClick={() => setMaximized((m) => !m)}
                    className="w-10 h-9 flex items-center justify-center text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#E5E7EB] dark:hover:bg-[#232A3A] transition-colors"
                  >
                    <Square className="w-3 h-3" />
                  </button>
                  <button
                    type="button"
                    aria-label="Close preview"
                    onClick={() => setMinimized(true)}
                    className="w-10 h-9 flex items-center justify-center text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#B91C1C] hover:text-white transition-colors"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ) : (
              <div
                className="h-7 px-3 bg-white dark:bg-[#171C26] border-b border-[#F1F5F9] dark:border-[#1F2532] flex items-center justify-end gap-1 shrink-0"
                dir="ltr"
              >
                <span className="me-auto text-[11px] text-[#9CA3AF] dark:text-[#6B7280] font-mono">
                  {config.appTitle}
                </span>
                <button
                  type="button"
                  aria-label="Minimize window"
                  onClick={() => setMinimized(true)}
                  className="p-1 rounded text-[#6B7280] hover:bg-[#F3F4F6] dark:hover:bg-[#232A3A]"
                >
                  <Minus className="w-3 h-3" />
                </button>
                <button
                  type="button"
                  aria-label="Close preview"
                  onClick={() => setMinimized(true)}
                  className="p-1 rounded text-[#6B7280] hover:bg-[#B91C1C] hover:text-white"
                >
                  <X className="w-3 h-3" />
                </button>
              </div>
            )}

            {/* Window Interior */}
            {renderInnerContent(false)}
          </div>
        )}

        {/* Simulated Windows 11 Taskbar */}
        <div
          className="absolute bottom-0 inset-x-0 h-10 bg-white/85 dark:bg-[#11151E]/90 backdrop-blur-md border-t border-[#CBD5E1]/70 dark:border-[#262E3D] px-4 flex items-center justify-between"
          dir="ltr"
        >
          <span className="text-[11px] text-[#6B7280] dark:text-[#8690A0] font-mono hidden sm:inline">
            {config.packageFormat.toUpperCase()} · {archShortLabel(config.arch)}
          </span>
          <div className="flex items-center gap-2 mx-auto sm:mx-0">
            <button
              type="button"
              onClick={() => setMinimized(false)}
              className={`h-7 px-2.5 rounded flex items-center gap-1.5 text-xs transition-colors ${
                !minimized
                  ? 'bg-[#E2E8F0]/90 dark:bg-[#232A3A] text-[#111827] dark:text-[#F1F3F7]'
                  : 'text-[#4B5563] dark:text-[#9CA3AF] hover:bg-[#E2E8F0]/60 dark:hover:bg-[#1D2330]'
              }`}
            >
              {iconError ? (
                <span className="w-4 h-4 rounded-sm bg-[#9F1239] text-white text-[9px] font-bold flex items-center justify-center">
                  B
                </span>
              ) : (
                <img
                  src={APP_ICON_URL}
                  alt="Taskbar icon"
                  referrerPolicy="no-referrer"
                  onError={() => setIconError(true)}
                  className="w-4 h-4 rounded-sm object-cover"
                />
              )}
              <span className="max-w-[160px] truncate">{config.appTitle}</span>
            </button>
          </div>
          <span className="text-[11px] text-[#6B7280] dark:text-[#8690A0] tabular-nums hidden sm:inline">
            {config.chrome === 'tray' ? 'Tray active' : 'PerMonitorV2'}
          </span>
        </div>
      </div>
      )}
    </div>
  );
}
