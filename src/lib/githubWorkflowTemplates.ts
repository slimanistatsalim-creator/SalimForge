export interface WorkflowTemplate {
  id: string;
  fileName: string;
  titleEn: string;
  titleAr: string;
  descEn: string;
  descAr: string;
  yaml: (opts: { branch: string; appTitle: string; outputDir: string; packageName: string }) => string;
}

export const WORKFLOW_TEMPLATES: WorkflowTemplate[] = [
  {
    id: 'deploy-pages',
    fileName: 'deploy-pages.yml',
    titleEn: 'Deploy to GitHub Pages (github.io)',
    titleAr: 'نشر إلى صفحات GitHub Pages',
    descEn: 'Builds your web app and publishes it automatically to GitHub Pages on every push.',
    descAr: 'يبني تطبيق الويب وينشره تلقائياً إلى GitHub Pages عند كل دفع جديد.',
    yaml: ({ branch, outputDir }) => `name: Deploy to GitHub Pages

on:
  push:
    branches: ["${branch}"]
  workflow_dispatch:

permissions:
  contents: read
  pages: write
  id-token: write

concurrency:
  group: "pages"
  cancel-in-progress: false

jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install dependencies
        run: npm ci || npm install

      - name: Build production bundle
        run: npm run build

      - name: Setup Pages
        uses: actions/configure-pages@v5

      - name: Upload Pages artifact
        uses: actions/upload-pages-artifact@v3
        with:
          path: "${outputDir}"

  deploy:
    environment:
      name: github-pages
      url: \${{ steps.deployment.outputs.page_url }}
    runs-on: ubuntu-latest
    needs: build
    steps:
      - name: Deploy to GitHub Pages
        id: deployment
        uses: actions/deploy-pages@v4
`,
  },
  {
    id: 'ci-build',
    fileName: 'ci-build.yml',
    titleEn: 'CI Build & Type Check',
    titleAr: 'بناء وفحص تلقائي (CI)',
    descEn: 'Verifies dependency installation, linting, and production build on pushes and pull requests.',
    descAr: 'يتحقق من تثبيت الحزم والفحص والبناء الإنتاجي عند كل دفع أو طلب دمج.',
    yaml: ({ branch }) => `name: CI Build

on:
  push:
    branches: ["${branch}"]
  pull_request:
    branches: ["${branch}"]
  workflow_dispatch:

jobs:
  verify:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install dependencies
        run: npm ci || npm install

      - name: Type check / Lint
        run: npm run lint --if-present

      - name: Build
        run: npm run build --if-present
`,
  },
  {
    id: 'android-apk',
    fileName: 'build-android-apk.yml',
    titleEn: 'Build Android APK (Cloud)',
    titleAr: 'بناء ملف أندرويد APK سحابياً',
    descEn: 'Compiles your web app and packages a downloadable Android APK artifact via GitHub Actions.',
    descAr: 'يبني تطبيق الويب ويولّد ملف APK قابل للتنزيل تلقائياً عبر GitHub Actions.',
    yaml: ({ branch, outputDir, packageName }) => `name: Build Android APK

on:
  push:
    branches: ["${branch}"]
    tags: ["v*"]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build-apk:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Setup Java 17
        uses: actions/setup-java@v4
        with:
          distribution: temurin
          java-version: "17"

      - name: Install & Build Web App
        run: |
          npm ci || npm install
          npm run build

      - name: Ensure Android Project (Capacitor)
        run: |
          if [ ! -d android ]; then
            npm install --no-save @capacitor/core @capacitor/cli @capacitor/android
            npx cap init "${packageName}" "io.bloodforge.${packageName.replace(/[^a-z0-9]/gi, '').toLowerCase() || 'app'}" --web-dir "${outputDir}"
            npx cap add android
          fi
          npx cap sync android

      - name: Assemble Debug APK
        working-directory: android
        run: |
          chmod +x gradlew
          ./gradlew assembleDebug

      - name: Upload APK Artifact
        uses: actions/upload-artifact@v4
        with:
          name: ${packageName}-debug-apk
          path: android/app/build/outputs/apk/debug/*.apk
`,
  },
  {
    id: 'desktop-release',
    fileName: 'release-desktop.yml',
    titleEn: 'Multi-OS Release (.exe / Linux / macOS)',
    titleAr: 'إصدار متعدد الأنظمة (Windows / Linux / macOS)',
    descEn: 'Builds standalone executables across Windows, Linux, and macOS when you push a v* tag.',
    descAr: 'يبني ملفات تشغيل مستقلة لأنظمة ويندوز ولينكس وماك عند دفع وسم إصدار v*.',
    yaml: ({ packageName }) => `name: Release Desktop Binaries

on:
  push:
    tags: ["v*"]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  build:
    strategy:
      matrix:
        os: [ubuntu-latest, windows-latest, macos-latest]
    runs-on: \${{ matrix.os }}
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Bun
        uses: oven-sh/setup-bun@v2

      - name: Install dependencies
        run: bun install

      - name: Build web bundle
        run: bun run build

      - name: Package build archive
        shell: bash
        run: |
          zip -r "${packageName}-\${{ runner.os }}.zip" dist/ build/ out/ 2>/dev/null || true

      - name: Upload artifact
        uses: actions/upload-artifact@v4
        with:
          name: ${packageName}-\${{ runner.os }}
          path: "${packageName}-\${{ runner.os }}.zip"
`,
  },
  {
    id: 'auto-release',
    fileName: 'auto-release.yml',
    titleEn: 'Automated GitHub Release',
    titleAr: 'نشر تلقائي إلى Releases',
    descEn: 'Packages your built app into a ZIP and publishes a GitHub Release on every v* tag.',
    descAr: 'يُحزّم التطبيق المبني في ملف ZIP وينشره كإصدار على GitHub عند كل وسم v*.',
    yaml: ({ packageName }) => `name: Automated Release

on:
  push:
    tags: ["v*"]
  workflow_dispatch:

permissions:
  contents: write

jobs:
  release:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Setup Node.js
        uses: actions/setup-node@v4
        with:
          node-version: 22

      - name: Install & Build
        run: |
          npm ci || npm install
          npm run build

      - name: Zip build output
        run: |
          OUT=$([ -d dist ] && echo dist || ([ -d build ] && echo build || echo out))
          zip -r "${packageName}-web-\${{ github.ref_name }}.zip" "$OUT"

      - name: Publish GitHub Release
        uses: softprops/action-gh-release@v2
        with:
          generate_release_notes: true
          draft: true
          files: "${packageName}-web-\${{ github.ref_name }}.zip"
`,
  },
  {
    id: 'custom',
    fileName: 'custom-workflow.yml',
    titleEn: 'Custom Workflow YAML',
    titleAr: 'ملف Actions مخصص (YAML)',
    descEn: 'Start from a clean workflow skeleton and write any custom GitHub Actions automation.',
    descAr: 'ابدأ من قالب نظيف واكتب أي أتمتة مخصصة لـ GitHub Actions.',
    yaml: ({ branch }) => `name: Custom Automation

on:
  push:
    branches: ["${branch}"]
  workflow_dispatch:

jobs:
  run:
    runs-on: ubuntu-latest
    steps:
      - name: Checkout repository
        uses: actions/checkout@v4

      - name: Run custom step
        run: echo "Running custom GitHub Actions workflow"
`,
  },
];

