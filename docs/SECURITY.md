# Security checklist

The one home for "what secure means" in this repo. The `security-guardian`
agent (.claude/agents/security-guardian.md) works through it, and the
automated layers below run parts of it without anyone asking.

This site holds **special-category health data** (intake forms, session
notes, clinical PDFs) under GDPR Art. 9, so a leak here is a reportable
breach to the Data Protection Commission within 72 hours, not just an
embarrassment. Severity is judged with that in mind.

## How the protection is layered

| Layer | Runs when | What it catches | Lives in |
|---|---|---|---|
| Security gate hook | Every Claude session: before `git push`, and at the end of any turn that changed security-sensitive files | Makes Claude run the guardian on the diff before it can push or finish | .claude/hooks/security-gate.sh |
| `security-guardian` agent | Called by the gate, or on request ("security review", "is this secure?") | Judgment checks: auth, access control, injection, logic flaws, new advisories | .claude/agents/security-guardian.md |
| Security CI workflow | Every PR, every push to main, and weekly | Known-vulnerable dependencies, committed secrets, the mechanical checks in scripts/security-scan.mjs | .github/workflows/security.yml |
| Dependabot | Weekly | Opens PRs for vulnerable or outdated npm packages and GitHub Actions | .github/dependabot.yml |
| Weekly cloud audit | Weekly scheduled task | Full-repo guardian run plus a search for advisories published that week; sends Owen a summary | Claude scheduled tasks (claude.ai/code) |

## Checklist

Each item: what the attack is, and where to look in this codebase.
Numbers 1–20 match the "20 ways someone hacks your vibecoded app" list.

### Framework, hosting and supply chain
1. **Next.js header bypass** (CVE-2025-29927 and later proxy/middleware
   bypasses): a forged `x-middleware-subrequest` header skipped middleware
   auth. Never rely on `proxy.ts`/`middleware.ts` alone for auth; every admin
   route handler must call the admin auth check itself. Keep `next` on a
   patched version. Next.js/React Server Components advisories can take
   weeks to reach `npm audit`, so also check the nextjs.org/blog security
   posts and the vercel/next.js and facebook/react GitHub advisories.
- **Cache Components / `use cache`**: if adopted, never cache per-user or
  admin data. Cache-poisoning advisories have leaked one user's page to
  another.
2. **Exposed `.git` folder / repo files**: nothing under `public/` that
   shouldn't be served; no `.env*`, backups, dumps or `.git` in deployable
   output.
7. **Polyfill.io-style supply-chain scripts**: every third-party `<script>`
   is from a vendor we actually use, listed in the CSP in next.config.ts.
   No polyfill.io, bootcdn, staticfile or unpinned CDN scripts.
17. **Source maps in production**: `productionBrowserSourceMaps` stays off;
    no `.map` files shipped publicly that reveal server code or comments.
13. **Subdomain takeover**: DNS records (Vercel MCP `get_records`) must not
    point at deprovisioned Vercel projects, GitHub Pages, S3 buckets etc.
- **Dependencies**: no high/critical `npm audit` findings in production
  dependencies; lockfile committed; no new packages with install scripts or
  tiny download counts added without a reason (typosquatting). Dependabot
  waits a few days (cooldown) before proposing new releases, because npm
  worms publish poisoned versions that are usually pulled within days.
- **GitHub Actions**: no `pull_request_target` with checkout of PR code;
  actions pinned by commit SHA (Dependabot keeps them current); workflow
  `permissions:` kept minimal; secrets never echoed.
- **Agent tooling**: any change to `.claude/` (hooks, settings, agents) is
  security-sensitive. A 2026 npm worm planted a Claude Code SessionStart
  hook to run its payload in every session.
- **An agent that reads untrusted content must not also have unrestricted
  Bash, network or secrets.** Untrusted content means calendar invites,
  email and web pages. Scope the agent with its `tools` list: prompt wording
  is not a control. (A calendar-invite prompt injection leaked data through
  Gemini in Jan 2026.) The practice-manager agent therefore has WebFetch
  only (no Bash, no Calendar tools). It is not limited to one URL, and no
  WebFetch allow rule exists, so every fetch, including the snapshot,
  prompts Owen. The environment network secret is added to every request to
  owenlynchtherapy.com from any process in the session, which is acceptable
  only because the snapshot is read-only and minimal.
