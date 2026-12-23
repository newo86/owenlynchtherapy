# Operations & current state

Snapshot of how the live systems work and what to watch out for, so a fresh
session can pick up without re-discovering everything. Pairs with AGENTS.md
(loaded automatically) and docs/STYLE-GUIDE.md (public-site design).

Repo: `newo86/owenlynchtherapy` · deploy: push to `main` → Vercel production.

---

## Cookie consent (Google Analytics)

Google Analytics (via Tag Manager, `PRACTICE.gtmId`) runs only after the visitor presses **Accept** on the cookie banner (`src/components/ui/CookieConsent.tsx`, pure rules and tests in `src/lib/analyticsConsent.ts`); nothing from googletagmanager.com is requested before that, and the old `<noscript>` iframe is gone (it cannot be consent-gated). The banner shows on public pages only, never on `PRIVATE_PREFIXES` paths (admin, intake, unsubscribe, values, preferences, waitlist, agreement, payment-confirmed), with equal "Accept" and "Reject" buttons and a Privacy policy link. The choice is kept in `localStorage` (`ol-analytics-consent`) for 6 months. The footer's "Cookie settings" reopens it; choosing Reject removes the `_ga*` cookies the page can see and Tag Manager does not load on the next page. Vercel Web Analytics is cookieless and unchanged. No CSP change was needed.

## Email — master kill switch

All outgoing email flows through `getResend()` in `src/lib/resend.ts`, which
has a **kill switch**: email only sends when the env var **`EMAILS_ENABLED === 'true'`**.
Anything else (unset/false) silently blocks every send.

- **Pause ALL email instantly:** set `EMAILS_ENABLED=false` in Vercel (or delete it) and redeploy.
- Sender: Resend, key in `RESEND_API_KEY`. (Rotated once after an incident — if email 401s, the key was revoked; create a new one and update the env + redeploy.)
- This switch gates reminders, receipts, intake emails, contact-form emails, and the Stripe-webhook receipt.

## Reminders (automatic)

- Daily Vercel cron **`/api/admin/reminders/run` at `0 6 * * *` (06:00 UTC ≈ 07:00 Dublin)**, see `vercel.json`.
- Sends **one reminder per client for that day's scheduled sessions** (Dublin time). Session time shown is Dublin-correct (stored UTC → rendered `Europe/Dublin`).
- Hardened after a duplicate-email incident (`src/lib/sendSessionReminder.ts`, `src/app/api/admin/reminders/run/route.ts`):
  1. **GCal check first** — `reconcileCalendar()` runs; if Google is unreachable the run **aborts and sends nothing**.
  2. **One per session per day** — claims a `session_reminders` row before sending, backed by a DB `UNIQUE(session_id, reminder_type)`. Fail-closed: if the claim can't be recorded, nothing sends. A session moved to another Dublin day (dashboard edit or move, following Google or its undo, "use Google's time") has its row renamed by `src/lib/reminderReset.ts` from `email` to `email:<old day>`, so the new day is reminded, and renamed back if the session returns, so moving it away and back (or Undo) never sends a second email about the same day. The sender checks both. Only `email` rows show as "Reminder sent". Every send except a repeat Owen has confirmed carries a Resend idempotency key per session and day, so a retry of a send that only looked failed isn't delivered twice (Resend keeps keys 24 hours).
  3. **Hard cap** `MAX_PER_RUN = 25` — if a run has more candidates it aborts entirely.
  4. **Abort alerts** — any abort emails `info@owenlynchtherapy.com`. So silence each morning = reminders went out fine. Partial failures (with how many went and how many failed) and a failed sessions query email info@ too.
  5. **Backup run** — a second cron at `30 6 * * *` calls the route with `?backup=1`. It exits silently if today's **latest** run finished with no failures; after an abort, a crash or `completed:with-failures` it runs again for the sessions still unsent. It can't double-email (rule 2). Added after 20 Oct 2026, when the main run was killed at Vercel's 60s limit by a hung Supabase request and logged nothing.
  6. **15s request timeout** — `supabaseAdmin` (src/lib/supabase.ts) aborts any request after 15s, so a hang becomes a recorded error instead of a silent function timeout.
- **Payment in reminders and the welcome email:** the pay button uses `PRACTICE.revolutLink` (Revolut checkout) when set. Clients are not offered Stripe while a Revolut link is set (the "pay by card" line left reminders in Dec 2026; the webhook stays on for links in older emails). The new-client welcome email (`welcomePaymentStep` in `src/lib/emailTemplates.ts`) uses Revolut only, states the fee in words, and falls back to Stripe only if no Revolut link is set. Both emails and the agreement say payment is before or at the end of the session. Low-cost clients are told cash in both emails (the flag is sent with `generate-token`, so the client is saved as low cost before the welcome email goes). **The first session is therefore not auto-marked paid**: mark it by hand or from the Revolut statement import. Revolut payments are NOT auto-marked paid — mark them by hand or via the Revolut statement import; Stripe still auto-marks via the webhook.
- **Revolut statement import takes a PDF or a CSV (Dec 2026):** `StatementImport.tsx` reads either file in the browser only: nothing is uploaded, stored or sent to an API route. A PDF is read with `pdfjs-dist` (pinned to 6.5.438, legacy build), imported on demand so it stays out of the main admin bundle; its worker is bundled to our own origin (`/_next/static/media/`), which the admin CSP already allows (`script-src 'self'`, `worker-src` falls back to it), and if a worker can't start it parses on the main thread. No CSP change. The pure table reader is `src/components/admin/revolutPdfStatement.ts` (positioned text items in, incoming transactions out: only amounts under the "Money in" column; Balance and Money out are ignored; pending/reverted sections skipped). If Revolut changes the PDF layout and nothing is recognised, the card says so and points to the CSV.
- **Client opt-out:** reminder emails carry a signed unsubscribe link → `/unsubscribe` → sets `clients.reminders_opted_out`. Togglable per client in the record modal. Honoured by both the cron and manual sends.
- **Manual Remind button** refuses a repeat: if a reminder already went out for that session the route returns 409 and the modal asks before resending (`force`).
- **Phone home (≤768px)** is `MobileHome.tsx`: today's clients (next session booked or a "Book next" button), one Schedule button, and free times from the Settings working hours minus sessions and busy Google events (all-day and "free" events ignored), each tagged free every week / every 2 weeks / once (`freeSlots.ts`, unit-tested). Booking refuses a repeat that would clash; "Other time" allows any time (e.g. lunchtime) after the same clash check. The session API now returns `calendarAdded` so the phone says if Google didn't take a booking.
- **(Superseded 3 Dec 2026: Google now leads, see "Google Calendar leads" below.) The app is the source of truth for the schedule; Google Calendar is its mirror (19 Nov 2026).** Before that, a job every 5 minutes (`/api/admin/calendar/sync`) made Google the master: it imported, cancelled and moved sessions to match Google, guessing from event titles, so edits in Google only "sometimes" appeared and stale rows lingered (a client moved Mon→Tue in Google kept a second weekly series in the dashboard for months). Now:
  - `reconcileCalendar()` only **reads** Google and **links** sessions to the event they already match (client + same Dublin time). It never changes a session's date, status or existence.
  - **App → Google:** booking, moving, editing and cancelling in the app write to Google, **one session's event only** (`src/lib/googleSessionEvents.ts`). A session booked as a repeating series stores the *series* id; the id is first resolved to that slot's occurrence, so moving or cancelling one session no longer moves or deletes the whole series in Google. Session routes return `calendar: ok | failed | not_connected`.
  - **Google → app is automatic only for deletions and repeat changes on sessions linked by id** (since 27 Nov 2026, see "Following Google" below). Everything else stays a tap: `src/lib/calendarDrift.ts` finds differences (not in Google / moved in Google / cancelled but still in Google / in Google for a client but not in the app) and the dashboard's "Google Calendar doesn't match the app" card lists them with two buttons each (`/api/admin/calendar/fix`, applied by `src/lib/calendarFix.ts`). The server recomputes the differences and acts on the matching key, so the browser can't name an arbitrary event. Nothing changes until the owner taps.
  - **One automatic retry:** the 5-minute job re-creates the Google event for a session made in the app in the last 7 days that still has no Google id (a failed write), max 10 per run. Old unlinked rows, deleted events and moved events are only ever shown for a decision.
  - **Reminders are slot-strict:** a session is reminded only if Google has an event for it at the *same* time. A session moved in Google (and not yet resolved) is held back, not reminded at the app's time.
  - A truncated Google fetch (page cap) disables drift detection and linking: a missing event is never read as a deletion.
