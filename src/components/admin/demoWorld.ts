// Fixture "world" for the dev-only dashboard demo (/admin-demo): made-up
// clients, Tue/Fri sessions around a fixed "today", and a router that answers
// the admin API calls the real screens make. Pure and React-free so it is unit
// tested. Never real data. Writes are accepted and ignored: nothing is saved
// or sent, and nothing here touches the network.
import { localDublinToUtcIso } from '@/lib/dateUtils';
import { PRACTICE } from '@/practice.config';
import type { PracticeSettings } from '@/lib/practiceSettings';
import type { DriftItem } from '@/lib/calendarDrift';
import type { CalendarEvent, ClientRow, SessionRow, SubmissionRow, TokenRow, WaitlistRow } from './types';
import { demoFollowed } from './demoData';
import { CNIP_ITEMS, type CnipResponse } from '@/lib/questionnaires/cnip';
import { VALUES, type ValuesAnswers } from '@/lib/questionnaires/values';
import { OCIR_SUBSCALES } from '@/lib/questionnaires/ocir';

interface Spec {
  id: string; name: string; email: string; day: 'tue' | 'fri'; time: string;
  every: 1 | 2; fee: number; format: 'in_person' | 'online';
  status: 'active' | 'new' | 'completed'; lowCost?: boolean;
  /** Week offsets (from this week) that are not paid yet. */
  unpaidWeeks?: number[];
  /** First and last week offset with a session. */
  from: number; to: number;
}

// Tuesday 4–8pm and Friday 3–7pm, as Owen's real week runs. Names are invented.
const SPECS: Spec[] = [
  { id: 'demo-c1', name: 'Aoife Example', email: 'aoife@example.com', day: 'tue', time: '16:00', every: 1, fee: 8000, format: 'in_person', status: 'active', from: -14, to: 5 },
  { id: 'demo-c2', name: 'Ciara Sample', email: 'ciara@example.com', day: 'tue', time: '17:00', every: 1, fee: 5000, format: 'online', status: 'active', lowCost: true, unpaidWeeks: [-1], from: -6, to: 5 },
  { id: 'demo-c3', name: 'Tom Placeholder', email: 'tom@example.com', day: 'tue', time: '18:00', every: 2, fee: 8000, format: 'in_person', status: 'active', from: -6, to: 4 },
  { id: 'demo-c4', name: 'Sam Tester', email: 'sam@example.com', day: 'fri', time: '15:00', every: 1, fee: 8000, format: 'in_person', status: 'active', unpaidWeeks: [-1], from: -6, to: 5 },
  { id: 'demo-c5', name: 'Nora Invented', email: 'nora@example.com', day: 'fri', time: '16:00', every: 2, fee: 8000, format: 'online', status: 'active', from: -6, to: 4 },
  { id: 'demo-c6', name: 'Orla Fictional', email: 'orla@example.com', day: 'fri', time: '17:00', every: 1, fee: 8000, format: 'online', status: 'active', unpaidWeeks: [-2], from: -6, to: 5 },
  { id: 'demo-c7', name: 'Jamie Demo', email: 'jamie@example.com', day: 'fri', time: '18:00', every: 1, fee: 8000, format: 'in_person', status: 'active', from: -5, to: 5 },
  { id: 'demo-c8', name: 'Niamh Pretend', email: 'niamh@example.com', day: 'tue', time: '19:00', every: 1, fee: 8000, format: 'in_person', status: 'new', from: 1, to: 1 },
  // Every 2 weeks on Tom's off weeks, an hour later: shows the "Suggested change" card.
  { id: 'demo-c10', name: 'Ben Example', email: 'ben@example.com', day: 'tue', time: '19:00', every: 2, fee: 8000, format: 'online', status: 'active', from: 3, to: 7 },
  { id: 'demo-c9', name: 'Declan Sample', email: 'declan@example.com', day: 'fri', time: '19:00', every: 1, fee: 8000, format: 'online', status: 'completed', from: -40, to: -3 },
];