- **The ask-list in `.claude/settings.json` only slows a session down.** The
  real controls are branch protection on `main` and the security-gate hook.
- **WebFetch agents need Owen's OK per fetch (or a narrow domain allow rule)
  and never run in bypass/auto mode when reading text others wrote** (CVE-2026-54316, CVE-2026-24052).
- **Resend idempotency keys are 1-256 characters.** Never join ids into a key
  (hash them, or key on a period as "Did they pay?" does, one per ISO week). An `invalid_idempotency_key` error alerts
  Owen; it is never just retried.
- **Environment network secrets reach every process** in the session, so
  only read-only, minimal-data tokens belong there.
- **Read deny rules don't stop `cat` through Bash.** A `Read(...)` deny in
  settings blocks the Read tool only; an agent with Bash can still print the
  file. Don't rely on one to protect a secret.
- **pdf.js (`pdfjs-dist`, Revolut PDF import):** stay at or above 6.2.108
  (CVE-2026-16633) and 4.2.67 (CVE-2024-4367). Core text extraction only: no
  viewer, no `enableScripting`, no `enableXfa`, no remote `cMapUrl` /
  `standardFontDataUrl` / `wasmUrl` / `iccUrl`, so a statement can't run code
  or make the browser fetch anything. Only the exact `pdfjs-dist` name from
  Mozilla; look-alikes such as `pdfjs-dist-v5` (MAL-2026-1216) are malware.

### Secrets and keys
- **No secrets in the repo or git history** (gitleaks in CI).
- **No secrets in the browser bundle**: only `NEXT_PUBLIC_*` values that are
  meant to be public (Supabase anon/publishable key, Stripe publishable key,
  Turnstile site key). The Supabase service-role key, Stripe secret, Resend
  key, Google OAuth secret, admin secret and signing secret are read only in
  server code (`src/lib/*`, route handlers), never in a `'use client'` file.
10. **Weak JWT / signing secrets**: cookies and links are signed with keys
    from `src/lib/signingKeys.ts`, derived from a long random server-only
    secret, never from the admin password. Comparisons are constant-time.

- **Machine bearer tokens** (`CRON_SECRET`, `SCHEDULE_READ_TOKEN`) are 32+
  random bytes (`openssl rand -base64 32`). Routes refuse to run with a
  shorter one, compare in constant time, and rate-limit failed attempts per
  IP before comparing. They live only in Vercel env (and, for the snapshot
  token, an environment network secret), never in the repo or a `.env` file.

### Authentication and accounts
5. **Credential stuffing / brute force**: admin login and MFA are rate
   limited (`src/lib/rateLimit*.ts`): per IP for the password, and per account
   for wrong 2FA codes at login. 2FA is enforced by the code only once it is
   switched on in the dashboard — it stores a row in `admin_mfa`. Confirm
   that row exists and is enabled in production (it was missing on
   16 Nov 2026, leaving the dashboard password-only).
12. **Account pre-hijacking**: n/a while there is a single admin and no
    public sign-up. If client accounts are ever added: verify email before
    the account is usable, and don't merge OAuth and password accounts
    without verification.
16. **Password-reset / link poisoning**: links in emails (intake tokens,
    reminder opt-outs, receipts) are built from the configured site URL,
    never from the request's `Host` or `X-Forwarded-Host` header.
    **Dashboard "Forgot password?"** (`/api/admin/password/*`): takes no
    input and emails only the fixed practice address; the 32-byte token is
    stored as a SHA-256 hash, lasts 30 minutes and is claimed with a
    conditional update (single use; a new request voids older ones); the
    reset needs the 6-digit code when 2FA is on (same 5-per-15-minutes limit
    as sign-in); success ends every session and emails a notice (no
    password in it). Forgot is limited to 3 per hour per IP and 5 per day
    overall and always gives the same answer. Reset only works with 2FA on
    (forgot and reset both refuse otherwise); only one open link at a time;
    a password change or reset fails, changing nothing, if ending every
    session fails; a 2FA code is single-use (`admin_mfa.last_step`); the
    three credential routes answer 403 outside production (previews must not
    write production auth); the token is in the link's `#fragment`, never in
    a logged URL or Referer. The password is a scrypt hash
    (`admin_credentials`); no password, token or hash is ever logged. Delete
    the `admin_credentials` row to fall back to `INTAKE_ADMIN_SECRET`.
