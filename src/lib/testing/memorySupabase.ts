// A tiny in-memory stand-in for the supabaseAdmin calls the password code makes
// (select / insert / update / upsert with eq, is, gt, then select, single or
// maybeSingle). Test bench only.
type Row = Record<string, unknown>;

export function memorySupabase(initial: Record<string, Row[]> = {}, missing: string[] = [], failing: string[] = []) {
  const tables: Record<string, Row[]> = {};
  for (const [k, v] of Object.entries(initial)) tables[k] = v.map(r => ({ ...r }));
  let seq = 0;
  function from(name: string) {
    const preds: Array<(r: Row) => boolean> = [];
    let op: 'select' | 'update' | 'insert' | 'upsert' | 'delete' = 'select';
    let payload: Row = {};
    let returning = false;
    let mode: 'many' | 'single' | 'maybe' = 'many';
    const run = () => {
      if (missing.includes(name)) return { data: null, error: { code: 'PGRST205', message: 'missing table' } };
      if (failing.includes(name)) return { data: null, error: { code: 'XX000', message: 'boom' } };
      const rows = (tables[name] ??= []);
      if (op === 'insert') {
        const row = { id: `id-${++seq}`, ...payload };
        rows.push(row);
        return { data: returning ? (mode === 'many' ? [row] : row) : null, error: null };
      }
      if (op === 'upsert') {
        const i = rows.findIndex(r => r.id === payload.id);
        if (i >= 0) rows[i] = { ...rows[i], ...payload }; else rows.push({ ...payload });
        return { data: null, error: null };
      }
      const hit = rows.filter(r => preds.every(p => p(r)));
      if (op === 'delete') {
        tables[name] = rows.filter(r => !preds.every(p => p(r)));
        return { data: null, error: null };
      }
      if (op === 'update') for (const r of hit) Object.assign(r, payload);
      const out = returning || op === 'select' ? hit.map(r => ({ ...r })) : null;
      if (mode === 'many') return { data: out, error: null };
      return { data: out && out.length ? out[0] : null, error: null };
    };
    const b: Record<string, unknown> = {
      select: () => { returning = true; return b; },
      insert: (p: Row) => { op = 'insert'; payload = p; return b; },
      update: (p: Row) => { op = 'update'; payload = p; return b; },
      delete: () => { op = 'delete'; return b; },
      lt: (c: string, v: string) => { preds.push(r => String(r[c]) < v); return b; },
      order: () => b,
      upsert: (p: Row) => { op = 'upsert'; payload = p; return b; },
      eq: (c: string, v: unknown) => { preds.push(r => r[c] === v); return b; },
      is: (c: string, v: unknown) => { preds.push(r => (r[c] ?? null) === v); return b; },
      gt: (c: string, v: string) => { preds.push(r => String(r[c]) > v); return b; },
      limit: () => b,
      // "col.is.null,col.lt.N" style filters only
      or: (f: string) => {
        const alts = f.split(',').map(a => a.split('.'));
        preds.push(r => alts.some(([c, o, v]) => (o === 'is' && v === 'null' ? (r[c] ?? null) === null : o === 'lt' ? Number(r[c]) < Number(v) : false)));
        return b;
      },
      single: () => { mode = 'single'; return Promise.resolve(run()); },
      maybeSingle: () => { mode = 'maybe'; return Promise.resolve(run()); },
      then: (res: (v: unknown) => unknown, rej?: (e: unknown) => unknown) => Promise.resolve(run()).then(res, rej),
    };
    return b;
  }
  return { client: { from }, tables };
}