const PAID_VIA_DEMO: Record<string, string> = { 'demo-c1': 'revolut', 'demo-c2': 'cash', 'demo-c3': 'card', 'demo-c7': 'revolut' };

/** Old paid sessions that never got a receipt (week offsets): the "Needs receipt" pile. */
const NO_RECEIPT_WEEKS: Record<string, number[]> = {
  'demo-c1': [-6, -5], 'demo-c2': [-6], 'demo-c3': [-6], 'demo-c5': [-6, -5], 'demo-c7': [-5],
};

/** Cancelled and missed sessions (made-up): "spec id:week offset" -> what happened. All unpaid. */
const iso = (nowMs: number, daysAgo: number) => new Date(nowMs - daysAgo * 86_400_000).toISOString();
function missedDemo(nowMs: number): Record<string, Partial<SessionRow>> {
  return {
    'demo-c1:-3': { status: 'cancelled', cancelled_at: iso(nowMs, 24), cancelled_by: 'client', cancellation_notice: 'early', fee_waived_at: iso(nowMs, 24) },
    'demo-c1:-7': { status: 'cancelled', cancelled_at: iso(nowMs, 49), cancelled_by: 'client', cancellation_notice: 'late', fee_waived_at: iso(nowMs, 49) },
    'demo-c2:-2': { status: 'cancelled', cancelled_at: iso(nowMs, 15), cancelled_by: 'client', cancellation_notice: 'late' },
    // Jamie Demo: this year's free pass used on a late cancellation (no charge).
    'demo-c7:-3': { status: 'cancelled', cancelled_at: iso(nowMs, 15), cancelled_by: 'client', cancellation_notice: 'late', fee_waived_at: iso(nowMs, 15), free_pass_used: true },
    'demo-c4:-3': { status: 'no_show' },
    'demo-c5:-2': { status: 'cancelled' },
    'demo-c6:-4': { status: 'cancelled', cancelled_at: iso(nowMs, 30), cancelled_by: 'therapist', fee_waived_at: iso(nowMs, 30) },
    'demo-c3:-4': { status: 'cancelled', cancelled_at: iso(nowMs, 29), cancelled_by: 'client', cancellation_notice: 'late', fee_waived_at: iso(nowMs, 20) },
  };
}

export interface DemoWorld {
  nowMs: number;
  clients: ClientRow[];
  sessions: SessionRow[];
  events: CalendarEvent[];
  drift: DriftItem[];
  tokens: TokenRow[];
  submissions: SubmissionRow[];
  waitlist: WaitlistRow[];
  prompts: Array<Record<string, unknown>>;
  settings: PracticeSettings;
  /** false shows the "Calendar not connected" warning (demo: add ?calendar=off to the URL). */
  calendarConnected: boolean;
}

function dublinDate(nowMs: number): { y: number; m: number; d: number } {
  // `nowMs` is a Tuesday 15:20 Dublin (see demoClock): UTC date is the same day.
  const dt = new Date(nowMs);
  return { y: dt.getUTCFullYear(), m: dt.getUTCMonth(), d: dt.getUTCDate() };
}

function isoAt(nowMs: number, weekOffset: number, day: 'tue' | 'fri', time: string): string {
  const { y, m, d } = dublinDate(nowMs);
  const date = new Date(Date.UTC(y, m, d + weekOffset * 7 + (day === 'fri' ? 3 : 0))).toISOString().slice(0, 10);
  return localDublinToUtcIso(`${date}T${time}`);
}

