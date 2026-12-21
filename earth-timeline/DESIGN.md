# Earth's history in 3D: design

Phase 1 document. Nothing is built yet. Phases 2 to 4 start only after Owen approves this.

A single page that walks through 4.54 billion years of Earth's history. Mobile first, Three.js, no framework, static files, hosted on GitHub Pages.

## Who it is for

Someone curious, on a phone, with a few minutes. They are not studying. They should understand what to do within two seconds (swipe), never get lost, and be able to stop at any point having learned something. Each screen holds one event and one short caption.

## Decisions needed from Owen

Each has a recommendation. The rest of this document assumes the recommended answers.

1. **Visual direction.** Three options, described below. Recommended: A, "Night field".
2. **Extra events.** A log scale leaves the stretch between the first humans and today nearly empty (see "What the log scale does"). Recommended: let the data agent add 4 to 6 events beyond the required eight, for 12 to 14 in total.
3. **Fonts.** Recommended: system fonts only (zero bytes, instant). Alternative: one self-hosted heading face, subset to about 25 KB.
4. **Where it lives.** GitHub Pages serves a repo's root or `/docs`, so this belongs in its own repo, not inside the practice site. For now the files sit in `earth-timeline/` on the working branch, which is never merged. Recommended: a new repo (for example `earth-timeline`) before Phase 3 finishes.

## Visual direction

### A. Night field (recommended)

One Earth hangs in the upper half of the screen against a deep, warm dark. A thin gold thread coils around it, and the events sit on the thread like beads. As you travel, the planet itself changes: molten, then ocean, then ice, then green, then lit at night. The eye lands on the Earth first, then drops to the caption directly beneath it.

The signature move is that there is only ever one object. The planet is the illustration for every event.

### B. Paper orrery

The same structure on a linen ground, with the Earth drawn like a plate in an old atlas: flat washes, ink outline, hand-ruled thread. Closest to Owen's house style and the least like a stock space scene. Weaker in two places: molten Earth and night-side city lights lose their drama on a light ground.

### C. Core sample

No globe. The camera descends through layers of rock, each band an era, with events as markers in the strata. Geologically apt and unusual, but harder to read as "Earth" at a glance and less rewarding in 3D.

### Why A

The two strongest moments in the story, a glowing molten planet at the start and human light on the night side at the end, both need a dark ground. A also carries the house rules well: little on screen, one axis, one quiet detail.

## Style (direction A)

House style applies (docs/design/HOUSE-STYLE.md in the practice repo): no pure black or white, no letter-spacing, no eyebrow labels, no gradients behind text, slow motion, one alignment axis on phones, 44px touch targets, 16px minimum text.

### Tokens

Defined once as CSS custom properties on `:root`. The 3D scene reads the same values from CSS at start-up, so there is one source of truth.

| Token | Value | Use |
|---|---|---|
| `surface-deep` | `#16130F` | Page and scene ground (warm, not black) |
| `surface-raised` | `#211D18` | Event card |
| `ink` | `#F5F0E8` | All text (linen) |
| `ink-soft` | `#CFC6B6` | Dates, secondary lines |
| `line` | `#3A342C` | Hairlines, thread at rest |
| `accent` | `#D4A843` | Thread, markers. Decoration only, never text |
| `action` | `#E0793A` | The focused marker and the one primary button |
| `focus` | `#F5F0E8` | 2px focus ring, 3px offset |

Contrast for every text pair is checked in Phase 4 (target WCAG 2.1 AA: 4.5:1 text, 3:1 for markers and controls).

Spacing steps: 4, 8, 12, 20, 32, 52px. Phone gutter 20px. Radius 12px on the card. One soft shadow.

### Type

System stack: `system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`. Three sizes only.

- Event title: 26px, weight 300, `text-wrap: balance`
- Caption: 17px, line height 1.6, `text-wrap: pretty`
- Date and meta: 14px, full `ink-soft` strength

### The Earth

A single sphere with a procedural shader. No image textures, which keeps the page small. Continents come from noise; a handful of uniforms (lava, ocean, ice, vegetation, night lights, atmosphere colour) blend between "states". Each event names a state, and the planet eases from one to the next as you travel.

| State | Look | Used around |
|---|---|---|
| `molten` | Dark crust with glowing cracks, no atmosphere | Formation |
| `ocean` | Dark water, bare grey-brown land, thin haze | First life |
| `rust` | Paler sky, reddened land (oxygen arrives) | Eukaryotes |
| `ice` | Mostly white | Before complex life |
| `shallow-seas` | Bright shelf seas, bare land | Cambrian |
| `green` | Vegetation, warm, no ice caps | Dinosaurs |
| `modern` | Ice caps, mixed land | Hominins |
| `lit` | Modern, with points of light on the night side | Anthropocene |

