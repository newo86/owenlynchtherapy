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
    if (!r.eventId) {
      return NextResponse.json({ error: 'Couldn\u2019t find that event in Google Calendar.' }, { status: 404, headers: noCache });
    }
    console.log('[sessions/delete] removed one Google-only occurrence');
    return NextResponse.json({ success: true }, { headers: noCache });
  }

  const mistake = body.mistake === true;
  const readRow = () => supabaseAdmin
    .from('sessions')
    .select('id, client_id, session_date, gcal_event_id, payment_status, status')
    .eq('id', session_id!)
    .maybeSingle();
  const { data: sessionRow, error: readErr } = await readRow();
  if (readErr) {
    console.error('[sessions/delete] read error:', dbError(readErr));
    return NextResponse.json({ error: 'Could not read that session. Nothing was changed.' }, { status: 500, headers: noCache });
  }
  if (!sessionRow) return NextResponse.json({ error: 'Session not found' }, { status: 404, headers: noCache });

  const PAID_MESSAGE = 'This session is paid. Use Cancelled or missed, or refund it first.';
  if (mistake && (sessionRow.payment_status === 'paid' || sessionRow.payment_status === 'refunded')) {
    return NextResponse.json({ error: PAID_MESSAGE }, { status: 409, headers: noCache });
  }

  // Cancelled rows are filtered out of every active view, revenue total and the
  // reminder cron. Keeping a tombstone (not a hard delete) lets the importer
  // recognise the slot and refuse to resurrect it.
  const deletedAt = new Date().toISOString();
  const withMark = { status: 'cancelled' as const, deleted_at: deletedAt };
  const cancel = { status: 'cancelled' as const };
  const isMissing = (e: { message?: string } | null) => Boolean(e && (e.message ?? '').includes('deleted_at'));
  let cancelled = 0;
  // Google is only told when this delete really took a live session out of the
  // diary (it was not already cancelled) or the update itself changed this row.
  // An already-cancelled row's event was dealt with when it was cancelled.
  const wasLive = sessionRow.status !== 'cancelled';
  let changedThisRow = false;

  if (mistake) {
    // Every write below carries the paid guard, so the DATABASE refuses to touch
    // a session that was paid after we read it.
    const unpaid = '(paid,refunded)';
    const byId = (patch: Record<string, unknown>) => supabaseAdmin.from('sessions').update(patch)
      .eq('id', session_id!).not('payment_status', 'in', unpaid).select('id');
    let { data: hit, error } = await byId(withMark);
    if (isMissing(error)) ({ data: hit, error } = await byId(cancel));
    if (error) {
      console.error('[sessions/delete] Supabase error:', dbError(error));
      return NextResponse.json({ error: 'Could not delete that. Nothing was changed.' }, { status: 500, headers: noCache });
    }
    if (!hit || hit.length === 0) {
      const { data: now } = await readRow();
      const paid = now?.payment_status === 'paid' || now?.payment_status === 'refunded';
      return NextResponse.json({ error: paid ? PAID_MESSAGE : 'That session changed while you were looking. Nothing was changed.' }, { status: 409, headers: noCache });
    }
    cancelled = 1;

    // Wipe every cancellation / fee / free-pass flag in one update; if a column
    // does not exist yet (optional migrations), set the others one at a time.
    const wipe: Record<string, unknown> = { deleted_at: deletedAt, cancellation_notice: null, cancelled_by: null, fee_waived_at: null, free_pass_used: false };
    const wipeOne = (patch: Record<string, unknown>) => supabaseAdmin.from('sessions').update(patch)
      .eq('id', session_id!).not('payment_status', 'in', unpaid);
    const { error: wipeErr } = await wipeOne(wipe);
    if (wipeErr) for (const [k, v] of Object.entries(wipe)) await wipeOne({ [k]: v });

    // Duplicate rows at the exact same slot (recurring sync sometimes leaves a
    // twin that would still get a reminder). Only when this session was live,
    // and only scheduled, unpaid twins.
    if (sessionRow.status !== 'cancelled' && sessionRow.client_id && sessionRow.session_date) {
      const sweep = (patch: Record<string, unknown>) => supabaseAdmin.from('sessions').update(patch)
        .eq('client_id', sessionRow.client_id).eq('session_date', sessionRow.session_date)
        .neq('id', session_id!).eq('status', 'scheduled').not('payment_status', 'in', unpaid).select('id');
      let { data: twins, error: twinErr } = await sweep(withMark);
      if (isMissing(twinErr)) ({ data: twins, error: twinErr } = await sweep(cancel));
      if (twinErr) console.error('[sessions/delete] twin sweep failed:', dbError(twinErr));
      cancelled += twins?.length ?? 0;
    }
  } else if (sessionRow.client_id && sessionRow.session_date) {
    // The older "cancel and keep the record": the row and any same-slot twins.
    const { data: rows, error: slotErr } = await supabaseAdmin.from('sessions').update(cancel)
      .eq('client_id', sessionRow.client_id).eq('session_date', sessionRow.session_date)
      .neq('status', 'cancelled').select('id');
    if (slotErr) {
      console.error('[sessions/delete] Supabase error:', dbError(slotErr));
      return NextResponse.json({ error: 'Could not delete that. Nothing was changed.' }, { status: 500, headers: noCache });
    }
    cancelled = rows?.length ?? 0;
    changedThisRow = Boolean(rows?.some(r => r.id === session_id));
  } else {
    const { error } = await supabaseAdmin.from('sessions').update(cancel).eq('id', session_id!);
    if (error) {
      console.error('[sessions/delete] Supabase error:', dbError(error));
      return NextResponse.json({ error: 'Could not delete that. Nothing was changed.' }, { status: 500, headers: noCache });
    }
    cancelled = 1;
  }

  // Only now, with the database done, remove THIS occurrence from Google (a
  // series id is resolved to the occurrence first, never the whole series).
  let calendar: 'ok' | 'failed' | 'not_connected' = 'ok';
  if (sessionRow?.gcal_event_id && (wasLive || changedThisRow)) {
    const r = await removeSessionEvent({ gcal_event_id: sessionRow.gcal_event_id, session_date: sessionRow.session_date });
    if (!r.ok) calendar = r.reason === 'not_connected' ? 'not_connected' : 'failed';
  }

  console.log('[sessions/delete] cancelled session(s):', session_id, '· rows:', cancelled);
  return NextResponse.json({ success: true, cancelled, calendar }, { headers: noCache });
}
