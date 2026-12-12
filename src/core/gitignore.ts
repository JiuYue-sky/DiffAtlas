import fs from 'node:fs';
import path from 'node:path';
import { toPosixPath } from '../kit/path-guard.js';

/** Directories always excluded from workspace scanning regardless of nesting depth */
export const DEFAULT_IGNORED_DIRS = new Set([
  '.git',
  '.agents',
  '.agent',
  '_agents',
  '_agent',
  'node_modules',
  'site-packages',
  '__pycache__',
  '.pytest_cache',
  '.mypy_cache',
  '.ruff_cache',
  '.venv',
  '.tox',
  '.next',
  '.nuxt',
  '.turbo',
  '.tmp-cleanroom',
  '.idea',
  '.vscode',
]);

/** Build artifact dirs skipped by default unless located inside application source folders (`src/`, `lib/`, `app/`) */
const DEFAULT_BUILD_OUTPUT_DIRS = new Set(['dist', 'build', 'coverage', '.gradle', 'cmake-build-debug', 'cmake-build-release']);

/**
 * Candidate names checked for a real Python virtualenv (`pyvenv.cfg`, `bin/activate`, or `Scripts/activate`).
 * Matches `venv`, `env`, `.venv-gacha`, `venv-312`, `my-venv`, `env_prod`, `virtualenv`, etc., while never skipping
 * ordinary source folders like `src/env/`, `env-config/`, or `environment/`.
 */
const CONDITIONAL_VENV_DIR_RE = /^(?:\.?(?:venv|virtualenv|env)(?:$|[-_.\d])|.*[-_.](?:venv|virtualenv)(?:$|[-_.\d]))/i;

/** Rust/Maven `target/` and .NET `obj/`/`bin/` only skipped when confirmed build artifact folders */
const CONDITIONAL_BUILD_DIR_NAMES = new Set(['target', 'obj', 'bin']);

const SOURCE_CONTAINER_SEGMENTS = new Set(['src', 'lib', 'app', 'source', 'core']);
const CASE_INSENSITIVE_FS = process.platform === 'win32' || process.platform === 'darwin';

export interface EnclosingGitRootInfo {
  gitTopLevel: string;
  /** POSIX prefix from `gitTopLevel` to workspace root ending in `/`, or `""` when at repo root */
  gitSubPrefix: string;
}

/**
 * Pure filesystem upward walk (~0.03ms, ZERO child processes) to locate enclosing `.git` root
 * and compute monorepo subdirectory prefix (`gitSubPrefix`).
 */
export function findEnclosingGitRootSync(canonicalWorkspaceRoot: string): EnclosingGitRootInfo | null {
  let realWs = canonicalWorkspaceRoot;
  try {
    realWs = fs.realpathSync.native(canonicalWorkspaceRoot);
  } catch {
    realWs = canonicalWorkspaceRoot;
  }
  let cursor = realWs;
  while (true) {
    if (fs.existsSync(path.join(cursor, '.git'))) {
      let realTop = cursor;
      try {
        realTop = fs.realpathSync.native(cursor);
      } catch {
        realTop = cursor;
      }
      const rel = toPosixPath(path.relative(realTop, realWs));
      const escaped = rel === '..' || rel.startsWith('../');
      const gitSubPrefix = rel && !escaped ? `${rel.replace(/\/+$/, '')}/` : '';
      return { gitTopLevel: realTop, gitSubPrefix };
    }
    const parent = path.dirname(cursor);
    if (parent === cursor) return null;
    cursor = parent;
  }
}

interface GitignoreRule {
  /** Base POSIX directory prefix where this rule was defined (`""` for rule root) */
  basePrefix: string;
  /** Pre-computed prefix + `/` (lowercased on case-insensitive OSes) for fast ancestor scoping */
  basePrefixWithSlash: string;
  negated: boolean;
  dirOnly: boolean;
  regex: RegExp;
}

function escapeRegexChar(ch: string): string {
  return /[.+^${}()|[\]\\]/.test(ch) ? `\\${ch}` : ch;
}

const MAX_GITIGNORE_LINE_LEN = 512;
const MAX_GITIGNORE_RULES = 2_000;

