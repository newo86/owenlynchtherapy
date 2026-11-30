import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { isMissingTable, statusFor, type RequestRow } from '@/lib/agreementRequests';

// GET /api/admin/agreements: for each client who has been asked, the latest
// request's status (sent date, signed date). Clients never asked are simply
// absent (the dashboard reads that as "Not sent"). If the table isn't there
// yet (migration not applied) it answers { available: false } and nothing
// else is affected. A request whose send was never confirmed shows as
// "sending" (not hidden). Admin session required. Returns no names or emails.

export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function GET(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  const { data, error } = await supabaseAdmin
    .from('agreement_requests')
    .select('client_id, sent_at, expires_at, signed_at, created_at')
    .order('created_at', { ascending: false })
    .limit(5000);

  if (error) {
    if (isMissingTable(error)) return NextResponse.json({ available: false, statuses: [] }, { headers: noCache });
    console.error('[agreements] Supabase error:', dbError(error));
    return NextResponse.json({ error: 'Could not load agreement status.' }, { status: 500, headers: noCache });
  }

  const byClient = new Map<string, RequestRow[]>();
  for (const r of (data ?? []) as Array<RequestRow & { client_id: string }>) {
    const list = byClient.get(r.client_id) ?? [];
    list.push(r);
    byClient.set(r.client_id, list);
  }
  const statuses = [...byClient.entries()].map(([id, rows]) => statusFor(id, rows)).filter(s => s.state !== 'not_sent');
  return NextResponse.json({ available: true, statuses }, { headers: noCache });
}
