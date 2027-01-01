export type TokenKind = 'plain' | 'comment' | 'string' | 'keyword' | 'type' | 'number' | 'cap';

export interface CodeToken {
  text: string;
  kind: TokenKind;
}

const BLOOD_KEYWORDS = new Set([
  'namespace',
  'import',
  'pub',
  'fn',
  'let',
  'mut',
  'struct',
  'enum',
  'effect',
  'deep',
  'shallow',
  'handler',
  'handle',
  'with',
  'perform',
  'resume',
  'return',
  'op',
  'needs',
  'fails',
  'fail',
  'if',
  'else',
  'match',
  'test',
  'assert',
  'true',
  'false',
  'none',
  'some',
  'for',
  'Package',
  'Dep',
]);

const PS_KEYWORDS = new Set([
  'if',
  'else',
  'throw',
  'Write-Host',
  'Write-Warning',
  'New-Item',
  'Copy-Item',
  'Push-Location',
  'Pop-Location',
  'Get-Command',
  'Test-Path',
  'Out-Null',
  'param',
]);

const NSIS_KEYWORDS = new Set([
  'Name',
  'OutFile',
  'InstallDir',
  'RequestExecutionLevel',
  'SetCompressor',
  'Page',
  'UninstPage',
  'Section',
  'SectionEnd',
  'SetOutPath',
  'File',
  'CreateShortcut',
  'WriteUninstaller',
  'WriteRegStr',
  'Delete',
  'RMDir',
  'DeleteRegKey',
]);

export function tokenizeLine(line: string, kind: string): CodeToken[] {
  const trimmed = line.trimStart();
  if (
    (kind === 'blood' && (trimmed.startsWith('//') || trimmed.startsWith('--'))) ||
    ((kind === 'powershell' || kind === 'markdown') && trimmed.startsWith('#')) ||
    (kind === 'nsis' && trimmed.startsWith(';'))
  ) {
    return [{ text: line, kind: 'comment' }];
  }

  const keywords = kind === 'powershell' ? PS_KEYWORDS : kind === 'nsis' ? NSIS_KEYWORDS : BLOOD_KEYWORDS;
  const regex = /("(?:\\.|[^"\\])*")|(\.[A-Z][A-Za-z]+)|(\b[A-Z][A-Za-z0-9_]*\b)|(\b\d+(?:\.\d+)?\b)|(\b[A-Za-z_][A-Za-z0-9_-]*\b)/g;

  const tokens: CodeToken[] = [];
  let lastIndex = 0;
  let match: RegExpExecArray | null;

  while ((match = regex.exec(line)) !== null) {
    if (match.index > lastIndex) {
      tokens.push({ text: line.slice(lastIndex, match.index), kind: 'plain' });
    }
    const [full, strTok, capTok, typeOrKw, numTok, identTok] = match;
    if (strTok) {
      tokens.push({ text: full, kind: 'string' });
    } else if (capTok) {
      tokens.push({ text: full, kind: 'cap' });
    } else if (numTok) {
      tokens.push({ text: full, kind: 'number' });
    } else if (typeOrKw) {
      if (keywords.has(typeOrKw)) {
        tokens.push({ text: full, kind: 'keyword' });
      } else {
        tokens.push({ text: full, kind: 'type' });
      }
    } else if (identTok && keywords.has(identTok)) {
      tokens.push({ text: full, kind: 'keyword' });
    } else {
      tokens.push({ text: full, kind: 'plain' });
    }
    lastIndex = match.index + full.length;
  }

  if (lastIndex < line.length) {
    tokens.push({ text: line.slice(lastIndex), kind: 'plain' });
  }
  return tokens;
}

export function tokenClassName(kind: TokenKind): string {
  switch (kind) {
    case 'comment':
      return 'text-[#6B7280] dark:text-[#7D8796] italic';
    case 'string':
      return 'text-[#0F766E] dark:text-[#5EEAD4]';
    case 'keyword':
      return 'text-[#9F1239] dark:text-[#FB7185] font-medium';
    case 'type':
      return 'text-[#1D4ED8] dark:text-[#93C5FD]';
    case 'number':
      return 'text-[#B45309] dark:text-[#FCD34D]';
    case 'cap':
      return 'text-[#7E22CE] dark:text-[#D8B4FE] font-medium';
    default:
      return 'text-[#1F2937] dark:text-[#E5E9F0]';
  }
}
