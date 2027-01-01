import { Trash2, FolderOpen } from 'lucide-react';
import type { HistoryRecord, UiLanguage } from '../types';
import { getCopy } from '../lib/i18n';
import { targetTriple } from '../lib/bloodGenerator';

interface HistoryViewProps {
  records: HistoryRecord[];
  onLoad: (record: HistoryRecord) => void;
  onRemove: (id: string) => void;
  onClear: () => void;
  lang: UiLanguage;
}

export function HistoryView({ records, onLoad, onRemove, onClear, lang }: HistoryViewProps) {
  const t = getCopy(lang);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h2 className="font-display text-xl font-semibold text-[#111827] dark:text-[#F1F3F7]">
            {t.historyTitle}
          </h2>
          <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1">
            {t.historySubtitle}
          </p>
        </div>

        {records.length > 0 && (
          <button
            type="button"
            onClick={onClear}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium rounded-md border border-[#E2E6EC] dark:border-[#2A3140] text-[#4B5563] dark:text-[#D1D5DB] hover:text-[#B91C1C] dark:hover:text-[#F87171] hover:border-[#FECACA] dark:hover:border-[#7F1D1D] transition-colors whitespace-nowrap"
          >
            <Trash2 className="w-3.5 h-3.5" />
            {t.clearHistory}
          </button>
        )}
      </div>

      {records.length === 0 ? (
        <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] px-6 py-16 text-center">
          <FolderOpen className="w-8 h-8 mx-auto text-[#9CA3AF] dark:text-[#5B6475] mb-3" />
          <h3 className="font-display text-base font-semibold text-[#111827] dark:text-[#F1F3F7]">
            {t.emptyHistoryTitle}
          </h3>
          <p className="text-sm text-[#6B7280] dark:text-[#8690A0] mt-1 max-w-md mx-auto">
            {t.emptyHistoryBody}
          </p>
        </div>
      ) : (
        <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] overflow-x-auto">
          <table className="w-full text-start border-collapse">
            <thead>
              <tr className="border-b border-[#E2E6EC] dark:border-[#232936] bg-[#FAFBFD] dark:bg-[#10141C] text-xs font-semibold text-[#4B5563] dark:text-[#9CA3AF]">
                <th className="py-3 px-4 text-start">{t.colRepo}</th>
                <th className="py-3 px-4 text-start">{t.colStack}</th>
                <th className="py-3 px-4 text-start">{t.colTarget}</th>
                <th className="py-3 px-4 text-start">{t.colFormat}</th>
                <th className="py-3 px-4 text-end">{t.colDate}</th>
                <th className="py-3 px-4 text-end">{t.colActions}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1F5] dark:divide-[#1F2532] text-sm">
              {records.map((rec) => (
                <tr key={rec.id} className="hover:bg-[#F9FAFB] dark:hover:bg-[#171C27] transition-colors">
                  <td className="py-3 px-4">
                    <div className="font-mono text-xs font-medium text-[#111827] dark:text-[#F1F3F7]">
                      {rec.repo.fullName}
                    </div>
                    <div className="text-xs text-[#6B7280] dark:text-[#7F8999] mt-0.5 truncate max-w-xs">
                      {rec.config.appTitle} · v{rec.config.version}
                    </div>
                  </td>
                  <td className="py-3 px-4 text-xs text-[#4B5563] dark:text-[#9CA3AF] whitespace-nowrap">
                    {rec.repo.detected.label}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono text-[#4B5563] dark:text-[#9CA3AF] whitespace-nowrap">
                    {targetTriple(rec.config.arch)}
                  </td>
                  <td className="py-3 px-4 text-xs font-mono text-[#4B5563] dark:text-[#9CA3AF] whitespace-nowrap">
                    {rec.config.packageFormat.toUpperCase()}
                  </td>
                  <td className="py-3 px-4 text-end text-xs font-mono tabular-nums text-[#6B7280] dark:text-[#8690A0] whitespace-nowrap">
                    {new Date(rec.savedAt).toLocaleDateString(lang === 'ar' ? 'ar' : 'en-US', {
                      month: 'short',
                      day: 'numeric',
                      year: 'numeric',
                    })}
                  </td>
                  <td className="py-3 px-4 text-end whitespace-nowrap">
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onLoad(rec)}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-md border border-[#E2E6EC] dark:border-[#2A3140] text-[#111827] dark:text-[#F1F3F7] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors"
                      >
                        {t.loadBtn}
                      </button>
                      <button
                        type="button"
                        onClick={() => onRemove(rec.id)}
                        className="px-2.5 py-1.5 text-xs font-medium rounded-md text-[#6B7280] dark:text-[#8690A0] hover:text-[#B91C1C] dark:hover:text-[#F87171] transition-colors"
                      >
                        {t.removeBtn}
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
