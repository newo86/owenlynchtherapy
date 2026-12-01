# Sage Diary prototypes (Nov 2026)

Owen's approved direction for the dashboard ("I love this"). Clickable, with
example data only (fictional clients). Open either file in a browser.

- `sage-diary-phone.html`: phone. Tab bar Today, Calendar, Clients, More;
  swipe a client left for Move / Forms / Paid / Delete, which opens a
  full-screen page; More holds Money, Forms, Waitlist, Settings (Hours inside
  Settings); each client has a page with progress, sessions and payments.
- `sage-diary-desktop.html`: desktop. Sage rail with every section, two-column
  Today, hover actions on a client, a session panel on the right.

Look: website sage `#4F8A68` header band with a soft wave and the split circle
(powder blue, af Klint yellow, cream, dark), light sage page, soft yellow
`#F6CB52` for the one main button per screen, deep sage `#2F5A44` nav. Nav
items turn yellow on hover and when selected. Inter type.

Live copies (Owen's account): phone https://claude.ai/artifact/M9LswyeLicKV5pAxhhsRwq,
desktop https://claude.ai/artifact/VCtmEsVEFgzx8G7JNjTJ7V.

Hover on light rows and option tiles: a soft yellow row with a full-yellow icon square (text stays dark, since yellow text on light cards is unreadable).

Prototype decisions (30 Nov 2026, Owen):
- Colour balance: yellow `#F6CB52` for the one main button; about 10% soft blue `#DCE6F2` for labels and selected choices; the circle's light half is the soft af Klint pink `#F2C4C6`, and the header line is a flowing wave in the same pink that starts below the title and date. Client names are deeper rose `#9E4767` (soft pink in dark mode). Secondary buttons are soft pink `#F4CFD1`.
- Booking: "Book session" first asks Existing client / New client; a new client gets the welcome email. Header date is short ("Friday 4 Dec"). A half circle under the title was tried and rejected.
- Free times: each says how often it's free ("Every week from 4 Dec", "Every 2 wks from 11 Dec", "This week only"); that matters most. Small two-line boxes in light yellow `#FBE7A8` (same in light and dark mode), two per row on the phone.
- Suggested change: if two every-2-weeks clients sit at different hours on the same day on opposite weeks, suggest moving one into the other's hour, freeing an hour every week. Ask the client first; nothing changes until Owen acts.
- Desktop "Book session" is pinned just left of the circle (32px gap) at every screen width.

Built into the live dashboard (30 Nov 2026): the free-time labels and light-yellow boxes, the Suggested change card (read-only, "Not now" hides it for 2 weeks; a one-tap "Apply" that moves a client's regular time is the next step, since moving single sessions wouldn't stick), and the pinned band button. Engine: src/components/admin/suggestChange.ts.
