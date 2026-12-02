'use client';

// Dev-only preview of the "Before this session" card on fake data (see
// src/app/(admin)/admin-demo/parts/page.tsx). Each variant sits in its own
// admin-root so the privacy class is real. Nothing is saved or sent.
import { useMemo } from 'react';
import { BeforeSession } from './BeforeSession';
import { DemoProvider } from './DemoProvider';
import { buildDemoWorld } from './demoWorld';
import type { ClientRow, SessionRow } from './types';

function Variant({ title, width, privacy, pick, phone }: {
  title: string; width: number; privacy?: boolean; phone?: boolean;
  pick: { client: ClientRow; session: SessionRow } | null;
}) {
  return (
    <div className={`admin-root${privacy ? ' is-private' : ''}`} style={{ padding: 16, minHeight: 0 }}>
      <p className="admin-subline" style={{ margin: '0 0 8px' }}>{title}</p>
      <div style={{ width, maxWidth: '100%' }}>
        {pick && <BeforeSession session={pick.session} client={pick.client} sessions={pick.client.sessions} phone={phone} onOpenResults={() => {}} />}
      </div>
    </div>
  );
}

function Cards() {
  const world = useMemo(() => buildDemoWorld(Date.now(), { calendarConnected: true }), []);
  const next = (id: string) => {
    const client = world.clients.find(c => c.id === id);
    const session = client?.sessions
      .filter(s => s.status === 'scheduled' && new Date(s.session_date).getTime() > world.nowMs)
      .sort((a, b) => a.session_date.localeCompare(b.session_date))[0];
    return client && session ? { client, session } : null;
  };
  const past = (id: string) => {
    const client = world.clients.find(c => c.id === id);
    const session = client?.sessions.filter(s => s.status === 'attended').sort((a, b) => b.session_date.localeCompare(a.session_date))[0];
    return client && session ? { client, session } : null;
  };
  return (
    <>
      <Variant title="Phone, open (today's session)" width={393} phone pick={next('demo-c1')} />
      <Variant title="Phone, privacy mode on (closed, no name inside)" width={393} phone privacy pick={next('demo-c1')} />
      <Variant title="Phone, no questionnaires yet" width={393} phone pick={next('demo-c2')} />
      <Variant title="Phone, flagged answer" width={393} phone pick={next('demo-c4')} />
      <Variant title="Phone, past session (closed)" width={393} phone pick={past('demo-c1')} />
      <Variant title="Desktop panel (440px), open" width={440} pick={next('demo-c1')} />
    </>
  );
}

export function BeforeSessionDemo() {
  return (
    <DemoProvider>
      <Cards />
    </DemoProvider>
  );
}
