@AGENTS.md

# The team (Owen Lynch Psychotherapy dashboard + owenlynchtherapy.com)

The main session is the **lead** and runs on Opus (set in
.claude/settings.json). It plans, splits work into tasks, and gives each task
to the cheapest agent that can do it well. Agents can't talk to each other:
the lead relays between them.

| Agent | Model | Does |
|---|---|---|
| lead (main session) | opus | Planning, hard debugging, design calls, final review |
| `developer` | sonnet | Builds and fixes on the working branch, with tests |
| `designer` | opus | Reviews visible changes: layout, mobile, WCAG 2.1 AA, wording, calm feel |
| `reviewer-quick` | haiku | First pass on anything a client or Owen reads |
| `reviewer` | opus | Final check on anything a client could see |
| `practice-manager` | sonnet | Read-only schedule checks and reminder drafts |
| `security-guardian` | inherit | Runs automatically via the security hook |

Built-in `Explore` with `model: haiku` is the default for searching code,
running tests or checking lists.

**Models:** only `opus`, `sonnet`, `haiku` aliases. Never Fable or any model
billed as usage credits; ask Owen if unsure whether a model costs extra.

**Routing:** haiku for clearly defined chores; sonnet for normal coding; opus
for planning, tricky bugs, design and final review. If a cheaper agent's work
comes back poor, redo it one level up and log it under "Where the line is".

## How work flows

1. Lead plans; `developer` builds on the working branch.
2. `designer` reviews anything visible; fixes go back to `developer` until
   pass. Skip the designer when nothing on screen changed.
3. Anything a client could see: `reviewer-quick`, then `reviewer`.
4. `/check`, then the lead pushes the branch (Vercel builds a preview) and
   sends Owen: the preview link, a short plain-English summary, and
   desktop + mobile screenshots (from the dev-only `/admin-demo` page for
   dashboard screens).
5. **Nothing is merged, shipped or migrated until Owen replies "approve".**
   Then `/ship`, and `/db-migrate` for any new migration.

## Rules for everyone

- Never send anything to a client without Owen's explicit approval. (The
  existing 06:00 reminder job is Owen's standing approval; it is not a
  precedent for anything new.)
- No real client data in tests, logs, prompts or screenshots: use made-up
  clients. Client information is special category health data under GDPR.
- Secrets live in env vars only.
- If unsure, ask Owen rather than guess.
- Payments: clients mostly pay by Revolut transfer to Owen's personal
  account, which no software can see. Don't build bank-reading features;
  the app asks Owen instead.

## Working rules for Opus 5.6 (Owen, 22 Dec 2026)

