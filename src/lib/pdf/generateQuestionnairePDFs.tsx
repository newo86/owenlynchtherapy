import { renderToBuffer, View, Text } from '@react-pdf/renderer';
import { BrandedDoc, H1, P, pdfStyles } from './PdfLayout';
import { loadHorizontalLogoPng } from './loadLogo';
import { colors, fonts } from './pdfBrand';
import { PRACTICE } from '@/practice.config';
import { VALUES, LIFE_AREAS, RATING_LABELS, VALUE_RATINGS, TOP_COUNT, NEGLECTED_MAX } from '@/lib/questionnaires/values';
import { CNIP_SCALES, CNIP_ADDITIONAL, CNIP_RESPONSES } from '@/lib/questionnaires/cnip';
import { OCIR_ITEMS, OCIR_RESPONSES, OCIR_INSTRUCTION_PRINT, OCIR_COPYRIGHT } from '@/lib/questionnaires/ocir';

// Blank, printable copies of the three client questionnaires, for the
// practitioner to print or hand over. No client data is involved. The PDF
// fonts are the standard Helvetica set (no U+2212 minus): negatives use "-".

const fmt = (n: number) => String(n);

/** A small empty box to tick or circle, optionally labelled underneath. */
function Box({ label, sub, width = 34, size = 15 }: { label?: string; sub?: string; width?: number; size?: number }) {
  return (
    <View style={{ width, alignItems: 'center' }}>
      <View style={{ width: size, height: size, borderWidth: 0.9, borderColor: colors.deepForest, borderRadius: 2 }} />
      {label !== undefined && <Text style={{ fontSize: 8.5, marginTop: 2, color: colors.bodyText }}>{label}</Text>}
      {sub && <Text style={{ fontSize: 6.5, color: colors.mutedText, textAlign: 'center' }}>{sub}</Text>}
    </View>
  );
}

/** Room to write: a ruled line. */
function Line({ gap = 18 }: { gap?: number }) {
  return <View style={{ height: gap, borderBottomWidth: 0.6, borderBottomColor: '#9aa79f' }} />;
}

function Lines({ n, gap }: { n: number; gap?: number }) {
  return <View>{Array.from({ length: n }, (_, i) => <Line key={i} gap={gap} />)}</View>;
}

function NameDate({ compact = false }: { compact?: boolean }) {
  const g = compact ? 10 : 18;
  return (
    <View style={{ flexDirection: 'row', gap: 20, marginBottom: compact ? 6 : 12 }}>
      <View style={{ flex: 2 }}><Text style={{ fontSize: 9, color: colors.mutedText }}>Name</Text><Line gap={g} /></View>
      <View style={{ flex: 1 }}><Text style={{ fontSize: 9, color: colors.mutedText }}>Date</Text><Line gap={g} /></View>
    </View>
  );
}

async function render(title: string, body: React.ReactNode): Promise<Buffer> {
  const logo = await loadHorizontalLogoPng();
  return renderToBuffer(<BrandedDoc title={`${title}, ${PRACTICE.businessName}`} logoSrc={logo}>{body}</BrandedDoc>);
}

// ── Finding your values ─────────────────────────────────────────────────────

