// Some columns come from optional migrations (free_pass_used, deleted_at).
// Write with them; if the database says one does not exist yet, write again
// without the ones it names, so the app works before the migration is applied.
export async function withOptionalColumns<T extends { error: { message?: string } | null }>(
  patch: Record<string, unknown>,
  optional: string[],
  run: (p: Record<string, unknown>) => PromiseLike<T>,
): Promise<T> {
  let current = patch;
  let result = await run(current);
  for (let i = 0; i < optional.length && result.error; i++) {
    const msg = result.error.message ?? '';
    const named = optional.filter(c => c in current && msg.includes(c));
    if (named.length === 0) break;
    current = Object.fromEntries(Object.entries(current).filter(([k]) => !named.includes(k)));
    result = await run(current);
  }
  return result;
}
