export type UiLanguage = 'en' | 'ar';
export type BloodDialect = 'anomaly' | 'jkindrix';
export type WindowsArch = 'x86' | 'x86_64' | 'aarch64';
export type PackageFormat = 'exe' | 'portable' | 'nsis' | 'msix';
export type WindowChrome = 'native' | 'frameless' | 'tray';
export type BloodCapability = '.Fs' | '.Net' | '.Proc' | '.Stdio' | '.Env' | '.Clipboard';
export type SourceKind = 'github' | 'zip' | 'url';

export type ExportTargetId =
  | 'win-x64-exe'
  | 'win-x64-portable'
  | 'android-apk'
  | 'linux-x64'
  | 'macos-arm64'
  | 'macos-x64'
  | 'web-dist'
  | 'pwa-zip'
  | 'win-x86-blood-kit';

export type BuildStage = 'idle' | 'extracting' | 'installing' | 'building' | 'packaging' | 'ready' | 'failed';

export interface BuildLogLine {
  id: number;
  time: string;
  level: 'info' | 'stdout' | 'stderr' | 'success' | 'error';
  text: string;
}

export interface AiProviderInfo {
  id: string;
  name: string;
  envVars: string[];
  endpoint: string;
}

export interface AiRequirementsInfo {
  usesAi: boolean;
  providers: AiProviderInfo[];
  detectedEnvVars: string[];
  envExampleContent?: string;
}

export interface BuildResult {
  previewId: string;
  previewUrl: string;
  fileCount: number;
  totalBytes: number;
  buildDurationMs: number;
  builtDir: string;
  hasFullStackBackend?: boolean;
  aiRequirements?: AiRequirementsInfo;
}

export interface GitHubContentEntry {
  name: string;
  path: string;
  type: 'file' | 'dir' | 'symlink' | 'submodule';
  size: number;
}

export interface GitHubLanguageEntry {
  name: string;
  bytes: number;
  share: number;
}

export interface DetectedStack {
  kind: 'blood' | 'web' | 'node' | 'rust' | 'python' | 'go' | 'dotnet' | 'generic';
  label: string;
  entryHint: string;
  buildCommand: string;
  runStrategy: 'native_ui' | 'webview_bundle' | 'process_supervisor';
  recommendedCaps: string[];
}

export interface InspectedRepo {
  owner: string;
  name: string;
  fullName: string;
  description: string;
  htmlUrl: string;
  homepage: string | null;
  defaultBranch: string;
  primaryLanguage: string | null;
  stars: number;
  forks: number;
  openIssues: number;
  sizeKb: number;
  pushedAt: string;
  license: string;
  topics: string[];
  languages: GitHubLanguageEntry[];
  contents: GitHubContentEntry[];
  readmeExcerpt: string;
  packageVersion: string;
  sourceKind?: SourceKind;
  sourceSessionId?: string | null;
  zipFileName?: string;
  displayTitle?: string | null;
  previewId?: string | null;
  previewUrl?: string | null;
  isStaticRunnable?: boolean;
  isSourceOnlyVite?: boolean;
  hasBuildScript?: boolean;
  embeddedFileCount?: number;
  hasFullStackBackend?: boolean;
  aiRequirements?: AiRequirementsInfo;
  iframeAllowed?: boolean;
  webIconUrl?: string | null;
  detected: DetectedStack;
  inspectedAt: string;
}

export interface DesktopConfig {
  appTitle: string;
  packageName: string;
  version: string;
  publisher: string;
  appUrl: string;
  width: number;
  height: number;
  minWidth: number;
  minHeight: number;
  arch: WindowsArch;
  packageFormat: PackageFormat;
  portableDataDir: boolean;
  chrome: WindowChrome;
  dialect: BloodDialect;
  dpiAware: boolean;
  singleInstance: boolean;
  autoUpdater: boolean;
  devTools: boolean;
  capabilities: BloodCapability[];
}

export interface GeneratedFile {
  path: string;
  kind: 'blood' | 'xml' | 'rc' | 'nsis' | 'powershell' | 'markdown';
  summary: string;
  content: string;
}

export interface HistoryRecord {
  id: string;
  repo: InspectedRepo;
  config: DesktopConfig;
  savedAt: string;
  fileCount: number;
}

export type AgentNetworkScope = 'github' | 'webUrl' | 'pages' | 'releases' | 'aiApis';

export interface AgentNetworkPolicy {
  unrestricted: boolean;
  github: boolean;
  webUrl: boolean;
  pages: boolean;
  releases: boolean;
  aiApis: boolean;
}

export type AgentTaskKind =
  | 'check_connectivity'
  | 'inspect_repo'
  | 'inspect_web_url'
  | 'build_app'
  | 'export_target'
  | 'open_github_pages'
  | 'open_github_release';

export interface AgentTaskItem {
  id: string;
  kind: AgentTaskKind;
  label: string;
  target?: ExportTargetId;
  value?: string;
}

export interface AgentLogEntry {
  id: string;
  time: string;
  level: 'info' | 'success' | 'blocked' | 'error';
  text: string;
}