20. **User enumeration**: public forms (contact, intake, waitlist,
    opt-out) return the same response and similar timing whether or not the
    email or token exists.
- **OAuth `state` is made by the server, not just matched to a cookie the caller
  sends** (22 Dec 2026). The Google Calendar callback can't check the admin
  cookie (it is SameSite=Strict and isn't sent on Google's redirect), so its
  protection is the signed, 10-minute `state` from `src/lib/googleOAuthState.ts`,
  which only the admin-only POST issues, plus the cookie match. Every new
  connection emails the practice.
- **Alerts must not vanish** (22 Dec 2026): an idempotency key on a security
  notice is unique per event, or a repeat event is silently dropped. If an alert
  email is the only record of something (an unmatched payment), its failure must
  cause a retry.
- **Server Actions** must not redirect to a local route that can redirect to an
  outside address (GHSA-4f2j-f7g9-g3gf, fixed in `next` 16.5.2; `npm audit` did
  not report it).
- **Image optimiser:** `/_next/image` is public. Allow only remote hosts in use
  (none today), and never serve visitor-uploaded images from our own domain
  without checking type and dimensions (GHSA-8887-pcm3-cj28,
  GHSA-7v27-pfr2-q832, fixed in `next` 16.5.2).
- **Streaming routes:** a streaming `GET` handler needs its own `HEAD` handler
  that returns no body (GHSA-88fg-wmqf-r2vf).
- **Link targets:** never pass visitor or database URLs to `next/link`; use a
  plain `<a>` after checking the address (GHSA-v7pf-f7p7-pj9g).
- **Proxy/middleware** bypasses are treated by Next.js as ordinary bugs since
  Dec 2026, so they won't show up as advisories. Check access in each route.
- **Sessions**: admin cookies are `HttpOnly`, `Secure`, `SameSite=Lax` or
  stricter, expire, and are invalidated on logout.

### Access control and data
3. **Supabase storage**: buckets holding PDFs or uploads are private; files
   are served through signed URLs or authenticated routes only.
6. **Open database**: Row Level Security is enabled on every table, with no
   permissive policies for `anon`; the anon key alone can read nothing
   sensitive. Check with the Supabase MCP `get_advisors` (security) and
   `list_tables`.
- **RLS safety net**: every Supabase project has the `ensure_rls` event
  trigger (`supabase/migrations/000_rls_auto_enable.sql`), which enables RLS
  on any new `public` table. Check
  `select evtenabled from pg_event_trigger where evtname = 'ensure_rls'`
  returns `O`.
- **Database functions**: every `SECURITY DEFINER` function sets
  `search_path` and REVOKEs EXECUTE from `public`, `anon` and
  `authenticated` (Supabase grants anon EXECUTE by default, making the
  function callable through the public REST API).
- **IDOR**: every route taking an id (client, session, token, receipt)
  checks the caller is allowed that record. Intake tokens are random,
  single-use and expire.
- **Mass assignment**: update routes copy an allowlist of fields, never the
  raw request body into the database.
- **Data minimisation and logs**: no health data, notes or full emails in
  `console.log`, error messages, analytics events or URLs. Retention follows
  docs/DATA-RETENTION.md.
- **Tokenised public pages** (intake, unsubscribe, the `/values` and
  `/preferences` questionnaires, and any future one): the path is in
  `PRIVATE_PREFIXES` in `src/lib/analyticsConsent.ts`, the one list used by the
  Vercel Analytics filter (`PrivateAnalytics.tsx`) and by the consent-gated
  Google Tag Manager loader and cookie banner (`CookieConsent.tsx`), so neither
  the token nor the fact of being a client reaches an analytics provider. A
  token in the URL *path* (`/agreement/<token>`) is not removed by the
  `t`/`token` query stripping, so its prefix must be in that list (a unit test
  checks it).
- **Google Analytics needs consent** (Irish ePrivacy S.I. 336/2011): Tag
  Manager is requested only after the visitor presses Accept, never on private
  paths; nothing may add a `googletagmanager.com` script or iframe directly.
  Analytics loaded after consent must never be loaded in a tab that has shown a
  private URL (in-app navigation and Back keep the same page, and GA4 records
  history changes). If analytics is already loaded and the tab reaches a
  private path, force a full reload. Withdrawing consent (Reject) must stop
  tracking at once: reload the page or send a Consent Mode `denied` update, not
  only delete cookies. The admin CSP carries no Google analytics hosts.
  Private paths send `Referrer-Policy: no-referrer`, and analytics treats a
  private `document.referrer` as a private URL already seen, so a link opened
  in a new tab can't pass a token URL to analytics as `page_referrer`.