- **Which calendar events count as a client's session** (linking, difference detection and the reminder check all use `matchOneActiveClient`): the title must contain the client's full name, or a name part plus "session"/"client". "Walk Orla" or "Day off" never becomes a session; all-day events never do. Events that don't match show in the dashboard's unlinked-events queue to link by hand.

## Google Calendar leads (3 Dec 2026)

Owen's choice: "If I make changes in my Google calendar for info@, automatically
make that change in my dashboard, desktop and app. Use Google as the source of
truth, but if I add a session in my dashboard and it's not in my Google
Calendar, ask if I want it added." The real case: he moved three weekly
clients from Tuesdays to Mondays by creating new Monday repeating events and
ending the Tuesday ones, and the dashboard listed ~55 differences to tap.

Everything below extends the one follower, `src/lib/followGoogle.ts` (one log,
one undo, run by the 5-minute `/api/admin/calendar/sync`):
- **Moved in Google** (an occurrence dragged, or a one-off): the session moves,
  keeping format and fee; the in-person place is recomputed for the new weekday
  (`inPersonAddressFor`). Never onto a time the client already has, never into
  the past.
- **Series moved** (old Tuesday series ended/deleted, new Monday series
  created; or a "this and following" to another weekday): the Tuesday sessions
  that Google no longer has are paired, nearest first and within 3 days, with
  the client's new Google events and **moved** onto them (so payment notes
  stay), the rest are cancelled with the old series. If the Monday events are
  imported first, the later Tuesday cancellations are not counted against the
  caps (a replacement within 3 days from another Google event).
- **New in Google:** an event Owen organised, timed, not "free", inside the
  sync window (last week to 10 weeks ahead), whose title matches exactly one
  active client by the strict matcher, that no session claims (by event id,
  by series + slot, or by the same client at the same time) becomes a session
  linked by the event's id. Fee: the client's `session_fee`
  (`feeForNewSession`). Format: `Format: Online` / `Format: In Person` line in
  the description (what the app writes), or "online" / "in person" in the
  title; otherwise in person with `format_confirmed = false`: **no reminder
  goes out until Owen confirms it**. A close session of the same series (within
  3 days) that the app may have moved (its Google write failed) blocks a twin.
- **Cancelled in the app but present in Google:** cancelled in the last 7 days
  (`cancelled_at`; the session update route now records it) = the app's own
  change whose Google delete failed, so that one occurrence is deleted in
  Google again (never the series). Cancelled earlier, or cancelled by a
  followed deletion, and back in Google: Google wins, the session is brought
  back and what the cancellation recorded is cleared. Cancelled with no record
  of when or by whom: left on the card. Deleted ("booked by mistake") sessions
  are never brought back.
- **In the app but not in Google:** never cancelled by a job. The dashboard's
  "Needs a decision" shows "Aoife Tue 8 Dec 18:00 isn't in your Google
  Calendar" with **Add it to Google** (one event, same title/description as a
  booking, linked by id) or **Cancel session**. The existing 7-day automatic
  retry for a fresh booking whose Google write failed stays.
- **Repeats:** the daily `/api/admin/sessions/extend` cron **stays** (05:32
  UTC): ongoing clients keep being booked ahead from `session_series`. The
  sync only imports events no session claims. When a series ends in
  Google and exactly ONE new repeating series matches that client (different
  weekday/time, a steady 1-4 week rhythm in the window), the client's
  `session_series` row is re-pointed at it (`gcal_event_id` = new series id,
  `anchor_at` = first new occurrence, new interval; recorded as an
  `interval_changed`, undoable) so "How often" keeps working; otherwise the row
  is switched off, so nothing recreates the old weekday. Sessions beyond the 10-week window appear as the window moves.
  The ongoing-client rhythm in the app ("How often") still works for series
  rows that exist.
- **Never touched automatically:** paid or refunded sessions (they stay on the
  card as differences), deleted or past sessions, all-day events, events
  someone else organised, "free" events, titles with a bare first name
  ("Walk Kate").
