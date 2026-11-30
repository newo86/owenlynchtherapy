import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin } from '@/lib/supabase';
import { rateLimit } from '@/lib/rateLimit';
import { rateLimitDurable } from '@/lib/rateLimitDurable';
import { verifyAdminPassword } from '@/lib/adminPassword';
import { checkSecondFactor, SECOND_FACTOR_MESSAGE } from '@/lib/adminSecondFactor';
import { backupEmail, sendAdminPasswordEmail } from '@/lib/adminPasswordEmail';
import { blankLiveTokens } from '@/lib/backupExport';

export const dynamic = 'force-dynamic';

// Full-practice backup: every business table as one JSON download, so the
// practitioner can keep an offline copy of their client data (and a future
// restore has everything it needs).
//
// POST only, and it asks for the dashboard password again (plus the 6-digit
// code when two-factor is on): a stolen session alone must not be able to walk
// off with every client record. Each download emails a notice to the practice
// address. Live intake/questionnaire link tokens are blanked in the file.
//
// Deliberately NOT included: google_oauth_tokens and admin_mfa (secrets that
// must never leave the server) and rate_limits (operational noise).
const TABLES = [
  'clients',
  'sessions',
  'payments',
  'intake_submissions',
  'intake_tokens',
  'questionnaire_responses',
  'questionnaire_tokens',
  'session_reminders',
  'reminder_runs',
  'waitlist',
  'practice_settings',
  'payment_prompts',
  'agreement_requests',
  'session_series',
  'calendar_followed_changes',
] as const;

async function fetchAll(table: string): Promise<unknown[]> {
  const rows: unknown[] = [];
  const page = 1000;
  for (let from = 0; ; from += page) {
    const { data, error } = await supabaseAdmin
      .from(table)
      .select('*')
      .range(from, from + page - 1);
    if (error) throw new Error(error.message);
    rows.push(...(data ?? []));
    if (!data || data.length < page) break;
  }
  return rows;
}

const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  const allowed = rateLimit('admin-backup', 'admin', 5, 15 * 60 * 1000)
    && await rateLimitDurable('admin-backup', 'admin', 5, 15 * 60 * 1000);
  if (!allowed) {
    return NextResponse.json({ error: 'Too many attempts. Please wait 15 minutes and try again.' }, { status: 429, headers: noCache });
  }
  let creds: { password?: unknown; code?: unknown } = {};
  try { creds = await req.json(); } catch { /* treated as no password */ }
  const password = typeof creds.password === 'string' ? creds.password : '';
  if (!(await verifyAdminPassword(password))) {
    return NextResponse.json({ error: 'Your password is not right.' }, { status: 400, headers: noCache });
  }
  const second = await checkSecondFactor(creds.code);
  if (second !== 'ok') {
    return NextResponse.json({ error: SECOND_FACTOR_MESSAGE[second], mfaRequired: true }, { status: second === 'limited' ? 429 : 400, headers: noCache });
  }

  const tables: Record<string, unknown[]> = {};
  const errors: Record<string, string> = {};

  // Per-table isolation: one missing table (migration not run yet) must not
  // sink the rest of the backup.
  for (const table of TABLES) {
    try {
      tables[table] = blankLiveTokens(table, await fetchAll(table));
    } catch (err) {
      errors[table] = err instanceof Error ? err.message : String(err);
    }
  }

  if (Object.keys(tables).length === 0) {
    return NextResponse.json(
      { error: 'Backup failed — could not read any table.', errors },
      { status: 500 },
    );
  }

  const stamp = new Date().toISOString();
  const body = JSON.stringify(
    { exported_at: stamp, source: 'admin backup', tables, ...(Object.keys(errors).length ? { errors } : {}) },
    null,
    2,
  );

  const now = new Date();
  await sendAdminPasswordEmail(backupEmail(now), `admin-backup/${now.getTime()}`);
  console.log(`[backup] exported ${Object.keys(tables).length} tables`);
  return new NextResponse(body, {
    headers: {
      'Content-Type': 'application/json',
      'Content-Disposition': `attachment; filename="practice-backup-${stamp.slice(0, 10)}.json"`,
      'Cache-Control': 'no-store, no-cache',
    },
  });
}