function demoSettings(): PracticeSettings {
  return {
    businessName: PRACTICE.businessName,
    practitionerName: PRACTICE.practitionerName,
    practitionerFirstName: PRACTICE.practitionerFirstName,
    jobTitle: PRACTICE.jobTitle,
    accreditation: { ...PRACTICE.accreditation },
    email: PRACTICE.email,
    telephone: PRACTICE.telephone,
    telephoneDisplay: PRACTICE.telephoneDisplay,
    hasInPerson: PRACTICE.hasInPerson,
    address: { ...PRACTICE.address },
    geo: { ...PRACTICE.geo },
    serviceArea: PRACTICE.serviceArea,
    mapsEmbedUrl: PRACTICE.mapsEmbedUrl,
    fees: { ...PRACTICE.fees },
    sessionMinutes: PRACTICE.sessionMinutes,
    priceRange: PRACTICE.priceRange,
    openingHours: PRACTICE.openingHours.map(h => ({ ...h })),
    availability: PRACTICE.availability.map(s => ({ ...s })),
    acceptingNewClients: PRACTICE.acceptingNewClients,
    waitlistNotice: PRACTICE.waitlistNotice,
    telehealthUrl: PRACTICE.telehealthUrl,
    stripeLinks: { ...PRACTICE.stripeLinks },
    gtmId: PRACTICE.gtmId,
    googleSiteVerification: PRACTICE.googleSiteVerification,
    socials: {
      instagram: PRACTICE.socials.instagram,
      psychologyToday: PRACTICE.socials.psychologyToday,
      directoryProfiles: [...PRACTICE.socials.directoryProfiles],
    },
  };
}

