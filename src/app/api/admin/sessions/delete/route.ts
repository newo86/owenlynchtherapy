import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { supabaseAdmin, dbError } from '@/lib/supabase';
import { deleteCalendarEvent } from '@/lib/googleOAuth';
import { removeSessionEvent } from '@/lib/googleSessionEvents';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { session_id?: string; gcal_event_id?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { session_id, gcal_event_id } = body;
  if (!session_id && !gcal_event_id) {
    return NextResponse.json({ error: 'session_id or gcal_event_id is required' }, { status: 400 });
  }

  // GCal-only delete: no Supabase session row, just remove the calendar event.
  if (!session_id && gcal_event_id) {
    await deleteCalendarEvent(gcal_event_id);
    console.log('[sessions/delete] deleted GCal-only event:', gcal_event_id);
    return NextResponse.json({ success: true }, { headers: noCache });
  }

  // Fetch the row before changing it so we can remove the GCal event and
  // tombstone any duplicate rows for the same slot.
  const { data: sessionRow } = await supabaseAdmin
    .from('sessions')
    .select('id, client_id, session_date, gcal_event_id')
    .eq('id', session_id!)
    .single();

  // Remove only THIS session's event. A session booked as part of a repeating
  // series stores the series id; deleting that id would delete every session in
  // the series in Google, so it is resolved to this occurrence first.
  let calendar: 'ok' | 'failed' | 'not_connected' = 'ok';
  if (sessionRow?.gcal_event_id) {
    const r = await removeSessionEvent({ gcal_event_id: sessionRow.gcal_event_id, session_date: sessionRow.session_date });
    if (!r.ok) calendar = r.reason === 'not_connected' ? 'not_connected' : 'failed';
  }

  // Soft-delete: mark the session 'cancelled' rather than hard-deleting it.
  // A hard delete leaves no trace, so the Google Calendar two-way sync
  // (/api/admin/calendar) would re-import the still-present recurring event
  // as a fresh 'scheduled' session — which then triggered reminder emails for
  // sessions the practitioner had deliberately removed. Keeping a cancelled
  // tombstone (same behaviour as a GCal-removed session) lets the importer
  // recognise the slot and refuse to resurrect it. Cancelled rows are already
  // filtered out of every active view, revenue total and the reminder cron.
  // deleted_at (sessions_deleted_at.sql) marks it "booked by mistake" so it never
  // counts as a cancellation; without the column the old behaviour applies.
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

  // Cancel the row itself plus any duplicate rows at the exact same
  // (client, time) slot — recurring-sync sometimes leaves a twin that would
  // otherwise stay 'scheduled' and still receive a reminder.
  let cancelled = 0;
  if (sessionRow?.client_id && sessionRow?.session_date) {
    const cancelSlot = (patch: Record<string, unknown>) => supabaseAdmin
      .from('sessions')
      .update(patch)
      .eq('client_id', sessionRow.client_id)
      .eq('session_date', sessionRow.session_date)
      .neq('status', 'cancelled')
      .select('id');
    let { data: cancelledRows, error: slotErr } = await cancelSlot(withMark);
    if (isMissing(slotErr)) ({ data: cancelledRows, error: slotErr } = await cancelSlot(cancel));
    // A session that was already cancelled is skipped above; mark it too, and wipe
    // any cancellation / fee / free-pass record so nothing about it can count.
    await markDeleted(session_id!);
    if (slotErr) {
      console.error('[sessions/delete] Supabase error:', dbError(slotErr));
      return NextResponse.json({ error: slotErr.message ?? 'Failed to delete session' }, { status: 500 });
    }
    cancelled = cancelledRows?.length ?? 0;
  } else {
    // Fallback: no slot info (shouldn't happen) — cancel just this id.
    let { error } = await supabaseAdmin.from('sessions').update(withMark).eq('id', session_id!);
    if (isMissing(error)) ({ error } = await supabaseAdmin.from('sessions').update(cancel).eq('id', session_id!));
    if (error) {
      console.error('[sessions/delete] Supabase error:', dbError(error));
      return NextResponse.json({ error: error.message ?? 'Failed to delete session' }, { status: 500 });
    }
    await markDeleted(session_id!);
    cancelled = 1;
  }

  console.log('[sessions/delete] cancelled session(s):', session_id, '· rows:', cancelled);
  return NextResponse.json({ success: true, cancelled, calendar }, { headers: noCache });
}