- **Accepted risk (waiting-list check-in):** a forwarded copy of someone's
  latest check-in email can delete that person's waiting-list entry (the "No"
  link) within the link's 60 days. The link only ever removes that one entry.
- **Client-side drafts** of clinical answers use `sessionStorage` (gone when
  the tab closes) and are cleared on submit and on a dead link; never persist
  free text indefinitely in `localStorage`.
- **New client-data tables** are added to `TABLES` in
  `src/app/api/admin/backup/route.ts` and are removed by client delete and the
  7-year purge (`on delete cascade` or an explicit delete).
- **Acting on a calendar event or session:** an endpoint takes only an opaque
  key from the browser, recomputes the target server-side
  (`/api/admin/calendar/fix`), and makes every write that follows an external
  API call conditional (`.eq('status', …)`, `.is('gcal_event_id', null)`), so a
  slow or repeated call can't overwrite or duplicate. The app is the source
  of truth until 3 Dec 2026; now Google leads, but changes the schedule only
  through the one capped, logged, undoable follower (`src/lib/followGoogle.ts`,
  see docs/OPERATIONS.md "Google Calendar leads").
- **Automated changes have a rolling 24-hour cap and never make a session
  reminder-eligible:** additions and reinstatements (40/day) and moves (60/day)
  are counted from `calendar_followed_changes` on top of the per-run 40, and are
  held with a once-a-day alert; every imported or brought-back session is
  `format_confirmed = false` until Owen confirms it.
- **Never auto-undo an app cancellation; re-delete only the session's own
  event:** reinstate only what the follower cancelled or what Google edited
  after `cancelled_at`; the one Google write is deleting the session's own
  event id (or its series occurrence at its original start), not edited since,
  logged as `google_deleted`.
- **Residual risk, accepted:** after an app cancellation, an occurrence edited
  in Google WITHOUT being moved looks untouched (an unmodified occurrence's
  `updated` is the series' stamp, so it is unknown) and its own event is deleted
  again. It is logged as `google_deleted` and capped at 20 a day.
- **Trust only Owen's own events:** `organizer.self === true` (a missing
  organiser counts as someone else's), `creator.self` for additions,
  `eventType` default, and no moves for guests-can-modify events.
- **Google-led automatic changes (3 Dec 2026), the rules to keep:** only events
  Owen organised, timed and not "free"; a new session only when the title
  matches exactly ONE active client by the strict matcher (never a bare first
  name) and no session or twin claims it; never paid, refunded, deleted or past
  sessions; never a client email or reminder from the sync (an added session
  with an unclear format is unconfirmed, so no reminder until Owen confirms);
  a truncated or failed read does nothing; caps (10 cancellations per run, 15
  per 24 hours, 40 moves/additions per run); the sync's only write to Google
  is deleting ONE occurrence (never a series) for a session the app cancelled
  in the last 7 days; every automatic change is logged in
  `calendar_followed_changes` before it counts (a change that can't be logged is
  put back, and the new kinds are not decided at all until their migration is
  applied) and can be undone for 7 days; the new-kinds probe never writes a row.
- **Act only on events Owen organised:** an event whose organiser isn't the
  practice's own account (an invitation from someone else) is never acted on
  by the follow step and never linked to a session (`toMaster` marks it
  unknown; `planLinks` skips `foreign` events). Someone else editing or
  cancelling their invitation can't cancel a client's session.
- **Automated-change caps count a rolling 24 hours from the database**, not
  just the current run: the follow step adds the cancellations recorded in
  `calendar_followed_changes` in the last 24 hours (not undone) to this run's,
  and holds everything back (with one alert a day) above the limit. A run cap
  alone lets a fault cancel a little every 5 minutes.
- **Undo re-checks the current state first:** undoing a followed change
  only proceeds if the series still looks exactly as the change left it
  (conditional update on interval, Google id and anchor), and an older change
  can't be undone once a newer one exists for the same series. Otherwise
  nothing is touched and the message says so.
- **Two-step changes across Google and the database** (e.g. "How often")
  claim the row first with a conditional update (a short lock with a random
  owner token, so a double submit or a background job can't act at the same
  time, and only the owner can use or release it), do the database part in
  one transaction that re-checks the token and the claimed state, and only
  then make the irreversible Google edit. On a reported failure, re-read the
  row before undoing anything in Google: a lost reply after a commit must not
  trigger a rollback.
- **Any automated change to client records** (cancel, merge, move) leaves a
  trace naming the rows and the reason, and alerts the practitioner.
- **Server-side reads that drive writes** page through results or check for
  the row limit (the Supabase API returns at most 1,000 rows by default). A
  cut-off result must never be read as "this row doesn't exist"
  (`src/lib/sessionSeries.ts` reads per client and skips a series at its limit).

### Input handling and injection
15. **Path traversal**: no file path built from user input
    (`fs`, PDF assets, downloads) without a fixed allowlist.
14. **SSRF**: the server never fetches a URL the user supplied; image
    `remotePatterns` in next.config.ts stay narrow.
- **XSS**: no `dangerouslySetInnerHTML` with user or database content
  unless sanitised (`src/lib/sanitise.ts`); JSON-LD is serialised safely.
- **SQL / filter injection**: Supabase queries use the query builder with
  values, never string-built `.or()`/`.filter()` expressions or raw SQL from
  input.
- **Email header injection**: user input never goes into `to`, `from`,
  `subject` or headers unescaped; user text in HTML email is escaped.
19. **Open redirect**: any `redirect`/`next`/`returnTo` parameter is checked
    against a list of internal paths.
9. **Prompt injection**: if an AI model is ever given client or web content,
   treat that content as data, and never let model output trigger emails,
   payments or database writes without a human check.

### Payments, messaging and abuse
- **"Mark paid" must be idempotent.** Updates that mark a session paid use
  `.eq('payment_status','unpaid')` and insert the `payments` ledger row only
  if the update returned a row, so a double tap or a webhook landing at the
  same moment can't log the money twice (`closeOutSession.ts`,
  `mark-paid/route.ts`).