/** Build the whole fake practice around `nowMs` (a Tuesday 15:20, Dublin). */
export function buildDemoWorld(nowMs: number, opts: { calendarConnected?: boolean } = {}): DemoWorld {
  const sessions: SessionRow[] = [];
  const clients: ClientRow[] = [];
  const events: CalendarEvent[] = [];
  const prompts: DemoWorld['prompts'] = [];
  const venue = PRACTICE.address.venue || PRACTICE.address.streetAddress;

  const missed = missedDemo(nowMs);
  for (const spec of SPECS) {
    const own: SessionRow[] = [];
    for (let w = spec.from; w <= spec.to; w++) {
      if (spec.every === 2 && (w - spec.from) % 2 !== 0) continue;   // every other week, counted from the first
      const when = isoAt(nowMs, w, spec.day, spec.time);
      const past = new Date(when).getTime() < nowMs;
      const unpaid = past && (spec.unpaidWeeks ?? []).includes(w);
      const s: SessionRow = {
        id: `${spec.id}-s${w + 10}`,
        client_id: spec.id,
        session_date: when,
        session_format: spec.format,
        format_confirmed: true,
        location: spec.format === 'in_person' ? venue : null,
        fee: spec.fee,
        status: past ? 'attended' : 'scheduled',
        payment_status: past && !unpaid ? 'paid' : 'unpaid',
        stripe_payment_link_url: null,
        paid_at: past && !unpaid ? when : null,
        // How they paid, where recorded (the rest show Money's older derivation).
        paid_via: past && !unpaid ? PAID_VIA_DEMO[spec.id] ?? null : null,
        // Most past sessions had a receipt; one paid Friday did not (shows "needs receipt").
        receipt_sent_at: past && !unpaid && !(spec.id === 'demo-c6' && w === -1) && !(NO_RECEIPT_WEEKS[spec.id] ?? []).includes(w) ? when : null,
        notes: null,
        gcal_event_id: spec.status === 'completed' ? null : `demo-evt-${spec.id}-${w + 10}`,
        session_reminders: [],
      };
      const m = missed[`${spec.id}:${w}`];
      if (m && past) {
        Object.assign(s, m, { payment_status: 'unpaid', paid_at: null, paid_via: null, receipt_sent_at: null });
        if (m.status === 'cancelled') s.gcal_event_id = null;
      }
      own.push(s);
      // Did they pay? only asks about sessions from the last 14 days; older unpaid ones are counted elsewhere.
      if (unpaid && new Date(when).getTime() >= nowMs - 14 * 86_400_000) {
        prompts.push({
          session_id: s.id, session_date: when, fee: spec.fee,
          label: `${spec.name.split(' ')[0]} ${spec.name.split(' ')[1][0]}.`,
          client_name: spec.name, client_email: spec.email, client_low_cost: Boolean(spec.lowCost), receipt_sent_at: null, snoozed: false,
        });
      }
      if (s.gcal_event_id && when) {
        const end = new Date(new Date(when).getTime() + PRACTICE.sessionMinutes * 60_000).toISOString();
        events.push({ id: s.gcal_event_id, title: `Session — ${spec.name}`, start: when, end, location: s.location ?? undefined });
      }
    }
    sessions.push(...own);
    clients.push({
      id: spec.id, full_name: spec.name, email: spec.email, phone: null,
      date_of_birth: null, emergency_contact_name: null, emergency_contact_phone: null,
      gp_name: null, gp_phone: null, session_fee: spec.fee, status: spec.status,
      created_at: isoAt(nowMs, spec.from - 1, spec.day, '09:00'),
      notes: null, is_low_cost: Boolean(spec.lowCost), reminders_opted_out: false,
      sessions: own,
    });
  }

  // A Google event that is not a client session (shows the "not linked to a client" notice).
  const supStart = new Date(new Date(isoAt(nowMs, 0, 'tue', '12:30')).getTime() + 24 * 3600_000).toISOString();
  events.push({
    id: 'demo-evt-supervision', title: 'Supervision', start: supStart,
    end: new Date(new Date(supStart).getTime() + 3600_000).toISOString(),
  });

  const jamie = sessions.find(s => s.client_id === 'demo-c7' && s.status === 'scheduled');
  // A PAID session moved in Google: the app never moves a paid session by itself, so it stays here for a tap.
  if (jamie) jamie.payment_status = 'paid';
  const drift: DriftItem[] = jamie ? [{
    key: `moved_in_google:${jamie.id}:${jamie.gcal_event_id}`,
    kind: 'moved_in_google', clientId: 'demo-c7', clientName: 'Jamie Demo',
    sessionId: jamie.id, eventId: jamie.gcal_event_id ?? undefined, eventTitle: 'Session — Jamie Demo',
    appStart: jamie.session_date,
    googleStart: new Date(new Date(jamie.session_date).getTime() + 60 * 60_000).toISOString(),
  }] : [];

  const nora = sessions.find(s => s.client_id === 'demo-c5' && s.status === 'scheduled');
  if (nora) {
    drift.push({
      key: `not_in_google:${nora.id}`,
      kind: 'not_in_google', clientId: 'demo-c5', clientName: 'Nora Invented',
      sessionId: nora.id, appStart: nora.session_date,
    });
  }

  const created = isoAt(nowMs, -1, 'tue', '10:00');
  return {
    nowMs, clients, sessions, events, drift, prompts,
    tokens: [{
      id: 'demo-t1', token: 'demo-token', client_name: 'Niamh Pretend', client_email: 'niamh@example.com',
      created_at: created, expires_at: isoAt(nowMs, 2, 'tue', '10:00'), is_used: false,
    }],
    submissions: [{
      id: 'demo-f1', client_id: 'demo-c1', full_name: 'Aoife Example', email: 'aoife@example.com',
      session_format: 'in_person', submitted_at: isoAt(nowMs, -6, 'tue', '09:30'),
    }],
    waitlist: [
      { id: 'demo-w1', full_name: 'Ruairi Imagined', email: 'ruairi@example.com', phone: null, reason: null, status: 'waiting', created_at: created, contacted_at: null, format_preference: 'online' },
      { id: 'demo-w2', full_name: 'Maeve Notreal', email: 'maeve@example.com', phone: null, reason: null, status: 'waiting', created_at: created, contacted_at: null, format_preference: 'either' },
    ],
    settings: demoSettings(),
    calendarConnected: opts.calendarConnected ?? true,
  };
}