function globToRegexSource(rawPattern: string): string {
  // Collapse redundant `**/**/` and `***` sequences to neutralize catastrophic ReDoS backtracking on untrusted repos!
  const pattern = rawPattern.replace(/(?:\*\*\/)+/g, '**/').replace(/\*{3,}/g, '**');
  let out = '';
  for (let i = 0; i < pattern.length; i++) {
    const ch = pattern[i]!;
    if (ch === '\\' && i + 1 < pattern.length) {
      out += escapeRegexChar(pattern[i + 1]!);
      i++;
      continue;
    }
    if (ch === '[') {
      const closeIdx = pattern.indexOf(']', i + 1);
      if (closeIdx > i + 1) {
        let inner = pattern.slice(i + 1, closeIdx);
        if (inner.startsWith('!')) {
          inner = `^${inner.slice(1)}`;
        }
        out += `[${inner}]`;
        i = closeIdx;
        continue;
      }
    }
    if (ch === '*') {
      if (pattern[i + 1] === '*') {
        if (pattern[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
    } else if (ch === '?') {
      out += '[^/]';
    } else {
      out += escapeRegexChar(ch);
    }
  }
  return out;
}

function compileGitignoreLine(rawLine: string, basePrefix = ''): GitignoreRule | null {
  const trimmed = rawLine.replace(/^\uFEFF/, '').trim();
  if (!trimmed || trimmed.startsWith('#') || trimmed.length > MAX_GITIGNORE_LINE_LEN) return null;

  let line = trimmed;
  let negated = false;
  if (line.startsWith('!')) {
    negated = true;
    line = line.slice(1);
  }
  if (!line) return null;

  const dirOnly = line.endsWith('/');
  if (dirOnly) {
    line = line.slice(0, -1);
  }

  const anchored = line.startsWith('/') || line.includes('/');
  if (line.startsWith('/')) {
    line = line.slice(1);
  }
  if (!line) return null;

  const body = globToRegexSource(line);
  // Reject pathological patterns with too many nested `.*` wildcards (ReDoS protection)
  if ((body.match(/\.\*/g) ?? []).length > 6) return null;

  const exactPattern = anchored ? `^${body}$` : `(?:^|/)${body}$`;
  const normalizedBase = basePrefix ? (CASE_INSENSITIVE_FS ? `${basePrefix.toLowerCase()}/` : `${basePrefix}/`) : '';

  try {
    return {
      basePrefix,
      basePrefixWithSlash: normalizedBase,
      negated,
      dirOnly,
      regex: new RegExp(exactPattern, CASE_INSENSITIVE_FS ? 'i' : ''),
    };
  } catch {
    // Skip malformed regex character classes like `[z-a]` without aborting remaining rules!
    return null;
  }
}

function isPythonVirtualEnvDir(dirAbs: string): boolean {
  try {
    return (
      fs.existsSync(path.join(dirAbs, 'pyvenv.cfg')) ||
      fs.existsSync(path.join(dirAbs, 'bin', 'activate')) ||
      fs.existsSync(path.join(dirAbs, 'Scripts', 'activate'))
    );
  } catch {
    return false;
  }
}

function isConfirmedCompiledArtifactDir(dirAbs: string, dirName: string): boolean {
  try {
    if (dirName === 'target') {
      return (
        fs.existsSync(path.join(dirAbs, 'CACHEDIR.TAG')) ||
        fs.existsSync(path.join(dirAbs, 'debug')) ||
        fs.existsSync(path.join(dirAbs, 'release')) ||
        fs.existsSync(path.join(dirAbs, 'classes'))
      );
    }
    if (dirName === 'obj') {
      return (
        fs.existsSync(path.join(dirAbs, 'Debug')) ||
        fs.existsSync(path.join(dirAbs, 'Release')) ||
        fs.existsSync(path.join(dirAbs, 'project.assets.json'))
      );
    }
    if (dirName === 'bin') {
      // Only treat `bin/` as an MSBuild .NET output dir when BOTH `Debug`/`Release` AND a sibling `obj/` dir exist
      // (guarantees Node/Go/Unix `bin/` CLI script folders are NEVER falsely ignored!)
      const hasDotnetConfig =
        fs.existsSync(path.join(dirAbs, 'Debug')) || fs.existsSync(path.join(dirAbs, 'Release'));
      const siblingObj = path.join(path.dirname(dirAbs), 'obj');
      return hasDotnetConfig && fs.existsSync(siblingObj);
    }
    return false;
  } catch {
    return false;
  }
}

function readRulesFromFile(filePath: string, basePrefix: string, target: GitignoreRule[]): void {
  if (!fs.existsSync(filePath)) return;
  try {
    const content = fs.readFileSync(filePath, 'utf8').replace(/^\uFEFF/, '');
    for (const line of content.split(/\r?\n/)) {
      if (target.length >= MAX_GITIGNORE_RULES) break;
      const rule = compileGitignoreLine(line, basePrefix);
      if (rule) target.push(rule);
    }
  } catch {
    // Ignore unreadable .gitignore
  }
}

function evalSinglePathAgainstRules(
  repoRelPath: string,
  isDirectory: boolean,
  rules: readonly GitignoreRule[],
): boolean {
  const cmpPath = CASE_INSENSITIVE_FS ? repoRelPath.toLowerCase() : repoRelPath;
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly && !isDirectory) continue;
    let target = repoRelPath;
    if (rule.basePrefixWithSlash) {
      if (!cmpPath.startsWith(rule.basePrefixWithSlash)) continue;
      target = repoRelPath.slice(rule.basePrefixWithSlash.length);
    }
    if (rule.regex.test(target)) {
      ignored = !rule.negated;
    }
  }
  return ignored;
}

/**
 * Lightweight zero-dependency `.gitignore` matcher for workspace tree & dependency scanning.
 * Supports enclosing Git repo `.gitignore` & ancestor `.gitignore` files for subproject workspaces,
 * `.git/info/exclude`, nested subdirectory `.gitignore` files, UTF-8 BOM files, POSIX character
 * classes (`*.py[cod]`), git-faithful whitelist/negation semantics, and safe virtualenv detection.
 */
export class GitignoreMatcher {
  private readonly workspaceRoot: string;
  /** Non-empty (`"packages/web/"`) only when inheriting ancestor `.gitignore` rules from an enclosing Git repo */
  private readonly gitSubPrefix: string;
  private readonly rules: GitignoreRule[] = [];
  private readonly loadedIgnoreDirs = new Set<string>();
  private readonly dirIgnoreCache = new Map<string, boolean>();
  private readonly venvDirCache = new Map<string, boolean>();
  private readonly buildDirCache = new Map<string, boolean>();

  constructor(workspaceRoot: string, enclosingGit?: EnclosingGitRootInfo | null) {
    this.workspaceRoot = workspaceRoot;
    const gitCtx = enclosingGit === undefined ? findEnclosingGitRootSync(workspaceRoot) : enclosingGit;
    const subPrefixClean = gitCtx?.gitSubPrefix ? gitCtx.gitSubPrefix.replace(/^\/+|\/+$/g, '') : '';

    let inheritedSubPrefix = '';
    if (gitCtx && subPrefixClean) {
      const ancestorRules: GitignoreRule[] = [];
      readRulesFromFile(path.join(gitCtx.gitTopLevel, '.git', 'info', 'exclude'), '', ancestorRules);
      readRulesFromFile(path.join(gitCtx.gitTopLevel, '.gitignore'), '', ancestorRules);

      const subSegments = subPrefixClean.split('/');
      let workspaceExcludedByAncestor = false;
      for (let i = 0; i < subSegments.length; i++) {
        const ancPath = subSegments.slice(0, i + 1).join('/');
        if (evalSinglePathAgainstRules(ancPath, true, ancestorRules)) {
          // User explicitly selected a workspace inside an ignored directory (e.g. `out/_probe`):
          // do NOT inherit enclosing rules that exclude the selected workspace itself.
          workspaceExcludedByAncestor = true;
          break;
        }
        if (i < subSegments.length - 1) {
          readRulesFromFile(path.join(gitCtx.gitTopLevel, ancPath, '.gitignore'), ancPath, ancestorRules);
        }
      }

      if (!workspaceExcludedByAncestor) {
        inheritedSubPrefix = `${subPrefixClean}/`;
        this.rules.push(...ancestorRules);
        this.loadIgnoreFile(path.join(workspaceRoot, '.gitignore'), subPrefixClean);
      }
    }

    this.gitSubPrefix = inheritedSubPrefix;
    if (!this.gitSubPrefix) {
      this.loadIgnoreFile(path.join(workspaceRoot, '.git', 'info', 'exclude'), '');
      this.loadIgnoreFile(path.join(workspaceRoot, '.gitignore'), '');
    }
    this.loadedIgnoreDirs.add('');
  }

  private loadIgnoreFile(filePath: string, basePrefix: string): void {
    const prevLen = this.rules.length;
    readRulesFromFile(filePath, basePrefix, this.rules);
    if (this.rules.length !== prevLen) {
      this.dirIgnoreCache.clear();
    }
  }

  /**
   * Loads a nested `<dirRelPosix>/.gitignore` file on demand while walking subdirectories.
   */
  public loadNestedGitignore(dirRelPosix: string): void {
    const clean = dirRelPosix.replace(/^\/+|\/+$/g, '');
    if (!clean || this.loadedIgnoreDirs.has(clean)) return;
    this.loadedIgnoreDirs.add(clean);
    const ruleBase = this.gitSubPrefix ? `${this.gitSubPrefix}${clean}` : clean;
    this.loadIgnoreFile(path.join(this.workspaceRoot, clean, '.gitignore'), ruleBase);
  }

  private isConfirmedVenvDir(dirRelPosix: string): boolean {
    const cached = this.venvDirCache.get(dirRelPosix);
    if (cached !== undefined) return cached;
    const result = isPythonVirtualEnvDir(path.join(this.workspaceRoot, dirRelPosix));
    this.venvDirCache.set(dirRelPosix, result);
    return result;
  }

  private isConfirmedBuildArtifactDir(dirRelPosix: string, seg: string): boolean {
    const cached = this.buildDirCache.get(dirRelPosix);
    if (cached !== undefined) return cached;
    const result = isConfirmedCompiledArtifactDir(path.join(this.workspaceRoot, dirRelPosix), seg);
    this.buildDirCache.set(dirRelPosix, result);
    return result;
  }

  private isDirIgnoredByRules(cleanDirRel: string): boolean {
    const repoDir = this.gitSubPrefix ? `${this.gitSubPrefix}${cleanDirRel}` : cleanDirRel;
    const cached = this.dirIgnoreCache.get(repoDir);
    if (cached !== undefined) return cached;
    const result = evalSinglePathAgainstRules(repoDir, true, this.rules);
    this.dirIgnoreCache.set(repoDir, result);
    return result;
  }

  public isIgnored(relPosixPath: string, isDirectory: boolean): boolean {
    const clean = relPosixPath.replace(/^\/+|\/+$/g, '');
    if (!clean) return false;
    const segments = clean.split('/');
    // Only directory segments (all segments if `isDirectory`, or ancestor segments if regular file)
    const dirSegmentCount = isDirectory ? segments.length : segments.length - 1;

    for (let i = 0; i < dirSegmentCount; i++) {
      const seg = segments[i]!;
      const segLower = CASE_INSENSITIVE_FS ? seg.toLowerCase() : seg;
      if (DEFAULT_IGNORED_DIRS.has(segLower)) return true;
      if (DEFAULT_BUILD_OUTPUT_DIRS.has(segLower)) {
        const insideSourceContainer = segments.slice(0, i).some((anc) => SOURCE_CONTAINER_SEGMENTS.has(anc.toLowerCase()));
        if (!insideSourceContainer) return true;
      }
      if (CONDITIONAL_VENV_DIR_RE.test(seg)) {
        const dirRel = segments.slice(0, i + 1).join('/');
        if (this.isConfirmedVenvDir(dirRel)) return true;
      }
      if (CONDITIONAL_BUILD_DIR_NAMES.has(segLower)) {
        const insideSourceContainer = segments.slice(0, i).some((anc) => SOURCE_CONTAINER_SEGMENTS.has(anc.toLowerCase()));
        if (!insideSourceContainer) {
          const dirRel = segments.slice(0, i + 1).join('/');
          if (this.isConfirmedBuildArtifactDir(dirRel, segLower)) return true;
        }
      }
    }

    if (this.rules.length === 0) return false;

    // Gitignore(5) invariant: once any parent directory is excluded, descendants cannot be re-included by `!` rules.
    let ancPrefix = '';
    for (let i = 0; i < dirSegmentCount; i++) {
      ancPrefix = i === 0 ? segments[0]! : `${ancPrefix}/${segments[i]!}`;
      if (this.isDirIgnoredByRules(ancPrefix)) return true;
    }

    if (isDirectory) return false;

    const repoRel = this.gitSubPrefix ? `${this.gitSubPrefix}${clean}` : clean;
    return evalSinglePathAgainstRules(repoRel, false, this.rules);
  }
}
