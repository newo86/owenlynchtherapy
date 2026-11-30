import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { removeSessionEvent } from '@/lib/googleSessionEvents';
import { outcomePatch, type CancelledBy, type CancelNotice, type OutcomeKind } from '@/lib/cancellations';
import { isMissingColumn } from '@/lib/receiptNotNeeded';

// "Cancelled or missed" on an unpaid session. Body
//   { session_id, outcome: 'cancelled' | 'no_show' | 'waive' | 'unwaive',
//     cancelled_by?: 'client' | 'therapist', notice?: 'early' | 'late' }
// Therapeutic agreement: more than 48 hours' notice = no charge (early), within
// 48 hours = the fee is due (late). cancelled sets status, cancelled_at (kept if
// already set), who and the notice; early notice, or cancelled by you, also sets
// fee_waived_at. no_show sets status no_show (fee due). waive / unwaive set or
// clear fee_waived_at. All are conditional updates that never touch a paid
// session. A cancelled session that still has a Google event has that one
// occurrence removed (as the cancel route does) and the result is reported.
// Never emails anyone. 503 when the new columns are not in the database yet.
// Admin session required.

export const dynamic = 'force-dynamic';
const noCache = { 'Cache-Control': 'no-store, no-cache' };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OUTCOMES = ['cancelled', 'no_show', 'waive', 'unwaive'];

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { session_id?: unknown; outcome?: unknown; cancelled_by?: unknown; notice?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }
  const sessionId = typeof body.session_id === 'string' && UUID.test(body.session_id) ? body.session_id : null;
  if (!sessionId) return NextResponse.json({ error: 'session_id is required' }, { status: 400 });
  if (typeof body.outcome !== 'string' || !OUTCOMES.includes(body.outcome)) {
    return NextResponse.json({ error: 'outcome must be cancelled, no_show, waive or unwaive' }, { status: 400 });
  }
  const outcome = body.outcome as OutcomeKind;
  if (body.cancelled_by !== undefined && body.cancelled_by !== 'client' && body.cancelled_by !== 'therapist') {
    return NextResponse.json({ error: 'cancelled_by must be client or therapist' }, { status: 400 });
  }
  if (body.notice !== undefined && body.notice !== 'early' && body.notice !== 'late') {
    return NextResponse.json({ error: 'notice must be early or late' }, { status: 400 });
  }
  const cancelledBy = body.cancelled_by as CancelledBy | undefined;
  const notice = body.notice as CancelNotice | undefined;
  if (outcome === 'cancelled' && cancelledBy !== 'therapist' && !notice) {
    return NextResponse.json({ error: 'A cancellation by the client needs notice: early or late' }, { status: 400 });
  }

  const { data: session, error: fetchErr } = await supabaseAdmin
    .from('sessions').select('*').eq('id', sessionId).maybeSingle();
  if (fetchErr || !session) return NextResponse.json({ error: 'Session not found' }, { status: 404, headers: noCache });
  if (session.payment_status === 'paid') {
    return NextResponse.json({ error: 'This session is already paid, so it was left as it is.' }, { status: 409, headers: noCache });
  }

  const patch = outcomePatch(outcome, { cancelled_by: cancelledBy, notice }, new Date(), session.cancelled_at ?? null);
  const { data: changed, error } = await supabaseAdmin
    .from('sessions').update(patch).eq('id', sessionId).neq('payment_status', 'paid').select('id');
  if (error) {
    if (isMissingColumn(error)) {
      return NextResponse.json({ error: 'Needs a one-off database update' }, { status: 503, headers: noCache });
    }
    console.error('[sessions/outcome] Supabase error:', dbError(error));
    return NextResponse.json({ error: 'Could not save that. Nothing was changed.' }, { status: 500, headers: noCache });
  }
  if (!changed || changed.length === 0) {
    return NextResponse.json({ error: 'That session changed while you were looking. Nothing was changed.' }, { status: 409, headers: noCache });
  }

  // A duplicate row at the same slot (recurring-sync artefact) would otherwise stay
  // scheduled, get a reminder and show as owed. Cancel unpaid scheduled twins.
  let twins = 0;
  if ((outcome === 'cancelled' || outcome === 'no_show') && session.client_id && session.session_date) {
    const { data: twinRows, error: twinErr } = await supabaseAdmin
      .from('sessions').update({ status: 'cancelled' })
      .eq('client_id', session.client_id).eq('session_date', session.session_date)
      .neq('id', sessionId).neq('payment_status', 'paid').eq('status', 'scheduled').select('id');
    if (twinErr) console.error('[sessions/outcome] twin update failed:', dbError(twinErr));
    twins = twinRows?.length ?? 0;
  }

  let calendar: 'ok' | 'failed' | 'not_connected' | 'none' = 'none';
  if (outcome === 'cancelled' && session.status !== 'cancelled' && session.gcal_event_id) {
    const r = await removeSessionEvent({ gcal_event_id: session.gcal_event_id, session_date: session.session_date });
    calendar = r.ok ? 'ok' : r.reason === 'not_connected' ? 'not_connected' : 'failed';
  }
  return NextResponse.json({ success: true, outcome, calendar, twins }, { headers: noCache });
}
