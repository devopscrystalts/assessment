# Crystal One — Design System

> Private and Confidential — Internal Use Only

The visual language of Crystal One, derived from the Crystal Technology Services
identity. Sub-applications import `@crystal/ui/styles.css` and inherit all of it.

---

## For sub-application teams — read this first

Users move between your application and five others. If each one picks its own
greys, blues and border radii, the platform stops feeling like one product and
starts feeling like six intranets behind a shared login.

### The one rule

**Never write a raw colour value. Always use a token.**

```css
/* ✗ every one of these drifts from the platform the moment a colour changes */
background: #ffffff;
background: #f5f5f5;
color: #333;
border: 1px solid #ddd;
color: #0d6efd;

/* ✓ */
background: var(--surface);
background: var(--surface-sunken);
color: var(--text);
border: 1px solid var(--border);
color: var(--crystal-blue);
```

Every token below is defined by `@crystal/ui/styles.css`, which you import once:

```ts
import '@crystal/ui/styles.css';
```

### The tokens you will use for almost everything

| Use it for | Token | Value |
| --- | --- | --- |
| Page background | `--bg` | `#E9EEF6` |
| Cards, panels, tables, modals | `--surface` | `#FFFFFF` |
| Table headers, inset areas, code blocks | `--surface-sunken` | `#F2F5FA` |
| Every border and divider | `--border` | `#DCE3ED` |
| Input borders, stronger dividers | `--border-strong` | `#C3CDDC` |
| Body text and headings | `--text` | `#0F2B5B` |
| Secondary text, descriptions, captions | `--text-muted` | `#64748B` |
| Placeholders, disabled, timestamps | `--text-subtle` | `#94A3B8` |
| Primary buttons, links, focus rings | `--crystal-blue` | `#1B7FE0` |
| Selected rows, active nav, highlights | `--crystal-sky` | `#E8F2FD` |

Three points that catch people out:

1. **The page background is not white.** It is `#E9EEF6`. White is for surfaces
   *on* the page. An application that paints its background white will look
   subtly broken next to every other one.
2. **Do not use pure black or pure grey for text.** Body text is navy `#0F2B5B`.
   It is what makes the platform look like Crystal rather than Bootstrap.
3. **One border colour.** `--border` for everything. Do not mix in `#eee`,
   `#e0e0e0` and `rgba(0,0,0,.1)` across different components.

### Status colours

Only these four, and always with a text label beside them — never colour alone.

| Meaning | Token | Background |
| --- | --- | --- |
| Success, active, live, approved | `--success` `#0E9F6E` | `--success-bg` |
| Warning, pending, coming soon | `--warning` `#D97706` | `--warning-bg` |
| Error, destructive, failed, locked | `--danger` `#DC2626` | `--danger-bg` |
| Neutral information | `--info` `#1B7FE0` | `--info-bg` |

### Your application's accent colour

Each application is assigned one accent, declared in its `crystal.app.json`. It is
used for your dashboard card and may be used sparingly inside your application —
section headers, active tabs, chart series.

| Application | Accent | Value |
| --- | --- | --- |
| Skill Matrix | `blue` | `#1B7FE0` |
| Knowledge Base | `emerald` | `#0E9F6E` |
| Learning Hub | `violet` | `#7C3AED` |
| Quiz Engine | `amber` | `#D97706` |
| Assessment Engine | `cyan` | `#0891B2` |
| Capability Analytics | `rose` | `#E11D48` |

**The accent is a garnish, not a theme.** Primary buttons stay Crystal blue in
every application. If your whole application turns violet, a user will not
recognise it as part of the same platform.

### Shape, spacing and type

| Concern | Rule |
| --- | --- |
| Font | `var(--font-sans)` (Inter). Never load your own webfont. |
| Spacing | Multiples of 4px. Use `--radius-*` for corners. |
| Card / panel radius | `var(--radius-lg)` — 14px |
| Button / input radius | `var(--radius-md)` — 10px |
| Input height | 40px |
| Button height | 40px (`sm` 32px, `lg` 48px) |
| Shadows | `--shadow-sm` at rest, `--shadow-lg` on hover. Never `0 0 10px black`. |
| Focus ring | 2px `--crystal-blue`, 2px offset. Never remove it. |

