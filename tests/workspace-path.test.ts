import { describe, expect, it } from 'vitest';
import { getUiStrings } from '../src/ui/i18n.js';
import { isSameWorkspacePath, normalizeWorkspacePathForCompare } from '../src/ui/workspace-path.js';

describe('workspace path comparison for in-place reload', () => {
  it('treats Windows separator, case and trailing-slash variants as the same workspace', () => {
    for (const typed of ['D:/Repo', 'D:\\Repo', 'd:\\repo\\', '  D:/Repo/  ', 'D:\\\\Repo']) {
      expect(isSameWorkspacePath(typed, 'D:/Repo')).toBe(true);
    }
    expect(isSameWorkspacePath('\\\\server\\share\\repo', '//SERVER/share/repo/')).toBe(true);
    expect(normalizeWorkspacePathForCompare('C:\\')).toBe('c:/');
  });

  it('keeps POSIX paths case-sensitive and distinguishes different folders', () => {
    expect(isSameWorkspacePath('/home/u/Repo', '/home/u/Repo/')).toBe(true);
    expect(isSameWorkspacePath('/home/u/Repo', '/home/u/repo')).toBe(false);
    expect(isSameWorkspacePath('D:/Repo', 'D:/Repo-old')).toBe(false);
    expect(isSameWorkspacePath('/', '/')).toBe(true);
    expect(isSameWorkspacePath('D:/Repo', null)).toBe(false);
  });

  it('labels the path button as loading a workspace, not opening the system file manager', () => {
    expect(getUiStrings('zh-CN').openWorkspace).toBe('加载工作区');
    expect(getUiStrings('en').openWorkspace).toBe('Load workspace');
    for (const locale of ['zh-CN', 'en'] as const) {
      expect(getUiStrings(locale).chooseWorkspaceHint).not.toMatch(/打开文件夹|Open a folder/);
    }
  });
});