Continents are impressionistic, not maps of each period. The page says so in its "About" note, so nobody takes them as accurate.

### Around it

- A sparse field of dim points behind the planet (about 600, one draw call).
- The thread: one gold line, brighter behind you, dimmer ahead.
- Markers: small beads. The focused one is larger and in `action`. Dinosaurs, a span and not a moment, are a thicker stretch of thread between two beads.

## Camera journey

The thread is a helix that starts beneath the planet and winds upward around it. The camera rides just outside the thread, always looking at the Earth, so the planet stays fixed in the upper half of the screen while the thread and beads slide past.

1. **Arrival.** Page opens on the molten Earth, close in, with the title and one line: "Swipe to travel through time". The camera eases back to show the first coil.
2. **Travelling.** Each swipe glides to the next event along the helix, about 1.2 seconds, ease in and out. Long gaps take a little longer (up to 2 seconds) so distance is felt, but never proportionally: nobody waits.
3. **At an event.** The camera settles with the focused bead low and centre, the planet above it, and the card rises from the bottom edge.
4. **The end.** At the Anthropocene the camera pulls back far enough to show the whole coil at once: all of history in one view, with the recent turns visibly stretched. One button: "Back to the start".

The planet turns slowly while idle. With "reduce motion" switched on in the phone's settings, glides become quick cross-fades and the idle turn stops.

Portrait layout at 375 by 667: planet centred at about 34% from the top, card in the bottom 40%. In landscape and on desktop the planet moves left and the card sits to the right, at most 420px wide.

## Logarithmic time scale

### The formula

Position along the thread depends on the logarithm of how long ago something happened:

```
u(event) = log10(max(yearsAgo, 10))
t(event) = (U_MAX - u) / (U_MAX - U_MIN)      0 = formation, 1 = today
U_MAX = log10(4.54e9) = 9.657
U_MIN = log10(10)     = 1.0
```

`t` maps to the helix: one full turn per two powers of ten, about 4.3 turns in all. Each power of ten gets the same length of thread. Ticks on the thread are labelled in plain words: "1 billion years ago", "100 million", down to "100 years ago".

Dates are stored as years ago, measured from 2026. The Anthropocene uses 1950, so 76 years ago.

### Where the required events land

| Event | Years ago | t |
|---|---|---|
| Earth forms | 4.54 billion | 0.00 |
| First prokaryotes | ~3.5 billion | 0.01 |
| Eukaryotes | ~2 billion | 0.04 |
| Complex multicellular life | ~600 million | 0.10 |
| Cambrian explosion | 540 million | 0.11 |
| Dinosaurs appear | 230 million | 0.15 |
| Dinosaurs die out | 66 million | 0.21 |
| First hominins | ~7 million | 0.33 |
| Anthropocene | 76 | 0.90 |

### What the log scale does

It is the right scale for making recent history visible at all: on a straight scale, all of human existence is thinner than one pixel. But it has two side effects, and the design handles both openly.

- **Deep time is squeezed.** The first four billion years take up the first tenth of the thread, and five events crowd into it. Positions stay truthful. Crowded beads are lifted on stems of different heights so they stay separate, only the focused bead carries a label, and navigation goes event by event, so every stop is one swipe apart however close the beads are.
- **Recent time is stretched and empty.** More than half the thread lies between the first hominins and today with nothing on it. This is why decision 2 recommends extra events there (for example our own species at about 300,000 years ago, farming at about 12,000, writing at about 5,000, the industrial revolution at about 250), plus one or two in deep time (the Moon, the rise of oxygen).

A small "true scale" strip in the About sheet shows the same events on a straight line, so the distortion is plain: almost everything piles up at the right-hand edge.

## Interaction

One primary action per screen: move to the next event.

- **Swipe left or right** anywhere on the scene to go forward or back. Follows the finger, then snaps. Vertical swipes are left alone so the page never fights the browser.
- **Previous and Next buttons** at the card's edge, 44px, always visible. Swiping is never the only way.
- **Tap a bead** to jump to it.
- **Tap the card** (or its handle) to open it fully. Closed, it shows the date and title. Open, it shows the caption. It is a bottom sheet: swipe down, tap outside or press Escape to close.
- **Progress rail:** a thin line under the header with a dot per event at its log position. Tappable on desktop, display only on phones (the dots are too close for fingers).
- **Keyboard:** arrow keys move, Enter opens the card, Escape closes it, Home and End jump to the ends.