export interface DemoReply { status: number; body: unknown }

const ok = (body: unknown = { ok: true, demo: true }): DemoReply => ({ status: 200, body });

/** Answer one admin API call. Reads come from the world; writes are accepted
 *  and ignored (the screen shows its normal success message). */
export function demoRoute(world: DemoWorld, method: string, rawUrl: string, body?: unknown): DemoReply {
  const url = new URL(rawUrl, 'http://demo.invalid');
  const path = url.pathname;
  const m = method.toUpperCase();

  if (m !== 'GET') {
    if (path === '/api/admin/passkey/register/options') return ok({ options: { challenge: 'demo-challenge', rp: { id: 'localhost', name: 'Demo' }, user: { id: 'ZGVtbw', name: 'dashboard', displayName: 'Dashboard' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }], hints: ['client-device'] }, label: 'Test device' });
    if (path === '/api/admin/passkey/register/verify') return ok({ ok: true, demo: true });
    if (path === '/api/admin/mark-attended') return ok({ ok: true, demo: true, paid: false, receipt_sent: false });
    if (path === '/api/admin/mark-paid') {
      let send = false;
      try { send = JSON.parse(String(body ?? '{}')).send_receipt === true; } catch { /* plain */ }
      return ok({ ok: true, demo: true, success: true, ...(send ? { receipt_sent: true } : {}) });
    }
    if (path === '/api/admin/clients/fee') {
      let dry = false;
      try { dry = JSON.parse(String(body ?? '{}')).dry_run === true; } catch { /* apply */ }
      const last = new Date(world.nowMs + 14 * 7 * 86_400_000).toISOString();
      return ok(dry ? { ok: true, demo: true, dry_run: true, count: 14, last } : { ok: true, demo: true, success: true, count: 14, last });
    }
    if (path === '/api/admin/payment-prompts') return ok({ ok: true, demo: true, outcome: 'paid', receipt_requested: false });
    if (path === '/api/admin/questionnaires/send') return ok({ ok: true, demo: true, urls: {}, emailed: true, email_error: null });
    if (path === '/api/admin/sessions') return ok({ ok: true, demo: true, calendarAdded: true });
    // Edit and Delete change the fake world, so a screenshot can show the result.
    if (path === '/api/admin/sessions/delete' || path === '/api/admin/sessions/update') {
      let b: Record<string, unknown> = {};
      try { b = JSON.parse(String(body ?? '{}')); } catch { /* none */ }
      const s = world.sessions.find(x => x.id === b.session_id);
      if (s && path.endsWith('/delete')) { s.status = 'cancelled'; s.deleted_at = new Date(world.nowMs).toISOString(); s.gcal_event_id = null; }
      if (s && path.endsWith('/update')) {
        if (typeof b.fee === 'number') s.fee = Math.round(b.fee * 100);
        if (typeof b.notes === 'string') s.notes = b.notes || null;
        if (b.session_format === 'online' || b.session_format === 'in_person') s.session_format = b.session_format;
        if (typeof b.session_date === 'string') {
          const ms = new Date(`${b.session_date}:00Z`).getTime(); // demo clock: treat the typed wall time as the shown time
          if (!Number.isNaN(ms)) s.session_date = new Date(ms).toISOString();
        }
      }
      return ok({ ok: true, demo: true, success: true, cancelled: 1, calendar: 'ok' });
    }
    if (path === '/api/admin/sessions/receipt-not-needed') {
      let n = 1;
      try { const ids = JSON.parse(String(body ?? '{}')).session_ids; if (Array.isArray(ids)) n = ids.length; } catch { /* one */ }
      return ok({ ok: true, demo: true, success: true, changed: n });
    }
    if (path === '/api/admin/agreements/send') {
      let ids: unknown[] = [];
      try { const v = JSON.parse(String(body ?? '{}')).client_ids; if (Array.isArray(v)) ids = v; } catch { /* none */ }
      return ok({ ok: true, demo: true, sent: ids.length, failed: 0, skipped: [], unrecorded: 0, sent_ids: ids, failed_ids: [], unconfirmed_ids: [], not_sent_yet_ids: [] });
    }
    if (path.startsWith('/api/admin/calendar/followed')) return ok();
    return ok();
  }

  switch (path) {
    case '/api/admin/clients': return ok({ clients: world.clients });
    case '/api/intake/tokens': return ok({ tokens: world.tokens });
    case '/api/intake/submissions': return ok({ submissions: world.submissions });
    case '/api/auth/google/status': return ok(world.calendarConnected ? { connected: true, email: 'diary@example.com' } : { connected: false });
    case '/api/admin/reminders/status':
      return ok({
        lastRun: { ran_at: new Date(world.nowMs - 9 * 3600_000).toISOString(), outcome: 'completed', candidates: 3, sent: 3, skipped: 0, failed: 0, detail: null },
        emailsEnabled: true,
      });
    case '/api/admin/waitlist': return ok({ waitlist: world.waitlist });
    case '/api/admin/calendar': {
      const weekOffset = Number(url.searchParams.get('weekOffset') ?? 0);
      const weeks = Number(url.searchParams.get('weeks') ?? 1);
      const { y, m: mo, d } = dublinDate(world.nowMs);
      const from = Date.UTC(y, mo, d - 1 + weekOffset * 7);
      const to = from + weeks * 7 * 86_400_000;
      const events = world.events.filter(e => { const t = new Date(e.start).getTime(); return t >= from && t < to; });
      return ok({ connected: true, events, changed: 0, drift: weekOffset === 0 ? world.drift : [] });
    }
    case '/api/admin/agreements': return ok({ available: true, statuses: demoAgreementStatuses(world) });
    case '/api/admin/calendar/followed': return ok({ items: demoFollowed });
    case '/api/admin/payment-prompts': return ok({ prompts: world.prompts });
    case '/api/admin/settings': return ok({ settings: world.settings, saved: true, updated_at: null });
    case '/api/admin/accreditation': return ok({ entries: [
      { id: 'demo-a1', kind: 'supervision', entry_date: '2026-10-14', hours: 1.5, detail: 'Group supervision' },
      { id: 'demo-a2', kind: 'own_therapy', entry_date: '2026-10-28', hours: 1, detail: null },
      { id: 'demo-a3', kind: 'cpd', entry_date: '2026-11-05', hours: 6, detail: 'Training day' },
    ] });
    case '/api/admin/mfa': return ok({ enabled: true });
    case '/api/admin/passkey/status': return ok({ available: true });
    case '/api/admin/passkey/list': return ok({ available: true, devices: [
      { id: '00000000-0000-4000-8000-000000000001', label: 'Test iPhone', created_at: '2026-11-20T10:00:00Z', last_used_at: '2026-12-01T18:30:00Z', synced: true },
      { id: '00000000-0000-4000-8000-000000000002', label: 'Test MacBook', created_at: '2026-11-22T09:00:00Z', last_used_at: null, synced: false },
    ] });
    case '/api/admin/questionnaires': return ok({ responses: demoQuestionnaires(world), pending: [] });
    case '/api/admin/sessions/series': return ok({ series: { id: 'demo-series', interval_weeks: 1 } });
    case '/api/admin/sessions': {
      const id = url.searchParams.get('client_id');
      return ok({ sessions: world.sessions.filter(s => s.client_id === id) });
    }
    default:
      return { status: 404, body: { error: `Demo has no fixture for ${path}` } };
  }
}

