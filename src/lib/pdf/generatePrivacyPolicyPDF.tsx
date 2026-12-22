import { renderToBuffer, View, Text } from '@react-pdf/renderer';
import { BrandedDoc, H1, P, Bullet, pdfStyles } from './PdfLayout';
import { loadHorizontalLogoPng } from './loadLogo';
import { PRACTICE, SITE_URL } from '@/practice.config';

const SITE_HOST = SITE_URL.replace('https://', '');

// Static document — memoised after first render to keep welcome-email
// sends fast (saves ~2–3 s per call).
let cached: Buffer | null = null;

export async function generatePrivacyPolicyPDF(): Promise<Buffer> {
  if (cached) return cached;
  const logo = await loadHorizontalLogoPng();

  cached = await renderToBuffer(
    <BrandedDoc title={`Privacy Policy, ${PRACTICE.businessName}`} logoSrc={logo}>
      <Text style={pdfStyles.title}>Privacy Policy</Text>
      <Text style={pdfStyles.subtitle}>Last updated: December 2026</Text>

      <Text style={pdfStyles.intro}>
        This privacy policy explains how {PRACTICE.businessName}
        (&ldquo;I&rdquo;, &ldquo;me&rdquo;, &ldquo;my&rdquo;) collects, uses,
        stores, and protects your personal data. I am committed to handling your
        information with care and openness, in line with the General Data
        Protection Regulation (GDPR) and the Data Protection Acts 1988–2018.
      </Text>

      {/* 1 */}
      <H1>1. Who I Am</H1>
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Data Controller: </Text>{PRACTICE.practitionerName}
      </P>
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Trading as: </Text>{PRACTICE.businessName}
      </P>
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Website: </Text>{SITE_HOST}
      </P>
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Email: </Text>{PRACTICE.email}
      </P>

      {/* 2 */}
      <H1>2. What Data I Collect</H1>
      <P>I collect and process the following personal data:</P>
      <Bullet>Contact information: name, email address, phone number</Bullet>
      <Bullet>
        Intake form information: date of birth, pronouns, reason for seeking
        therapy, mental health history, medication, GP details, emergency contact
      </Bullet>
      <Bullet>Session records: dates, format (in person or online), attendance and cancellations</Bullet>
      <Bullet>
        Questionnaires: your answers to any optional questionnaire I send during
        therapy, such as a values worksheet, stored with your record
      </Bullet>
      <Bullet>
        Waiting list and enquiries: your name, contact details, whether you would
        prefer online or in-person sessions, and anything you choose to tell me
        about what brings you to therapy
      </Bullet>
      <Bullet>
        Payment information: session fees, whether a session has been paid and
        how (for example, by Revolut or cash). I do not store your card details
      </Bullet>
      <Bullet>
        Your agreement: a record of when you agreed to my therapeutic agreement
        and this privacy policy
      </Bullet>
      <Bullet>
        Website usage data: statistics from Google Analytics, which uses cookies
        and only runs if you accept them, and Vercel Web Analytics, which uses no
        cookies. Private pages, such as your intake form and agreement page, are
        never tracked
      </Bullet>

      {/* 3 */}
      <H1>3. Legal Basis for Processing</H1>
      <P>I process your data on the following legal bases:</P>
      <Bullet>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Contract: </Text>
        to provide therapy, arrange sessions, send session reminders (you can
        turn them off with the link in any reminder) and handle payments and
        receipts
      </Bullet>
      <Bullet>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Legal obligation: </Text>
        to keep financial records as Revenue requires
      </Bullet>
      <Bullet>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Explicit consent: </Text>
        for information about your health, which you give when you tick the
        consent boxes on the intake form or agreement page. You can withdraw it at
        any time, though I may need to keep the records I already hold for the
        period in section 5
      </Bullet>
      <Bullet>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Legitimate interests: </Text>
        to keep records after therapy ends, as my professional indemnity
        insurance and professional guidance require, and in case of a complaint or
        legal claim
      </Bullet>
      <Bullet>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Consent: </Text>
        to keep you on my waiting list
      </Bullet>

      {/* 4 */}
      <H1>4. How I Store Your Data</H1>
      <P>Your data is stored securely using the following systems:</P>
      <Bullet>
        Intake form data is stored in a secure database hosted in the Republic
        of Ireland (Supabase, EU West region)
      </Bullet>
      <Bullet>
        My calendar and practice email run on Google Workspace, covered by
        Google&rsquo;s data processing terms (the Cloud Data Processing Addendum)
      </Bullet>
      <Bullet>
        Online sessions are conducted via {PRACTICE.telehealthPlatform}, an
        encrypted video service, subject to the provider&rsquo;s privacy terms
      </Bullet>
      <Bullet>Emails such as reminders and receipts are sent via Resend</Bullet>
      <Bullet>The website is hosted on Vercel</Bullet>
      <Bullet>
        Clinical notes are kept on paper only. They are never stored digitally
        and are kept securely. Notes focus on general themes rather than detailed
        personal information: for example, a note might read: &lsquo;client spoke
        about family.&rsquo; In situations involving a potential risk to life, notes
        may be more detailed in order to document the concern and any action taken.
      </Bullet>

      <View style={{ height: 6 }} />
      <P>
        I have a data-processing agreement with each of these providers, which
        means they may use your information only to provide their service to me.
      </P>
      <P>
        Most payments are made through Revolut, which handles your payment
        details under its own privacy policy. I keep a record that you paid,
        when, how and how much, and for past Stripe payments, Stripe&rsquo;s
        reference number. I do not store your card details. I no longer offer
        card payments through Stripe. If you have paid that way, Stripe still
        holds a record of the payment. I have a data-processing agreement with
        Stripe, and it is also responsible in its own right for the payment
        details it handles.
      </P>
      <P>
        Some of these providers are based in the United States; where your
        information leaves the EU, it is protected by the safeguards GDPR
        requires, such as the EU-US Data Privacy Framework or standard contractual
        clauses.
      </P>

      {/* 5 */}
      <H1>5. How Long I Keep Your Data</H1>
      <P>
        Clinical records, including your intake form, session records,
        questionnaire answers and my paper notes, are kept for 7 years after our
        last session, as my professional indemnity insurance and professional
        guidance require. After that they are securely deleted or destroyed.
      </P>
      <P>Records of your agreement are kept with your clinical record for the same period.</P>
      <P>
        If you join my waiting list, I delete your details 12 months after you
        join or last tell me you&rsquo;re still looking, or straight away if you
        ask. If you make an enquiry but we do not go on to work together, I
        delete it within 12 months, or straight away if you ask.
      </P>

      {/* 6 */}
      <H1>6. Your Rights</H1>
      <P>Under GDPR, you have the right to:</P>
      <Bullet>Access the personal data I hold about you</Bullet>
      <Bullet>Request correction of inaccurate data</Bullet>
      <Bullet>Request deletion of your data (subject to legal retention requirements)</Bullet>
      <Bullet>Object to processing or request restriction of processing</Bullet>
      <Bullet>Withdraw consent at any time (where consent is the legal basis)</Bullet>
      <Bullet>Lodge a complaint with the Data Protection Commission (dataprotection.ie)</Bullet>
      <View style={{ height: 6 }} />
      <P>
        To exercise any of these rights, please contact me at {PRACTICE.email}.
      </P>

      {/* 7 */}
      <H1>7. Sharing Your Data</H1>
      <P>
        I do not sell, rent, or share your personal data with third parties for
        marketing purposes. Your data will not be disclosed to any third party
        except:
      </P>
      <Bullet>With your explicit consent (e.g. a referral letter to your GP)</Bullet>
      <Bullet>Where I am legally required to do so</Bullet>
      <Bullet>
        Where there is a serious risk to your life or someone else&rsquo;s, as set
        out in my therapeutic agreement (this may include contacting your
        emergency contact)
      </Bullet>
      <Bullet>In clinical supervision, where your identity is protected</Bullet>

      {/* 8 */}
      <H1>8. Cookies &amp; Website Analytics</H1>
      <P>
        My website uses Google Analytics (through Google Tag Manager) and Vercel
        Web Analytics to understand how visitors use the site. Google Analytics
        only runs if you accept cookies. It then sets cookies and records a random
        identifier, your approximate location and your device type; it does not
        tell me who you are. Vercel Web Analytics uses no cookies. Private pages,
        such as intake forms, agreement pages and unsubscribe links, are never
        tracked. You can change your choice at any time with the Cookie settings
        link at the foot of every page.
      </P>

      {/* 9 */}
      <H1>9. Changes to This Policy</H1>
      <P>
        I may update this policy from time to time. The current version will
        always be available at {SITE_HOST}/privacy. If significant
        changes are made, I will notify current clients by email.
      </P>

      {/* 10 */}
      <H1>10. Contact</H1>
      <P>
        If you have any questions about this privacy policy or how I handle your
        data, please contact:
      </P>
      <View style={{ height: 4 }} />
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>{PRACTICE.practitionerName}</Text>
      </P>
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Email: </Text>{PRACTICE.email}
      </P>
      <P>
        <Text style={{ fontFamily: 'Helvetica-Bold' }}>Website: </Text>{SITE_HOST}
      </P>
    </BrandedDoc>
  );
  return cached;
}
