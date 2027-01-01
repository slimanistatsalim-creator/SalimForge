import { useEffect, useRef } from 'react';
import { CheckCircle2, Loader2, Play, XCircle } from 'lucide-react';
import type { BuildLogLine, BuildStage, UiLanguage } from '../types';
import { getCopy } from '../lib/i18n';

interface BuildConsoleProps {
  stage: BuildStage;
  logs: BuildLogLine[];
  canBuild: boolean;
  onStartBuild: () => void;
  lang: UiLanguage;
}

const STAGE_ORDER: Array<{ id: BuildStage; labelEn: string; labelAr: string }> = [
  { id: 'extracting', labelEn: 'Fetch / Extract', labelAr: 'جلب واستخراج' },
  { id: 'installing', labelEn: 'Install Packages', labelAr: 'تثبيت الحزم' },
  { id: 'building', labelEn: 'Compile Bundle', labelAr: 'بناء التطبيق' },
  { id: 'packaging', labelEn: 'Store Artifact', labelAr: 'تجهيز الحزمة' },
];

function stageRank(stage: BuildStage): number {
  if (stage === 'extracting') return 1;
  if (stage === 'installing') return 2;
  if (stage === 'building') return 3;
  if (stage === 'packaging') return 4;
  if (stage === 'ready') return 5;
  return 0;
}

export function BuildConsole({
  stage,
  logs,
  canBuild,
  onStartBuild,
  lang,
}: BuildConsoleProps) {
  const t = getCopy(lang);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const active = stage === 'extracting' || stage === 'installing' || stage === 'building' || stage === 'packaging';
  const rank = stageRank(stage);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [logs.length]);

  const statusText =
    stage === 'ready'
      ? t.buildStatusReady
      : stage === 'failed'
        ? t.buildStatusFailed
        : active
          ? t.buildingApp
          : t.buildStatusIdle;

  return (
    <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] overflow-hidden flex flex-col min-h-[540px]">
      {/* Header */}
      <div className="px-5 py-3.5 border-b border-[#E2E6EC] dark:border-[#232936] flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <h3 className="font-display text-sm font-semibold text-[#111827] dark:text-[#F8FAFC]">
            {t.buildConsoleTitle}
          </h3>
          <span
            className={`inline-flex items-center gap-1.5 text-xs font-medium ${
              stage === 'ready'
                ? 'text-[#15803D] dark:text-[#4ADE80]'
                : stage === 'failed'
                  ? 'text-[#B91C1C] dark:text-[#F87171]'
                  : active
                    ? 'text-[#9F1239] dark:text-[#FB7185]'
                    : 'text-[#6B7280] dark:text-[#8690A0]'
            }`}
          >
            {stage === 'ready' ? (
              <CheckCircle2 className="w-3.5 h-3.5" />
            ) : stage === 'failed' ? (
              <XCircle className="w-3.5 h-3.5" />
            ) : active ? (
              <Loader2 className="w-3.5 h-3.5 animate-spin" />
            ) : null}
            {statusText}
          </span>
        </div>

        <button
          type="button"
          disabled={active || !canBuild}
          onClick={onStartBuild}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold rounded-md bg-[#9F1239] text-white hover:bg-[#881337] disabled:opacity-45 disabled:cursor-not-allowed transition-colors whitespace-nowrap"
        >
          {active ? (
            <Loader2 className="w-3.5 h-3.5 animate-spin" />
          ) : (
            <Play className="w-3.5 h-3.5" />
          )}
          {stage === 'ready' ? t.rebuildAppBtn : active ? t.buildingApp : t.buildAppBtn}
        </button>
      </div>

      {/* Stage Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-4 border-b border-[#E2E6EC] dark:border-[#232936] bg-[#FAFBFD] dark:bg-[#10141C] divide-y sm:divide-y-0 sm:divide-x divide-[#E2E6EC] dark:divide-[#232936]">
        {STAGE_ORDER.map((step, idx) => {
          const stepNum = idx + 1;
          const isDone = rank > stepNum;
          const isCurrent = rank === stepNum && active;
          return (
            <div key={step.id} className="px-4 py-2.5 flex items-center justify-between gap-2 text-xs">
              <span
                className={
                  isDone
                    ? 'font-medium text-[#15803D] dark:text-[#4ADE80]'
                    : isCurrent
                      ? 'font-semibold text-[#9F1239] dark:text-[#FB7185]'
                      : 'text-[#6B7280] dark:text-[#8690A0]'
                }
              >
                {stepNum}. {lang === 'ar' ? step.labelAr : step.labelEn}
              </span>
              {isDone && <CheckCircle2 className="w-3.5 h-3.5 text-[#15803D] dark:text-[#4ADE80] shrink-0" />}
              {isCurrent && <Loader2 className="w-3.5 h-3.5 animate-spin text-[#9F1239] dark:text-[#FB7185] shrink-0" />}
            </div>
          );
        })}
      </div>

      {/* Log Stream */}
      <div
        className="flex-1 overflow-auto p-4 bg-[#0E121A] text-[#E5E9F0] font-mono text-[12px] leading-[1.65]"
        dir="ltr"
      >
        {logs.length === 0 ? (
          <div className="h-full min-h-[300px] flex flex-col items-center justify-center text-center px-6 text-[#94A3B8]">
            <p className="text-sm font-sans text-[#E2E8F0]">{t.buildConsoleEmpty}</p>
            <p className="text-xs font-sans text-[#64748B] mt-2 max-w-md">{t.buildConsoleHint}</p>
          </div>
        ) : (
          <div className="space-y-0.5">
            {logs.map((line) => (
              <div key={line.id} className="flex gap-3">
                <span className="text-[#475569] tabular-nums shrink-0 select-none">
                  {line.time}
                </span>
                <span
                  className={
                    line.level === 'error'
                      ? 'text-[#FCA5A5]'
                      : line.level === 'stderr'
                        ? 'text-[#FCD34D]'
                        : line.level === 'success'
                          ? 'text-[#86EFAC] font-medium'
                          : line.level === 'info'
                            ? 'text-[#93C5FD]'
                            : 'text-[#E5E9F0]'
                  }
                >
                  {line.text}
                </span>
              </div>
            ))}
            <div ref={bottomRef} />
          </div>
        )}
      </div>
    </div>
  );
}
