'use client';

import { Suspense, useActionState, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import Script from 'next/script';
import { unstable_rethrow, useSearchParams } from 'next/navigation';
import { submitContactForm } from './actions';
import {
  CONTACT_FIELDS, initialContactState, MAYBE_NOT_SENT, typedValues,
  type ContactField, type ContactState,
} from './contactFormState';
import { PRACTICE } from '@/practice.config';

// The "sent" banner is read CLIENT-SIDE via useSearchParams (the server action
// redirects to ?sent=1), so the /contact page stays statically prerendered.
// Only the tiny SentFlag sits behind Suspense: the form itself is in the static
// HTML, so it shows and submits without JavaScript.

declare global {
  interface Window {
    turnstile?: {
      reset: (container: string) => void;
      render: (container: HTMLElement, options: { sitekey: string; theme: 'light' }) => void;
    };
  }
}

const inputClass =
  'w-full scroll-mt-32 rounded-md px-3 py-3 text-base font-normal bg-white text-gray-800 ' +
  'border border-[#D0C8BC] focus:outline-none focus:border-[#2a4d3c] ' +
  'focus:ring-1 focus:ring-[#2a4d3c] h-can:transition-colors placeholder:text-ink-soft ' +
  'aria-[invalid=true]:border-[#9a4010] aria-[invalid=true]:ring-1 aria-[invalid=true]:ring-[#9a4010] ' +
  'aria-[invalid=true]:focus:border-[#2a4d3c] aria-[invalid=true]:focus:ring-2 aria-[invalid=true]:focus:ring-[#2a4d3c]';

const labelClass =
  'block text-sm font-medium text-ink-soft mb-1.5';

function SentFlag({ onChange }: { onChange: (sent: boolean) => void }) {
  const sent = useSearchParams().get('sent') === '1';
  useEffect(() => onChange(sent), [sent, onChange]);
  return null;
}

/** A dropped connection rejects the action; keep what was typed instead. */
async function submitFromBrowser(previous: ContactState, formData: FormData): Promise<ContactState> {
  try {
    return await submitContactForm(previous, formData);
  } catch (err) {
    unstable_rethrow(err); // the success redirect arrives as a thrown error
    return { values: typedValues(formData), errors: {}, formError: MAYBE_NOT_SENT };
  }
}

const noSubscription = () => () => {};

export default function ContactForm({ turnstileSiteKey }: { turnstileSiteKey?: string }) {
  const [sent, setSent] = useState(false);

  return (
    <div>
      <h3
        id="contact-form-heading"
        className="font-heading font-light text-2xl text-forest mb-8"
      >
        Send a Message
      </h3>

      <Suspense fallback={null}>
        <SentFlag onChange={setSent} />
      </Suspense>

      {sent ? (
        <Sent />
      ) : (
        <Fields turnstileSiteKey={turnstileSiteKey} />
      )}
    </div>
  );
}

/** The thank-you. The redirect puts the page back at the top, so bring this
 *  into view and give it focus: otherwise nothing says the message was sent. */
function Sent() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      ref.current?.focus({ preventScroll: true });
      ref.current?.scrollIntoView({ block: 'center' });
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  return (
    <div
      ref={ref}
      tabIndex={-1}
      className="scroll-mt-32 focus:outline-none rounded-lg p-6 text-base font-normal leading-[1.8]"
      style={{
        backgroundColor: '#eef6f1',
        color: '#2a4d3c',
        border: '1px solid rgba(42,77,60,0.2)',
      }}
      role="alert"
    >
      Thank you for getting in touch. I&apos;ll get back to you within one working day.
    </div>
  );
}

