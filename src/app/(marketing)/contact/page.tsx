import { otherVenues, otherVenuesPhrase, addressLine } from '@/lib/venues';
import type { Metadata } from 'next';
import { Suspense } from 'react';
import Script from 'next/script';
import Image from 'next/image';
import ContactForm from './ContactForm';
import WaitlistForm from './WaitlistForm';
import PageHeroCircles from '@/components/sections/PageHeroCircles';
import FloatingCircles from '@/components/ui/floating-circles';
import { getPractice } from '@/lib/practiceSettings';
import { SITE_URL } from '@/practice.config';

export const metadata: Metadata = {
  title: { absolute: 'Contact Owen Lynch | Psychotherapist Dublin' },
  description:
    'Get in touch with Owen Lynch, IAHIP and ICP accredited psychotherapist in Dublin. In-person and online sessions; enquiries and waiting-list sign-ups welcome.',
  alternates: {
    canonical: `${SITE_URL}/contact`,
    languages: {
      'en': `${SITE_URL}/contact`,
      'x-default': `${SITE_URL}/contact`,
    },
  },
  openGraph: {
    title: 'Contact Owen Lynch | Psychotherapist Dublin',
    description:
      'Get in touch with Owen Lynch, IAHIP and ICP accredited psychotherapist in Dublin.',
    url: `${SITE_URL}/contact`,
    images: [{ url: `${SITE_URL}/og-image.jpg`, width: 1200, height: 630 }],
  },
};

// The business entity (NAP + opening hours) lives in (marketing)/layout.tsx;
// this page just declares itself as the contact page for that entity.
const jsonLd = {
  '@context': 'https://schema.org',
  '@type': 'ContactPage',
  url: `${SITE_URL}/contact`,
  mainEntity: { '@id': `${SITE_URL}/#business` },
  primaryImageOfPage: {
    '@type': 'ImageObject',
    url: `${SITE_URL}/images/therapy-room-baggot-street-dublin.jpg`,
    width: 1400,
    height: 1846,
    caption: 'The therapy room at 124 Baggot Street Lower, Dublin 2',
  },
};

// The specific slots currently open to new clients come from the live
// practice settings (dashboard Settings → Available slots). The waitlist form
// below the cards collects interest from anyone these times don't suit.

const reassurance = [
  {
    heading: 'Confidential',
    body: 'Everything discussed in therapy remains private and confidential.',
  },
  {
    heading: 'No pressure',
    body: "Getting in touch doesn't commit you to anything. It's just a conversation.",
  },
  {
    heading: 'Quick response',
    body: 'I aim to reply to all messages within one working day.',
  },
];

const labelClass =
  'block text-sm font-medium text-ink-soft mb-1.5';

