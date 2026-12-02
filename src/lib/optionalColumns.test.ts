import { describe, it, expect } from 'vitest';
import { withOptionalColumns } from './optionalColumns';

describe('withOptionalColumns', () => {
  const run = (missing: string[], log: Array<Record<string, unknown>>) => async (p: Record<string, unknown>) => {
    log.push(p);
    const bad = missing.find(c => c in p);
    return { error: bad ? { message: `column "${bad}" does not exist` } : null };
  };
  it('writes everything when the columns exist', async () => {
    const log: Array<Record<string, unknown>> = [];
    await withOptionalColumns({ status: 'scheduled', deleted_at: null, free_pass_used: false }, ['deleted_at', 'free_pass_used'], run([], log));
    expect(log).toHaveLength(1);
  });
  it('drops each missing optional column and keeps the rest', async () => {
    const log: Array<Record<string, unknown>> = [];
    const r = await withOptionalColumns({ status: 'scheduled', deleted_at: null, free_pass_used: false }, ['deleted_at', 'free_pass_used'], run(['deleted_at', 'free_pass_used'], log));
    expect(r.error).toBeNull();
    expect(log[log.length - 1]).toEqual({ status: 'scheduled' });
  });
  it('a missing non-optional column still fails', async () => {
    const log: Array<Record<string, unknown>> = [];
    const r = await withOptionalColumns({ status: 'x' }, ['deleted_at'], run(['status'], log));
    expect(r.error).not.toBeNull();
  });
});