function Fields({ turnstileSiteKey }: { turnstileSiteKey?: string }) {
  // Until hydrated the form posts straight to the server action (no JavaScript
  // needed); afterwards the wrapper also survives a network failure.
  const hydrated = useSyncExternalStore(noSubscription, () => true, () => false);
  const [state, formAction, pending] = useActionState(
    hydrated ? submitFromBrowser : submitContactForm,
    initialContactState,
    '/contact',
  );
  const formRef = useRef<HTMLFormElement>(null);
  const alertRef = useRef<HTMLDivElement>(null);
  const widgetRef = useRef<HTMLDivElement>(null);

  // Drawn by us once the script is ready (it is told not to look for widgets
  // itself): the form is in the static HTML, and a widget added before React
  // has taken over would make it throw the page away and start again.
  const drawWidget = () => {
    const el = widgetRef.current;
    if (el && turnstileSiteKey && el.childElementCount === 0) {
      window.turnstile?.render(el, { sitekey: turnstileSiteKey, theme: 'light' });
    }
  };

  useEffect(() => {
    if (state === initialContactState) return;
    // Turnstile tokens work once: get a fresh one for the next try.
    if (widgetRef.current) window.turnstile?.reset('#contact-turnstile');
    const first = CONTACT_FIELDS.find(f => state.errors[f]);
    if (first) formRef.current?.querySelector<HTMLElement>(`#${first}`)?.focus();
    else alertRef.current?.focus();
  }, [state]);

  /** Name, value and error wiring shared by every field. */
  const field = (name: ContactField) => ({
    id: name,
    name,
    defaultValue: state.values[name],
    'aria-invalid': state.errors[name] ? true : undefined,
    'aria-describedby': state.errors[name] ? `${name}-error` : undefined,
    className: inputClass,
  });

  const problem = (name: ContactField) =>
    state.errors[name] && (
      <p id={`${name}-error`} className="mt-1.5 text-sm leading-[1.6] text-[#9a4010]">
        {state.errors[name]}
      </p>
    );

  return (
    <>
      {state.formError && (
        <div
          ref={alertRef}
          tabIndex={-1}
          className="scroll-mt-32 rounded-lg p-4 mb-6 text-base font-normal leading-[1.8] bg-[#fdf0eb] text-[#9a4010] border border-[#c85a1a]/20"
          role="alert"
        >
          {state.formError} You can also email me at{' '}
          <a href={`mailto:${PRACTICE.email}`} className="underline inline-block max-w-full break-words">{PRACTICE.email}</a>.
        </div>
      )}

      <form ref={formRef} action={formAction} noValidate className="space-y-5">
        {/* Honeypot — hidden from users, catches bots */}
        <input
          type="text"
          name="website"
          style={{ display: 'none' }}
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
        />

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
          <div>
            <label htmlFor="firstName" className={labelClass}>
              First Name <span aria-hidden="true" className="text-orange">*</span>
            </label>
            <input {...field('firstName')} type="text" required autoComplete="given-name" />
            {problem('firstName')}
          </div>
          <div>
            <label htmlFor="lastName" className={labelClass}>
              Last Name <span aria-hidden="true" className="text-orange">*</span>
            </label>
            <input {...field('lastName')} type="text" required autoComplete="family-name" />
            {problem('lastName')}
          </div>
        </div>

        <div>
          <label htmlFor="email" className={labelClass}>
            Email Address <span aria-hidden="true" className="text-orange">*</span>
          </label>
          <input {...field('email')} type="email" required autoComplete="email" />
          {problem('email')}
        </div>

        <div>
          <label htmlFor="phone" className={labelClass}>
            Phone Number
          </label>
          <input {...field('phone')} type="tel" autoComplete="tel" placeholder="Optional" />
        </div>

        <div>
          <label htmlFor="message" className={labelClass}>
            Message <span aria-hidden="true" className="text-orange">*</span>
          </label>
          <textarea
            {...field('message')}
            rows={6}
            required
            placeholder="Tell me a little about what you're looking for..."
            className={`${inputClass} resize-none`}
          />
          {problem('message')}
        </div>

        {turnstileSiteKey && (
          <>
            <div ref={widgetRef} id="contact-turnstile" />
            {/* onReady runs on first load and again each time the form appears */}
            <Script
              id="turnstile"
              src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit"
              strategy="afterInteractive"
              onReady={drawWidget}
            />
          </>
        )}

        <button
          type="submit"
          disabled={pending}
          className="w-full bg-orange text-white py-3.5 rounded-md text-xs uppercase tracking-normal font-normal h-hover:opacity-90 h-can:transition-opacity focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-orange focus-visible:ring-offset-2 disabled:opacity-90 disabled:cursor-default"
        >
          {pending ? 'Sending…' : 'Send Message'}
        </button>
        <p role="status" className="sr-only">{pending ? 'Sending your message' : ''}</p>
      </form>
    </>
  );
}
