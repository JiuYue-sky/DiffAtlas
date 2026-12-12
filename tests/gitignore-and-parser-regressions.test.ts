import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { afterEach, describe, expect, it } from 'vitest';
import { parseCppImports } from '../src/core/cpp-import-parser.js';
import { GitignoreMatcher } from '../src/core/gitignore.js';
import { inspectWorkspaceFiles } from '../src/core/git-workspace.js';
import { ImpactAnalyzer } from '../src/core/impact-analyzer.js';
import { parsePythonImports } from '../src/core/py-import-parser.js';
import { parseSfcImports } from '../src/core/sfc-import-parser.js';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content, 'utf8');
  }
}

function gitCheckIgnore(repoDir: string, relPath: string): boolean {
  try {
    execFileSync('git', ['check-ignore', '-q', relPath], { cwd: repoDir, stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir && fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('v0.2.1 Regressions — Linear Parsers, Enclosing Gitignore & Venv Pruning', () => {
  it('parses large Python multiline literals in O(L) time while preserving exact line numbers and continuations', () => {
    const pyFileSet = new Set(['pkg/alpha.py', 'pkg/beta.py', 'pkg/entry.py']);
    const pyBasenameIndex = new Map<string, string[]>([
      ['alpha', ['pkg/alpha.py']],
      ['beta', ['pkg/beta.py']],
      ['entry', ['pkg/entry.py']],
    ]);

    const dictRow = '        "op_key_abcdef": ("domain", 1, 2, "desc_1234567890"),\n';
    const rowCount = 3_200; // ~190 KB single indented dict block
    const src = [
      'import os',
      'from .alpha import A',
      'def build_schema():',
      '    SCHEMA = {',
      dictRow.repeat(rowCount).trimEnd(),
      '    }',
      '    return SCHEMA',
      '\\',
      'from .beta import (',
      '    B_ONE,',
      '    B_TWO,',
      ')',
      '',
    ].join('\n');

    const t0 = performance.now();
    const edges = parsePythonImports('pkg/entry.py', src, pyFileSet, pyBasenameIndex);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(process.env.CI ? 600 : 300);
    const alphaEdge = edges.find((e) => e.targetFile === 'pkg/alpha.py');
    const betaEdge = edges.find((e) => e.targetFile === 'pkg/beta.py');
    expect(alphaEdge?.line).toBe(2);
    expect(alphaEdge?.confidence).toBe('high');
    // Line 1: import os, 2: alpha, 3: def, 4: SCHEMA={, 5..(4+rowCount): rows,
    // 5+rowCount: }, 6+rowCount: return, 7+rowCount: \, 8+rowCount: from .beta import (
    expect(betaEdge?.line).toBe(8 + rowCount);
    expect(betaEdge?.confidence).toBe('high');
  });

  it('parses C/C++ files with huge single-line string literal tables in O(L) time without breaking inline-comment #include', () => {
    const fileSet = new Set(['include/hdr.hpp', 'src/table.cpp']);
    const hugeLine = 'const char* TBL[] = {' + '"hello_world_12345",'.repeat(5_000) + '};';
    const src = [
      '#include /* inline comment */ "hdr.hpp"',
      hugeLine,
      '#define STR_TABLE "a","b","c","d"',
      '#include "hdr.hpp"',
    ].join('\n');

    const t0 = performance.now();
    const edges = parseCppImports('src/table.cpp', src, fileSet, ['', 'include', 'src']);
    const elapsedMs = performance.now() - t0;

    expect(elapsedMs).toBeLessThan(process.env.CI ? 500 : 200);
    expect(edges.map((e) => ({ target: e.targetFile, line: e.line }))).toEqual([
      { target: 'include/hdr.hpp', line: 1 },
      { target: 'include/hdr.hpp', line: 4 },
    ]);
  });

  it('inherits enclosing Git root and ancestor .gitignore rules when workspacePath is a tracked subdirectory', async () => {
    const repo = makeTempDir('da-enclosing-gi-');
    writeFiles(repo, {
      '.gitignore': [
        'out/',
        '*.tmp.py',
        'tools/rapidocr/site/',
        'tools/rapidocr/site.*/',
        'tools/_pylibs/',
        'packages/web/generated/',
      ].join('\n'),
      'packages/.gitignore': '*.snap.ts\n',
      'tools/main.py': 'from .rapidocr import getwheels\n',
      'tools/rapidocr/getwheels.py': 'VAL = 1\n',
      'tools/rapidocr/site/site_pkg.py': 'X = 1\n',
      'tools/rapidocr/site.bak/old_pkg.py': 'X = 2\n',
      'tools/_pylibs/vendored.py': 'Y = 3\n',
      'tools/scratch.tmp.py': 'Z = 4\n',
      'packages/web/src/app.ts': 'export const ok = true;\n',
      'packages/web/generated/gen.ts': 'export const gen = 1;\n',
      'packages/web/src/ui.snap.ts': 'export const snap = 1;\n',
      // Explicitly opened subproject living INSIDE an ancestor-ignored `out/` directory
      'out/_probe/.gitignore': 'local_ignored/\n',
      'out/_probe/a.mjs': 'export const a = 1;\n',
      'out/_probe/b.mjs': 'import { a } from "./a.mjs"; export const b = a;\n',
      'out/_probe/local_ignored/noise.mjs': 'export const n = 0;\n',
    });
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });

    // 1. Subdirectory `tools/` MUST respect repo root `.gitignore`
    const toolsScan = await inspectWorkspaceFiles(path.join(repo, 'tools'), 20_000, { strictLimit: true });
    const toolPaths = toolsScan.files.map((f) => f.relativePath).sort();
    expect(toolPaths).toEqual(['main.py', 'rapidocr/getwheels.py']);

    // 2. Deeper subdirectory `packages/web/` MUST inherit BOTH repo root and `packages/.gitignore`
    const webScan = await inspectWorkspaceFiles(path.join(repo, 'packages', 'web'), 20_000, { strictLimit: true });
    const webPaths = webScan.files.map((f) => f.relativePath).sort();
    expect(webPaths).toEqual(['src/app.ts']);

    // 3. Subproject explicitly selected INSIDE an ancestor-ignored folder (`out/_probe`) MUST still scan its own files
    const probeReport = await new ImpactAnalyzer().analyzeImpact(path.join(repo, 'out', '_probe'), {
      targetFiles: ['a.mjs'],
    });
    expect(probeReport.totalIndexedCodeFiles).toBe(2);
    expect(probeReport.directImpactedFiles).toEqual(['b.mjs']);
  });

  it('matches real git check-ignore semantics on whitelist rules (!*/), excluded parent dirs, re-included dirs, and platform casing', () => {
    const repo = makeTempDir('da-gi-parity-');
    execFileSync('git', ['init', '-q'], { cwd: repo, stdio: 'ignore' });
    writeFiles(repo, {
      'out/readme.md': '# out\n',
      'out/a.js': '1\n',
      'src/readme.md': '# src\n',
      'src/a.js': '1\n',
      'docs/a.md': '# docs\n',
      'notes.md': '# root\n',
      'OutCase/f.py': 'x = 1\n',
    });

    // Case 1: Whitelist-style `.gitignore`: `*` + `!*/` + `!*.md` + `out/`
    fs.writeFileSync(path.join(repo, '.gitignore'), '*\n!*/\n!*.md\nout/\n', 'utf8');
    const whitelistMatcher = new GitignoreMatcher(repo);
    for (const [rel, isDir] of [
      ['out', true],
      ['out/readme.md', false],
      ['out/a.js', false],
      ['src', true],
      ['src/readme.md', false],
      ['src/a.js', false],
      ['notes.md', false],
    ] as const) {
      expect(whitelistMatcher.isIgnored(rel, isDir), `whitelist:${rel}`).toBe(gitCheckIgnore(repo, rel));
    }

    // Case 2: Excluded parent directory cannot have children re-included by `!*.md`
    fs.writeFileSync(path.join(repo, '.gitignore'), 'out/\n!*.md\n', 'utf8');
    const excludedParentMatcher = new GitignoreMatcher(repo);
    expect(excludedParentMatcher.isIgnored('out', true)).toBe(gitCheckIgnore(repo, 'out'));
    expect(excludedParentMatcher.isIgnored('out/readme.md', false)).toBe(gitCheckIgnore(repo, 'out/readme.md'));
    expect(excludedParentMatcher.isIgnored('notes.md', false)).toBe(gitCheckIgnore(repo, 'notes.md'));

    // Case 3: Re-included directory `docs/\n!docs/` allows descending and indexing `docs/a.md`
    fs.writeFileSync(path.join(repo, '.gitignore'), 'docs/\n!docs/\n', 'utf8');
    const reincludedMatcher = new GitignoreMatcher(repo);
    expect(reincludedMatcher.isIgnored('docs', true)).toBe(gitCheckIgnore(repo, 'docs'));
    expect(reincludedMatcher.isIgnored('docs/a.md', false)).toBe(gitCheckIgnore(repo, 'docs/a.md'));

    // Case 4: Case-insensitive matching on Windows / macOS
    if (process.platform === 'win32' || process.platform === 'darwin') {
      fs.writeFileSync(path.join(repo, '.gitignore'), 'outcase/\n', 'utf8');
      const ciMatcher = new GitignoreMatcher(repo);
      expect(ciMatcher.isIgnored('OutCase', true)).toBe(true);
      expect(ciMatcher.isIgnored('OutCase/f.py', false)).toBe(true);
    }
  });

  it('auto-prunes custom-named Python virtualenvs (.venv-gacha, venv-312) and site-packages without harming legitimate env folders', async () => {
    const ws = makeTempDir('da-venv-custom-');
    writeFiles(ws, {
      '.venv-gacha/pyvenv.cfg': 'home = C:\\Python314\n',
      '.venv-gacha/Lib/site-packages/pkg.py': 'X = 1\n',
      'venv-312/Scripts/activate': '# activate\n',
      'venv-312/lib/mod.py': 'Y = 2\n',
      'my-venv/pyvenv.cfg': 'home = /usr/bin\n',
      'my-venv/lib/mod.py': 'M = 2\n',
      'env_prod/bin/activate': '# activate\n',
      'env_prod/lib/mod.py': 'Z = 3\n',
      'custom_py/Lib/site-packages/third_party.py': 'W = 4\n',
      // Legitimate app source directories MUST be preserved!
      'src/env/config.ts': 'export const ENV = 1;\n',
      'env-config/settings.ts': 'export const SETTINGS = 2;\n',
      'environment/runtime.ts': 'export const RT = 3;\n',
    });

    const summary = await inspectWorkspaceFiles(ws, 20_000, { strictLimit: true });
    const paths = summary.files.map((f) => f.relativePath).sort();
    expect(paths).toEqual(['env-config/settings.ts', 'environment/runtime.ts', 'src/env/config.ts']);
  });

  it('avoids regex backtracking on unclosed Python suite headers and large Vue/TS blank-line templates', () => {
    // 1. Python `if` / `except` containing a 100 KB masked string with no trailing `:`
    const pyNoColon = 'if (\n    """' + 'a'.repeat(100_000) + '"""\n    and cond\n';
    const tPy0 = performance.now();
    parsePythonImports('pkg/broken.py', pyNoColon, new Set(['pkg/broken.py']), new Map());
    expect(performance.now() - tPy0).toBeLessThan(process.env.CI ? 400 : 200);

    // 2. Large Vue SFC (15,000-line template blanked to spaces+newlines before `<script setup>`)
    const largeVue =
      '<template>\n' +
      '  <div class="row">cell</div>\n'.repeat(15_000) +
      '</template>\n<script setup lang="ts">\nimport { helper } from "./helper.js";\n</script>\n';
    const tVue0 = performance.now();
    const vueEdges = parseSfcImports(
      'src/BigView.vue',
      largeVue,
      new Set(['src/BigView.vue', 'src/helper.ts']),
      { baseUrlRel: null, paths: [] },
    );
    expect(performance.now() - tVue0).toBeLessThan(process.env.CI ? 500 : 200);
    expect(vueEdges).toHaveLength(1);
    expect(vueEdges[0]).toMatchObject({ targetFile: 'src/helper.ts', line: 15_004, confidence: 'high' });
  });
});