4. **Price from the browser**: Stripe amounts come from the server
   (practice settings / session record), never from the request body.
   The Stripe webhook verifies the signature with the raw body.
   (Not the same thing: `amount_eur` on `mark-paid` and the `clients/fee`
   route are Owen typing in money he already received or a new price; nothing
   is charged from them and both sit behind `requireAdmin`. Those two routes
   alone enforce whole euros, 1–500. The older admin routes (`clients/update`,
   `sessions/update`, quick-add, `generate-token`) accept any positive amount;
   they are admin-only too.)
8. **SMS / email pumping**: every endpoint that sends a message is
   rate-limited, captcha-protected (Turnstile) if public, and capped. The
   email kill switch (`EMAILS_ENABLED`) stays.
11. **Race conditions**: anything that must happen once (mark paid, send
    receipt, send reminder, use an intake token) is enforced by a database
    constraint or atomic update, not a read-then-write check.
- **Migrations that change an index:** `create index if not exists` never changes
  an existing index's predicate; when an index definition changes, `drop index
  if exists` first, in the same transaction.
- **Claim rows** (a row inserted before the email goes out): a claim not yet
  marked sent counts as already asked, and a thrown send (timeout, network) is
  "unconfirmed", never "failed and released"; only an explicit provider error
  releases the claim. The claim must be re-checked after insert (or taken under
  a per-client advisory lock); a partial unique index that only covers rows not
  yet sent does not stop a second request that read the rows before the first
  one claimed.
- **Repeatable email sends** (bulk sends, crons, anything a retry or a second
  tab could repeat) pass a deterministic Resend `idempotencyKey`
  (`send(payload, { idempotencyKey })`), keep inside the function time limit
  (stop early and report "not sent yet"), and have a database-counted daily
  cap. A database "already sent" check alone can be raced by overlapping
  requests or cut off between send and record. Resend answers a reused key
  with a different payload with 409 `invalid_idempotent_request` /
  `concurrent_idempotent_requests` (it does not silently drop it): treat those
  as "already sent", never as "failed", and never tell the user to resend by
  hand on them.
- **Cron and webhooks**: cron routes require the `CRON_SECRET` bearer;
  webhook routes verify signatures; both reject everything else.

### Browser hardening
18. **Clickjacking**: `frame-ancestors 'none'` (or `X-Frame-Options: DENY`)
    on admin and intake pages.
- **Headers**: CSP, `Strict-Transport-Security`, `X-Content-Type-Options:
  nosniff`, `Referrer-Policy`, `Permissions-Policy` set in next.config.ts.
- **CSRF**: state-changing admin routes accept only POST/PUT/DELETE with
  the SameSite admin cookie, and check `Origin` where practical.
- **Client data in the browser**: module-level client caches of clinical data (e.g. `useQuestionnaireResponses`) are cleared on sign-out and on session expiry, and never written to browser storage. Client-typed free text is `.pii` in privacy mode.
- **Privacy mode:** scores, attendance and questionnaire results on a client's
  page are blurred too, not only names and free text.

### Audit checklist (full audit, 30 Nov 2026)
Check these on every security review; each has a test or a place to look.

- **Branch protection verified**: on GitHub, `main` requires a pull request
  and the passing `security` workflow, with no force-pushes. Look at the
  repo's branch settings; a hook or agent cannot prove it.
- **Next.js release notes read**: after every Next.js upgrade, and at least
  monthly, read the release notes and advisories (the Nov 2026 release
  included) and run `npm audit`. The CI audit now fails on `high` and above.
- **2FA and session rules**: setting up two-factor asks for the current
  password again (`mfa/setup`); turning it on ends every session and gives
  only this browser a new cookie (`mfa/enable`); "Forgot password?" gives the
  same answer whether two-factor is on or off (and sends nothing when off);
  the reset page still refuses without two-factor. "Sign out on all devices"
  fails loudly if the revocation can't be saved. Every successful sign-in
  emails the practice address only (time, no IP or device; failure never
  blocks sign-in).
- **Account-wide login cap**: 30 wrong passwords an hour across all IPs
  (`admin-login-fail:all`, `src/lib/adminLoginLock.ts`). Only wrong passwords
  count. Once tripped, sign-in is refused for the hour and one alert a day
  goes to the practice address.
- **A sign-in pause an attacker can trigger must not reveal account state in its reply body (timing may still differ slightly when a code is sent)**:
  the paused reply is identical whatever was typed and whether or not 2FA is
  on, and the checks run in constant shape (`session/route.ts`).
- **Any account-wide limit can be used up by a stranger; write the
  break-glass rows next to it.** For the sign-in cap: delete `rate_limits`
  rows `admin-login-fail:all`, `admin-login-locked:admin`,
  `admin-login-mfa:admin`, then redeploy.
- **Passkeys (Face ID / Touch ID) = possession plus biometric**
  (`src/lib/adminPasskeys.ts`, `api/admin/passkey/*`, migration
  `admin_passkeys.sql`). A trusted device signs in with its passkey alone;
  every other device still needs password plus Authenticator code. Rules to
  keep: `userVerification: 'required'` on registration and sign-in (that is
  what makes the face or finger the second factor), discoverable credentials,
  attestation none, only ES256/RS256. The expected origin and rpID come from
  `SITE_URL` (or localhost under `next dev`), never from `Host` or
  `X-Forwarded-Host`; on Vercel previews passkeys are off. Challenges are
  single use (a conditional update on `used_at is null and expires_at > now()`),
  last 5 minutes, and are bound to a purpose, so a sign-in challenge can't
  register a device and vice versa. Adding a device needs a session AND the
  password (and code when 2FA is on) in the same flow, with the same limits as
  "Change password"; adding or removing one emails the practice address. The
  signature counter must rise once non-zero (Apple passkeys report 0, which is
  accepted). All sign-in failures (unknown or removed key, used challenge, bad
  signature) give one identical reply; failures are capped at 10 per 15
  minutes account-wide (`passkey-login-fail:all`) plus per IP. The session is
  issued by the same function as password sign-in (`issueAdminSession`).
  **Why a passkey sign-in ignores the wrong-password lock:** that lock stops
  password guessing; a passkey can't be guessed (it needs the device's private
  key and Owen's face or finger), and honouring the lock would let a stranger
  lock Owen out of his own phone. **No cross-platform authenticators:** sign-in
  and registration refuse `authenticatorAttachment: 'cross-platform'` (a phone
  or key used through a QR code or cable) and send hints `client-device`; a
  missing value is accepted, because older Safari may omit it and the field is
  unsigned, so refusing it would add no security. The real protection is the
  registered key plus required user verification. **Register
  challenge is bound to the browser:** register/options sets an httpOnly,
  SameSite=Strict nonce cookie (path `/api/admin/passkey/register`, 5 minutes)
  and stores only its SHA-256 on the challenge row; register/verify must send
  the same cookie. **Failure cap counts only failed signature checks against
  an active key** (not missing challenges, unknown keys or junk), so strangers
  can't pause Owen's own sign-in; tripping it emails the practice address once
  per window. Challenges made are capped account-wide (200 per 15 minutes).
  **Recovery removes devices:** a password reset removes every passkey; change
  password and Sign out everywhere offer "Also remove all Face ID / Touch ID
  devices" (off for change, on for sign-out everywhere).
  **Trust boundary (synced passkeys):** Apple syncs passkeys through iCloud
  Keychain, so the passkey is only as safe as Owen's Apple Account. Keep Apple
  Account two-factor on, and on the iPhone turn on **Stolen Device
  Protection** (Settings, Face ID & Passcode) so a thief who knows the
  passcode still can't change the Apple Account or use saved passkeys without
  biometrics. A synced passkey is recorded as "synced" and sign-in notices
  don't name its device. **Revoke:** Settings, Account, Sign-in
  devices, Remove; or break-glass in Supabase:
  `update admin_passkeys set revoked_at = now() where revoked_at is null;`
  (then Sign out on all devices, as a removed device's existing session lasts up
  to 12 hours). The passkey tables hold credentials, not client data, so they
  are deliberately NOT in the backup export.
- **Every bulk removal of passkeys is announced to the practice address, and every account-wide cap that can lock out a sign-in method sends a once-per-window notice.** (Reset, change password and Sign out everywhere email "All Face ID / Touch ID sign-in devices were removed"; the passkey failure cap and the sign-in challenge cap send the "Face ID / Touch ID sign-in paused" notice; `removeAllPasskeys` and `announcePasskeyPaused` in `src/lib/adminPasskeys.ts`.) Sessions are always ended before passkeys are removed, so a failure message is never untrue, and a password reset removes devices only after its token is claimed.
- **Lost-device runbook** exists and is current: docs/OPERATIONS.md, "Lost or
  stolen phone".
- **Legacy opt-out signature end date**: links signed with the old
  `INTAKE_ADMIN_SECRET` key stop being accepted after 31 Dec 2026
  (`LEGACY_OPTOUT_END`, `src/lib/reminderOptOut.ts`). After that date delete
  the legacy branch.
- **Backup re-auth**: `/api/admin/backup` is POST only, asks for the password
  (and the 6-digit code when two-factor is on), is rate limited, emails a
  notice to the practice address each time, and blanks live link tokens
  (`src/lib/backupExport.ts`). A new table with a live token column is added
  to `BLANKED_COLUMNS`.
- **Purge paging**: `maintenance/purge-clinical` reads the "still active"
  list in full, page by page (never cut off at 1,000 rows), aborts with
  nothing deleted if any read fails, also purges intake submissions with no
  client past the cutoff, and stays a dry run unless `CLINICAL_PURGE_ENABLED`
  is `true`. `clients/delete` stops, loudly, if the intake deletion fails.
- **Cron secrets**: `CRON_SECRET` and `SCHEDULE_READ_TOKEN` are recommended 32+
  characters (not enforced, so a short one can't stop the crons; a warning is
  logged under 32; `schedule-snapshot` itself still returns 503 under 32); wrong bearers are counted per IP
  (`bearerMatches`, `src/lib/adminAuth.ts`).
- **State changes are POST**: `maintenance/dedupe-sessions` (apply) and
  `test-reminder` (sends email) need POST; GET never deletes or sends.
- **No free text in public-form notification emails**: the waiting-list
  email to the practice address carries the name and a dashboard link only;
  anything a visitor typed freely stays in the dashboard.
- **Logs**: Google OAuth and calendar errors log `dbError()` or `err.message`
  only, never a whole error object (those can carry tokens or request data).

## Keeping this list current

New attack techniques appear every month. The guardian's weekly run
searches for advisories and techniques published since its last run
(Next.js, React, Supabase, Stripe, Vercel, npm supply-chain, OWASP) and
proposes additions here. When a new item is added, it goes in the section it
belongs to, with where to look in this codebase.
