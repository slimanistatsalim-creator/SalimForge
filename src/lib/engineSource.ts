import type { GeneratedFile } from '../types';

export const BLOODFORGE_ENGINE_FILES: GeneratedFile[] = [
  {
    path: 'package.blood',
    kind: 'blood',
    summary: 'BloodForge CLI manifest & capabilities',
    content: `// BloodForge — GitHub-to-Windows Desktop Converter written in Blood
Package {
  name: "bloodforge"
  version: "1.0.0"
  entry: "bloodforge.main"
  target: "x86_64-pc-windows-msvc"
  description: "Convert public GitHub repositories into capability-scoped Blood Windows desktop apps."
  license: "MIT"
  deps: [
    Dep { name: "ui", caps: [.Fs, .Clipboard] }
    Dep { name: "github_api", caps: [.Net] }
    Dep { name: "archive", caps: [.Fs] }
  ]
}
`,
  },
  {
    path: 'src/main.blood',
    kind: 'blood',
    summary: 'BloodForge native application entrypoint',
    content: `namespace bloodforge

import bloodforge.github
import bloodforge.analyzer
import bloodforge.packager

pub fn run_conversion(repo_url: str, out_dir: str) -> str
  needs { std.sys.Net, std.sys.Fs, std.sys.Stdio }
  fails { bloodforge.github.ApiError, std.sys.IoError }
{
  let target = bloodforge.github.parse_url(repo_url)?
  let meta = bloodforge.github.fetch_repo(target)?
  let files = bloodforge.github.fetch_root_tree(target)?

  let plan = bloodforge.analyzer.infer_plan(meta, files)
  let bundle_path = bloodforge.packager.emit_windows_project(meta, plan, out_dir)?

  std.sys.Stdio.write_out("Generated Windows project: " + bundle_path + "\\n")?
  bundle_path
}

pub fn main() needs { std.sys.Net, std.sys.Fs, std.sys.Stdio } fails { bloodforge.github.ApiError, std.sys.IoError } {
  let window = ui.window {
    title: "BloodForge",
    width: 1280,
    height: 820,
    min_width: 960,
    min_height: 640,
    root: ui.column {
      ui.text("BloodForge — GitHub to Windows Desktop Converter")
      ui.button("Convert Repository") {
        let _path = run_conversion("https://github.com/anomalyco/blood", "dist/blood-win")?
      }
    },
  }
  ui.run(window)?
}
`,
  },
  {
    path: 'src/github_client.blood',
    kind: 'blood',
    summary: 'Capability-scoped GitHub REST client',
    content: `namespace bloodforge.github

pub enum ApiError {
  InvalidUrl(str),
  NotFound(str),
  RateLimited,
  NetworkFailure(str),
}

pub struct RepoTarget {
  owner: str,
  name: str,
}

pub struct RepoMeta {
  full_name: str,
  description: str,
  default_branch: str,
  primary_language: str,
  stars: i32,
  license: str,
}

pub fn parse_url(raw: str) -> RepoTarget fails { ApiError } {
  let clean = raw.trim().strip_prefix("https://github.com/")
    ?? fail ApiError.InvalidUrl(raw)
  let parts = clean.split("/")
  if parts.len() < 2 {
    fail ApiError.InvalidUrl(raw)
  }
  RepoTarget { owner: parts[0], name: parts[1].strip_suffix(".git") }
}

pub fn fetch_repo(target: RepoTarget) -> RepoMeta needs { std.sys.Net } fails { ApiError } {
  let url = "https://api.github.com/repos/" + target.owner + "/" + target.name
  let resp = std.sys.Net.get(url) ?? fail ApiError.NetworkFailure(url)
  match resp.status {
    200 => parse_repo_json(resp.body),
    404 => fail ApiError.NotFound(target.owner + "/" + target.name),
    429 => fail ApiError.RateLimited,
    _   => fail ApiError.NetworkFailure("HTTP " + resp.status.to_string()),
  }
}

pub fn fetch_root_tree(target: RepoTarget) -> [str] needs { std.sys.Net } fails { ApiError } {
  let url = "https://api.github.com/repos/" + target.owner + "/" + target.name + "/contents"
  let resp = std.sys.Net.get(url) ?? fail ApiError.NetworkFailure(url)
  if resp.status != 200 {
    fail ApiError.NetworkFailure(url)
  }
  extract_entry_names(resp.body)
}
`,
  },
  {
    path: 'src/analyzer.blood',
    kind: 'blood',
    summary: 'Stack & least-privilege capability inference',
    content: `namespace bloodforge.analyzer

import bloodforge.github

pub enum Strategy {
  NativeUi,
  WebViewBundle,
  ProcessSupervisor,
}

pub struct ConversionPlan {
  strategy: Strategy,
  caps: [str],
  entry_hint: str,
  build_cmd: str,
}

pub fn infer_plan(meta: bloodforge.github.RepoMeta, root_files: [str]) -> ConversionPlan {
  if root_files.contains("package.blood") {
    return ConversionPlan {
      strategy: Strategy.NativeUi,
      caps: [".Fs", ".Stdio"],
      entry_hint: "package.blood",
      build_cmd: "blood build --target x86_64-pc-windows-msvc --release",
    }
  }
  if root_files.contains("package.json") && root_files.contains("index.html") {
    return ConversionPlan {
      strategy: Strategy.WebViewBundle,
      caps: [".Fs", ".Net", ".Clipboard"],
      entry_hint: "index.html",
      build_cmd: "npm run build",
    }
  }
  if root_files.contains("Cargo.toml") {
    return ConversionPlan {
      strategy: Strategy.ProcessSupervisor,
      caps: [".Fs", ".Proc", ".Stdio"],
      entry_hint: "Cargo.toml",
      build_cmd: "cargo build --release --target x86_64-pc-windows-msvc",
    }
  }
  ConversionPlan {
    strategy: Strategy.NativeUi,
    caps: [".Fs", ".Net", ".Stdio"],
    entry_hint: meta.default_branch,
    build_cmd: "blood check && blood build --target x86_64-pc-windows-msvc",
  }
}
`,
  },
  {
    path: 'src/packager.blood',
    kind: 'blood',
    summary: 'Win32 manifest, NSIS, and Blood emitter',
    content: `namespace bloodforge.packager

import bloodforge.github
import bloodforge.analyzer

pub fn emit_windows_project(
  meta: bloodforge.github.RepoMeta,
  plan: bloodforge.analyzer.ConversionPlan,
  out_dir: str
) -> str needs { std.sys.Fs } fails { std.sys.IoError } {
  std.sys.Fs.mkdir_all(out_dir + "/src")?
  std.sys.Fs.mkdir_all(out_dir + "/windows")?
  std.sys.Fs.mkdir_all(out_dir + "/scripts")?

  let manifest = render_package_blood(meta, plan)
  std.sys.Fs.write(out_dir + "/package.blood", manifest)?

  let entrypoint = render_main_blood(meta, plan)
  std.sys.Fs.write(out_dir + "/src/main.blood", entrypoint)?

  let win_manifest = render_win32_manifest(meta)
  std.sys.Fs.write(out_dir + "/windows/app.manifest", win_manifest)?

  let ps_script = render_build_ps1(meta, plan)
  std.sys.Fs.write(out_dir + "/scripts/build-windows.ps1", ps_script)?

  out_dir
}
`,
  },
];