export async function generateValuesBlankPDF(): Promise<Buffer> {
  return render('Finding your values', (
    <>
      <Text style={pdfStyles.title}>Finding your values</Text>
      <Text style={[pdfStyles.subtitle, { marginTop: 4 }]}>A worksheet based on acceptance and commitment therapy (ACT)</Text>
      <NameDate />
      <Text style={pdfStyles.intro}>
        Values are how you want to be as a person: what you want to stand for, and how you want to treat yourself,
        other people and the world around you. Think of them like a compass. A compass gives you a direction to head in,
        even on hard days, but you never arrive at &ldquo;west&rdquo;. Goals are the places on the map you can reach and
        tick off along the way. There are no right or wrong answers.
      </Text>

      <H1>1. Rate each value</H1>
      <P>Go with what feels true for you. Mark each one as very, quite or not so important.</P>
      {/* One wrapper so the fixed header repeats only on the pages the rating list spans. */}
      <View>
      <View fixed style={{ flexDirection: 'row', justifyContent: 'flex-end', marginBottom: 4 }}>
        {VALUE_RATINGS.map(r => <Text key={r} style={{ width: 70, fontSize: 8, textAlign: 'center', color: colors.mutedText }}>{RATING_LABELS[r]}</Text>)}
      </View>
      {VALUES.map(v => (
        <View key={v.id} wrap={false} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 3, borderBottomWidth: 0.4, borderBottomColor: '#ddd6c8' }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 10, fontFamily: fonts.heading, color: colors.deepForest }}>{v.name}</Text>
            <Text style={{ fontSize: 8.5, color: colors.mutedText }}>{v.desc}</Text>
          </View>
          {VALUE_RATINGS.map(r => <View key={r} style={{ width: 70, alignItems: 'center' }}><View style={{ width: 13, height: 13, borderWidth: 0.9, borderColor: colors.deepForest, borderRadius: 2 }} /></View>)}
        </View>
      ))}
      {[1, 2].map(n => (
        <View key={n} wrap={false} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 3, borderBottomWidth: 0.4, borderBottomColor: '#ddd6c8' }}>
          <View style={{ flex: 1 }}>
            <Text style={{ fontSize: 8.5, color: colors.mutedText }}>My own{n === 1 ? ' (optional)' : ''}</Text>
            <Line gap={14} />
          </View>
          {VALUE_RATINGS.map(r => <View key={r} style={{ width: 70, alignItems: 'center' }}><View style={{ width: 13, height: 13, borderWidth: 0.9, borderColor: colors.deepForest, borderRadius: 2 }} /></View>)}
        </View>
      ))}
      </View>

      <View break>
        <H1>2. Your top six</H1>
        <P>
          From the ones that matter most, choose the six that feel closest to the heart of you. Write them in any order.
        </P>
        {Array.from({ length: TOP_COUNT }, (_, i) => (
          <View key={i} style={{ flexDirection: 'row', alignItems: 'flex-end', marginBottom: 2 }}>
            <Text style={{ width: 20, fontSize: 11, color: colors.terracotta }}>{i + 1}</Text>
            <View style={{ flex: 1 }}><Line gap={22} /></View>
          </View>
        ))}

        <H1>3. Values wanting more room</H1>
        <P>
          Of your top six, are there any you&rsquo;re not living by as much as you&rsquo;d like at the moment? Choose up to {NEGLECTED_MAX === 3 ? 'three' : NEGLECTED_MAX},
          or skip this if none fit. This isn&rsquo;t about getting it wrong; it shows where there&rsquo;s room to move towards what matters.
        </P>
        <Lines n={3} gap={22} />

        <H1>Values in my life (optional)</H1>
        <P>For each area, note what matters to you and give two scores from 0 to 10: how important it is, and how much you are living by it now.</P>
        {LIFE_AREAS.map(a => (
          <View key={a.id} wrap={false} style={{ marginBottom: 6 }}>
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Text style={{ fontSize: 10, fontFamily: fonts.heading, color: colors.deepForest }}>{a.name} <Text style={{ fontFamily: fonts.body, fontSize: 8.5, color: colors.mutedText }}>{a.hint}</Text></Text>
              <Text style={{ fontSize: 9, color: colors.bodyText }}>Important ___ / 10     Living it now ___ / 10</Text>
            </View>
            <Lines n={2} gap={18} />
          </View>
        ))}

        <H1>One small step this week</H1>
        <Text style={{ fontSize: 9, color: colors.mutedText }}>I will do</Text><Lines n={2} gap={18} />
        <Text style={{ fontSize: 9, color: colors.mutedText, marginTop: 4 }}>Towards this value</Text><Lines n={1} gap={18} />
        <Text style={{ fontSize: 9, color: colors.mutedText, marginTop: 4 }}>What might get in the way</Text><Lines n={2} gap={18} />
        <Text style={{ fontSize: 9, color: colors.mutedText, marginTop: 4 }}>It is worth it because</Text><Lines n={2} gap={18} />

        <Text style={{ fontSize: 8.5, color: colors.mutedText, marginTop: 14 }}>
          Based on acceptance and commitment therapy (ACT), drawing on the work of Steven Hayes and Russ Harris.
        </Text>
      </View>
    </>
  ));
}

// ── C-NIP-2 ─────────────────────────────────────────────────────────────────

