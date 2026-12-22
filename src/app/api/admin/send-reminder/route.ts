import { NextRequest, NextResponse } from 'next/server';
import { requireAdmin } from '@/lib/adminAuth';
import { sendSessionReminder } from '@/lib/sendSessionReminder';

const noCache = { 'Cache-Control': 'no-store, no-cache' };

export async function POST(req: NextRequest) {
  const denied = await requireAdmin(req);
  if (denied) return denied;

  let body: { session_id: string; force?: boolean };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body' }, { status: 400 });
  }

  const { session_id } = body;
  if (!session_id) {
    return NextResponse.json({ error: 'session_id is required' }, { status: 400 });
  }

  const result = await sendSessionReminder(session_id, { force: body.force === true });

  if (!result.success) {
    // 409 = a reminder already went out; the UI confirms before resending
    // with force (same pattern as send-receipt).
    if (result.error === 'Reminder already sent') {
      return NextResponse.json(
        { error: result.error, already_sent_at: result.alreadySentAt ?? null },
        { status: 409, headers: noCache },
      );
    }
    // An earlier try may have arrived: same question, honestly worded.
    if (result.maybeSent) {
      return NextResponse.json({ error: result.error, maybe_sent: true }, { status: 409, headers: noCache });
    }
    const status = result.error === 'Session not found' ? 404 : result.skipped ? 400 : 500;
    return NextResponse.json({ error: result.error ?? 'Failed to send reminder' }, { status });
  }

  return NextResponse.json({ success: true, email: result.email }, { headers: noCache });
}
