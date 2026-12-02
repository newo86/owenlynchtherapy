// A backup file is an offline copy of client data, so it must not also carry
// anything that works as a key: the live intake and questionnaire link tokens
// (anyone holding one can open or submit that form) and the series change-lock
// token. Those values are blanked in the export; the rows themselves stay.
export const BLANKED_COLUMNS: Record<string, string[]> = {
  intake_tokens: ['token'],
  questionnaire_tokens: ['token'],
  session_series: ['change_lock_token'],
};

export const BLANKED_MARK = '';

export function blankLiveTokens(table: string, rows: unknown[]): unknown[] {
  const cols = BLANKED_COLUMNS[table];
  if (!cols) return rows;
  return rows.map(r => {
    if (!r || typeof r !== 'object') return r;
    const copy: Record<string, unknown> = { ...(r as Record<string, unknown>) };
    for (const c of cols) if (c in copy) copy[c] = BLANKED_MARK;
    return copy;
  });
}