export async function generateCnipBlankPDF(): Promise<Buffer> {
  return render('Cooper-Norcross Inventory of Preferences-2', (
    <>
      <Text style={pdfStyles.title}>Cooper–Norcross Inventory of Preferences–2</Text>
      <Text style={[pdfStyles.subtitle, { marginTop: 4 }]}>C–NIP–2, UK version</Text>
      <NameDate />
      <Text style={pdfStyles.intro}>
        Please indicate your preferences for how a therapist or counsellor should work with you by checking one box on each row.
        A 3 indicates a strong preference in that direction, 2 indicates a moderate preference in that direction, 1 indicates a slight
        preference in that direction, 0 indicates no preference in either direction or an equal preference in both directions.
        Each set of options has two sides, so take a moment to consider both before you decide.
      </Text>
      <Text style={{ fontSize: 10, fontFamily: fonts.heading, color: colors.deepForest, marginBottom: 4 }}>I would like the therapist to…</Text>

      {CNIP_SCALES.flatMap(s => s.items).map(it => (
        <View key={it.id} wrap={false} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4, borderBottomWidth: 0.4, borderBottomColor: '#ddd6c8' }}>
          <Text style={{ width: 150, fontSize: 9, paddingRight: 8 }}>{it.left}</Text>
          <View style={{ flexDirection: 'row' }}>
            {CNIP_RESPONSES.map(n => <Box key={n} label={fmt(n)} width={26} />)}
          </View>
          <Text style={{ flex: 1, fontSize: 9, paddingLeft: 8, textAlign: 'right' }}>{it.right}</Text>
        </View>
      ))}

      <View wrap={false}>
        <H1>Additional preferences for consideration</H1>
        <P>Please tick any of the following boxes if you would like to discuss further preferences regarding:</P>
      </View>
      {CNIP_ADDITIONAL.map(a => (
        <View key={a.id} wrap={false} style={{ flexDirection: 'row', alignItems: 'flex-start', marginBottom: 4 }}>
          <View style={{ width: 13, height: 13, borderWidth: 0.9, borderColor: colors.deepForest, borderRadius: 2, marginRight: 8, marginTop: 1 }} />
          <Text style={{ flex: 1, fontSize: 9.5 }}>{a.label}</Text>
        </View>
      ))}

      <Text style={{ fontSize: 8, color: colors.mutedText, marginTop: 14 }}>
        Cooper–Norcross Inventory of Preferences–2 (C–NIP–2) UK. © Mick Cooper and John C. Norcross. Licensed under CC BY-NC-ND 4.0.
        talkingpreferences.org
      </Text>
    </>
  ));
}

// ── OCI-R ───────────────────────────────────────────────────────────────────

export async function generateOcirBlankPDF(): Promise<Buffer> {
  return render('Everyday experiences', (
    <>
      <Text style={[pdfStyles.title, { marginBottom: 12 }]}>Everyday experiences</Text>
      <NameDate compact />
      <Text style={[pdfStyles.intro, { fontSize: 9.5, lineHeight: 1.4, marginBottom: 6 }]}>{OCIR_INSTRUCTION_PRINT}</Text>

      <View style={{ flexDirection: 'row', alignItems: 'flex-end', paddingBottom: 4 }}>
        <View style={{ flex: 1 }} />
        {OCIR_RESPONSES.map(r => (
          <View key={r.value} style={{ width: 46, alignItems: 'center' }}>
            <Text style={{ fontSize: 10, fontFamily: fonts.heading, color: colors.deepForest }}>{r.value}</Text>
            <Text style={{ fontSize: 8.5, color: colors.mutedText }}>{r.label}</Text>
          </View>
        ))}
      </View>
      {OCIR_ITEMS.map((text, i) => (
        <View key={i} wrap={false} style={{ flexDirection: 'row', alignItems: 'center', paddingVertical: 4, borderBottomWidth: 0.4, borderBottomColor: '#ddd6c8' }}>
          <Text style={{ width: 20, fontSize: 9, lineHeight: 1.25, color: colors.mutedText }}>{i + 1}.</Text>
          <Text style={{ flex: 1, fontSize: 9, lineHeight: 1.25, paddingRight: 8 }}>{text}</Text>
          {OCIR_RESPONSES.map(r => <Text key={r.value} style={{ width: 46, textAlign: 'center', fontSize: 10, fontFamily: fonts.heading, color: colors.deepForest }}>{r.value}</Text>)}
        </View>
      ))}

      <Text style={{ fontSize: 8.5, color: colors.mutedText, marginTop: 8 }}>{OCIR_COPYRIGHT}</Text>
    </>
  ));
}
