// The log scale maths. Pure functions, shared by the 3D scene and the 2D view.
// t = 0 is Earth's formation, t = 1 is today.
export const U_MAX = Math.log10(4.54e9);
export const U_MIN = 1; // log10(10)
export const TURNS = 4.3; // helix turns across the whole thread

export function tOf(yearsAgo) {
  const u = Math.log10(Math.max(yearsAgo, 10));
  return (U_MAX - u) / (U_MAX - U_MIN);
}

// Position on an even (straight) scale, 0 = Earth forms, 1 = today.
export function evenPos(yearsAgo) {
  return Math.min(1, Math.max(0, 1 - yearsAgo / 4.54e9));
}

export const TICKS = [
  [1e9, '1 billion years ago'],
  [1e8, '100 million'],
  [1e7, '10 million'],
  [1e6, '1 million'],
  [1e5, '100,000'],
  [1e4, '10,000'],
  [1e3, '1,000'],
  [100, '100 years ago'],
];

export function spoken(ev) {
  const d = ev.dateLabel;
  return ev.title + ', ' + d.charAt(0).toLowerCase() + d.slice(1);
}