/** Made-up agreement statuses: the first demo client signed, the second was sent one, the rest were never asked. */
function demoAgreementStatuses(world: DemoWorld) {
  const day = 86_400_000;
  const [a, b] = world.clients;
  return [
    a && { client_id: a.id, state: 'signed', asked_at: new Date(world.nowMs - 5 * day).toISOString(), sent_at: new Date(world.nowMs - 5 * day).toISOString(), signed_at: new Date(world.nowMs - 4 * day).toISOString() },
    b && { client_id: b.id, state: 'sent', asked_at: new Date(world.nowMs - 3 * day).toISOString(), sent_at: new Date(world.nowMs - 3 * day).toISOString(), signed_at: null },
  ].filter(Boolean);
}

/** Made-up OCI-R answers with the given area sums (0 to 12), in OCIR_SUBSCALES order. */
function ocirAnswers(sums: number[]) {
  const items = Array<number>(18).fill(0);
  OCIR_SUBSCALES.forEach((sc, i) => sc.items.forEach((n, j) => { items[n - 1] = Math.floor((sums[i] + j) / 3); }));
  return { items };
}

/** Made-up questionnaire results. Aoife: two C–NIP–2, four OCI-R and a values
 *  worksheet. Sam: one of each of C–NIP–2 and OCI-R. Declan: OCI-Rs going back
 *  more than six months. Everyone else: none. */