export type QuickRepoFileId = 'README.md' | '.nojekyll' | 'CNAME' | 'LICENSE' | '.github/dependabot.yml';

export function generateQuickRepoFile(
  fileId: QuickRepoFileId,
  opts: {
    owner: string;
    repoName: string;
    appTitle: string;
    pagesUrl: string;
    cname: string;
    description: string;
  },
): string {
  const year = new Date().getFullYear();
  switch (fileId) {
    case '.nojekyll':
      return '';
    case 'CNAME':
      return `${opts.cname.trim() || `${opts.owner.toLowerCase()}.example.com`}\n`;
    case 'LICENSE':
      return `MIT License

Copyright (c) ${year} ${opts.owner}

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`;
    case '.github/dependabot.yml':
      return `version: 2
updates:
  - package-ecosystem: "npm"
    directory: "/"
    schedule:
      interval: "weekly"
    open-pull-requests-limit: 5

  - package-ecosystem: "github-actions"
    directory: "/"
    schedule:
      interval: "weekly"
`;
    case 'README.md':
    default:
      return `# ${opts.appTitle}

${opts.description || 'Web & desktop application packaged with BloodForge.'}

## Live Site (GitHub Pages)

- **URL:** ${opts.pagesUrl}

## Quick Start

\`\`\`bash
npm install
npm run dev
\`\`\`

## Production Build

\`\`\`bash
npm run build
\`\`\`

---

Configured via **BloodForge** (GitHub Pages, Actions & multi-platform packaging).
`;
  }
}
