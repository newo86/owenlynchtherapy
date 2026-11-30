import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { removeSessionEvent } from '@/lib/googleSessionEvents';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

// Body: { session_id, mistake?: true } or { gcal_event_id, gcal_start }.
//
// session_id + mistake: "Delete this session" (booked by mistake). The row is
// tombstoned as 'cancelled' (so Google sync can't bring it back) and marked
// deleted_at, with every cancellation / fee / free-pass flag wiped, so it never
// counts as a cancellation, a fee or income. Refused for a paid or refunded
// session (use Cancelled or missed). The DATABASE is written first; only then is
// this one occurrence removed from Google. A database failure changes nothing.
//
// session_id alone: the older "cancel and keep the record" (phone Cancel
// session): tombstone only, no deleted_at.
//
// gcal_event_id + gcal_start: remove an event that has no session (calendar
// grid). The id is resolved to that start time's single occurrence, so a
// repeating series id never deletes the whole series; a missing start is refused.
export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { session_id?: string; gcal_event_id?: string; gcal_start?: string; mistake?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { session_id, gcal_event_id } = body;
  if (!session_id && !gcal_event_id) {
    return NextResponse.json({ error: 'session_id or gcal_event_id is required' }, { status: 400 });
  }

  // Google-only delete: no session row, just that occurrence of the event.
  if (!session_id && gcal_event_id) {
    const startMs = typeof body.gcal_start === 'string' ? new Date(body.gcal_start).getTime() : NaN;
    if (Number.isNaN(startMs)) {
      return NextResponse.json({ error: 'gcal_start (the event’s start time) is required' }, { status: 400, headers: noCache });
    }
    const r = await removeSessionEvent({ gcal_event_id, session_date: new Date(startMs).toISOString() });
    if (!r.ok) {
      return NextResponse.json({ error: 'Google Calendar could not be updated. Nothing was changed.' }, { status: 502, headers: noCache });
    }
    console.log('[sessions/delete] removed one Google-only occurrence');
    return NextResponse.json({ success: true }, { headers: noCache });
  }

  const mistake = body.mistake === true;
  const { data: sessionRow } = await supabaseAdmin
    .from('sessions')
    .select('id, client_id, session_date, gcal_event_id, payment_status')
    .eq('id', session_id!)
    .single();

  if (mistake && (sessionRow?.payment_status === 'paid' || sessionRow?.payment_status === 'refunded')) {
    return NextResponse.json({ error: 'This session is paid. Use Cancelled or missed, or refund it first.' }, { status: 409, headers: noCache });
  }

  // Cancelled rows are filtered out of every active view, revenue total and the
  // reminder cron. Keeping a tombstone (not a hard delete) lets the importer
  // recognise the slot and refuse to resurrect it.
  const deletedAt = new Date().toISOString();
  const withMark = { status: 'cancelled' as const, deleted_at: deletedAt };
  const cancel = { status: 'cancelled' as const };
  const isMissing = (e: { message?: string } | null) => Boolean(e && (e.message ?? '').includes('deleted_at'));
  // One update with every flag; if a column does not exist yet (optional
  // migrations), set the others one at a time.
  const wipe: Record<string, unknown> = { deleted_at: deletedAt, cancellation_notice: null, cancelled_by: null, fee_waived_at: null, free_pass_used: false };
  async function markDeleted(id: string) {
    const { error } = await supabaseAdmin.from('sessions').update(wipe).eq('id', id);
    if (!error) return;
    for (const [k, v] of Object.entries(wipe)) await supabaseAdmin.from('sessions').update({ [k]: v }).eq('id', id);
  }

  // The row itself plus any duplicate rows at the exact same (client, time) slot
  // (recurring sync sometimes leaves a twin that would still get a reminder).
  let cancelled = 0;
  if (sessionRow?.client_id && sessionRow?.session_date) {
    const cancelSlot = (patch: Record<string, unknown>) => supabaseAdmin
      .from('sessions')
      .update(patch)
      .eq('client_id', sessionRow.client_id)
      .eq('session_date', sessionRow.session_date)
      .neq('status', 'cancelled')
      .select('id');
    let { data: cancelledRows, error: slotErr } = await cancelSlot(mistake ? withMark : cancel);
    if (mistake && isMissing(slotErr)) ({ data: cancelledRows, error: slotErr } = await cancelSlot(cancel));
    if (slotErr) {
      console.error('[sessions/delete] Supabase error:', dbError(slotErr));
      return NextResponse.json({ error: 'Could not delete that. Nothing was changed.' }, { status: 500, headers: noCache });
    }
    if (mistake) await markDeleted(session_id!); // also covers a session that was already cancelled
    cancelled = cancelledRows?.length ?? 0;
  } else {
    let { error } = await supabaseAdmin.from('sessions').update(mistake ? withMark : cancel).eq('id', session_id!);
    if (mistake && isMissing(error)) ({ error } = await supabaseAdmin.from('sessions').update(cancel).eq('id', session_id!));
    if (error) {
      console.error('[sessions/delete] Supabase error:', dbError(error));
      return NextResponse.json({ error: 'Could not delete that. Nothing was changed.' }, { status: 500, headers: noCache });
    }
    if (mistake) await markDeleted(session_id!);
    cancelled = 1;
  }

  // Only now, with the database done, remove THIS occurrence from Google (a
  // series id is resolved to the occurrence first, never the whole series).
  let calendar: 'ok' | 'failed' | 'not_connected' = 'ok';
  if (sessionRow?.gcal_event_id) {
    const r = await removeSessionEvent({ gcal_event_id: sessionRow.gcal_event_id, session_date: sessionRow.session_date });
    if (!r.ok) calendar = r.reason === 'not_connected' ? 'not_connected' : 'failed';
  }

  console.log('[sessions/delete] cancelled session(s):', session_id, '· rows:', cancelled);
  return NextResponse.json({ success: true, cancelled, calendar }, { headers: noCache });
}
