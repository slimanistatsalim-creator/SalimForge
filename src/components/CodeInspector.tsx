import { useState } from 'react';
import { Check, Copy, Download, FileCode2, FileText, Terminal } from 'lucide-react';
import type { GeneratedFile, UiLanguage } from '../types';
import { getCopy } from '../lib/i18n';
import { tokenizeLine, tokenClassName } from '../lib/highlight';

interface CodeInspectorProps {
  files: GeneratedFile[];
  activePath: string;
  onSelectPath: (path: string) => void;
  lang: UiLanguage;
}

function fileIcon(kind: GeneratedFile['kind']) {
  if (kind === 'powershell' || kind === 'nsis') {
    return <Terminal className="w-3.5 h-3.5 shrink-0 opacity-70" />;
  }
  if (kind === 'markdown') {
    return <FileText className="w-3.5 h-3.5 shrink-0 opacity-70" />;
  }
  return <FileCode2 className="w-3.5 h-3.5 shrink-0 opacity-70" />;
}

export function CodeInspector({ files, activePath, onSelectPath, lang }: CodeInspectorProps) {
  const t = getCopy(lang);
  const [copiedPath, setCopiedPath] = useState<string | null>(null);

  const activeFile = files.find((f) => f.path === activePath) ?? files[0];
  if (!activeFile) return null;

  const lines = activeFile.content.replace(/\n$/, '').split('\n');

  async function handleCopy() {
    try {
      await navigator.clipboard.writeText(activeFile.content);
      setCopiedPath(activeFile.path);
      window.setTimeout(() => setCopiedPath((prev) => (prev === activeFile.path ? null : prev)), 1600);
    } catch {
      // Clipboard unavailable in restricted context
    }
  }

  function handleSaveSingle() {
    const filename = activeFile.path.split('/').pop() || 'file.txt';
    const blob = new Blob([activeFile.content], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="grid grid-cols-1 xl:grid-cols-[248px_1fr] min-h-[560px] border border-[#E2E6EC] dark:border-[#232936] rounded-lg bg-white dark:bg-[#131720] overflow-hidden">
      {/* File Tree */}
      <aside className="border-b xl:border-b-0 xl:border-e border-[#E2E6EC] dark:border-[#232936] bg-[#FAFBFD] dark:bg-[#10141C] flex flex-col">
        <div className="px-4 py-3 border-b border-[#E2E6EC] dark:border-[#232936] flex items-center justify-between">
          <span className="text-xs font-semibold text-[#374151] dark:text-[#C5CBD6]">
            {t.codeTab}
          </span>
          <span className="text-xs font-mono tabular-nums text-[#6B7280] dark:text-[#8690A0]">
            {files.length}
          </span>
        </div>
        <div className="p-2 flex xl:flex-col gap-1 overflow-x-auto xl:overflow-x-visible xl:overflow-y-auto">
          {files.map((file) => {
            const isActive = file.path === activeFile.path;
            return (
              <button
                key={file.path}
                type="button"
                onClick={() => onSelectPath(file.path)}
                className={`text-start px-3 py-2 rounded-md transition-colors duration-150 shrink-0 xl:shrink xl:w-full flex flex-col gap-0.5 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#9F1239] ${
                  isActive
                    ? 'bg-white dark:bg-[#1A202C] text-[#9F1239] dark:text-[#FB7185] shadow-xs ring-1 ring-[#E2E6EC] dark:ring-[#2E3647]'
                    : 'text-[#374151] dark:text-[#B6BECC] hover:bg-[#EFF2F6] dark:hover:bg-[#181D27]'
                }`}
              >
                <span className="flex items-center gap-2 text-xs font-mono whitespace-nowrap truncate">
                  {fileIcon(file.kind)}
                  <span className="truncate">{file.path}</span>
                </span>
                <span className="hidden xl:block text-[11px] text-[#6B7280] dark:text-[#7F8999] truncate ps-5">
                  {file.summary}
                </span>
              </button>
            );
          })}
        </div>
      </aside>

      {/* Code Viewport */}
      <div className="flex flex-col min-w-0 bg-white dark:bg-[#131720]">
        <div className="px-4 py-2.5 border-b border-[#E2E6EC] dark:border-[#232936] flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-xs font-mono font-medium text-[#111827] dark:text-[#F1F3F7] truncate">
              {activeFile.path}
            </span>
            <span aria-hidden="true" className="text-[#CBD5E1] dark:text-[#334155]">
              ·
            </span>
            <span className="text-xs font-mono tabular-nums text-[#6B7280] dark:text-[#8690A0] whitespace-nowrap shrink-0">
              {lines.length} lines
            </span>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#E2E6EC] dark:border-[#2A3140] text-[#374151] dark:text-[#D1D5DB] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors whitespace-nowrap shrink-0"
            >
              {copiedPath === activeFile.path ? (
                <Check className="w-3.5 h-3.5 text-[#15803D] dark:text-[#4ADE80]" />
              ) : (
                <Copy className="w-3.5 h-3.5" />
              )}
              {copiedPath === activeFile.path ? t.copied : t.copyFile}
            </button>
            <button
              type="button"
              onClick={handleSaveSingle}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium rounded-md border border-[#E2E6EC] dark:border-[#2A3140] text-[#374151] dark:text-[#D1D5DB] hover:bg-[#F3F4F6] dark:hover:bg-[#1D2330] transition-colors whitespace-nowrap shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              {t.downloadFile}
            </button>
          </div>
        </div>

        <div className="overflow-auto flex-1 max-h-[640px]" dir="ltr">
          <pre className="py-4 text-[12.5px] leading-[1.62] font-mono min-w-max">
            {lines.map((line, index) => (
              <div
                key={index}
                className="flex px-4 hover:bg-[#F8FAFC] dark:hover:bg-[#181D27]/70"
              >
                <span className="select-none w-10 pe-4 text-end text-[#9CA3AF] dark:text-[#586274] tabular-nums shrink-0">
                  {index + 1}
                </span>
                <code className="whitespace-pre">
                  {line.length === 0 ? (
                    ' '
                  ) : (
                    tokenizeLine(line, activeFile.kind).map((tok, i) => (
                      <span key={i} className={tokenClassName(tok.kind)}>
                        {tok.text}
                      </span>
                    ))
                  )}
                </code>
              </div>
            ))}
          </pre>
        </div>
      </div>
    </div>
  );
}
