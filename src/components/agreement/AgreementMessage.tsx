import { PRACTICE } from '@/practice.config';

export type MessageKind = 'signed' | 'expired' | 'invalid' | 'unavailable' | 'done';

const messages: Record<MessageKind, { heading: string; body: string }> = {
  signed: {
    heading: 'Already signed, thank you',
    body: "You've already agreed to the updated agreement and privacy policy, so there is nothing more to do.",
  },
  done: {
    heading: 'Thank you',
    body: "I've recorded that you've read and agree to the updated therapeutic agreement and privacy policy. There is nothing more to do.",
  },
  expired: {
    heading: 'This link has expired',
    body: 'Please reply to the email I sent you and I will send a fresh link.',
  },
  invalid: {
    heading: 'Link not recognised',
    body: "This link doesn't look right. Please check the link in your email, or reply to it and I will send a new one.",
  },
  unavailable: {
    heading: 'Something went wrong on my side',
    body: 'Please try the link again in a few minutes. If it still does not work, reply to my email and I will help.',
  },
};

/** A calm, one-message page: signed, done, expired, or a link that doesn't work. */
export default function AgreementMessage({ kind }: { kind: MessageKind }) {
  const { heading, body } = messages[kind];
  return (
    <div className="min-h-[60vh] flex items-center justify-center px-5 py-20" style={{ backgroundColor: '#F5F0E8' }}>
      <div className="max-w-md w-full text-center">
        <span className="block w-10 h-px mx-auto mb-6" style={{ backgroundColor: '#D4A843' }} aria-hidden="true" />
        <h1 className="font-heading font-light text-2xl sm:text-3xl mb-4" style={{ color: '#2A4D3C' }} role={kind === 'done' ? 'status' : undefined}>
          {heading}
        </h1>
        <p className="text-base leading-relaxed mb-6" style={{ color: '#444', lineHeight: 1.8 }}>{body}</p>
        <a
          href={`mailto:${PRACTICE.email}`}
          className="text-base underline underline-offset-2 rounded focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#2A4D3C]"
          style={{ color: '#2A4D3C' }}
        >
          {PRACTICE.email}
        </a>
      </div>
    </div>
  );
}