function demoQuestionnaires(world: DemoWorld) {
  const cnip = (shift: number) => ({
    items: Object.fromEntries(CNIP_ITEMS.map((it, i) => [it.id, (((i + shift) % 7) - 3) as CnipResponse])),
    additional: [],
  });
  const ids = VALUES.map(v => v.id);
  const values: ValuesAnswers = {
    ratings: Object.fromEntries(ids.map((id, i) => [id, i % 3 === 0 ? 'very' : i % 3 === 1 ? 'quite' : 'not'])) as ValuesAnswers['ratings'],
    ownValues: {},
    top: ids.filter((_, i) => i % 3 === 0).slice(0, 6),
    neglected: ids.slice(1, 3),
    areas: {},
    step: { action: 'Walk with a friend on Sundays', value: 'friendship', obstacles: 'Busy weeks', worth: 'It would help me feel connected' },
  };
  const at = (weeks: number) => new Date(world.nowMs - weeks * 7 * 86_400_000).toISOString();
  return [
    { id: 'demo-q2', client_id: 'demo-c1', kind: 'cnip', answers: cnip(2), scores: null, submitted_at: at(2) },
    { id: 'demo-q1', client_id: 'demo-c1', kind: 'cnip', answers: cnip(0), scores: null, submitted_at: at(10) },
    ...[[13, 2, 10, 5, 4, 3, 10], [9, 2, 8, 4, 3, 2, 8], [5, 2, 9, 5, 3, 3, 9], [1, 2, 6, 3, 2, 2, 6]].map(([weeks, ...sums], i) => (
      { id: `demo-ocir-a${i}`, client_id: 'demo-c1', kind: 'ocir', answers: ocirAnswers(sums), scores: null, submitted_at: at(weeks) })),
    { id: 'demo-ocir-sam', client_id: 'demo-c4', kind: 'ocir', answers: ocirAnswers([1, 9, 2, 1, 1, 3]), scores: null, submitted_at: at(2) },
    ...[[39, 3, 9, 6, 5, 4, 11], [30, 3, 8, 6, 4, 4, 9], [17, 2, 6, 4, 3, 3, 7], [4, 1, 4, 3, 2, 2, 4]].map(([weeks, ...sums], i) => (
      { id: `demo-ocir-d${i}`, client_id: 'demo-c9', kind: 'ocir', answers: ocirAnswers(sums), scores: null, submitted_at: at(weeks) })),
    { id: 'demo-q3', client_id: 'demo-c1', kind: 'values', answers: values, scores: null, submitted_at: at(9) },
    // Sam Tester: one C–NIP–2 with the "something I'd dislike" box ticked (the flagged-answer line).
    { id: 'demo-q4', client_id: 'demo-c4', kind: 'cnip', answers: { ...cnip(4), additional: ['frequency', 'dislike'] }, scores: null, submitted_at: at(3) },
  ];
}
