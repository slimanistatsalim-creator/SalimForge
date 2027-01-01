import { ArrowRight, CheckCircle2, Folder, FileText, XCircle } from 'lucide-react';
import type { DesktopConfig, InspectedRepo, UiLanguage } from '../types';
import { ALL_CAPABILITIES, CAPABILITY_META, getCopy } from '../lib/i18n';
import { outputArtifactFile, targetTriple } from '../lib/bloodGenerator';

interface BlueprintViewProps {
  repo: InspectedRepo;
  config: DesktopConfig;
  lang: UiLanguage;
}

export function BlueprintView({ repo, config, lang }: BlueprintViewProps) {
  const t = getCopy(lang);
  const triple = targetTriple(config.arch);

  const stages = [
    {
      index: '01',
      title: repo.sourceKind === 'zip'
        ? (lang === 'ar' ? 'أرشيف ZIP محلي' : 'Local ZIP Source')
        : (lang === 'ar' ? 'مستودع غيت هاب' : 'GitHub Source'),
      detail: repo.sourceKind === 'zip'
        ? (repo.zipFileName || repo.fullName)
        : `${repo.fullName} · ${repo.defaultBranch}`,
    },
    {
      index: '02',
      title: lang === 'ar' ? 'تحليل التقنية' : 'Stack Analysis',
      detail: `${repo.detected.label} · ${repo.detected.entryHint}`,
    },
    {
      index: '03',
      title: lang === 'ar' ? 'عزل الصلاحيات' : 'Blood Capabilities',
      detail: `${config.capabilities.length} granted in package.blood`,
    },
    {
      index: '04',
      title: lang === 'ar' ? 'مضيف ويندوز' : 'Windows Host',
      detail: `${config.chrome} · ${triple}`,
    },
    {
      index: '05',
      title: lang === 'ar' ? 'الحزمة النهائية' : 'Output Artifact',
      detail: outputArtifactFile(config),
    },
  ];

  function inferRole(name: string, type: string): string {
    const lower = name.toLowerCase();
    if (
      lower === 'package.json' ||
      lower === 'package.blood' ||
      lower === 'cargo.toml' ||
      lower === 'pyproject.toml' ||
      lower === 'go.mod'
    ) {
      return t.roleManifest;
    }
    if (lower.startsWith('readme') || lower === 'license' || lower === 'license.md') {
      return t.roleDocs;
    }
    if (type === 'dir') {
      return t.roleSource;
    }
    if (lower.endsWith('.json') || lower.endsWith('.toml') || lower.endsWith('.yaml') || lower.endsWith('.yml')) {
      return t.roleConfig;
    }
    return t.roleAsset;
  }

  return (
    <div className="space-y-10">
      {/* Pipeline Flow */}
      <section>
        <div className="mb-4">
          <h2 className="font-display text-xl font-semibold text-[#111827] dark:text-[#F1F3F7]">
            {t.blueprintTitle}
          </h2>
          <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1">
            {t.blueprintSubtitle}
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-5 border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] divide-y md:divide-y-0 md:divide-x divide-[#E2E6EC] dark:divide-[#232936] overflow-hidden">
          {stages.map((stage, idx) => (
            <div key={stage.index} className="p-4 flex flex-col justify-between gap-2 relative">
              <div className="flex items-center justify-between text-xs text-[#6B7280] dark:text-[#7F8999] font-mono tabular-nums">
                <span>{stage.index}</span>
                {idx < stages.length - 1 && (
                  <ArrowRight className={`w-3.5 h-3.5 hidden md:block ${lang === 'ar' ? 'rotate-180' : ''}`} />
                )}
              </div>
              <div>
                <h3 className="text-sm font-semibold text-[#111827] dark:text-[#F1F3F7]">
                  {stage.title}
                </h3>
                <p className="text-xs font-mono text-[#6B7280] dark:text-[#8690A0] mt-1 break-words">
                  {stage.detail}
                </p>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Capability Audit Matrix */}
      <section>
        <div className="mb-4">
          <h2 className="font-display text-xl font-semibold text-[#111827] dark:text-[#F1F3F7]">
            {t.capMatrixTitle}
          </h2>
          <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1">
            {t.capMatrixSubtitle}
          </p>
        </div>

        <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] overflow-x-auto">
          <table className="w-full text-start border-collapse">
            <thead>
              <tr className="border-b border-[#E2E6EC] dark:border-[#232936] bg-[#FAFBFD] dark:bg-[#10141C] text-xs font-semibold text-[#4B5563] dark:text-[#9CA3AF]">
                <th className="py-3 px-4 text-start">{t.colCap}</th>
                <th className="py-3 px-4 text-start">{t.colEffect}</th>
                <th className="py-3 px-4 text-start">{t.colState}</th>
                <th className="py-3 px-4 text-start">{t.colReason}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1F5] dark:divide-[#1F2532] text-sm">
              {ALL_CAPABILITIES.map((cap) => {
                const meta = CAPABILITY_META[cap];
                const enabled = config.capabilities.includes(cap);
                return (
                  <tr
                    key={cap}
                    className="hover:bg-[#F9FAFB] dark:hover:bg-[#171C27] transition-colors"
                  >
                    <td className="py-2.5 px-4 font-mono text-xs font-medium text-[#111827] dark:text-[#F1F3F7] whitespace-nowrap">
                      {cap}
                    </td>
                    <td className="py-2.5 px-4 font-mono text-xs text-[#4B5563] dark:text-[#A3ADBD] whitespace-nowrap">
                      {meta.effect}
                    </td>
                    <td className="py-2.5 px-4 whitespace-nowrap">
                      <span
                        className={`inline-flex items-center gap-1.5 text-xs font-medium ${
                          enabled
                            ? 'text-[#15803D] dark:text-[#4ADE80]'
                            : 'text-[#6B7280] dark:text-[#7F8999]'
                        }`}
                      >
                        {enabled ? (
                          <CheckCircle2 className="w-3.5 h-3.5" />
                        ) : (
                          <XCircle className="w-3.5 h-3.5" />
                        )}
                        {enabled ? t.granted : t.denied}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 text-xs text-[#4B5563] dark:text-[#9CA3AF]">
                      {lang === 'ar' ? meta.descAr : meta.descEn}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Repository Root Files */}
      <section>
        <div className="mb-4">
          <h2 className="font-display text-xl font-semibold text-[#111827] dark:text-[#F1F3F7]">
            {t.repoTreeTitle}
          </h2>
          <p className="text-sm text-[#4B5563] dark:text-[#9CA3AF] mt-1">
            {t.repoTreeSubtitle}
          </p>
        </div>

        <div className="border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] overflow-x-auto">
          <table className="w-full text-start border-collapse">
            <thead>
              <tr className="border-b border-[#E2E6EC] dark:border-[#232936] bg-[#FAFBFD] dark:bg-[#10141C] text-xs font-semibold text-[#4B5563] dark:text-[#9CA3AF]">
                <th className="py-3 px-4 text-start">{t.colFile}</th>
                <th className="py-3 px-4 text-start">{t.colType}</th>
                <th className="py-3 px-4 text-end">{t.colSize}</th>
                <th className="py-3 px-4 text-start">{t.colRole}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EEF1F5] dark:divide-[#1F2532] text-xs">
              {repo.contents.map((entry) => (
                <tr key={entry.path} className="hover:bg-[#F9FAFB] dark:hover:bg-[#171C27] transition-colors">
                  <td className="py-2.5 px-4 font-mono text-[#111827] dark:text-[#F1F3F7]">
                    <span className="inline-flex items-center gap-2">
                      {entry.type === 'dir' ? (
                        <Folder className="w-3.5 h-3.5 text-[#B45309] dark:text-[#FBBF24] shrink-0" />
                      ) : (
                        <FileText className="w-3.5 h-3.5 text-[#6B7280] shrink-0" />
                      )}
                      {entry.name}
                    </span>
                  </td>
                  <td className="py-2.5 px-4 text-[#6B7280] dark:text-[#8690A0] font-mono">
                    {entry.type}
                  </td>
                  <td className="py-2.5 px-4 text-end font-mono tabular-nums text-[#4B5563] dark:text-[#9CA3AF]">
                    {entry.type === 'dir' ? '—' : entry.size < 1024 ? `${entry.size} B` : `${(entry.size / 1024).toFixed(1)} KB`}
                  </td>
                  <td className="py-2.5 px-4 text-[#4B5563] dark:text-[#9CA3AF]">
                    {inferRole(entry.name, entry.type)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