- **Evidence rules (design/security review, 3 Dec):** an app cancellation is
  never auto-undone: a session is brought back only if the follower cancelled
  it, or Owen created a NEW Google event (its `created` is after `cancelled_at`).
  An edit to the session's own surviving event is left on the card; brought-back
  and imported sessions are `format_confirmed = false` (no reminder until Owen
  confirms). A Google move is followed only when its `updated` is newer than the
  session's `updated_at` (an unmodified occurrence's `updated` may be the whole
  series' stamp, so it counts as unknown; only moved occurrences and one-offs
  give evidence) (added by the migration; unknown = hands off). The only
  write to Google is deleting the session's OWN event again (id, or its series
  occurrence at its original start) when not edited since, logged as
  `google_deleted` (not undoable), alert to info@ if failing over a day. Events
  need `organizer.self` (missing = someone else's), additions `creator.self`,
  type default, not guests-can-modify for moves; imports ignore the
  practitioner's own name parts. Undo skips re-applying only while the exact
  Google state (id + start + updated) is unchanged. A once-a-day summary email
  to info@ lists what the sync changed the day before.
- **Caps:** the existing 10 cancellations per run / 15 per 24 hours (alerts
  info@ once a day), plus **40 moves + additions + reinstatements per run**
  and rolling 24-hour limits of **40 added/reinstated**, **60 moved** and **20
  Google deletes**. Each cap holds only its own kind (the rest of the run goes
  ahead) with one alert a day per reason. The daily extend job also skips a
  series whose Google event is deleted/ended, or whose next ten weeks are all
  cancelled. A truncated or failed Google read does nothing. The
  sync never emails a client.
- **Record and undo:** `moved`, `added`, `reinstated` rows in
  `calendar_followed_changes`, listed on "Followed from Google" in plain words
  ("Added Mon 4 Jan 17:00 for Jane E. (new in Google)", "Moved Paul D. to Mon
  14 Dec 19:00"), each undoable for 7 days: moved = move back; added = cancel
  (and mark deleted if it had no activity; refused once paid); reinstated =
  cancelled again. An undone change isn't re-applied for the same Google state
  and an undone addition isn't added again.
- **Migration:** `supabase/migrations/calendar_followed_kinds.sql` widens the
  kind CHECK. Until it is applied (via `/db-migrate`) the job probes the
  constraint and decides none of the three new kinds; deletions and repeat
  changes keep working.

## Following Google (deletions and "every 2 weeks")

*(The original 27 Nov 2026 rules, still true; "Moves are not followed" below
was replaced by the section above.)*

**Why this changed (27 Nov 2026):** Owen edits his diary in Google Calendar.
"When I delete in Google Calendar it doesn't update in my dashboard, or I
change things to every two weeks and it doesn't update." Since 19 Nov the app
had ignored every Google change until he tapped a button on the differences
card, and the app had no way to change a series' frequency at all. So the
rule is now: the app is still the diary, but it follows **two** kinds of
change made in Google, by itself, safely.

**What is followed** (`src/lib/followGoogle.ts`, run by the 5-minute
`/api/admin/calendar/sync` job right after it reads the calendar window):
1. **One occurrence deleted in Google** (or a one-off event deleted) → that
   session is cancelled in the app.
2. **A whole repeating series deleted in Google** (or ended with "delete this
   and following", or the newer half of an earlier "this and following" edit
   deleted) → its later sessions are cancelled and its `session_series` row
   is switched off.
3. **A series' repeat changed in Google** between weekly and every 2, 3 or 4
   weeks (for all events, or "this and following") → `interval_weeks` and
   `anchor_at` follow, sessions that no longer fall on a Google date are
   cancelled, and when it gets more frequent the new in-between weeks are
   added (gap fill, once). The daily top-up then carries on at the new
   interval from the new anchor.

**Safety rails:**
- Only sessions tied to Google **by id** (their own event id, or the series id
  resolved to that slot's occurrence through `recurringEventId` +
  `originalStartTime`). Never by title or name: "Walk Orla" can't touch a session.
- Only **future** sessions with status `scheduled`. Past, attended, paid or
  already-cancelled sessions are never changed.
- Only events Owen organised: an invitation from someone else is never acted on.
- A deletion needs explicit evidence: Google reports the event or occurrence
  as `cancelled` (or 410 Gone), or an EXDATE on the repeat removes a date the
  rule generates (that is how the iPhone Calendar app records "delete this
  event"). Occurrences are read from five weeks before
  now to five weeks after the series' last session; a session whose
  occurrence still isn't in that list is looked up by its occurrence id:
  live means it was moved (not followed), cancelled means deleted, 404 means
  unknown (not followed). At most 20 lookups a run, starting at a different
  one each run. Any Google error, a truncated read or Google not connected →
  **no actions** that run.
- If any part of a series can't be read (for example an old "this and
  following" part Google has purged, which answers 404), that whole series is
  never followed: its differences stay on the "doesn't match" card for a tap.
- When a "this and following" edit in Google only changes details (title,
  place), the app quietly ties the later sessions to the new part, so moving
  or cancelling them in the app still reaches the right Google occurrence.
  That is bookkeeping, not a change, so it isn't listed or capped.
- **Endings far out wait.** A repeat that now ends (UNTIL) is only believed
  once its last date is about four weeks inside the ten-week read window,
  i.e. within roughly six weeks of today, so a "this and following"
  continuation can't be missed. An ending further out is followed once it
  comes within range; until then its later sessions show as differences.
- **Moves are followed since 3 Dec 2026** (see "Google Calendar leads"). Any
  rule the app can't read (monthly, several weekdays, 5+ weeks,
  a repeat not on Irish time).
- **Caps:** if one run would cancel more than **10** sessions in the next ~10
  weeks (the window the dashboard and reminders look at), or that plus the
  cancellations already followed in the **last 24 hours** (counted from
  `calendar_followed_changes`, undone ones excluded) would pass **15**, or it
  would touch more than 80 sessions in all, it applies **none**, emails the
  practice address once per Dublin day (via `getResend()`, so the kill switch
  applies; idempotency key `follow-google-held:<date>`), and the sessions stay
  on the differences card. Once the 15-a-day limit is reached, **every**
  follow (even a single deletion) is held back until enough of the last 24
  hours has passed; resolve them on the card meanwhile.
  (A whole weekly series is ~10 sessions in that window; sessions further out
  in an ended or changed series are cancelled with it, inside the 80.)
- The follow step never emails a client and never sends a reminder. Its only
  write to Google is deleting one occurrence again for a session the app
  cancelled in the last 7 days (3 Dec 2026).
- **Recorded and undoable:** every change is a row in
  `calendar_followed_changes`. The dashboard's "Followed from Google" card
  (desktop below today's sessions; phone below "Did they pay?") lists the last
  7 days with **Undo** (`/api/admin/calendar/followed`). Undo only changes the
  app; Google still shows the change, so the card says to fix it there or it
  will show as a difference. An undone change is not re-applied for the same
  Google state (a later, different change in Google is followed as usual).
  An undone frequency change is forgotten once Google is seen matching the
  app's rhythm again, so changing it in Google again later is followed.
  Undo first checks the series is still as the change left it, and an older
  change can't be undone once a newer one exists for the same series.
- A series being changed from the app ("How often", below) is locked for a
  few minutes and left alone by both the follow step and the daily top-up.
- Differences already covered by a followed change are left off the "doesn't
  match" card (`hideFollowedDrift`).
- Idempotent: a second run finds nothing left to do.
- **Until the migration is applied, nothing is followed** (the job checks the
  table first).

**Changing how often in the app:** the client record shows "How often:
Weekly / Every 2 weeks" for a client with an active series.
Picking the other rhythm shows exactly what changes first ("From Tue 9 Dec,
every 2 weeks. Cancels 4 sessions: … Google Calendar will be updated. Your
client isn't emailed."), via `POST /api/admin/sessions/series/interval`
(preview without `confirm`, apply with `confirm: true`). The change starts
from the client's next session. The series row is claimed first with a
short lock (`change_lock_until` + a random `change_lock_token`): a double
tap, a second tab or the background jobs can't act on it at the same time,
only the request holding the token can run or release it, and a refused
claim says "This changed meanwhile, so nothing was done". All the database
steps run in one transaction (`apply_series_interval_change`, which also
checks the token and that the rhythm and Google id are still what was
claimed). If the transaction reports a failure, the app re-reads the series
first: if the change did save (the answer was lost on the way back), it
carries on; if it can't tell, it leaves Google alone and says so; only a
real failure deletes the new Google repeat (or puts an in-place rule edit
back). Google is updated to match
(`src/lib/seriesInterval.ts`): the old repeating event is ended the day before
("this and following") and a new one starts on the new rhythm, so past
occurrences in Google stay exactly as they were. If Google isn't connected or
refuses, nothing changes in the app either (otherwise the 5-minute job would
follow Google's old rhythm straight back). Sessions moved by hand keep their
time and get their own one-off event.

**Test bench:** `src/lib/testing/fakeGoogleCalendar.ts` (Google's id formats,
deleted occurrences, splits, paging, outages) and `memoryFollowStore.ts`;
scenarios in `src/lib/followGoogle.test.ts` and `src/lib/googleLeads.test.ts` (Tuesday→Monday for three clients, moves, new events, app-only sessions, cancelled-in-app, paid untouched, caps, undo; deletions, series deleted/ended,
weekly ↔ fortnightly both ways, moves not followed, app writes only one
occurrence, both clock-change weekends, truncated reads, Google down, the cap,
"Walk Orla", all-day events, re-runs, undo).

**Migrations needed:** `supabase/migrations/calendar_followed_kinds.sql` (3 Dec 2026, after `calendar_followed_changes.sql`; moves, additions and reinstatements wait for it) and `supabase/migrations/calendar_followed_changes.sql`
(needs `session_series.sql` first, for its foreign key; until applied nothing
is followed) and `supabase/migrations/session_series_change.sql` (the lock
column and the transaction function; until applied "How often" refuses with
"needs a one-off database update"), both via `/db-migrate`.

## Payment prompts ("Did they pay?")

Most clients pay by Revolut transfer to Owen's personal account, which no software can see. So after a session the app asks **Owen**, never the client.

- **One email a week, on Sunday.** Cron `/api/admin/payment-prompts/run` at `15 * * * 0` (`vercel.json`: hourly, Sundays, UTC). The code decides by Dublin time: it sends at the first run from 10:00 Dublin on Sunday (10:15 winter and summer), up to 22:00; later runs that day only retry if nothing went. Any other day does nothing. Vercel Cron calls it as `GET` with the `CRON_SECRET` bearer; the admin cookie is accepted only on `POST` (a manual run, same Sunday rule), so another website can't trigger it with a link. If every run on a Sunday fails, the next Sunday's email catches up (14-day window).
- **The dashboard card is separate** and unchanged by this: it lists sessions as they finish, every day, whether or not any email has gone.
- **A session is due** when: it ended (start + `PRACTICE.sessionMinutes`) 15+ minutes ago; it started in the last 14 days (email and card; no backlog flood); status is `scheduled` or `attended`, or a late cancellation / no-show; `payment_status` is `unpaid`; fee > 0; its `payment_prompts` row isn't resolved and isn't snoozed. Rules live in `src/lib/paymentPrompts.ts` (unit-tested). An unanswered session is usually in two Sunday emails at most, then it leaves the window and shows as "older, not marked paid" in Needs a decision.
- **One digest email** to the practice address (`PRACTICE.email`) only, never a client. Subject has no names ("Did they pay? 2 sessions to check"). Each session has two buttons: Paid, email receipt / Paid, no receipt. Which is the main one follows `src/lib/paidAction.ts` (plain "Paid" first for low-cost clients; no receipt button without an email address or once a receipt has gone). The links go to `/admin/intake?payprompt=<session id>&choice=<choice>` and carry **no secret**: nothing happens until Owen is logged in and taps the confirm in the dashboard "Did they pay?" card.
- **Safety rules:** quiet hours (nothing sent 22:00-08:00 Dublin); kill switch (`EMAILS_ENABLED` not `true` = nothing claimed or sent); **one per week**: nothing is sent if any prompt row was already claimed that Sunday, and the send carries the Resend idempotency key `payprompt-weekly:<ISO week>` (a 409 counts as already sent); each prompt row is **claimed before sending** with a conditional write that returns the row (only claimed sessions are emailed), and a failed send gives the claim back (count, last-asked time and snooze); an `invalid_idempotency_key` or other 4xx releases the claims and alerts the practice address; at most 25 sessions per email ("and N more in the dashboard"); at most 5 prompts per session. "Ask me tomorrow" in the dashboard only changes the card's label and holds that session out of an email until 09:00 next day.
- **Answering** (`POST /api/admin/payment-prompts`): re-reads the session first. Already paid -> resolved as `already_paid`, nothing sent. Paid choices use the same close-out as "Session done" (`src/lib/closeOutSession.ts`, also used by `mark-attended`): mark attended, record the payment, and only for "email receipt" send the receipt. If a receipt was asked for but didn't go out the prompt is resolved as `paid_receipt_failed` and stays in the dashboard list with a "Receipt not sent" note and a "Send receipt" retry (via `send-receipt`, after a confirm) until it is sent. The dashboard card lists open prompts via `GET` (snoozed ones flagged). On phones each row is one line plus a "Did they pay?" button that opens a bottom sheet; amounts show only in the sheet's confirm.
- **Read-only schedule snapshot** `GET /api/admin/schedule-snapshot?days=14` is what the practice-manager agent reads (it has WebFetch only: no Bash, no Calendar tools; no WebFetch allow rule exists, so every fetch, the snapshot included, prompts Owen). The environment network secret is added to every request to owenlynchtherapy.com from any process in the session, which is acceptable only because the snapshot is read-only and minimal. The ask-list in `.claude/settings.json` only slows a session down; the real controls are branch protection on `main` and the security-gate hook. Bearer token **`SCHEDULE_READ_TOKEN`** only; the admin cookie is not accepted. Unset or shorter than 32 characters = 503; wrong = 401, and repeated failures from one IP are blocked (429) before the token is compared. Returns `{ sessions: [{when, client: "Aoife E.", status, payment: "paid" | "not marked paid"}], busy: [{start, end}] }` for now minus/plus `days` (1-31). `busy` is Google Calendar events in that window that are not a session (times only: no titles, descriptions, attendees, locations or ids; all-day and "free" events ignored). If Google isn't connected or can't be read: `busy: []` and `busyUnavailable: true`, never an error detail. No emails, fees or notes. `no-store`.
- **Generating and storing `SCHEDULE_READ_TOKEN`:** `openssl rand -base64 32`. It lives only in the Vercel env vars and as an environment **network secret** for `owenlynchtherapy.com` in the agent's environment settings. Never in the repo, a `.env` file or a prompt. Rotate by generating a new one, updating both places, and redeploying.
- **Migration needed:** `supabase/migrations/payment_prompts.sql` via `/db-migrate`. Until it is applied the cron fails closed (sends nothing) and the card stays empty.
- Dev-only preview: `/admin-demo` (404 everywhere except `next dev`) renders the card with made-up data.

## How a client paid (Revolut / Cash / Card)

When Owen marks a session paid (desktop session panel, phone session page) he picks **Revolut, Cash or Card** (starts on Revolut, or Cash for a low-cost client). `POST /api/admin/mark-paid` and `POST /api/admin/mark-attended` (via `closeOutSession`) take an optional `paid_via` (`revolut | cash | card | other`; anything else, including `stripe`, is a 400; `stripe` is valid in the database column only, for the webhook) and store it on the `payments` ledger row. The old `method` column (`stripe | cash | manual`) is unchanged. Stripe payments stay automatic and show as "Card (Stripe)". `GET /api/admin/clients` adds `paid_via` to each session that has one; Money's "How people paid" uses it and falls back to the old derivation (Stripe intent = card, low-cost = cash, else "Not recorded") for sessions without. **Migration `supabase/migrations/payments_paid_via.sql` via `/db-migrate`; optional:** until it is applied the app detects the missing column, records the payment without it, and keeps working.

**Changing a client's fee, and "Paid a different amount?" (Dec 2026).** The client record (desktop `ClientDetail`, phone client page) has a "Fee" row with Change. `POST /api/admin/clients/fee` (`{ client_id, fee_eur (whole euros, 1–500), dry_run? }`): the dry run returns `{ count, last }` and the page states it before Owen confirms; applying sets `clients.session_fee` and re-prices that client's sessions that are `scheduled` AND `unpaid` from the start of today (Europe/Dublin) on, as one conditional update (rule in `src/lib/sessionFee.ts`). Paid, refunded, cancelled, attended and past sessions are never touched, so receipts already sent stay true. This matters because the ongoing-series job copies the fee of the latest live session (`sessionSeries.ts`). The fee is not in Google Calendar events, so there is no Google write; nobody is emailed. `mark-paid` takes an optional `amount_eur` (whole euros 1–500, else 400): when it differs it sets `sessions.fee` in the same conditional unpaid-to-paid update and logs that amount in `payments.amount_cents`; the later receipt uses the real amount. Only "Mark as paid" in the two session panels offers it, and a receipt sent from there is for that amount (the one-tap "Session done", the row menu and the "Did they pay?" yes-path still record the session's own fee). Unmarking a session keeps the amount that was entered. Both inputs are whole euros only because receipts print whole euros (`Math.round(fee / 100)`). No migration.

**"No receipt needed" (Dec 2026).** Paid sessions whose receipt was never sent pile up in the "Needs receipt" filter and the "receipts not sent" notice in Needs a decision, and an old one is not worth emailing. `POST /api/admin/sessions/receipt-not-needed` (`{ session_ids: uuid[] (1..200), undo?: boolean }`) sets or clears `sessions.receipt_not_needed_at`, only for paid sessions with `receipt_sent_at` null (a conditional update), and returns `{ changed }`. It never emails anyone. "Needs receipt" is one rule everywhere (`needsReceipt()` in `src/lib/receiptNotNeeded.ts`): paid, not a free cancellation (paid late cancellations and no-shows still count), receipt not sent, `receipt_not_needed_at` null. The list has a per-row "No receipt needed" and a quiet "Clear all older than 30 days" (confirm states the exact number and date); the notice has the same "Clear all older than 30 days"; both session panels have "No receipt needed" beside Email receipt; each has Undo. **Migration `supabase/migrations/sessions_receipt_not_needed.sql` via `/db-migrate`; optional:** until it is applied the filters treat the column as null (nothing is hidden) and the route answers 503 "Needs a one-off database update".

**Cancelled and missed sessions (Dec 2026).** Owen's agreement: more than 48 hours' notice = no charge; within 48 hours or a no-show = full fee. `sessions` gains `cancelled_at`, `cancelled_by` (`client | therapist`), `cancellation_notice` (`early | late`) `fee_waived_at` and `free_pass_used` (boolean, default false). **Yearly free pass (30 Nov 2026):** once per calendar year (Europe/Dublin year of the session's date) Owen may choose "use their free pass" for a client's late cancellation: body `free_pass: true` with `notice: 'late'`, sets `free_pass_used` and `fee_waived_at`, so it is not owed, not prompted and gets no receipt. Never automatic, never for a no-show or a cancellation by Owen; a second one in the same year answers 409 ("Their free pass for 2026 was already used on Fri, 13 Nov."). Choosing "charge the fee" afterwards gives the pass back. `POST /api/admin/sessions/outcome` (`{ session_id, outcome: cancelled | no_show | waive | unwaive, cancelled_by?, notice? }`; rules in `src/lib/cancellations.ts`, `outcomePatch`) records it with a conditional update that never touches a paid session; early notice or cancelled by Owen also sets `fee_waived_at`; late and no-show leave the fee due; a cancelled session with a Google event has that one occurrence removed (response `calendar: ok | failed | not_connected | none`). It never emails anyone. "Not paid yet" is one rule (`owesFee()`): past, unpaid, not waived, and attended / scheduled, a late cancellation, or a no-show; used by Money (desktop + phone), the Needs a decision unpaid notice, the Unpaid list filters, the client pages and the "Did they pay?" prompts (`src/lib/promptSessions.ts` reads them, falling back to the old query until the migration is applied). Paying a no-show or late cancellation keeps its status (`closeOutSession`). The "Cancelled or missed" chooser is on each Not paid yet row, both session panels and the client pages; Money has a "Cancelled and missed" group (counts this month / year, list) and the client page lists the last 6 months. Sessions cancelled the old way (Cancel button, following Google) show "Not recorded" with "Add details". **Migration `supabase/migrations/sessions_cancellations.sql` via `/db-migrate`; optional:** until applied the columns read as null, existing screens work, and the new buttons answer 503 "Needs a one-off database update".

*Money and receipts for missed sessions.* A paid late-cancellation or no-show fee is income: Revenue, its charts and the accountant CSV use `incomeCounts()` (and the "attended" basis also counts fees that are due). A paid late cancellation or no-show may still get a receipt, but it says what it is: subject "Receipt from <practitioner>: late cancellation fee" / "Receipt from <practitioner>: missed session fee", the Service row "Late cancellation fee" / "Missed session fee" (the Date row has the date and time) and the closing line "Thank you, and take care." (email, PDF, Stripe webhook receipt; the statement labels those lines "Late cancellation" / "Missed session"). Free cancellations never get a receipt or a statement line (the send-receipt and receipt PDF routes answer 409). Normal session receipts are unchanged. The outcome route also cancels unpaid scheduled twin rows at the same slot. Emailing a receipt from the Sessions list now asks first ("Email a receipt for €X to ...?").

## Ask clients to sign the agreement again

Owen can ask existing clients (for example after a move to a new room) to read and agree to the therapeutic agreement and privacy policy again. Consents only, not the full intake form. Forms page card "Sign the agreement again" (desktop and phone: tick clients, "Email N clients…", a confirm lists exactly who and shows the subject and first lines, then Send) and "Ask to sign again" on each client's page (with a line "Agreement: signed 2 Dec 2026" / "sent 1 Dec, not signed yet"). Nothing is ever sent in one tap.

- **Send:** `POST /api/admin/agreements/send { client_ids }` (admin; max 25; only active clients with an email; anyone asked in the last 7 days and not signed is skipped and reported). **Kill switch respected:** unless `EMAILS_ENABLED === 'true'` it creates nothing and answers 409 "Emails are switched off". Claim-then-send: the `agreement_requests` row (token hash only) is inserted, the email goes out via `getResend()` with idempotency key `agreement-request/<row id>`, and the row is deleted if the send fails. Subject "Please read and sign my updated therapy agreement", agreement and privacy PDFs attached (same generators as the welcome email), reply-to the practice address. `GET /api/admin/agreements` returns the latest status per client.
- **Client page:** `/agreement/<token>` (noindex, no referrer) shows the first name only, links to both PDFs (`GET /api/agreement/document?t=<token>&doc=agreement|privacy`, token-checked, no-store) and the three consent boxes with the intake form's wording. `POST /api/agreement/sign` records the consents, `signed_at` and `agreement_version` once (conditional update where `signed_at` is null). Both public routes are rate limited; bad tokens count towards the IP block.
- **Token:** 32 random bytes (base64url), valid 30 days; only its SHA-256 hash is stored, so the database cannot reveal a working link. The raw token exists only in the email. Expired: "please reply to the email"; already signed: "thank you".
- **Version:** `AGREEMENT_VERSION` in `src/lib/agreementRequests.ts` is stored with each signature. Bump it when the agreement or privacy text changes.
- **Migration `supabase/migrations/agreement_requests.sql` via `/db-migrate`; optional:** until it is applied the card and the client-page button say "Needs a one-off database update" and the send route answers 503; nothing else is affected. No new env vars.

## Waiting-list purge

`GET /api/admin/maintenance/purge-waitlist` (daily 03:17 UTC cron, `CRON_SECRET` bearer) deletes waiting-list entries created more than 12 months ago, at most 200 per run, logging only the count (privacy policy: deleted within 12 months if we don't go on to work together). See docs/DATA-RETENTION.md.

## Dashboard password: change and "Forgot password?"

Optional migration `supabase/migrations/admin_credentials.sql`. Until it is applied the dashboard password is the `INTAKE_ADMIN_SECRET` env var as always, and "Forgot password?" says it isn't set up yet. Once Owen changes the password (Settings, Account, Change password) or resets it, the password lives as a scrypt hash in `admin_credentials` (one row) and the env value stops working for sign-in (it is still needed on the server: it keys the session cookie). **Reset needs two-factor on**: "Forgot password?" gives the same answer whether two-factor is on or off ("If two-factor sign-in is on, a reset link is on its way...") but sends nothing when it is off, and the reset page refuses while two-factor is off (turn it on in Settings, Account first), and only one link is out at a time (a new request is ignored until the 30 minutes pass). The password routes only work on the live site (`VERCEL_ENV=production`) or a local dev server, never on a preview. Changing or resetting the password first ends every session; if that can't be done nothing is changed. A two-factor code can be used once (`admin_mfa.last_step`). The reset link carries its token in the `#fragment`. **Break-glass:** delete the row in `admin_credentials` in Supabase and the env password works again; if an authenticator you don't recognise may have been enrolled, also delete the `admin_mfa` row (two-factor is then off until you set it up again). If the account-wide wrong-password lock (30 wrong passwords an hour) is tripped, sign-in is refused until the hour ends, except with two-factor on and the right password plus a valid code. A persistent attacker can keep the account paused. Break-glass: delete the `rate_limits` rows `admin-login-fail:all`, `admin-login-locked:admin` and `admin-login-mfa:admin` in Supabase, then redeploy (clears the in-memory copy). While paused the reply is identical whatever is typed and whether or not two-factor is on. After the first password change, rotate `INTAKE_ADMIN_SECRET` in Vercel to a fresh random value and redeploy: it is no longer your sign-in password, and rotating it only signs every dashboard session out (it keys the session cookie). New unsubscribe links in reminder emails are signed with a key from the server-only secret (`optOutSigningKey`, `src/lib/signingKeys.ts`), not from `INTAKE_ADMIN_SECRET`. But old links already in clients' inboxes were signed with `INTAKE_ADMIN_SECRET`, and are still accepted until the hard end date `LEGACY_OPTOUT_END` (31 Dec 2026, `src/lib/reminderOptOut.ts`); rotating `INTAKE_ADMIN_SECRET` before then makes those old links stop working (the client can still opt out via a newer email or by asking Owen). After that date the legacy signature is never accepted and the code can be deleted. "Forgot password?" (sign-in screen) emails a 30-minute single-use link to the practice address only (`/admin/reset#t=...`), through `getResend()` so the email kill switch applies: with `EMAILS_ENABLED` off no link is sent. Reset always needs the 6-digit code (two-factor must be on); change needs it when two-factor is on. Both end every session (change keeps the current browser signed in), and send a "password was changed" notice. Code: `src/lib/adminPassword.ts`, `src/app/api/admin/password/*`, `ResetPasswordForm.tsx`, `ChangePasswordRow.tsx`.

## Edit and Delete on a session

The session panel (desktop) and session page (phone) end with **Edit** (time, format, fee and notes; opens `SessionEditModal`, a Sage Diary dialog, full screen on a phone) and **Delete** (last, quiet danger, always asks first). Delete means "booked by mistake": `POST /api/admin/sessions/delete` removes only that occurrence's Google event, cancels twins and tombstones the row as `cancelled` (so Google sync can't bring it back) and also sets `sessions.deleted_at`. `cancelKind()` returns null for a deleted session, so it never appears in Cancelled and missed, a client's cancellation history, Money, prompts or income. Sessions that were cancelled by the client use Cancelled or missed instead. Migration `supabase/migrations/sessions_deleted_at.sql` (optional): without it Delete works as before and the session may show as "Not recorded". Client name, email and phone are edited on the client page, not in the session editor.

## Times are 24-hour

Everything Owen reads (the dashboard on desktop and phone, the "Did they pay?" digest, held-reminder alerts, the weekly report, the short-Stripe-payment alert, the income CSV) shows `16:00`, not `4:00pm` (`formatShortWhen`/`formatClock24` in `src/lib/dateUtils.ts`; `formatTime`/`formatDateTime` in `components/admin/api.ts`; `Clock24Context` defaults to true). Emails and PDFs to **clients** (reminders, receipts incl. the receipt PDF and test receipt, the welcome email, questionnaire links) keep their 12-hour format on purpose; all of them format through `formatClientTime` in `src/lib/dateUtils.ts` (unchanged options), and `src/lib/clientEmailTimes.test.ts` pins the exact output (`6:00 pm`, `8:05 am`) for the reminder and receipt emails and the reminder template. The receipt PDF, test receipt, welcome email and Stripe receipt use the same function but are not separately tested. The public site's availability slots (Settings > Available slots) are free text and are also left as typed.

## In-person venue by weekday
- One in-person address every day: 124 Baggot Street Lower, Dublin 2 (Insight
  Matters, Capel Street is no longer used). Eircode D02 FT67 is `PRACTICE.address.postalCode` (editable in Settings); every place that
  shows the address picks it up (empty parts are skipped by `addressLine()` in
  src/lib/venues.ts). `PRACTICE.venuesByWeekday` is empty; it still works if a
  day ever needs another room. Applied by
  `inPersonAddressFor()` (src/lib/emailTemplates.ts) to reminders, bookings,
  calendar events, welcome emails and the agreement PDF.
- **Which surfaces follow Settings:** the contact page, footer, privacy page and
  the site JSON-LD read the live Settings (Settings > Practice). Emails, PDFs,
  the FAQ and Services copy read `src/practice.config.ts`, so changing the
  address in Settings alone does not change those: change the config too.
- **Past receipts keep their real venue.** `PRACTICE.venueHistory` (config,
  oldest first; `until` is an exclusive Dublin date) lists where sessions were
  before: before 27 Nov 2026 Capel Street; Fridays 27 Nov to 6 Dec Baggot Street
  (no Eircode, as clients were told then); from Mon 7 Dec 2026 the current
  address with Eircode. Empty history (a new practice) = always the current
  address. Add an entry here whenever the address changes again.

## Ongoing clients (sessions keep coming)
- A client booked "ongoing" weekly or every 2 weeks gets a `session_series`
  row. The daily cron (`/api/admin/sessions/extend`, 05:32 UTC, still on while
  Google leads; `src/lib/sessionSeries.ts`) keeps about 16 weeks of sessions booked ahead,
  after the client's latest session in that series, on the series' own weekday
  and Dublin time (`anchor_at`), with the latest session's format, place and
  fee, tied to the same repeating Google event. Caps: 20 per series and 200 per
  run (over 200 it adds none and reports it).
- Why: a repeating Google event has no end, but the app used to get a fixed
  batch of rows. When the batch ran out, the dashboard flagged each new Google
  date as "in Google Calendar, not in the app", one per week (Nov 2026).
- To end it, mark the client Completed (that switches their series off), or
  set the row's `active = false`, or delete the repeating event in Google
  (followed, see "Following Google"). Cancelling one session (a holiday)
  doesn't end it. The daily top-up reads only the database and never imports
  from Google. Change the rhythm with "How often" in the client record, or in
  Google (followed); either way `anchor_at` moves to the first date of the new
  rhythm.

## Accreditation hours (Hours page)

- Client hours count automatically from sessions (baseline + sessions since
  `hoursCountFrom`, shared helper `src/components/admin/accreditation.ts`).
- Supervision, CPD and own-therapy hours are logged by hand in table
  `accreditation_log` (migration `accreditation_log.sql`, applied 31 Oct 2026
  and seeded with the 15 supervision sessions from Anne's receipts since
  12 Mar 2026). No client data is stored there.
- IAHIP Bye Law 2B figures (303 verified client hours, 135.5 supervision,
  262 own therapy, 1:8 ratio, 175 online max, CPD 15/20) live in
  `practice.config.ts` → `accreditation`, overridable via Settings.
- Form library (Forms section): blank intake form, therapeutic agreement and
  privacy policy via `/api/admin/forms/blank?form=…`. Never sends anything.

## Receipts & statements

- **No receipt is ever emailed implicitly.** A receipt goes only when the
  button Owen taps says so (or through Stripe). Since 22 Dec 2026 the **main
  choice** wherever he marks a session paid is **"Mark paid & email receipt"**,
  with the amount and the client's address shown before the tap, and "Mark paid
  without receipt" beside it. Plain **"Mark paid"** is the main choice for
  low-cost clients (emailing is then the second choice), when there is no email
  address, or when a receipt already went. One rule,
  `defaultPaidAction()` in `src/lib/paidAction.ts`, used by the desktop session
  panel, phone session page, row menu (all three via `MarkPaidChoice.tsx`),
  "Session done", "Did they pay?" and the calendar week tick (which opens the
  session on the choice instead of marking paid when the receipt is the
  default). `POST /api/admin/mark-paid` takes an optional `send_receipt: true`:
  only the request that flips unpaid to paid sends, through the same
  `sendReceiptEmail()` as send-receipt. If the email fails the payment stands,
  the response says `receipt_sent: false` with `receipt_error`, and the session
  shows as needing a receipt. Marking attended alone still never emails. Stripe
  payments remain the automatic path: the webhook marks paid AND emails the
  receipt, and rows show "Paid · Stripe" with the receipt tick. The Revolut
  statement import marks paid without emailing.
- Receipts otherwise remain a separate, explicit action:
  - **Email** receipt: "Receipt" button in the sessions list and the Send-Reminder modal (`/api/admin/send-receipt`).
  - **PDF download** receipt (per paid session) and **PDF statement** (sessions that have started, plus any paid ahead, + total; rule in `src/lib/statementSessions.ts`): buttons in the client record modal.
- PDF generator: `src/lib/generateReceiptPDF.ts` (`generateReceiptPDF` + `generateStatementPDF`), routes `/api/admin/receipts` and `/api/admin/receipts/statement`. Includes "Psychotherapist: Owen Lynch" and "IAHIP Reg. No. 1890"; has a `dateOnly` option for back-dated batches.

## Privacy mode

- Eye toggle in the admin sidebar (above the 2FA shield) blurs all client-identifying info site-wide via the `.pii` class (+ `.admin-session-name`, `.admin-clientrow-name`, `.admin-event-name`). Persisted in `localStorage`. For screen-sharing.

## Stripe payments

- Webhook `src/app/api/webhooks/stripe/route.ts` handles `checkout.session.completed` → marks the session paid, logs to the `payments` ledger, and emails the receipt (once — claimed atomically, so a duplicate delivery can't send two). Needs `STRIPE_SECRET_KEY` + `STRIPE_WEBHOOK_SECRET`.
- A payment only marks a session paid (and sends the receipt) if that session still owes a fee (`feeCanBePaid`). Otherwise (cancelled free, waived, deleted, refunded), and for payments that match no session, low-cost clients, short payments and sessions already marked paid, the session is left alone and Owen gets an email at info@ to check it in Stripe. Unmatched and low-cost payments are not written to the ledger, so if that email can't be sent (including with `EMAILS_ENABLED` off) the webhook answers 500 and Stripe retries, for up to three days. The match by email only picks unpaid sessions that are not cancelled, waived or deleted. An overpayment does **not** change `sessions.fee`, so the emailed receipt shows the amount paid while the PDF receipt and statement show the fee.
- **Short payments:** if the amount paid is below the session's fee (e.g. an in-person session paid through the €70 online link), the payment is still logged in the ledger but the session is **not** marked paid and no receipt is sent; info@ gets a "Payment below the session fee" email to review. Overpayments flow as normal.
- **GOTCHA:** the Stripe webhook endpoint URL must point at the host that answers **200 without a redirect** — Stripe does not follow redirects. Since 2 Jul 2026 that host is the apex: `https://owenlynchtherapy.com/api/webhooks/stripe` (www 308-redirects to it). If the primary domain ever changes again, move the webhook in the same sitting and confirm the next delivery is 200.

## Domains / SEO

- **RESOLVED 2 Jul 2026:** the apex `owenlynchtherapy.com` is now the primary
  domain in Vercel; `www` 308-redirects to it, and the Stripe webhook points at
  the apex (verified 200s). Canonicals, sitemap, JSON-LD and serving all agree
  on the apex. If Search Console still shows "redirect error" pages, they're
  pre-flip leftovers — validate the fix there and wait for recrawl.
- History (why it was ever a mess): the apex used to 307 to `www` while
  canonicals pointed at the apex; an earlier in-code redirect attempt caused a
  redirect loop and was reverted same-day — domain redirects belong in Vercel's
  dashboard, never in next.config.
- The canonical origin + NAP/opening-hours facts used in metadata and JSON-LD live in `src/lib/siteConfig.ts`. The single LocalBusiness/MedicalBusiness entity is emitted for all marketing pages from `src/app/(marketing)/layout.tsx`; pages reference it by `@id` instead of re-declaring it.
- The sitemap (`src/app/sitemap.ts`) is fully static: article entries come from the repo content index (`src/content/articles`). New posts enter it on the next deploy.
- The social share card is `public/og-image.jpg` (1200×630), set as the site-wide default in `src/app/layout.tsx` and per-page in each page's `openGraph.images`.

## Environment variables (Vercel)

`EMAILS_ENABLED`, `RESEND_API_KEY`, `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`,
`INTAKE_ADMIN_SECRET` (admin login password only — never used as a signing
key), optional `SESSION_SIGNING_KEY` (server-only secret for signing admin
cookies/opt-out links; falls back to the Supabase service-role key — rotating
either signs everyone out), `CRON_SECRET` (recommended 32+ characters, not enforced: a shorter one still works but logs a warning: `openssl rand -base64 32`), `SCHEDULE_READ_TOKEN` (bearer
token for the read-only `/api/admin/schedule-snapshot`; 32+ characters from `openssl rand -base64 32`; unset or shorter = route returns 503),
`TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY`, Google OAuth creds, Supabase
service-role key. (The `NEXT_PUBLIC_SANITY_*` vars and the Sanity integration
are obsolete since Jul 2026 and can be removed from Vercel.)

## Supabase migrations (`supabase/migrations/`)

Applied in the Supabase SQL editor. Notably: `session_reminders.sql` +
`session_reminders_unique.sql` (the one-per-session UNIQUE constraint),
`clients_reminders_opt_out.sql` (`reminders_opted_out` column), `payments.sql`,
`rate_limits.sql`, `admin_mfa.sql`, `practice_settings.sql` (dashboard Settings
page storage), `sessions_deleted_at.sql` (`sessions.deleted_at`: Delete = booked by mistake, not a cancellation; **optional**), `admin_credentials.sql` (changeable dashboard password and "Forgot password?"; **optional**, without it the env password is used), `admin_session_state.sql` (server-side sign-out: "Sign out"
voids every admin session issued before it, on all devices — until this table
exists, signing out only clears the current browser's cookie), `questionnaires.sql`
(Analytics page: values worksheet and C–NIP–2 links and results), `payment_prompts.sql` ("Did they pay?" prompts; without it nothing is prompted), `calendar_followed_changes.sql` (following Google deletions / repeat changes; without it nothing is followed), `session_series_change.sql` ("How often" lock + one-transaction change; without it "How often" refuses), `sessions_cancellations.sql` (`sessions.cancelled_at / cancelled_by / cancellation_notice / fee_waived_at / free_pass_used`: cancelled and missed tracking; **optional**), `sessions_receipt_not_needed.sql` (`sessions.receipt_not_needed_at`: "No receipt needed"; **optional**, the buttons say a one-off update is needed until it is applied), `payments_paid_via.sql` (`payments.paid_via`: how a client paid, Revolut / Cash / Card; **optional**: without it the app records payments as before and Money falls back to its old derivation, so it can ship before the migration is applied). If a feature
"doesn't save", check its migration was run in production.

`agreement_requests.sql` ("Sign the agreement again": `agreement_requests` table, token hash only; **optional**, the new buttons say a one-off update is needed until it is applied).

## Client questionnaires (Analytics page)

Two questionnaires clients fill in online from a private link:
**Finding your values** (ACT worksheet, page `/values`) and the **C–NIP–2**
therapy-preferences inventory (page `/preferences`).

- Sent from dashboard → **Analytics → Send a questionnaire**. "Make link" only
  creates a link to copy; "Email it" (with a confirm) emails it via
  `getResend()`, so the kill switch applies. Links are single-use and last 14
  days. A client can be sent the same questionnaire any number of times; every
  completion is kept and the C–NIP–2 view overlays earlier completions.
- Values (simplified Nov 2026): the client rates the values, picks a top six
  and up to three of those they feel they're neglecting. Nothing else (the
  life-area scores and "one small step" were dropped; old results still show
  them). The results page shows the top six, and the client is emailed the
  same result (to the address on their client record, through the kill
  switch; the page only says so when the email actually went). C–NIP–2: the
  client sees **no** scores, only a thank-you.
- C–NIP–2 in Analytics opens with a plain-English summary (`summariseCnip`):
  strong preferences, scales with no strong preference, topics to discuss,
  and what changed since the previous completion. Detailed results below.
- Scoring is server-side in `src/lib/questionnaires/` (UK cut-offs from the
  form, unit-tested). The C–NIP–2 is CC BY-NC-ND 4.0: **never reword items or
  the 3 to −3 scale**. Use in your own practice is free; using it as an integral
  part of a commercial service (e.g. selling this template to other
  therapists with it built in) needs a licence from Mick Cooper.
- On completion info@ gets a name-only email (answers stay behind the login).
- **Both at once / bulk send (Nov 2026):** "Both" sends one email with both
  private links (Owen's wording, `buildQuestionnaireBundleHtml`, explains the
  minus side of the C–NIP–2 scale). "Send to all active clients…" lists every
  active client with an email (all ticked, untick to leave out), confirms, then
  `POST /api/admin/questionnaires/send-bulk` sends one email each, paced, max
  50, skipping anyone already emailed the same questionnaire in the last 12
  hours, and stopping if the kill switch is on. Shows an outcome per client.
  The dashboard only says "Emailed" when Resend returned a message id (the
  kill switch returns none).
- **Test mode:** "Test (sends to you)" at the top of the client dropdown sends a
  questionnaire to the practice address with no client record behind it
  (`is_test`, `client_id` null; `questionnaires_test_mode.sql`). Test results
  show as "Test (you)", are left out of "Across your clients", and stay until
  "Clear test results" (they don't cascade with any client). Emails are
  prefixed [Test].
- Tables `questionnaire_tokens`, `questionnaire_responses`
  (`questionnaires.sql`); both cascade-delete with the client, so client
  deletion and the 7-year purge remove them.

## Practice settings (dashboard Settings page)

Public-facing practice facts (names, accreditation, contact/NAP, fees, hours,
links, profiles) are editable at **Admin → Settings**. Stored as one jsonb row
in `practice_settings`, merged over the code defaults in
`src/practice.config.ts` by `getPractice()` (`src/lib/practiceSettings.ts`,
cache tag `practice`). Saving revalidates the tag so the footer, business
JSON-LD and the /contact availability cards update on the next page view (an
empty "Available slots" list flips /contact to waiting-list-first copy). If the table is missing the app serves
the code defaults and the Settings page warns instead of failing — builds and
clones work with no database. Consumers migrate onto `getPractice()`
incrementally; anything still reading `practice.config.ts` directly only
changes via code.

The Settings page also has **Download backup** — `POST /api/admin/backup` exports
every business table (clients, sessions, payments, intake, waitlist…) as one
JSON file for offline safekeeping. It asks for the dashboard password again
(and the 6-digit code when two-factor is on) in a small dialog, and emails a
"Practice backup downloaded" notice to the practice address every time. Live
intake and questionnaire link tokens are blanked in the file. OAuth/MFA secret
tables are deliberately excluded; a missing table is reported in the file,
never fatal.

## Sign in with Face ID / Touch ID (passkeys)

Owen's trusted iPhone and MacBook can sign in with Face ID or Touch ID alone;
any other device uses the password and Authenticator code exactly as before.

- **Add a device:** on that device, sign in (password and code), then Settings,
  Account, **Sign-in devices, Add this device**. Name it, type the password
  (and code), and approve Face ID / Touch ID. Up to 10 devices. The practice
  address gets a "new device added" email.
- **Remove a device:** the same list, **Remove** (it then needs the password and
  code again). Removing does not end a session already open on it; for a lost
  device also use **Sign out on all devices** (see "Lost or stolen phone").
- **Only the device in your hand:** a passkey used from another computer via
  a QR code or cable is refused when the browser reports it as cross-platform.
- **Recovery removes them:** "Forgot password" removes every device;
  Change password and **Sign out everywhere** have an "Also remove all Face
  ID / Touch ID devices" tick (off for change, on for sign-out everywhere).
- The "New sign-in to your dashboard" email (every sign-in, password or Face ID / Touch ID) now also says to remove any sign-in device you don't recognise.
- **Local development:** `next dev` allows `http://localhost:3000`; if you run
  on another port, set `PORT` to match.
- **iCloud Keychain** syncs a passkey between Apple devices on one Apple
  account, so a passkey added on the iPhone may already work on the MacBook; if
  adding says the device is already added, nothing more is needed.
- **Only on the live site** (`owenlynchtherapy.com`). Vercel preview
  deployments have a different address, so passkeys are switched off there and
  the sign-in screen shows the password form. Under `next dev` they work on
  `http://localhost:3000`.
- **Needs the optional migration** `supabase/migrations/admin_passkeys.sql`.
  Without it the sign-in screen and Settings simply don't show passkeys.
- The wrong-password lock doesn't apply to a valid passkey (see SECURITY.md).
  Break-glass for everything: `update admin_passkeys set revoked_at = now();`.

## Lost or stolen phone

1. **From another device** (laptop, a family member's phone): sign in, then
   Settings, Account, **Sign out everywhere** with "Also remove all Face ID /
   Touch ID devices" ticked. That ends every signed-in session, including the
   lost phone's, and stops its Face ID sign-in. (To remove just one device:
   Settings, Account, Sign-in devices, **Remove**.)
2. **If you can't sign in anywhere:** in Supabase, run
   `update admin_passkeys set revoked_at = now() where revoked_at is null;`
   (removes every Face ID / Touch ID device), then set
   `admin_session_state.valid_after` to now (this ends every session), or
   rotate `INTAKE_ADMIN_SECRET` in Vercel and redeploy (it keys the session
   cookie, so every session stops working).
3. **Then change your password** (Settings, Account, Change password). If the
   phone held your authenticator app, turn two-factor off with a recovery
   route you control (delete the `admin_mfa` row in Supabase) and set it up
   again on a new device straight away.
4. **Lock or wipe the phone** with Find My (Apple) or Find Hub (Google).
5. **Remember what else lives on the phone:** receipt and statement PDFs in
   Files, Google Calendar (client names in event titles), and email. Change
   the Google and email passwords too, and sign those out on all devices.
6. Every sign-in emails the practice address ("New sign-in to your
   dashboard"); check those for any you don't recognise.

## Known latent bugs (not yet fixed)

1. ~~Recurring-session time changes~~ — fixed Sep 2026: moved occurrences are matched on Google's `originalStartTime` and moved in place.
2. **Deleting a client can leave "ghost" Google Calendar events.** `deleteCalendarEvent` returns 400 "Bad Request" for recurring series ids (`src/app/api/admin/clients/delete/route.ts` → `deleteCalendarEvent`). Fix: handle series vs instance deletion and tolerate 400/410.

## Build / deploy notes

- Run `npm run build` before pushing. Since the Sanity removal (Jul 2026) the
  build has no network dependencies and must pass fully in any environment.
- **Articles/blog:** repo content files in `src/content/articles/` (one .ts per
  article: metadata + bodyHtml). To publish: add a file, register it in
  `index.ts`, `/preview`, `/ship`. Slugs are permanent (they're indexed URLs).
  The /studio route and Sanity subscription are gone.
- Visible UI changes are usually previewed on a branch before merging to `main`. Long branch names get a hashed Vercel preview URL — grab it from Vercel → Deployments rather than guessing.

## Saving a session, and connecting Google (22 Dec 2026)

- **Session editor:** sends only the fields Owen changed (`sessionEditDiff.ts`) plus `expected`, the date, status, payment and fee it opened with (and the notes, if he changed them). `sessions/update` answers 409 and changes nothing if the session has changed since. Callers that send no `expected` (the panel and phone "Move") behave as before.
- **Connecting Google Calendar** emails a notice to info@ with the connected address. The `state` value is signed by the server (`src/lib/googleOAuthState.ts`, docs/SECURITY.md).
- **Contact form:** errors show on the form and keep what was typed; success goes to `/contact?sent=1` and scrolls to the thank-you. `?error=1` is no longer used.
