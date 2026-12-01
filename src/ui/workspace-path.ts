/**
 * Compare a user-typed workspace path with the root the server reported, so that
 * re-submitting the current workspace refreshes in place instead of clearing the panel.
 * Windows drive and UNC paths compare case-insensitively with either separator.
 */
export function normalizeWorkspacePathForCompare(input: string): string {
  let p = input.trim().replace(/\\/g, '/');
  const unc = p.startsWith('//');
  p = (unc ? '//' : '') + p.slice(unc ? 2 : 0).replace(/\/{2,}/g, '/');
  if (p.length > 1 && p.endsWith('/') && !/^[A-Za-z]:\/$/.test(p)) p = p.slice(0, -1);
  return unc || /^[A-Za-z]:/.test(p) ? p.toLowerCase() : p;
}

export function isSameWorkspacePath(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return normalizeWorkspacePathForCompare(a) === normalizeWorkspacePathForCompare(b);
}