export default async function ContactPage() {
  const practice = await getPractice();
  const availability = practice.availability.map(s => ({
    day: s.day,
    hours: s.note ? `${s.time} · ${s.note}` : s.time,
    format: s.format === 'online' ? 'Online' : 'In Person',
  }));
  // Only advertise open slots when the practice is actually taking new clients.
  // Otherwise lead with the waiting list (slots are kept in settings, just hidden).
  const open = practice.acceptingNewClients && availability.length > 0;
  return (
    <>
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{ __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c') }}
      />

      {/* ── Section 1: Hero ── */}
      <section
        style={{ backgroundColor: '#2A4D3C' }}
        className="relative overflow-hidden pt-[100px] pb-[60px] md:pt-[120px] md:pb-[80px] px-4 sm:px-6 lg:px-8"
        aria-labelledby="contact-hero-heading"
      >
        <PageHeroCircles />

        <div className="relative z-10 max-w-6xl mx-auto">
          <h1
            id="contact-hero-heading"
            className="font-heading font-light text-4xl sm:text-5xl lg:text-[3.25rem] leading-tight text-cream mb-6"
          >
            Contact Owen Lynch
          </h1>
          <p className="font-normal text-base text-cream/75 leading-[1.8] max-w-lg">
            I aim to reply to all enquiries within one working day.
          </p>
        </div>
      </section>

      {/* ── Section 2: Availability ── */}
      <section
        style={{ backgroundColor: '#F5F0E8' }}
        className="relative overflow-hidden py-20 px-4 sm:px-6 lg:px-8"
        aria-labelledby="availability-heading"
      >
        <FloatingCircles />
        <div className="relative max-w-6xl mx-auto" style={{ zIndex: 1 }}>
          <p className="text-orange text-base font-semibold mb-3">
            {open ? 'Accepting new clients' : 'Waiting list open'}
          </p>
          <h2
            id="availability-heading"
            className="font-heading font-light text-3xl sm:text-4xl text-forest mb-12"
          >
            {open ? 'Current Availability' : 'Not currently taking new clients'}
          </h2>

          {/* Stacked cards + note */}
          <div className="grid grid-cols-1 gap-8 items-start max-w-2xl">

            {/* Left — stacked cards (only when open) + note */}
            <div className="flex flex-col gap-6">
              {open && availability.map(({ day, hours, format }, i) => (
                <div key={`${day}-${i}`} className="card-soft rounded-lg">
                  <div
                    className="relative z-[1] bg-white rounded-lg p-6"
                    style={{ borderTop: '3px solid #c85a1a' }}
                  >
                    <p className="font-heading font-light text-lg text-forest mb-2">{day}</p>
                    <p className="font-normal text-base text-gray-700 mb-1">{hours}</p>
                    <p className="text-base font-normal uppercase tracking-normal text-orange mt-3">
                      {format}
                    </p>
                  </div>
                </div>
              ))}
              <p className="font-normal text-base leading-[1.8]" style={{ color: '#555555' }}>
                In-person sessions take place at {addressLine(practice.address)}
                {otherVenuesPhrase() ? `, and ${otherVenuesPhrase()}` : ''}. Online sessions are available to clients across Ireland and
                the UK.{' '}
                {open
                  ? "If none of these times suit, join the waiting list below and I'll be in touch when another space opens up."
                  : practice.waitlistNotice}
              </p>
              <WaitlistForm hasInPerson={practice.hasInPerson} />
            </div>

          </div>
        </div>
      </section>

      {/* ── Section 3: Info + Form ── */}
      <section
        className="py-20 px-4 sm:px-6 lg:px-8 bg-white"
        aria-labelledby="contact-form-heading"
      >
        <div className="max-w-6xl mx-auto grid grid-cols-1 lg:grid-cols-[2fr_3fr] gap-12 lg:gap-16">

          {/* Info column */}
          <div>
            <h3 className="font-heading font-light text-2xl text-forest mb-8">
              Get in Touch
            </h3>

            <div className="space-y-6 mb-10">
              <div>
                <p className={labelClass}>Email</p>
                <a
                  href={`mailto:${practice.email}`}
                  className="font-normal text-base text-orange h-hover:underline"
                >
                  {practice.email}
                </a>
              </div>
              <div>
                <p className={labelClass}>Phone</p>
                <a
                  href={`tel:${practice.telephone}`}
                  className="font-normal text-base text-orange h-hover:underline"
                >
                  {practice.telephoneDisplay}
                </a>
              </div>
              <div>
                <p className={labelClass}>Address</p>
                <address className="font-normal text-base text-gray-700 not-italic leading-[1.8]">
                  {practice.address.venue && <>{practice.address.venue}<br /></>}
                  {practice.address.streetAddress}<br />
                  {[practice.address.addressLocality, practice.address.postalCode].filter(Boolean).join(', ')}
                </address>
              </div>
              {otherVenues().map(v => (
                <div key={v.day}>
                  <p className={labelClass}>{v.day}</p>
                  <address className="font-normal text-base text-gray-700 not-italic leading-[1.8]">
                    {v.address}
                  </address>
                  <a
                    href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(v.address)}`}
                    target="_blank"
                    rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center w-fit font-normal text-base text-orange underline underline-offset-2 h-hover:opacity-80"
                  >
                    Open in Google Maps
                  </a>
                </div>
              ))}
            </div>

            <a
              href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(addressLine(practice.address))}`}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex min-h-[44px] items-center w-fit font-normal text-base text-orange underline underline-offset-2 h-hover:opacity-80"
            >
              Open in Google Maps
            </a>

            <figure className="mt-10">
              <Image
                src="/images/therapy-room-baggot-street-dublin.jpg"
                alt="Owen Lynch's therapy room in Dublin 2: a lamp-lit room with a marble fireplace, a sofa and an armchair around a low table"
                width={1400}
                height={1846}
                sizes="(max-width: 1024px) 100vw, 420px"
                className="w-full h-auto rounded-xl aspect-[4/5] object-cover lg:aspect-auto"
              />
              <figcaption className="mt-3 text-sm text-ink-soft">
                The therapy room{practice.address.streetAddress ? ` at ${practice.address.streetAddress}` : ''}
              </figcaption>
            </figure>
          </div>

          {/* Form column — client island so the page itself stays static */}
          <Suspense fallback={null}>
            <ContactForm turnstileSiteKey={process.env.TURNSTILE_SITE_KEY} />
          </Suspense>
        </div>
      </section>

      <Script
        src="https://challenges.cloudflare.com/turnstile/v0/api.js"
        strategy="afterInteractive"
        async
        defer
      />

      {/* ── Section 4: Reassurance ── */}
      <section
        style={{ backgroundColor: '#F5F0E8' }}
        className="relative overflow-hidden py-20 px-4 sm:px-6 lg:px-8"
        aria-label="Why get in touch"
      >
        <FloatingCircles />
        <div className="relative max-w-6xl mx-auto grid grid-cols-1 md:grid-cols-3 gap-10" style={{ zIndex: 1 }}>
          {reassurance.map(({ heading, body }) => (
            <div key={heading}>
              <span
                className="block w-8 h-px mb-5"
                style={{ backgroundColor: '#c85a1a' }}
                aria-hidden="true"
              />
              <h3 className="font-heading font-light text-xl text-forest mb-3">
                {heading}
              </h3>
              <p className="font-normal text-base text-gray-600 leading-[1.8]">
                {body}
              </p>
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
