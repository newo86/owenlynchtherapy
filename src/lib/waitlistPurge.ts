/** The waiting-list check-in columns are not there yet (migration not applied): Postgres 42703, PostgREST
 *  PGRST204, or a message naming responded_at or a response column. A bare /response/ would also
 *  match unrelated errors. (Kept out of the route file: Next routes may only export handlers.) */
export function isMissingCheckinColumn(err: { code?: string; message?: string }): boolean {
  return err.code === '42703' || err.code === 'PGRST204'
    || /responded_at|column .*response/i.test(err.message ?? '');
}