### Reuse before you rebuild

`@crystal/ui` already exports `Button`, `Badge`, `Spinner`, `CrystalLogo`,
`AppIcon` and `ApplicationCard`. Use them. A hand-rolled button that is 2px
shorter with a slightly different blue is exactly the drift this section exists to
prevent.

```tsx
import { Button, Badge } from '@crystal/ui';

<Button variant="primary" loading={saving}>Publish article</Button>
<Badge tone="warning">Pending approval</Badge>
```

If you need a component the platform does not have, build it with the tokens
above — and tell the platform team, because the next application will need it too.

### Dark mode is not supported

Crystal One is light-theme only. Do not build a dark variant, do not add a theme
toggle, and do not write `dark:` Tailwind utilities — there is no dark-mode
strategy configured, so they would never activate.

This does not weaken the one rule above. **Keep using tokens.** If a dark theme is
ever added, it is one block of token overrides in `@crystal/ui` and every
application that used tokens follows automatically. Every application that
hardcoded `#fff` has to be reworked screen by screen. The rule is what keeps that
decision cheap and reversible.

---

## 1. Brand

The Crystal logo is a network of connected nodes forming a "C" — points joined into a
whole. That is literally the product thesis: separate applications, one connected
platform. The design system leans on it.

| Asset | File | Use |
| --- | --- | --- |
| Full logo | `crystalts_logo.png` | Login card, header, documents |
| Mark | `crystalts_favicon.png` | Favicon, compact header, avatars |

Master copies live in [`brand/`](../brand/). Copy both into your application's
`public/` directory keeping the filenames exactly as they are — `<CrystalLogo />`
from `@crystal/ui` builds its path from them.

Clear space around the logo is at least the height of the "C". Never recolour it,
stretch it, or place it on a busy background.

---

## 2. Colour

### Primary — from the logo

| Token | Hex | Use |
| --- | --- | --- |
| `--crystal-navy` | `#0F2B5B` | Primary text, headers, dark surfaces |
| `--crystal-blue` | `#1B7FE0` | Primary action, links, focus, active state |
| `--crystal-blue-light` | `#4BA3F0` | Hover, gradient end |
| `--crystal-sky` | `#E8F2FD` | Selected rows, subtle fills |

### Scale

```
--blue-50   #EFF6FF      --navy-50   #F1F4F9
--blue-100  #DBEAFE      --navy-100  #DDE3ED
--blue-200  #BFDBFE      --navy-200  #B9C4D6
--blue-300  #93C5FD      --navy-300  #8496B4
--blue-400  #4BA3F0      --navy-400  #526A92
--blue-500  #1B7FE0  ←   --navy-500  #2E4670
--blue-600  #1567BC      --navy-600  #1E3763
--blue-700  #114F92      --navy-700  #0F2B5B  ←
--blue-800  #0D3D72      --navy-800  #0A2048
--blue-900  #0A2E57      --navy-900  #061534
```

### Semantic

| Token | Hex | Meaning |
| --- | --- | --- |
| `--success` | `#0E9F6E` | Confirmed, live, active |
| `--warning` | `#D97706` | Needs attention, coming soon |
| `--danger` | `#DC2626` | Destructive, failed, locked |
| `--info` | `#1B7FE0` | Neutral information |

### Application accents

Each card carries an accent so the dashboard is scannable by colour, not only by
label.

| Accent | Colour | Suggested for |
| --- | --- | --- |
| `blue` | `#1B7FE0` | Skill Matrix |
| `emerald` | `#0E9F6E` | Knowledge Base |
| `violet` | `#7C3AED` | Learning Hub |
| `amber` | `#D97706` | Quiz Engine |
| `cyan` | `#0891B2` | Assessment Engine |
| `rose` | `#E11D48` | Analytics |
| `slate` | `#475569` | Admin Portal |

### Surfaces