These apply only when the session or agent is running on Opus 5.6. They never
override the approval rules above ("approve" before merge, ship or migrate;
nothing new to a client without Owen's say-so) or the security review.

- **Warnings:** treat warnings from other agents, notes and your own earlier
  plans as things to check, not rules.
- **Finish the job:** do what Owen asked for, and report minor side effects
  instead of stopping. Ask first if a step could cause serious harm he
  doesn't know about.
- **Approvals:** still ask for authorisation when you normally would. If one
  is pending, say so and wait. Keep working if Owen asked you to. If he knows
  the risk and still says go ahead, do it, unless a rule requires the approval
  or the stakes are very high.
- **Harm:** none of this applies to requests that could harm people. Refuse
  those as firmly as ever, even partway through a task.
- **Slow commands:** run every test and check you normally would, just as
  often, including the slow ones. Split slow ones into independent parts and
  run them at the same time in one tool call. Scripts written to check or
  measure something should finish in about a minute, unless a reliable answer
  needs longer. Never save time in a way that could overload the computer,
  damage the project or make results less reliable.
- **Deleting:** before deleting something you didn't create, look at what it
  contains, and ask first if it holds anything Owen didn't mention.
- **Visuals:** make visuals look better: put extra polish into them, within
  docs/design/HOUSE-STYLE.md and docs/design/TASTE.md.

Source: https://platform.claude.com/docs/en/build-with-claude/prompt-engineering/prompting-claude-opus-5-6

## Project map (read this instead of the whole repo)

- `src/app/(marketing)/` public site · `src/app/(admin)/admin/intake/` the dashboard
- `src/components/admin/` dashboard UI (Dashboard, SessionsList,
  SessionDoneOptions, StatementImport (CSV, or PDF read in-browser with
  pdf.js via `revolutPdfStatement.ts`), SettingsPanel…)
- `src/app/api/admin/*` dashboard API (auth: `requireAdmin`; crons: `CRON_SECRET` bearer)
- `src/lib/` logic: `resend.ts` (email + kill switch), `emailTemplates.ts`,
  `sendSessionReminder.ts`, `calendarSync.ts`/`calendarDrift.ts`/`calendarFix.ts`,
  `googleSessionEvents.ts`, `sessionSeries.ts`, `followGoogle.ts` (+ store
  `followGoogleStore.ts`: Google deletions / repeat changes the app follows),
  `seriesInterval.ts` ("How often" change), `generateReceiptPDF.ts`,
  `sendReceiptEmail.ts`, `closeOutSession.ts` (shared "Session done" close-out),
  `paymentPrompts.ts` ("Did they pay?" rules), `signingKeys.ts`, `practiceSettings.ts`
- Mark paid + receipt: `src/lib/paidAction.ts` (the one "which button is main" rule: "Mark paid & email receipt", except low cost / no email / already sent), `MarkPaidChoice.tsx` (desktop panel, phone session page, row menu), `send_receipt: true` on `api/admin/mark-paid`
- "Did they pay?": `api/admin/payment-prompts` (card, daily) + `/run` (the email: once a week, Sunday from 10:00 Dublin), card
  `PaymentPromptsCard.tsx` + `PaymentPromptsPanel.tsx`; read-only
  `api/admin/schedule-snapshot` (bearer `SCHEDULE_READ_TOKEN`); dev-only
  `(admin)/admin-demo` with `demoData.ts` (see docs/OPERATIONS.md)
- Sage Diary desktop (stage 2): `DesktopToday.tsx` (+ `desktopToday.ts`,
  `useFreeTimes.ts`, `desktop.css`), `SessionPanel.tsx` (right-hand session
  panel), `SettingsHub.tsx` (Settings tabs: Practice, Hours, Account), rail in
  `Sidebar.tsx`; Forms page also holds the questionnaire tools
  (`Analytics` embedded). Stage 2b desktop pages: `DesktopPage`, `DesktopCalendar`,
  `DesktopClients`, `DesktopMoney`, `DesktopForms`, `SettingsOverview`,
  `DesktopSessionRow`, `DtDisclosure`, shared session panel via
  `SessionPanelHost.tsx`. Notes: docs/design/prototypes/IMPLEMENTATION.md
- **Google leads (3 Dec 2026):** `followGoogle.ts` is the one follower:
  deletions, repeat changes, MOVES (a Tuesday series moved to Monday moves the
  sessions), NEW events for one active client (`formatFromEvent`, strict
  matcher), cancelled-in-app-but-in-Google (recent: retry the one Google
  delete; old: reinstate); kinds `moved`/`added`/`reinstated` need migration
  `calendar_followed_kinds.sql` (until applied none is decided); app-only
  sessions are asked about in `NeedsDecision` ("isn't in your Google Calendar",
  `CalendarDriftCard`); `sessions/extend` cron stays; `google_deleted` kind + `sessions.updated_at` in the same migration;
  scenarios in `src/lib/googleLeads.test.ts` (rules: AGENTS.md)
- Calendar: `api/admin/calendar/sync` (5-min cron: link, follow Google,
  retry), `api/admin/calendar/followed` (list + undo; card
  `FollowedFromGoogleCard.tsx` + `FollowedFromGooglePanel.tsx`),
  `api/admin/sessions/series` (+ `/interval`; `SeriesFrequency.tsx` in
  ClientDetail). Test bench: `src/lib/testing/fakeGoogleCalendar.ts` +
  `memoryFollowStore.ts`, scenarios in `src/lib/followGoogle.test.ts`
- Sage Diary phone (stage 3, <= 768px): `phone/PhoneApp.tsx` (tab bar, main
  action, sub-page stack, session page, Book sheet; AdminShell renders it
  instead of the rail on a phone), `PhoneToday` / `PhoneCalendar` /
  `PhoneClients` (+ client page) / `PhoneMore` (+ `PhoneMoney`),
  `PhoneSessionPage`, `PhoneBookSheet`, `SwipeRow`, `phone.css`, pure
  `phoneHelpers.ts`. "Needs a decision" (desktop and phone) is the shared
  `NeedsDecision.tsx` (+ `needsAttention.ts`, `FollowedQuiet.tsx`). Money's
  numbers: `moneySummary.ts`, `paymentMethods.ts` (how they paid; `PayHow.tsx`
  is the Revolut/Cash/Card choice; `src/lib/paidVia.ts` stores it, migration
  `payments_paid_via.sql`, optional). "No receipt needed": `receiptNotNeeded.ts` (the one "needs receipt" rule), route `sessions/receipt-not-needed`, `ClearReceipts.tsx`, migration `sessions_receipt_not_needed.sql` (optional). Fee: `src/lib/sessionFee.ts` (euro parsing 1–500 + the one "which sessions get the new fee" rule), route `clients/fee` (dry run, then conditional re-price of scheduled + unpaid sessions from today), `ClientFee.tsx` (client record, desktop and phone); "Paid a different amount?" = `PaidAmount.tsx` + optional `amount_eur` on `mark-paid`. Cancelled/missed: `src/lib/cancellations.ts` (the one "owes a fee" rule), route `sessions/outcome`, `OutcomeChooser.tsx`, `CancelledMissed.tsx`, `ClientCancellations.tsx`, migration `sessions_cancellations.sql` (optional). Dashboard times are 24-hour; client
  emails keep 12-hour (docs/OPERATIONS.md, "Times are 24-hour")
- OCI-R (third questionnaire, kind `ocir`, public page `/checkin`): `src/lib/questionnaires/ocir.ts` (items, scoring, change), `components/questionnaires/OcirForm.tsx`, results `OcirSection` in `Analytics.tsx` + a line in `BeforeSession`; migration `questionnaires_ocir.sql` (widens the kind check; optional until you send one). Forms page: every row has "Send" + "PDF" (`DesktopForms.tsx`, `AgreementSendPicker.tsx`); blank questionnaire PDFs in `src/lib/pdf/generateQuestionnairePDFs.tsx` via `api/admin/forms/blank?form=values|cnip|ocir`
- "Progress" on a client's page (desktop and phone): `ClientProgress.tsx` + `progress.css`, pure rules in `src/lib/progress.ts` (attendance over 6 months, OCI-R line + 18 cut-off, highest areas, chart geometry). Rows open the full results in place (`ClientKindResults` in `Analytics.tsx`); `#client-results` is on its heading (BeforeSession links scroll to it). No API or table of its own
- Cookie consent: `src/lib/analyticsConsent.ts` (pure rules, `PRIVATE_PREFIXES`), `components/ui/CookieConsent.tsx` (banner + consent-gated GTM), `CookieSettingsLink.tsx` (footer); GA loads only after Accept (docs/OPERATIONS.md)
- "Sign the agreement again" (consents only, emailed after Owen confirms): `src/lib/agreementRequests.ts` (token hash/expiry/7-day rule), `agreementCopy.ts` + `agreementEmail.ts`, routes `api/admin/agreements` (+ `/send`) and public `api/agreement/sign` + `/document`, page `(marketing)/agreement/[token]`, `AgreementCard.tsx` (Forms), `ClientAgreement.tsx` (client pages), `AgreementConfirm.tsx`, migration `agreement_requests.sql` (optional)
- Sage Diary look (Nov 2026): tokens `--sd-*` in `admin.css` + `sageDiary` in
  `theme.ts`; shared pieces in `src/components/admin/sage/` (SageHeaderBand,
  SageButton, SageNavItem, SageOptionTile, SplitCircle, `sage.css`); Inter via
  `(admin)/layout.tsx`. Dev-only demo harness: `/admin-demo` runs the real
  AdminShell on fake data (`DemoProvider.tsx`, `demoWorld.ts`, `demoGate.ts`,
  `demoClock.ts`; single cards at `/admin-demo/parts`). Notes and stage
  ownership: docs/design/prototypes/IMPLEMENTATION.md
- Dashboard password: `src/lib/adminPassword.ts` (scrypt hash in `admin_credentials`, else env `INTAKE_ADMIN_SECRET`; reset tokens), `adminPasswordEmail.ts`, `adminSecondFactor.ts`, routes `api/admin/password/{forgot,reset,change}`, page `(admin)/admin/reset`, `ResetPasswordForm.tsx`, `ChangePasswordRow.tsx` (Settings > Account); migration `admin_credentials.sql` (optional)
- Passkey sign-in (Face ID / Touch ID): `src/lib/adminPasskeys.ts` (rpID/origin from config, challenges, labels, failure cap), `adminSession.ts` (`issueAdminSession`, the one place a sign-in becomes a session), routes `api/admin/passkey/{register/options,register/verify,login/options,login/verify,list,remove,status}`, browser `passkeyClient.ts`, `AuthGate.tsx` (button), `SignInDevices.tsx` (Settings > Account); migration `admin_passkeys.sql` (optional); live site only (docs/OPERATIONS.md, docs/SECURITY.md)
- Security hardening (30 Nov 2026 audit): `adminLoginLock.ts` (account-wide wrong-password cap), sign-in / paused / backup notices in `adminPasswordEmail.ts`, `backupExport.ts` (blanks live tokens; `api/admin/backup` is POST + password), `BackupDialog.tsx`; checklist in docs/SECURITY.md "Audit checklist"
- Edit / Delete a session: `SessionEditModal.tsx` (Sage Diary editor), `DeleteSessionConfirm.tsx` ("booked by mistake"), route `sessions/delete` sets `deleted_at` (migration `sessions_deleted_at.sql`, optional); `cancelKind()` ignores deleted sessions
- Batch 1 fixes (22 Dec 2026): `src/lib/reminderReset.ts` (the one "moved to another day, remind again" rule; `session_reminders` rows are `email` or `email:<old day>`), `statementSessions.ts` (which sessions a statement lists), `googleOAuthState.ts` + `googleConnectedEmail.ts` (signed Google connect), `components/admin/sessionEditDiff.ts` (editor sends only changes), `(marketing)/contact/contactFormState.ts`; test database for reminders `lib/testing/reminderMemoryDb.ts`
- `src/practice.config.ts` practice facts (overridden by Settings)
- `vercel.json` crons · `supabase/migrations/` schema · tests are `*.test.ts` beside the code (vitest)
- Docs: `docs/OPERATIONS.md` (how things run), `docs/SECURITY.md`,
  `docs/DB-REVIEW.md`, `docs/STYLE-GUIDE.md`, `docs/design/`

Update this map when files move or new systems are added.

## Where the line is (cheap agent fell short → redone one level up)

Format: date · task · agent → caught by · why.

- 27 Nov 2026 · payment-prompt copy review · `reviewer-quick` (haiku) passed it →
  `reviewer` (opus) found Friday receipts print the wrong venue. Haiku checks
  the wording in front of it; following variables back to their source (which
  address, which date) needs opus. Keep the opus pass for client-facing work.
- 27 Nov 2026 · payment-prompt build · `developer` (sonnet) shipped a working
  feature, but `designer` (opus) found 7 must-fixes against TASTE.md and
  `security-guardian` found a race in "mark paid". Expected: that's what the
  review steps are for, not a reason to move the build to opus.
- 28 Nov 2026 · calendar "follow Google" build · `developer` run on opus
  (tests passing on a fake Google) → a separate read-only opus correctness
  review found 11 real bugs (moves read as deletions, undo disabling
  following, race on frequency change). For calendar sync, always add a
  dedicated correctness review on top of security and design; the fake
  calendar must mimic real Google closely or tests give false comfort.
- 30 Nov 2026 · "client emails unchanged" checks · `reviewer` (opus) has no
  shell, so it can only compare code by reading → the lead proved it by
  rendering the receipt from `origin/main` (git worktree) and the branch and
  comparing bytes. For any "client output must not change" rule, the lead (or
  an agent with Bash) runs that render diff; the reviewer judges wording.

- 22 Dec 2026 · privacy policy payment wording · `reviewer-quick` (haiku)
  passed it → `reviewer` (opus) found "I record only…" was untrue (payment
  dates and Stripe references are stored too). Legal wording has to be checked
  against what the code stores; keep the opus pass.

## End of every session

Give Owen one line per agent used: what it did and which model it ran on.
