/** The reset token from a URL fragment ("#t=..."), or ''. The token lives in the
 *  fragment so it never reaches a server log or a Referer header. */
export function tokenFromHash(hash: string): string {
  const m = /^#?(?:.*&)?t=([^&]+)/.exec(hash);
  if (!m) return '';
  try { return decodeURIComponent(m[1]); } catch { return ''; }
}
