import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { isMissingColumn } from '@/lib/receiptNotNeeded';

// "No receipt needed" (and its Undo). Body { session_ids: uuid[] (1..200),
// undo?: boolean }. Sets receipt_not_needed_at on paid sessions whose receipt
// was never sent; undo clears it. Both are conditional updates in the
// database, so a session that is unpaid or already has a receipt is never
// touched. Returns { changed } (how many rows were actually updated).
// Never emails anyone. If the column is not there yet (migration not
// applied) it answers 503 and nothing else is affected. Admin session required.

export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { session_ids?: unknown; undo?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const ids = body.session_ids;
  if (!Array.isArray(ids) || ids.length < 1 || ids.length > 200 || !ids.every(i => typeof i === 'string' && UUID.test(i))) {
    return NextResponse.json({ error: 'session_ids must be 1 to 200 session ids' }, { status: 400 });
  }
  if (body.undo !== undefined && typeof body.undo !== 'boolean') {
    return NextResponse.json({ error: 'undo must be true or false' }, { status: 400 });
  }
  const undo = body.undo === true;
  const unique = [...new Set(ids as string[])];

  let q = supabaseAdmin
    .from('sessions')
    .update({ receipt_not_needed_at: undo ? null : new Date().toISOString() })
    .in('id', unique)
    .eq('payment_status', 'paid')
    .is('receipt_sent_at', null);
  // Setting needs a clear slate; undo only touches rows that were cleared.
  q = undo ? q.not('receipt_not_needed_at', 'is', null) : q.is('receipt_not_needed_at', null);
  const { data, error } = await q.select('id');

  if (error) {
    if (isMissingColumn(error)) {
      return NextResponse.json({ error: 'Needs a one-off database update' }, { status: 503, headers: noCache });
    }
    console.error('[receipt-not-needed] Supabase error:', dbError(error));
    return NextResponse.json({ error: 'Could not save that. Nothing was changed.' }, { status: 500, headers: noCache });
  }
  return NextResponse.json({ success: true, changed: data?.length ?? 0 }, { headers: noCache });
}
