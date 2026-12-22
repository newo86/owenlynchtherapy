import type { Metadata } from 'next';
import PageHeroCircles from '@/components/sections/PageHeroCircles';
import { getPractice } from '@/lib/practiceSettings';
import { SITE_URL } from '@/practice.config';
import { otherVenuesPhrase } from '@/lib/venues';

// Privacy policy, generated from the live practice settings so every clone of
// this template publishes an accurate policy naming ITS controller, contact
// details and venue without editing this file. Legal-ish prose is deliberately
// plain-English — the audience is clients, not lawyers.

export const metadata: Metadata = {
  title: 'Privacy Policy',
  description:
    'How this practice collects, uses, stores and protects your personal information, and the rights you have over it.',
  alternates: { canonical: `${SITE_URL}/privacy` },
  robots: { index: true, follow: true },
};

const h2 = 'font-heading font-light text-2xl text-forest mt-12 mb-4';
const p = 'font-normal text-base leading-[1.8] text-gray-700 mb-4';
const li = 'font-normal text-base leading-[1.8] text-gray-700 mb-2';

export default async function PrivacyPage() {
  const practice = await getPractice();
  const {
    businessName, practitionerName, email, telephoneDisplay, hasInPerson, address,
  } = practice;

  const extraVenues = otherVenuesPhrase();
  return (
    <>
      <section
        style={{ backgroundColor: '#2A4D3C' }}
        className="relative overflow-hidden pt-[100px] pb-[60px] px-4 sm:px-6 lg:px-8"
        aria-labelledby="privacy-heading"
      >
        <PageHeroCircles />
        <div className="relative z-10 max-w-6xl mx-auto">
          <h1 id="privacy-heading" className="font-heading font-light text-4xl sm:text-5xl text-cream mb-6">
            Privacy Policy
          </h1>
          <p className="font-normal text-base text-cream/75 leading-[1.8] max-w-lg">
            How {businessName} collects, uses and protects your personal information.
          </p>
        </div>
      </section>

      <section className="bg-white py-16 px-4 sm:px-6 lg:px-8">
        <div className="max-w-3xl mx-auto">
          <p className={p}>
            Therapy depends on trust, and that includes trusting what happens to your
            information. This page explains, in plain language, what {businessName} collects,
            why, where it is kept, and the rights you have over it under the General Data
            Protection Regulation (GDPR).
          </p>

          <h2 className={h2}>Who is responsible for your data</h2>
          <p className={p}>
            {practitionerName} is the data controller for all personal information handled by
            this practice. You can reach me about anything on this page at{' '}
            <a href={`mailto:${email}`} className="text-orange h-hover:underline">{email}</a>
            {telephoneDisplay ? ` or ${telephoneDisplay}` : ''}.
            {hasInPerson
              ? ` In-person sessions take place at ${[address.venue, address.streetAddress, address.addressLocality, address.postalCode].filter(Boolean).join(', ')}${extraVenues ? `, and ${extraVenues}` : ''}.`
              : ''}
          </p>

          <h2 className={h2}>What I collect, and why</h2>
          <ul className="list-disc pl-6 mb-4">
            <li className={li}><strong>Contact and waiting-list enquiries</strong>: your name, email and phone number, whether you&apos;d prefer online or in-person sessions, and anything you choose to tell me about what brings you to therapy, so I can reply to you. Waiting-list entries are kept only until you become a client, ask to be removed, or 12 months have passed since you joined or last told me you&apos;re still looking, whichever comes first.</li>
            <li className={li}><strong>Intake information</strong>: when you become a client you complete an intake form covering your contact details, relevant history and consent. This is clinical information and is treated with the highest level of care.</li>
            <li className={li}><strong>Questionnaires</strong>: during therapy I may send you an optional questionnaire, such as a values worksheet or a short form about how you would like therapy to work. Your answers are stored with your clinical record so we can talk them through together, and for the values worksheet I email you a copy of your own results. You never have to complete one.</li>
            <li className={li}><strong>Session and payment records</strong>: appointment dates, attendance, cancellations, fees, whether and how you paid (for example, by Revolut or cash) and receipts, kept because I am professionally and legally required to keep accurate records.</li>
            <li className={li}><strong>Your agreement</strong>: a record of when you agreed to my therapeutic agreement and this policy, kept with your clinical record.</li>
            <li className={li}><strong>Website analytics</strong>: Google Analytics and Vercel Web Analytics show me which pages are visited and roughly how people find the site. Google Analytics only runs if you accept cookies; it uses cookies and a random ID, so it is not anonymous, though it does not tell me who you are. Vercel&apos;s analytics uses no cookies. Private pages such as your intake form and agreement page are never tracked.</li>
          </ul>
          <p className={p}>
            I rely on these legal bases: our agreement to work together (contract), to provide
            therapy, arrange sessions, send session reminders and handle payments and receipts; legal obligations, such
            as keeping financial records for Revenue; your explicit consent for information about
            your health, which you give on the intake form and can withdraw at any time, though I
            may need to keep the records I already hold for the period below; and legitimate
            interests, to keep records after therapy ends, as my professional indemnity insurance
            and professional guidance require, and in case of a complaint or legal claim. The
            waiting list is based on your consent, which you can withdraw at any time. Session
            reminders are part of the service, and every reminder has a link to turn them off.
          </p>

          <h2 className={h2}>Where your data lives</h2>
          <p className={p}>
            Records are stored in a private, access-controlled database hosted in
            Ireland, in the European Union (Supabase). Clinical notes are kept on paper only and are never
            stored digitally. My calendar and practice email run on Google Workspace.
            Reminder and receipt emails are sent through Resend. The website is hosted on
            Vercel. I have a data-processing agreement with each of these providers, which means
            they may use your information only to provide their service to me.
          </p>
          <p className={p}>
            Most payments are made through Revolut, which handles your payment details under
            its own privacy policy. I keep a record that you paid, when, how and how much, and
            for past Stripe payments, Stripe&apos;s reference number. I do not store your card
            details. I no longer offer card payments through Stripe. If you have paid that
            way, Stripe still holds a record of the payment. I have a data-processing
            agreement with Stripe, and it is also responsible in its own right for the payment
            details it handles.
          </p>
          <p className={p}>
            Some of these providers are based in the United States; where your information leaves
            the EU, it is protected by the safeguards GDPR requires, such as the EU-US Data Privacy
            Framework or standard contractual clauses. Your information is never sold or shared for
            marketing.
          </p>

          <h2 className={h2}>How long I keep it</h2>
          <ul className="list-disc pl-6 mb-4">
            <li className={li}>Clinical records (intake, sessions, questionnaire answers and my paper notes): <strong>7 years after our last session</strong>, as my professional indemnity insurance and professional guidance require, then securely deleted or destroyed.</li>
            <li className={li}>Unused intake links: deleted automatically 30 days after they expire.</li>
            <li className={li}>Waiting-list entries: deleted 12 months after you join or last tell me you&apos;re still looking, or straight away if you ask. Enquiry emails: deleted within 12 months if we don&apos;t go on to work together, or straight away if you ask.</li>
            <li className={li}>Records of your agreement: kept with your clinical record for the same 7 years.</li>
            <li className={li}>Financial records (receipts): kept as required by Revenue rules.</li>
          </ul>

          <h2 className={h2}>Your rights</h2>
          <p className={p}>
            You can ask at any time to see the information I hold about you, have mistakes
            corrected, receive a copy, or (subject to the record-keeping obligations above)
            have it deleted. Just email{' '}
            <a href={`mailto:${email}`} className="text-orange h-hover:underline">{email}</a>.
            If you are unhappy with how your information has been handled you can complain to
            the Data Protection Commission (dataprotection.ie).
          </p>

          <h2 className={h2}>Confidentiality</h2>
          <p className={p}>
            Beyond data protection law, everything you share in therapy is held in
            professional confidence, with the narrow exceptions required by law or to
            prevent serious harm, which I explain fully before we begin working together.
          </p>

          <p className="font-normal text-sm leading-[1.8] text-gray-500 mt-10">Last updated: December 2026</p>
        </div>
      </section>
    </>
  );
}
