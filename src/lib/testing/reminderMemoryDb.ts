// A small in-memory stand-in for the Supabase client, for tests that need
// writes to stick between calls. Only what those tests use. Made-up data only.

export type Row = Record<string, unknown>;

const TIMES = ['session_date', 'sent_at', 'ran_at'];
const norm = (col: string, v: unknown) => (TIMES.includes(col) && typeof v === 'string' ? new Date(v).getTime() : v);

export class ReminderMemoryDb {
  tables: Record<string, Row[]> = {};
  /** Make every call of one kind on one table fail, e.g. "session_reminders.delete". */
  failing = new Set<string>();
  /** Runs before an update is applied (to land a change in between). */
  beforeUpdate: ((table: string) => void) | null = null;
  /** Runs before an insert is applied. */
  beforeInsert: ((table: string, row: Row) => void) | null = null;
  private seq = 0;

  reset(tables: Record<string, Row[]> = {}) {
    this.tables = tables; this.failing.clear(); this.beforeUpdate = null; this.beforeInsert = null; this.seq = 0;
  }

  rows(table: string) { return (this.tables[table] ??= []); }

  from = (table: string) => {
    const filters: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'insert' | 'update' | 'delete' = 'select';
    let payload: Row = {};
    let columns = '';
    let max = Infinity;
    let sort: { col: string; dir: number } | null = null;

    const run = (): { data: Row[] | null; error: { message: string; code?: string } | null } => {
      if (this.failing.has(`${table}.${op}`)) return { data: null, error: { message: 'made-up failure' } };
      const rows = this.rows(table);
      if (op === 'insert') {
        this.beforeInsert?.(table, payload);
        if (table === 'session_reminders' && rows.some(r => r.session_id === payload.session_id && r.reminder_type === payload.reminder_type)) {
          return { data: null, error: { message: 'duplicate key', code: '23505' } };
        }
        const stamp = new Date().toISOString();
        const row: Row = { id: `${table}-${++this.seq}`, sent_at: stamp, ran_at: stamp, ...payload };
        rows.push(row);
        return { data: [{ ...row }], error: null };
      }
      if (op === 'update') this.beforeUpdate?.(table);
      const hit = rows.filter(r => filters.every(f => f(r)));
      if (sort) { const { col, dir } = sort; hit.sort((x, y) => dir * (Number(norm(col, x[col])) - Number(norm(col, y[col])))); }
      if (op === 'update' && table === 'session_reminders' && payload.reminder_type
        && hit.some(h => rows.some(r => r !== h && r.session_id === h.session_id && r.reminder_type === payload.reminder_type))) {
        return { data: null, error: { message: 'duplicate key', code: '23505' } };
      }
      if (op === 'update') hit.forEach(r => Object.assign(r, payload));
      if (op === 'delete') this.tables[table] = rows.filter(r => !hit.includes(r));
      const data = hit.slice(0, max).map(r => (columns.includes('clients(')
        ? { ...r, clients: { ...this.rows('clients').find(c => c.id === r.client_id) } }
        : { ...r }));
      return { data, error: null };
    };
    const one = async () => {
      const { data, error } = run();
      return { data: data?.[0] ?? null, error: error ?? (data?.length ? null : { message: 'no rows' }) };
    };

    const where = (f: (r: Row) => boolean) => { filters.push(f); return q; };
    const cmp = (col: string, v: unknown, ok: (a: number | string, b: number | string) => boolean) =>
      where(r => r[col] != null && ok(norm(col, r[col]) as number, norm(col, v) as number));
    const q = {
      select: (c = '*') => { columns = c; return q; },
      insert: (p: Row) => { op = 'insert'; payload = p; return q; },
      update: (p: Row) => { op = 'update'; payload = p; return q; },
      delete: () => { op = 'delete'; return q; },
      eq: (col: string, v: unknown) => where(r => norm(col, r[col]) === norm(col, v)),
      neq: (col: string, v: unknown) => where(r => norm(col, r[col]) !== norm(col, v)),
      is: (col: string, v: unknown) => where(r => (r[col] ?? null) === v),
      in: (col: string, v: unknown[]) => where(r => v.includes(r[col])),
      lt: (col: string, v: unknown) => cmp(col, v, (a, b) => a < b),
      lte: (col: string, v: unknown) => cmp(col, v, (a, b) => a <= b),
      gt: (col: string, v: unknown) => cmp(col, v, (a, b) => a > b),
      gte: (col: string, v: unknown) => cmp(col, v, (a, b) => a >= b),
      like: (col: string, pattern: string) => where(r => String(r[col]).startsWith(pattern.replace(/%$/, ''))),
      or: () => q,
      order: (col: string, o?: { ascending?: boolean }) => { sort = { col, dir: o?.ascending === false ? -1 : 1 }; return q; },
      limit: (n: number) => { max = n; return q; },
      single: one,
      maybeSingle: async () => ({ ...(await one()), error: null }),
      then: <T>(resolve: (v: ReturnType<typeof run>) => T, reject?: (e: unknown) => T) => Promise.resolve().then(run).then(resolve, reject),
    };
    return q;
  };
}
