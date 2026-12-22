/**
 * ─────────────────────────────────────────────────────────────────────────
 *  PRACTICE CONFIG — the one file a new practitioner fills in.
 * ─────────────────────────────────────────────────────────────────────────
 *
 * Everything specific to THIS therapist lives here: who they are, how to
 * reach them, their fees, their branding, their integration URLs. Clone the
 * repo, edit this file, provision the accounts (see docs/ONBOARDING.md), and
 * the whole public site + dashboard re-skins itself.
 *
 * SECRETS DO NOT GO HERE. API keys, database URLs and signing secrets live in
 * environment variables (Vercel), never in the repo. This file holds only
 * public-facing facts and non-secret configuration.
 *
 * Bespoke page *content* (the About bio, the condition-page essays, the FAQ
 * answers, blog articles) is not in this file — it lives in the page/content
 * components and is edited per practice. This config covers the structured,
 * repeated values that are otherwise scattered and easy to miss when cloning.
 */

export const PRACTICE = {
  // ── Identity ──────────────────────────────────────────────────────────
  /** Business name, e.g. "Owen Lynch Psychotherapy". Used site-wide. */
  businessName: 'Owen Lynch Psychotherapy',
  /** The practitioner's personal name, e.g. "Owen Lynch". */
  practitionerName: 'Owen Lynch',
  /** First name — used in warm email sign-offs. */
  practitionerFirstName: 'Owen',
  jobTitle: 'Psychotherapist',

  /** Professional accreditation. `regNumber` prints on legal receipts. */
  accreditation: {
    // Primary registering body shown on receipts + "Reg. No.".
    bodyAbbrev: 'IAHIP',
    bodyName: 'Irish Association of Humanistic and Integrative Psychotherapy',
    regNumber: '1890',
    // Short line used in footers / PDF footers.
    summary: 'IAHIP & ICP Accredited',
    // Post-accreditation client-hours tracker (Revenue page).
    // hoursBaseline = the verified total accrued before hoursCountFrom
    // (hand-counted from the practitioner's calendars); from that date the
    // dashboard's own session records are added automatically, 1 hour each.
    hoursTarget: 500,
    hoursBaseline: 387,
    hoursCountFrom: '2026-07-06',
    // Re-accreditation (IAHIP Bye Law 2B) requirements for the Hours page.
    // Figures from IAHIP's record-of-hours letter (11 Jun 2026); set the
    // verified ones to 0 for a practice without such a letter.
    accreditedOn: '2026-03-24',
    verifiedClientHours: 303,
    supervisionVerifiedHours: 135.5,
    supervisionTarget: 150,
    supervisionRatio: 8,
    ownTherapyHours: 262,
    ownTherapyTarget: 250,
    onlineMaxHours: 175,
    cpdTargetEarly: 15,
    cpdTargetLate: 20,
  },

  // ── Contact / NAP (name, address, phone — local-SEO critical) ─────────
  email: 'info@owenlynchtherapy.com',
  /** From-address for outgoing mail. MUST be on a Resend-verified domain. */
  emailFrom: 'Owen Lynch Psychotherapy <noreply@owenlynchtherapy.com>',
  telephone: '+353851471689',
  telephoneDisplay: '085 147 1689',

  /** Set hasInPerson false for an online-only practice (hides the venue). */
  hasInPerson: true,
  /** The one in-person address (Baggot Street Lower, from Dec 2026). `venue` is a
   *  building name, '' when there is none. `postalCode` (Eircode) can be added
   *  here or in Settings later; every place that shows the address skips it
   *  while it is empty. */
  address: {
    venue: '',
    streetAddress: '124 Baggot Street Lower',
    addressLocality: 'Dublin 2',
    addressRegion: 'Dublin',
    postalCode: 'D02 FT67',
    addressCountry: 'IE',
  },
  /** Optional: in-person rooms that differ by weekday (Dublin; 0 = Sunday … 6 =
   *  Saturday), as the full line clients see. Empty: one address every day. */
  venuesByWeekday: {} as Record<number, string>,
  /** Where in-person sessions WERE, so a receipt for a past session keeps the venue it
   *  was really at. Oldest first; each entry applies to Dublin calendar dates BEFORE
   *  `until` (YYYY-MM-DD, exclusive) and the first match wins; `byWeekday` (0 = Sunday)
   *  overrides `address` on those days. Dates on/after the last `until` use `address`
   *  above. Empty (a new practice) = always the current address. */
  venueHistory: [
    { until: '2026-11-27', address: 'Insight Matters, 106 Capel Street, Dublin, D01 WY40' },
    {
      until: '2026-12-07',
      byWeekday: { 5: '124 Baggot Street Lower, Dublin 2' } as Record<number, string>,
      address: 'Insight Matters, 106 Capel Street, Dublin, D01 WY40',
    },
  ] as { until: string; address: string; byWeekday?: Record<number, string> }[],
  geo: { latitude: '53.3367', longitude: '-6.2462' },
  /** Where the practitioner serves clients, in prose. */
  serviceArea: 'Dublin & Online · Ireland & the UK',

  // Google Maps embed src for the /contact map (from Google Maps → Share →
  // Embed a map → copy the src="..." URL).
  mapsEmbedUrl:
    'https://www.google.com/maps?q=124+Baggot+Street+Lower,+Dublin+2,+D02+FT67&output=embed',

  // ── Practice facts (money in CENTS) ──────────────────────────────────
  fees: {
    onlineCents: 7000,
    inPersonCents: 8000,
    lowCostCents: 6000,
    /** Flat room cost deducted from in-person NET revenue figures. */
    roomCostCents: 2000,
  },
  sessionMinutes: 50,
  /** Human-readable price range for schema.org / copy, e.g. "€70-€80". */
  priceRange: '€70-€80',

  /** Practice days — feeds Google's opening-hours display (schema.org). */
  openingHours: [
    { dayOfWeek: 'Tuesday', opens: '16:00', closes: '20:00' },
    { dayOfWeek: 'Friday', opens: '15:00', closes: '19:00' },
  ],

  /** The specific slots currently open to new clients — the cards on the
   *  /contact page. Empty array = fully booked (the page then leads with the
   *  waiting list instead). `note` is free text, e.g. "every second week". */
  availability: [
    { day: 'Monday', time: '7:00pm', format: 'in_person', note: '' },
    { day: 'Tuesday', time: '5:00pm', format: 'online', note: '' },
    { day: 'Friday', time: '3:00pm', format: 'in_person', note: 'every second week' },
  ] as Array<{ day: string; time: string; format: 'in_person' | 'online'; note: string }>,

  /** Whether the practice is currently taking on new clients. When false, the
   *  /contact page leads with the waiting list and hides the open-slot cards
   *  (the slots above are kept, just not shown, so they return when this flips
   *  back on). Toggle this from the dashboard Settings page. A fresh clone
   *  should set this true once they're ready to take enquiries. */
  acceptingNewClients: false,
  /** Message shown on /contact while acceptingNewClients is false. Free text,
   *  editable from Settings. */
  waitlistNotice:
    "I'm not taking on new clients at the moment. If you add your name to the waiting list below, I'll be in touch as soon as a slot opens up.",

  // ── Integrations (public, non-secret URLs/IDs) ───────────────────────
  /** Canonical site origin — MUST match the primary domain set in Vercel. */
  siteUrl: 'https://owenlynchtherapy.com',
  /** Name of the video platform used for online sessions. Shown in emails,
   *  receipts and the therapeutic-agreement / privacy PDFs. */
  telehealthPlatform: 'Google Meet',
  /** Optional FIXED video-room link (e.g. a personal doxy.me / Whereby room).
   *  Leave EMPTY when each session gets its own link — e.g. a Google Meet link
   *  created on the calendar event and shared by inviting the client. When
   *  empty, emails reference the calendar invite instead of a fixed link. */
  telehealthUrl: '',
  /** Stripe payment links (Stripe → Payment links). Per session type. */
  stripeLinks: {
    online: 'https://buy.stripe.com/8x27sN4Yx3y70ha1A17g40p',
    inPerson: 'https://buy.stripe.com/5kQ8wR8aJc4D9RK2E57g40q',
  },
  /** Revolut checkout link, shown as the main pay button in reminder emails
   *  and as the pay link in the new-client welcome email (clients are not
   *  offered Stripe while this is set). '' to use the Stripe links instead.
   *  Revolut payments aren't auto-matched — mark them paid by hand or via
   *  the Revolut statement import. */
  revolutLink: 'https://checkout.revolut.com/pay/ffdf3049-df23-42d6-8e29-27fef9a14e69',
  /** Google Tag Manager container id, or '' to disable analytics. */
  gtmId: 'GTM-PT5KPMD3',
  /** Google Search Console verification token, or '' if none. */
  googleSiteVerification: 'INmCeOlMzKRQuiKu2-9w4Vq6-JypCzLXvOb0Mjfj2xY',

  /** Public profile / social links (schema.org sameAs + footer). */
  socials: {
    instagram: 'https://www.instagram.com/owenlynchtherapy',
    psychologyToday: 'https://www.psychologytoday.com/ie/counselling/owen-lynch-dublin-dn/1745757',
    directoryProfiles: [
      'https://psychotherapistdirectory.iahip.org/therapist/owen-lynch',
      'https://psychotherapycouncil.ie/therapist/owen-lynch/',
    ],
  },

  // ── Brand ─────────────────────────────────────────────────────────────
  // NOTE: these hexes must be kept in sync with the Tailwind @theme tokens in
  // src/app/globals.css (the CSS is the source for utility classes; this
  // mirror is for inline styles, PDFs and emails). Change both when rebranding.
  brand: {
    forest: '#2A4D3C',
    forestDeep: '#2D5A42',
    sage: '#4F8A68',
    terracotta: '#C85A1A',
    terracottaDark: '#A64810',
    gold: '#D4A843',
    linen: '#F5F0E8',
  },
  /** Logo + share assets in /public. */
  assets: {
    logoHorizontalPdf: '/images/logo-horizontal-pdf.png',
    ogImage: '/og-image.jpg',
  },
} as const;

// ── Derived helpers (don't edit — computed from the config above) ────────

export const SITE_URL = PRACTICE.siteUrl;
export const BUSINESS_ID = `${SITE_URL}/#business`;
export const PERSON_ID = `${SITE_URL}/#person`;

export const DEFAULT_OG_IMAGE = {
  url: `${SITE_URL}${PRACTICE.assets.ogImage}`,
  width: 1200,
  height: 630,
  alt: `${PRACTICE.businessName} — ${PRACTICE.serviceArea}`,
} as const;

/** All public profile URLs as a flat array for schema.org `sameAs`. */
export const SAME_AS: string[] = [
  PRACTICE.socials.psychologyToday,
  ...PRACTICE.socials.directoryProfiles,
  PRACTICE.socials.instagram,
].filter(Boolean);