| Token | Value |
| --- | --- |
| `--bg` | `#E9EEF6` |
| `--surface` | `#FFFFFF` |
| `--surface-raised` | `#FFFFFF` |
| `--surface-sunken` | `#F2F5FA` |
| `--border` | `#DCE3ED` |
| `--border-strong` | `#C3CDDC` |
| `--text` | `#0F2B5B` |
| `--text-muted` | `#64748B` |

There is no dark palette — see [Dark mode is not
supported](#dark-mode-is-not-supported).

### Contrast

Everything meets WCAG 2.1 AA: 4.5:1 for body text, 3:1 for large text and UI
boundaries. `--crystal-blue` on white is 4.53:1 — it passes for text, but use
`--blue-600` for small text on tinted backgrounds.

Colour is never the only signal. A status is a colour **and** a label.

---

## 3. Typography

```css
--font-sans: 'Inter', -apple-system, 'Segoe UI', Roboto, sans-serif;
--font-mono: 'JetBrains Mono', 'Cascadia Code', Consolas, monospace;
```

Inter is loaded self-hosted from `/fonts` — no external CDN, so the platform works on
a restricted corporate network and leaks nothing to a third party.

| Token | Size / line-height | Weight | Use |
| --- | --- | --- | --- |
| `--text-xs` | 12 / 16 | 500 | Labels, badges |
| `--text-sm` | 14 / 20 | 400 | Secondary text, table cells |
| `--text-base` | 16 / 24 | 400 | Body |
| `--text-lg` | 18 / 28 | 500 | Card titles |
| `--text-xl` | 20 / 28 | 600 | Section headings |
| `--text-2xl` | 24 / 32 | 600 | Page titles |
| `--text-3xl` | 30 / 38 | 700 | Dashboard greeting |

---

## 4. Spacing, radius, elevation

A 4px base scale: `1=4 2=8 3=12 4=16 5=20 6=24 8=32 10=40 12=48 16=64`.

| Radius | Value | Use |
| --- | --- | --- |
| `--radius-sm` | 6px | Badges, inputs |
| `--radius-md` | 10px | Buttons, small cards |
| `--radius-lg` | 14px | Panels |
| `--radius-xl` | 20px | Modals, the login card |
| `--radius-full` | 9999px | Avatars, pills |

```css
--shadow-sm: 0 1px 2px rgba(15,43,91,.06);
--shadow-md: 0 4px 12px rgba(15,43,91,.08);
--shadow-lg: 0 12px 28px rgba(15,43,91,.12);
--shadow-xl: 0 24px 48px rgba(15,43,91,.16);
```

Shadows are tinted with the navy rather than pure black, which keeps depth from
looking grey against the blue-tinted background.

---

## 5. The application card

The dashboard is almost entirely this one component, so it is worth specifying
precisely.

It is a **square tile — icon-led and centred**, in the shape of an app launcher
rather than a content card. At this size people navigate by icon and name, so the
card carries nothing else.

```
┌──────────────────┐
│  ▔▔▔▔▔▔▔▔▔▔▔▔▔▔  │   · accent hairline, drawn in on hover
│    ┌────────┐    │   · aspect-ratio: 1 / 1, 22px radius
│    │   ◆    │    │   · 68px gradient icon squircle, 34px white glyph
│    └────────┘    │
│                  │
│  Knowledge Base  │   · 17px/650, clamped to 2 lines      ┐ one
│    ( Open → )    │   · 12px chip, accent tint            ┘ block
└──────────────────┘
```

Four details do most of the work, and they are worth keeping:

1. **The name and the status chip are one block**, set closer to each other than
   either is to the icon. Three evenly spaced elements read as a list; two groups
   read as a composition.
2. **The status is a chip, not loose text.** A bare word floating under the title
   is what made earlier versions look unfinished. On a live card the chip fills
   with the accent on hover — the clearest statement that the tile opens
   something.
3. **Two shadows, never one.** A tight contact shadow seats the card on the page,
   a wider soft one gives depth. A single mid shadow reads as a grey blur. On
   hover the wide one takes the card's own accent, which is most of what makes a
   tile feel lit rather than merely raised.
4. **The card surface carries a 7% tint of its accent at the foot**, and the
   border 14%. Enough for colour identity across the grid, not enough to read as
   a coloured card.

**A card is as tall as it is wide, so its width is capped against viewport
height**, not just viewport width. At four columns filling the full 1232px
content width a square would be ~287px each way, and two rows of that overflow a
1080p viewport by ~90px. `max-width: min(272px, 28vh)` gives ~226px on a 1080p
laptop and ~272px on a taller monitor, keeping both rows on screen either way.
A launcher that has to be scrolled has lost its point.

**There is no description on the card.** It is passed to the component and
surfaced as the native tooltip instead — the detail stays reachable without
spending card space on text nobody reads in a launcher.

### States

| State | Appearance |
| --- | --- |
| `live` | Full colour, accent wash at 42%, hover lift, `cursor: pointer`, "Open →" |
| `coming_soon` | Icon desaturated to 50% / 70% opacity, wash at 16%, "Coming soon", no hover |
| `maintenance` | As above, labelled "Maintenance" |
| No access | **Not rendered.** No placeholder, no lock icon, nothing. |

That last row is a product requirement, not a style choice — see
[RBAC.md §5](RBAC.md#5-hidden-not-disabled).

The action and the pending label share one slot, so every card in a row agrees
on where its last line sits regardless of status.

### Interaction

| Trigger | Effect |
| --- | --- |
| Hover | Card lifts 4px, `shadow-lg`, border takes 50% of the accent, wash to full, icon scales 1.07 and its glow deepens, arrow slides 3px |
| Press | Settles to 1px with a 0.985 scale, at the faster duration — a launcher tile should feel physical |
| Keyboard focus | 2px accent outline, 3px offset |
| Reduced motion | Transforms dropped; the hover shadow still signals interactivity |

### Grid

**Flex with `justify-content: center`, not CSS Grid.** This is the one part that
is easy to get wrong: `grid-template-columns` packs a short final row into the
leftmost tracks, so seven applications leave the last three hard left under the
first three above them, which reads as a bug. A wrapping flex row centres every
row, including the short one.

**Capping the card width does not cap the columns.** A wrapping flex row fits as
many cards as the space allows, so a card narrower than its share simply lets an
extra one squeeze in — four columns silently became five. What enforces the count
is capping the *container*:

```css
.crystal-app-grid {
  --app-cols: 4;
  --app-gap: 28px;
  --app-card-max: min(272px, 28vh);
  max-width: calc(
    var(--app-cols) * var(--app-card-max) + (var(--app-cols) - 1) * var(--app-gap)
  );
  margin-inline: auto;
}
.crystal-app-card {
  width: calc((100% - (var(--app-cols) - 1) * var(--app-gap)) / var(--app-cols));
  max-width: var(--app-card-max);
}
```

| Viewport | Columns | Gap | Card |
| --- | --- | --- | --- |
| < 520px | 2 | 12px | ~150px |
| 520–640px | 2 | 14px | ~215px |
| 640–900px | 3 | 22px | ~235px |
| > 900px | 4 | 28px | ~226–272px |

Below 520px the icon, padding and type scale down too — since the card is
`overflow: hidden`, contents that outgrow it are clipped rather than expanding
the box.

At full width the contents need ~199px and the card is ~225px, so there is ~26px
of slack. **Check that margin before enlarging the icon, the title or the chip**
— past it the text is silently clipped rather than the card growing, because the
card is `overflow: hidden`. The tightest case is a 360px phone: ~150px card
against ~143px of contents.

Seven applications at four columns is two rows, landing at ~775px including the
header, greeting and footer — inside a 1080p browser viewport (~803px). Row two's
three cards centre at 731px under row one's 983px.

---

## 6. Components

### Button

| Variant | Use |
| --- | --- |
| `primary` | Blue fill. The one main action per view. |
| `secondary` | Bordered, transparent fill. |
| `ghost` | No border until hover. Toolbars, table rows. |
| `danger` | Red fill. Destructive actions only. |

Sizes `sm` 32px, `md` 40px, `lg` 48px. Every button has a loading state that disables
interaction and shows a spinner — double-submits are a real problem on role
assignment.

### Input

40px tall, 1px border, `--radius-md`. Focus is a 2px `--crystal-blue` ring with a 2px
offset. Errors show a red border **and** a message below — never colour alone.

### Badge

Pill, `--text-xs`, uppercase, letter-spaced. Tinted background at 12% of the semantic
colour with full-strength text.

| Badge | Colour |
| --- | --- |
| Live / Active | success |
| Coming soon | warning |
| Maintenance | slate |
| Suspended / Locked | danger |
| Trainee | violet |
| Super Admin | navy |

### Table

Sticky header, 44px rows, zebra-free with a 1px separator, hover fill of
`--crystal-sky`. Right-aligned numbers. Actions in the last column, ghost buttons.
Every table has a designed empty state — an icon, one line of explanation, and the
action that fixes it.

### Modal

Max width 560px, `--radius-xl`, `--shadow-xl`, backdrop `rgba(10,18,32,.45)` with a
4px blur. Escape and backdrop click close it unless there are unsaved changes.
Destructive confirmations require typing the entity's name.

---

## 7. Layout

### Auth layout

Full-bleed navy gradient with a faint node-network pattern echoing the logo. A
centred white card, max width 420px, `--radius-xl`, `--shadow-xl`, logo above the
form.

### Application shell

```
┌───────────────────────────────────────────────────────────┐
│  [logo] Crystal One          [apps ▦]  [Shashank G. ▾]   │  64px
├───────────────────────────────────────────────────────────┤
│                                                           │
│                     page content                          │
│                     max-width 1280px, centred             │
│                                                           │
└───────────────────────────────────────────────────────────┘
```

**There is no sidebar and no global search bar on the dashboard.** The dashboard is
application cards and nothing else. With a small number of applications, a card grid
*is* the navigation — a sidebar duplicating it would be chrome without purpose.

The `▦` apps button opens a compact switcher so a user deep inside the Knowledge Base
can jump to the Skill Matrix without going back to the dashboard.

### Admin layout

The Admin Portal *does* get a sidebar — Users, Roles, Applications, Permissions, Audit
Log, Settings — because it has genuine hierarchical navigation.

---

## 8. Motion

| Interaction | Duration | Easing |
| --- | --- | --- |
| Hover | 150ms | `ease-out` |
| Card lift | 200ms | `cubic-bezier(.4,0,.2,1)` |
| Modal in | 200ms | `cubic-bezier(.16,1,.3,1)` |
| Page transition | 250ms | `ease-in-out` |
| Toast | 300ms | `cubic-bezier(.16,1,.3,1)` |

Everything respects `prefers-reduced-motion: reduce`, which collapses durations to
0.01ms rather than removing the state change.

---

## 9. Accessibility

- WCAG 2.1 AA contrast throughout.
- Every interactive element is keyboard reachable, with a visible 2px focus ring.
- Focus is trapped in modals and restored to the trigger on close.
- Icon-only buttons carry `aria-label`.
- Form errors use `aria-describedby` and `aria-invalid`.
- Async results announce through an `aria-live="polite"` region.
- Tables use real `<th scope>` markup.
- Status is never colour alone — always an accompanying label.
- The page `<title>` updates on navigation.
- A skip-to-content link precedes the header.

---

## 10. Writing

| Do | Don't |
| --- | --- |
| "Sign in" | "Login" (as a verb) |
| "Something went wrong. Try again." | "Error 500" |
| "No applications yet" | "Empty" |
| "Deactivate user" | "Delete user" (it is a soft delete) |
| "Coming soon" | "Not available" |
| Sentence case for headings | Title Case Everywhere |

Never surface an internal identifier, stack trace or SQL error to a user. Log it
against the request ID and show a human sentence.

---

<sub>Private and Confidential — Internal Use Only. © Crystal Technology Services.</sub>
