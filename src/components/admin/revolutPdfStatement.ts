// Revolut PDF statement reader (pure: no pdf.js, no DOM).
//
// StatementImport extracts positioned text items with pdf.js IN THE BROWSER and
// hands them here. We rebuild the transactions table from x/y positions and keep
// only money that sits under the "Money in" column. Nothing here touches the
// network.

export interface PdfItem {
  str: string;
  /** Left edge (PDF units). */
  x: number;
  /** Baseline; PDF y grows upwards, so bigger y = higher on the page. */
  y: number;
  page: number;
  /** Text width, if known. Lets right-aligned amounts line up with headers. */
  width?: number;
}

export interface PdfTxn {
  date: Date;
  description: string;
  amountCents: number;
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ROW_TOLERANCE = 3;     // items within this y distance are one row
const MAX_LINE_GAP = 18;     // a wrapped description line sits this close below
const AMOUNT_RE = /^[-+−–]?\s?€?\s?[-+−–]?\s?\d{1,3}(?:,\d{3})*(?:\.\d{1,2})?$|^[-+−–]?\s?€?\s?\d+(?:\.\d{1,2})?$/;

type Col = 'date' | 'description' | 'out' | 'in' | 'balance';

export function parseStatementDate(text: string): Date | null {
  const t = text.replace(/\s+/g, ' ').replace(/,/g, '').trim();
  let m = /^(\d{1,2}) ([A-Za-z]{3,9})\.? (\d{4})$/.exec(t);
  let day: number, mon: string, year: number;
  if (m) { day = +m[1]; mon = m[2]; year = +m[3]; }
  else {
    m = /^([A-Za-z]{3,9})\.? (\d{1,2}) (\d{4})$/.exec(t);
    if (!m) return null;
    mon = m[1]; day = +m[2]; year = +m[3];
  }
  const mi = MONTHS.indexOf(mon.slice(0, 3).toLowerCase());
  if (mi < 0 || day < 1 || day > 31) return null;
  const d = new Date(year, mi, day, 12);
  return d.getMonth() === mi ? d : null;
}

/** "€1,200.00" -> 120000. Other currencies, blanks and junk -> null. */
export function parseEuroCents(text: string): number | null {
  const t = text.trim();
  if (!AMOUNT_RE.test(t)) return null;
  const neg = /^[-−–]|^€\s?[-−–]/.test(t);
  const n = Number(t.replace(/[^\d.]/g, ''));
  if (!isFinite(n)) return null;
  const cents = Math.round(n * 100);
  return neg ? -cents : cents;
}

interface Cell { str: string; left: number; right: number }
interface Row { y: number; page: number; cells: Cell[] }

function buildRows(items: PdfItem[]): Row[] {
  const rows: Row[] = [];
  const pages = [...new Set(items.map(i => i.page))].sort((a, b) => a - b);
  for (const page of pages) {
    const sorted = items
      .filter(i => i.page === page && i.str.trim() !== '')
      .sort((a, b) => b.y - a.y);
    let current: Row | null = null;
    for (const it of sorted) {
      if (!current || Math.abs(current.y - it.y) > ROW_TOLERANCE) {
        current = { y: it.y, page, cells: [] };
        rows.push(current);
      }
      const w = it.width ?? it.str.length * 5;
      current.cells.push({ str: it.str.trim(), left: it.x, right: it.x + w });
    }
  }
  for (const r of rows) {
    r.cells.sort((a, b) => a.left - b.left);
    // A lone "€" followed by its number is one amount.
    const merged: Cell[] = [];
    for (const c of r.cells) {
      const prev = merged[merged.length - 1];
      if (prev && /^[-+−–]?€$/.test(prev.str) && /^\d/.test(c.str)) {
        merged[merged.length - 1] = { str: prev.str + c.str, left: prev.left, right: c.right };
      } else merged.push(c);
    }
    r.cells = merged;
  }
  return rows;
}

interface Header { cols: Partial<Record<Col, Cell>> }

function findHeader(row: Row): Header | null {
  const cols: Partial<Record<Col, Cell>> = {};
  const cells = row.cells;
  for (let i = 0; i < cells.length; i++) {
    let text = cells[i].str.toLowerCase();
    let right = cells[i].right;
    // "Money" + "in" may arrive as two items.
    if (text === 'money' && cells[i + 1] && /^(in|out)$/i.test(cells[i + 1].str)) {
      text = 'money ' + cells[i + 1].str.toLowerCase();
      right = cells[i + 1].right;
      i++;
    }
    const cell = { str: text, left: cells[i].left, right };
    if (text === 'money in') cols.in = cell;
    else if (text === 'money out') cols.out = cell;
    else if (text === 'balance') cols.balance = cell;
    else if (text === 'description') cols.description = cell;
    else if (text === 'date') cols.date = cell;
  }
  return cols.in ? { cols } : null;
}

// Which money column is this amount under? Compare left edge, right edge and
// centre so left-, right- and centre-aligned layouts all work.
function nearestMoneyColumn(cell: Cell, header: Header): 'out' | 'in' | 'balance' | null {
  let best: 'out' | 'in' | 'balance' | null = null;
  let bestDist = Infinity;
  for (const key of ['out', 'in', 'balance'] as const) {
    const h = header.cols[key];
    if (!h) continue;
    const d = Math.min(
      Math.abs(cell.left - h.left),
      Math.abs(cell.right - h.right),
      Math.abs((cell.left + cell.right) / 2 - (h.left + h.right) / 2),
    );
    if (d < bestDist) { bestDist = d; best = key; }
  }
  return best;
}

const isSkipHeading = (row: Row) =>
  row.cells.length <= 3 && /^(pending|reverted)\b/i.test(row.cells.map(c => c.str).join(' '));
const isTableHeading = (row: Row) =>
  row.cells.length <= 4 && /transactions?\b/i.test(row.cells.map(c => c.str).join(' '))
  && !/pending|reverted/i.test(row.cells.map(c => c.str).join(' '));

/** Incoming (Money in) transactions from a Revolut personal-account PDF. */
export function parseRevolutPdfItems(items: PdfItem[]): PdfTxn[] {
  const rows = buildRows(items);
  const out: PdfTxn[] = [];

  let header: Header | null = null;
  let skipping = false;
  let skipPage = -1;
  let block: { date: Date; desc: string[]; amount: number | null; lastY: number; page: number } | null = null;

  const flush = () => {
    if (block && block.amount !== null && block.amount > 0) {
      out.push({
        date: block.date,
        description: block.desc.join(' ').replace(/\s+/g, ' ').trim(),
        amountCents: block.amount,
      });
    }
    block = null;
  };

  for (const row of rows) {
    const h = findHeader(row);
    if (h) {
      // A pending/reverted section's own header keeps skipping on; a header on
      // a later page means the section is over (page 2 repeats the header).
      flush(); header = h;
      if (row.page !== skipPage) skipping = false;
      continue;
    }
    if (isSkipHeading(row)) { flush(); skipping = true; skipPage = row.page; continue; }
    if (isTableHeading(row)) { flush(); skipping = false; continue; }
    if (!header || skipping) continue;

    const { cols } = header;
    const descLeft = cols.description?.left
      ?? Math.min(cols.out?.left ?? Infinity, cols.in!.left) - 150;
    const moneyLeft = Math.min(cols.out?.left ?? Infinity, cols.in!.left);

    const dateCells = row.cells.filter(c => c.right <= descLeft + 1 || c.left < descLeft - 2);
    const dateText = dateCells.map(c => c.str).join(' ');
    const date = dateCells.length ? parseStatementDate(dateText) : null;

    if (date) {
      flush();
      block = { date, desc: [], amount: null, lastY: row.y, page: row.page };
    } else if (!block) {
      continue;
    } else if (row.page !== block.page || block.lastY - row.y > MAX_LINE_GAP) {
      // Footer text or something unrelated: not part of this transaction.
      flush();
      continue;
    }
    if (!block) continue;
    const b = block as NonNullable<typeof block>;

    let touched = false;
    for (const c of row.cells) {
      if (date && dateCells.includes(c)) continue;
      const cents = parseEuroCents(c.str);
      const col = cents !== null && c.left >= moneyLeft - 40 ? nearestMoneyColumn(c, header) : null;
      if (col) {
        // Only "Money in" counts; out/balance are read so they can't leak in.
        if (col === 'in' && b.amount === null) b.amount = cents;
        touched = true;
      } else if (c.left < moneyLeft - 1) {
        b.desc.push(c.str);
        touched = true;
      }
    }
    if (touched) { b.lastY = row.y; b.page = row.page; }
  }
  flush();
  return out;
}
