import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, it } from 'vitest';
import { ImpactAnalyzer, formatImpactReportMarkdown } from '../src/core/impact-analyzer.js';
import { getUiStrings } from '../src/ui/i18n.js';

const zh = getUiStrings('zh-CN');
const en = getUiStrings('en');

it('localizes both analyzer drift branches from the same report and keeps the English report intact', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'da-notices-'));
  try {
    const files = ['alpha/a.ts', 'beta/b.ts', 'delta/d.ts', '模块/c.ts'];
    for (const file of files) {
      fs.mkdirSync(path.dirname(path.join(root, file)), { recursive: true });
      fs.writeFileSync(path.join(root, file), 'export const value = 1;');
    }
    const analyzer = new ImpactAnalyzer();
    for (const threshold of [3, 10]) {
      const report = await analyzer.analyzeImpact(root, { targetFiles: files, driftThresholdFiles: threshold });
      const notice = report.scopeDriftWarning!;
      expect(notice).toContain(threshold === 3 ? 'Scope drift notice:' : 'Cross-module drift notice:');
      expect(en.notice(notice)).toBe(notice);
      expect(formatImpactReportMarkdown(report)).toContain(notice);
      expect(zh.notice(notice)).toContain(threshold === 3 ? '4 个文件' : '模块');
      expect(zh.notice(notice)).toContain(threshold === 3 ? '阈值为 3' : '4 个顶层目录');
      expect(en.notice(notice)).toBe(notice);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

it('localizes plugin notices while preserving diagnostic codes, paths and unknown host text', () => {
  const error = 'Error: [ERR_WORKSPACE_NOT_FOUND] Workspace directory does not exist: D:/路径/$1';
  expect(zh.notice(error)).toBe('[ERR_WORKSPACE_NOT_FOUND] 工作区目录不存在：D:/路径/$1');
  expect(en.notice(error)).toBe(error);
  expect(zh.notice('Git status unavailable (fatal: locked); degraded to filesystem-only workspace scan.')).toContain('fatal: locked');
  expect(zh.notice('Workspace already matches the selected checkpoint.')).toContain('检查点');
  expect(zh.notice('Dynamic import() expression cannot be statically resolved — verify manually.')).toContain('手动');
  expect(zh.diffPreview('[Binary file — 100 bytes; unified text diff unavailable]')).toContain('二进制文件');
  const diff = '+++ b/a.txt\n+[File deleted from working tree: a.txt]';
  expect(zh.diffPreview(diff)).toBe(diff);
  expect(zh.notice('external: retry later')).toBe('external: retry later');
});