The "About" link in the header opens a short sheet: what a log scale is, the true-scale strip, the note about impressionistic continents, and sources.

## Accessibility and the 2D fallback

The page is built so the 3D scene is an enhancement, not the content.

- The events are a real ordered list in the HTML, built from `timeline.json` before any 3D starts. Screen readers and keyboards use this list. The canvas is hidden from assistive technology.
- Moving to an event announces "Cambrian explosion, 540 million years ago" through a polite live region.
- **If WebGL is unavailable** (old device, blocked, context lost and not restored), the same list is shown as a 2D timeline: a vertical rail with events placed on the same log scale, each a card with a small flat illustration of the Earth state drawn in CSS. Same data, same captions, same tokens. Nothing in the copy says "your device can't".
- A "Simple view" link in the header switches to the 2D version by choice, and the choice is remembered.
- Focus rings on everything interactive. No information by colour alone. Text resizes to 200% without loss.

## Performance budget

Total under 1 MB, uncompressed, everything in the folder counted.

| Item | Budget |
|---|---|
| Three.js, vendored and pinned (no CDN, so it works offline and has no third-party request) | about 700 KB |
| App scripts | 60 KB |
| CSS | 15 KB |
| `timeline.json` | 10 KB |
| HTML, icon, share image | 60 KB |
| Headroom | about 150 KB |

Three.js is by far the largest item and its exact size depends on the release, so Phase 3 measures it first. If the stock minified module leaves too little room, the build agent makes a one-off trimmed bundle containing only the classes used and commits that file. The site stays static with no build step to deploy.

Other rules: no image textures, pixel ratio capped at 2, three draw calls for the main scene (planet, thread and beads, stars), rendering pauses when the tab is hidden and drops to a slow tick when idle, 3D script loads after the HTML list is on screen. Target: steady 60 frames a second on a mid-range phone, first content under 1.5 seconds on 4G.

## File plan

```
earth-timeline/
  index.html            Page shell, header, card, About sheet, the event list
  css/
    tokens.css          Colours, spacing, type sizes
    app.css             Layout, card, rail, 2D timeline
  js/
    main.js             Start-up: load data, build list, choose 3D or 2D
    scale.js            The log scale maths (pure, shared by 3D and 2D)
    scene.js            Three.js scene: planet, thread, beads, stars
    earth-shader.js     The planet's shader and its states
    camera.js           Helix path and glides
    input.js            Swipe, tap, keyboard
    card.js             Bottom sheet and live announcements
    fallback.js         2D timeline
  data/
    timeline.json       Events (Phase 2)
  vendor/
    three.module.min.js Pinned release, licence kept alongside
  DESIGN.md             This file
  README.md             How to publish on GitHub Pages, how to add an event
```

Plain ES modules, relative paths only, so it works from any GitHub Pages sub-path. A `.nojekyll` file sits at the published root.

### `timeline.json` shape

```json
{
  "generatedFor": 2026,
  "events": [
    {
      "id": "cambrian",
      "title": "Cambrian explosion",
      "yearsAgo": 540000000,
      "endYearsAgo": null,
      "dateLabel": "540 million years ago",
      "caption": "Two or three plain sentences, under 45 words.",
      "earthState": "shallow-seas",
      "approximate": false
    }
  ]
}
```

`endYearsAgo` is set only for spans (dinosaurs: 230 million to 66 million). `approximate: true` adds "about" to the spoken and written date. Events are ordered oldest first.

Caption rules for the data agent: plain English, reading age about 12, no jargon without a five-word explanation, no exclamation marks, no em dashes, dates hedged where scientists hedge them, and nothing stated as settled that isn't (the start of the Anthropocene is the obvious one).

## The phases

| Phase | Who | Delivers | Done when |
|---|---|---|---|
| 1 | Lead | This document | Owen approves |
| 2 | haiku agent | `data/timeline.json` | Valid against the shape above, all required events present, lead has spot-checked every date |
| 3 | sonnet agent | The site | Swipe and tap work at 375px with no sideways scroll, card readable, 2D fallback works with WebGL switched off, folder under 1 MB, screenshots at 375, 390 and 1440 |
| 4 | haiku agent | Issues list only, no fixes | Performance and accessibility checked against this document |

After Phase 4 the lead sends Owen the issues list with screenshots. Fixes and publishing are a separate go-ahead.
