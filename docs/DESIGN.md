# Tripwire: design direction

Status: Direction stage, 3 Dec 2026. Route builders read this before touching a page. It overrides taste; it does
not override the spec (`strategy/TRIPWIRE_SPEC.md` sections 9–11) or the integrity rules at the end of this file.

## 1. Brief

**Primary reader:** a holder, trader or community mod of a young Solana token (pump.fun graduate on PumpSwap,
launchpad token on Meteora DAMM v2). Often new to crypto plumbing: does not know what a "quote vault" is.

**Second reader:** the judge. Lands on `/`, gives it 10 seconds, then decides whether to open an alert.

**The 60-second test** (the first screen follows this order):

1. *What does it do?* "When liquidity is pulled out of a new Solana token's pool, this line trips." One sentence
   underneath says who watches (an unattended agent), what (about 100 PumpSwap and DAMM v2 pools), how often
   (scheduled every 15 minutes) and what it posts (each removal, checked on Solana, with a receipt for every number).
2. *Why trust it?* Every number opens a receipt (source, request, JSON pointer, fetch time, body sha256, stored
   body). Every run is hash-chained. The **Verify** button re-hashes the stored evidence in the reader's own
   browser and turns the line solid only when everything matches.
3. *How to start?* Open the newest alert, or ask `/check` about a mint.

**Category floor** (rug checkers, DEX screeners, alert bots): a list of scary labels, a risk score, a price chart,
"real-time" claims. Tripwire goes past the floor by showing the *transaction-level fact* with its receipt, the
policy that decided it, and an honest record of its own uptime and latency. It never scores intent.

**Checkpoints:** 10 s: the hero line kinked by a real removal, with "Verify" beside it. 60 s: the feed (who,
how much of the pool, checked on Solana, when) and the heartbeat strip (it really runs every 15 min, gaps
shown). 5 min: open an alert, open receipts, press Verify, read /limits.

**Never-cut list:** receipts on every number; "Data by CoinGecko API" on every page and API response; the
heartbeat strip with missed slots; the Verify ritual; honest anchor state; /limits.
**Drop order if late:** dark theme polish → field drawing on `/` (keep per-row triplines) → relative-time
ticker → popover enter motion.

## 2. Metaphor: the tripwire

A **field instrument**: one taut line per watched pool, stretched left (older) to right (now). Liquidity leaving
the pool *trips* the line: it kinks down by the share of the pool's quote vault that left, computed from the
transaction's own pre/post vault balances. The drawing is data: `src/components/tripline-geometry.ts` computes
every point from evidence rows; nothing is drawn by hand.

Material: anodised field-kit grey (a cool, slightly warm canvas), black ink, one signal colour. No paper, no
water, no ice, no nautical chart (those belong to Thin Ice and the Real Depth Index).

### 2.1 Data state → drawing state

| Data state | Line | Words that always accompany it |
|---|---|---|
| Pool watched, nothing removed | straight hairline, `--hair` | "No removals in the window" |
| Removal, **VERIFIED** by the agent on Solana | the line steps down to the remaining share of the quote vault (`1 − post/pre`), long-dash stroke, ink | "Checked on Solana" + ✓ glyph |
| Verified **by you** (Verify pressed: bodies re-hashed, values re-read, alert matches the run record's decision, memo when anchored) | the same path becomes **solid** (wipe left → right) and the end cap becomes a filled dot | "Matches: n of n stored bodies, m values re-read, k computations, and the decision in the hash-chained run record" |
| Verify **mismatch** | stays dashed, end cap becomes ×, colour `--fault`; one 240 ms tremble (motion-safe only) | "Does not match: {which check}" |
| **PENDING** (agent could not read the tx yet) | dotted line, muted ink, no kink drawn | "Waiting for the Solana RPC; retried next run" |
| **UNVERIFIED** (CoinGecko event and chain disagree) | the line has a gap at the event with a small ×; never kinks; never alerted | "Not confirmed on Solana: not alerted" |
| **DISPUTED** (CoinGecko USD vs chain differ > 3×) | a faint ghost step at the CoinGecko-implied depth beside the chain step; the decision uses the chain step | "Disputed: two sources disagree; decided on chain amounts" |
| **Backfilled** (found by the 24 h look-back on first scan) | the step sits left of the **arming peg** (a short vertical post where Tripwire started watching), drawn in `--muted` | "Backfilled: happened before Tripwire was watching this pool" |

### 2.2 Severity (policy outcome, Tripwire computation)

Severity is a **flag on the kink**, never the kink itself (the kink is the fact; the flag is the rule set's
reading of it). Glyph + label + colour, never colour alone:

| Severity | Glyph | Colour token | Shape rule |
|---|---|---|---|
| NOTICE | △ open triangle | `--notice` | outline |
| WARNING | ◭ half-filled triangle | `--warning` | half fill |
| CRITICAL | ▲ filled triangle | `--signal` | full fill |

### 2.3 Case state (per pool + remover)

| Case | Drawing | Words |
|---|---|---|
| open | line stays at the lowered level after the step | "Open case" |
| escalated | a second step on the same line (R3 repeat remover), flag raised one level | "Escalated" |
| refilled | the line steps back **up** by the share added back (R5) | "Refilled" |
| closed | after `closeAfterHours` the line beyond the last event is drawn in `--hair` | "Closed" |

### 2.4 Runs: the heartbeat strip

One row per UTC day, one tick per scheduled slot (`:07 :22 :37 :52`). It is the instrument's own log.

| Run state | Tick | Words in the title / table |
|---|---|---|
| OK | full-height bar, `--ink` | "OK" |
| DEGRADED | full-height bar, `--warning`, broken in the middle | "Degraded: {reasons}" |
| FAILED | short bar on the floor, `--fault` | "Failed: {reasons}" |
| late (started > 15 min after its slot) | bar as its status, top third `--muted` | "Late by N min" |
| missed (no run file 30 min after the slot) | hollow outline, dashed | "Missed" |
| due (slot passed < 30 min ago, no file yet) | dot on the baseline | "Due" |
| before launch | nothing drawn | — |
| re-run of a slot | small mark under the bar | "Re-run (attempt n)" |
| anchored | filled square cap above the bar | "Anchored: memo {sig}" |
| anchor pending / failed | hollow square cap | "Anchor pending" |
| anchor not configured | no cap; the strip legend says so once | "Anchoring not configured: agent wallet not funded yet" |

### 2.5 Anchoring

The agent wallet `9XgKnggGTLT6hySFdJk9ZW9aHdbaQd9PNWevL75nBMEK` signs one Memo per run. Until it is funded, every
run reads `anchor: not-configured`. Render that verbatim, in words, wherever anchoring is mentioned: "Runs are
hash-chained; Solana anchoring has not started (agent wallet not funded yet)". Never draw a cap or say "anchored"
for a run without a `memoSig`.

## 3. Signature interaction: Verify turns the line solid

- One control: **Verify** (`src/components/verify-tripline.tsx`). It lives beside the newest alert's line on `/`
  (first viewport at 390×844) and beside every line on `/alert/[sig]`; `/run/[slot]` reuses the same phases for
  the run hash and chain walk.
- Phases follow the work, never ahead of it: `idle` → `fetching` ("Fetching the stored files") → `hashing`
  ("Hashing n bodies in your browser") → `comparing` ("Comparing with the run record") → `match` | `mismatch` |
  `unreachable`. The line turns solid **only** on `match`.
- What it checks (all in the browser, WebCrypto, `agent/act/canonical.ts`): sha256 of every stored evidence body
  text (gunzipped where trimmed) equals its recorded `bodySha256`; sha256 of the alert's canonical JSON equals
  `alert.hash`; the run file for `alert.slot` lists the alert and its own hash recomputes. It says plainly what it
  did **not** check (Solana memo, until anchoring is funded).
- Keyboard: a normal button (Enter/Space start it). It is not a hold-to-confirm: verifying is safe and repeatable.
- Live region announces each phase once.

## 4. Type voices

| Voice | Who speaks | Family | Use |
|---|---|---|---|
| Product | Tripwire, the instrument | **Archivo** variable, `wdth` 82–100, weight 600–700, tracking −0.015em | headlines, section titles, labels, buttons, body UI |
| Human | the plain-language explainer | **Source Serif 4** variable (opsz), 400 / italic | one "what this means" sentence per section, /limits prose. Never numbers. |
| Machine ledger | the chain, CoinGecko, the run log | **Martian Mono** variable, `font-stretch: 87.5%`, `tabular-nums`, ligatures off | addresses, signatures, hashes, amounts, timestamps, JSON pointers, **all untrusted text** (pool names, token symbols) |

Untrusted text (pool names, symbols, any CoinGecko string) goes only through `<UntrustedText>`: cleaned of
control/bidi/zero-width characters, truncated, wrapped in `<bdi>`, rendered as a text node in the ledger voice.
Never a link, never HTML, never in a heading's product voice.

Fonts: `next/font/google` (downloaded and self-hosted at build; no request to Google at runtime), latin subset
only, automatic metric-adjusted fallbacks (`adjustFontFallback`), all three preloaded (Integrate stage). Martian Mono
and Source Serif 4 use `display: optional`: with `swap`, a throttled phone (150 ms, 200 kB/s) measured CLS 0.18 when
the mono face arrived after first paint and re-wrapped receipts. Archivo keeps `swap` so the product voice is never
dropped for a whole view; worst measured CLS on the same throttle 0.027 (`/runs` at 390), 0 on a normal connection.

Scale (fluid, `clamp`): caption 12 · small 14 · body 16→17 · lead 18→20 · title 21→26 · h2 26→34 · h1 34→56 ·
display 40→72. Headings `text-wrap: balance`, paragraphs `text-wrap: pretty`.

## 5. Palette

Light is the default (trust, legibility). Dark follows `prefers-color-scheme`. Framework colours are wiped
(`--color-*: initial`); only these tokens exist. Ratios are WCAG contrast, computed from the hex values.

### Light

| Token | Hex | On bg #F2F1EC | On surface #FBFAF7 | On surface-2 #E8E6E0 |
|---|---|---|---|---|
| ink | #16181B | 15.73 | 17.04 | 14.25 |
| muted | #565A60 | 6.13 | 6.65 | 5.56 |
| signal (CRITICAL, trip flag, brand) | #B13A0A | 5.34 | 5.78 | 4.84 |
| warning | #875600 | 5.52 | 5.99 | 5.01 |
| notice | #2B5A86 | 6.38 | 6.92 | 5.78 |
| verified | #1C6A44 | 5.81 | 6.30 | 5.27 |
| fault (FAILED, mismatch) | #A1202F | 6.72 | 7.28 | 6.09 |
| line-strong (control borders, focus) | #7A7D82 | 3.65 | 3.96 | 3.31 |
| line (decorative rules) | #D8D5CD | 1.30 | 1.41 | — |
| hair (untripped lines) | #B9B6AE | 1.79 | — | — |

On-signal text #FFFFFF on #B13A0A: 6.04. On-ink text #FBFAF7 on #16181B: 17.04.

### Dark

| Token | Hex | On bg #111214 | On surface #191B1E | On surface-2 #24272B |
|---|---|---|---|---|
| ink | #ECEAE4 | 15.58 | 14.35 | 12.47 |
| muted | #A3A6AB | 7.68 | 7.07 | 6.14 |
| signal | #FF8B50 | 8.09 | 7.45 | 6.47 |
| warning | #E0AE4A | 9.21 | 8.48 | 7.37 |
| notice | #8FB9E6 | 9.15 | 8.42 | 7.32 |
| verified | #6CC79A | 9.17 | 8.44 | 7.34 |
| fault | #FF7C88 | 7.58 | 6.98 | 6.06 |
| line-strong | #73777D | 4.10 | 3.78 | 3.28 |
| line | #2F3236 | 1.46 | 1.34 | — |
| hair | #4A4E54 | 2.24 | — | — |

Rules: text ≥ 4.5:1 on every surface; body on bg ≥ 7:1; borders and focus ≥ 3:1. State colours always carry a
glyph and a label. The decorative `line`/`hair` tokens are never the only carrier of meaning.

## 6. Motion

Tokens (CSS custom properties in `globals.css`, mirrored in `src/lib/motion.ts`):

| Token | Value | Means |
|---|---|---|
| `--dur-instant` | 90 ms | press feedback (`scale(.98)`) |
| `--dur-quick` | 160 ms | receipt opens (opacity + 4 px rise from the trigger); the wire's twang at the trip |
| `--dur-base` | 240 ms | mismatch tremble (once) |
| `--dur-slow` | 420 ms | Verify wipe: dashed line becomes solid, left → right; the newest catch's line running in, then the trip (the line drops); a new check slides in |
| `--ease-out` | `cubic-bezier(0.16, 1, 0.3, 1)` | entrances, the wipe |
| `--ease-in-out` | `cubic-bezier(0.37, 0, 0.63, 1)` | the newest catch's line running in (an even pace, so it reads as a line running, not a pop); the twang |

- Only `transform` and `opacity` animate. The wipe is two opposed `translateX` layers (outer reveals, inner
  counter-moves), so the stroke never rescales. SVG strokes use `vector-effect: non-scaling-stroke`.
- Every motion means a state: wipe = verified by you; tremble = mismatch; rise = a receipt opened; the trip = money
  left this pot; the twang = the wire was tripped; a tile sliding in = a newer check was recorded. Nothing loops, nothing pulses. The first paint is
  the final layout: the server renders the final geometry and motion only animates *from* a start transform to it.
- **The signature moment on `/` (first view, once).** The newest catch's line (`src/components/trip-draw.tsx`,
  2.5 px, dashes "9 5": heavier than the static recorded line, still clearly dashed) runs in taut from the left
  (420 ms, in-out-sine), and the moment it arrives it trips: the part after the removal drops to the share of the
  pot that was left (420 ms, out-expo, the kink opens with it), the wire twangs once (160 ms, 2 px), the severity
  flag appears at the removal and the end cap lands with the line. Over at 840 ms. When the line was in view on
  load, the dollar headline settles with the trip from 35% opacity (never blank). The pieces are `stepGeometry` cut
  where it moves (`tripDrawPlan`, tested to give the same points and to land on the recorded level); a disputed
  line is drawn static so its ghost step stays. An inline script (under 1 kB) runs before first paint: it sets the
  dash phase of each cut piece and rounds the lift to whole pixels, then, in view, paints the start pose and plays
  from the next frames; below the fold, holds the start pose and plays when 60% of the line scrolls into view
  (phones); reduced motion, nothing moves. CSS does the rest, so clicks and Verify are never blocked.
- **The checks strip on `/`** (`src/components/home/check-ticker.tsx`, `src/lib/check-strip.ts`): the six latest
  scheduled slots with the heartbeat's states (a late start says "late"), and "next scheduled hh:mm · in mm:ss";
  phones show the two newest in one line. Each tile is one tab stop: its slot links to the run page, where every
  number has its receipt and the memo transaction its link. After a slot passes with no run on the page, the
  browser reads `chain/head.json` at most once a minute (visible tab only) and the head's run file (or the run
  index when more than one slot may be new); a slot is shown as missed only when the data was read 30 minutes or
  more after it, and a due slot older than 15 minutes says "not on this page yet" instead of "may start late". A
  newer check recorded while the reader is here slides in from the left (FLIP, transform only); a check that
  changes state (due → OK) crossfades in place. A page older than a slot (a cached copy) looks at once on load and
  catches up quietly (at most 2 s, no motion), so it never competes with the line. The countdown is text only.
- `prefers-reduced-motion: reduce`: every transition becomes a 120 ms opacity crossfade; no tremble, no wipe
  travel, no draw (the line is simply there), no tile travel; the colour and the words still change.
- Frequency gate: receipts open often, so their motion is 160 ms and exit is instant.

## 7. Layout

| Width | Behaviour |
|---|---|
| 390 | One column, 16 px gutters. Proof line short variant (≤ 36 chars). Header: wordmark row, then the five sections spread across one row (no hidden menu). Hero: headline, sentence, the newest alert's line with Verify (first viewport), then status. Feed rows stack: badge + time / pool / share + amount / mini line. Receipts open as a bottom sheet. |
| 768 | One column, 24 px gutters; feed rows become a 2-line grid; heartbeat ticks widen. |
| 1440 | Content frame 72rem. Hero in two columns: words left, the newest alert's line + Verify right (a live consequence of the words). Field drawing full width. Feed is a 5-column table-like grid. Receipts open as a centred dialog (max 34rem). |

No sideways scroll at any width: long values are truncated with the full value in the receipt and in an
accessible label; the ledger voice wraps with `overflow-wrap: anywhere` where it must show in full.

## 8. Copy vocabulary

| Use | Never | Why |
|---|---|---|
| "liquidity removed", "withdrew", "left the pool" | rug, rugged, scam, exit scam, dump, fraud, stole, drained (as accusation) | intent is not observable; a removal is not proof of wrongdoing |
| "remover" (the address that withdrew) | dev, scammer, attacker, insider | the address is pseudonymous; no invented labels |
| "remover later sold" / "n/a, not counted" | "dumped on holders" | factual R4 wording; missing data is never "no" |
| "checked on Solana" (agent VERIFIED) | "confirmed safe", "guaranteed" | it checks a transaction, not a token |
| "verified in your browser" (Verify match) | "proven", "trustless" | says exactly who checked what |
| "scheduled every 15 minutes", "measured latency" | real-time, instant, live (as a speed claim) | GitHub cron + CoinGecko indexing; latency is shown |
| "Tripwire computation" on severity, rules, shares, disputed, USD conversions | "CoinGecko says" for computed values | source honesty |
| "disputed: two sources disagree" | "CoinGecko is wrong" | reconciliation, not blame |
| "backfilled" | "new" for backfilled items | it happened before the pool was watched |
| "anchoring not configured" / "anchor pending" | "on-chain proof" for unanchored runs | the wallet is not funded yet |
| "A removal of liquidity is not proof of wrongdoing." | — | appears on `/`, every alert, /limits |

Attribution: "Data by CoinGecko API" linking `https://www.coingecko.com/en/api`, in the footer of every page
and in every API response body.

## 9. Integrity rules for builders

1. Every number on screen renders through `<Num>` from an evidence row (`fromEvidence(pack, id)`) or a run
   record field (`fromRecord(...)`), so it has a receipt. Computed values carry the label "Tripwire computation".
   Never type a number into JSX copy; counts in prose are `<Num>` too.
2. Addresses and signatures render through `<Address>` / `<Sig>` (truncated, mono, Solscan link, full value in
   the accessible name and in the receipt).
3. Untrusted strings render through `<UntrustedText>` only.
4. The site never calls CoinGecko and holds no key. Data comes from `src/lib/data.ts` only.
5. Missing data is a designed state, never a zero: "n/a, not counted", "Missed", "Due", "unreachable".

## 10. Rulings

- Ruling: per-alert Verify on `/` (not only on `/run`) — puts the signature in the first viewport and it is
  fully checkable without a funded wallet — cost if wrong: one extra client component on `/` (~4 kB).
- Ruling: receipts use the native `popover` attribute, server-rendered — no JS for the most frequent
  interaction, light-dismiss and Escape for free — cost if wrong: very old browsers show no popover (the alert
  page still lists every row in a table).
- Ruling: agent writes `index/runs.json` and `index/alerts.json` in publish — raw.githubusercontent has no
  listing and the heartbeat needs every run's status — cost if wrong: one extra file pair per publish (rebuilt
  in full, deterministic, tested in `test/act/index.test.ts`).
- Ruling: light default, dark by OS preference — trust and legibility for newcomers — cost if wrong: none; tokens
  already exist for both.
- Ruling: Martian Mono for the ledger voice — reads as an instrument readout and is unused by the other entries —
  cost if wrong: it is wide; `font-stretch: 87.5%` and truncation keep rows inside 390 px.
- Ruling (Integrate): one main nav on every page, Runs · Check · Policy · Limits · Sources, current section marked
  with `aria-current` and a short taut underline; alerts and pools are reached from the feed and breadcrumbs, not
  the nav — the home page is the alert index — cost if wrong: one extra click to the feed from deep pages.
- Ruling (Integrate): `#main` is at least one viewport tall — prerendered pages still reveal their Suspense
  content after the fallback paints (React batches reveals), which pushed the visible footer (CLS 0.26 at 1440);
  with the footer below the fold the reveal shifts nothing visible — cost if wrong: short pages (404, missing
  states) show empty space before the footer.
- Ruling (Integrate): designed dead ends — `not-found.tsx` (a line that stops at a post, "Nothing is recorded at
  this address", ways out), `error.tsx` (fault cross, retry, error digest only, never the raw message) and a
  plain-HTML `global-error.tsx` — cost if wrong: none.
- Ruling (Integrate): receipt triggers inherit text alignment, and long text-valued evidence slots in prose render
  as running text followed by an evidence-id button — an unbreakable centred button made "(window still open
  until …)" break into three centred lines at 390 — cost if wrong: the text value is not itself the button.
- Rejected: a risk score or gauge (implies intent and prediction); a world/globe hero (decoration); animated
  "live" pulses (the agent is scheduled, a pulse would lie); confetti/sound on Verify (the solid line is the reward).

## 11. Builder kit (what exists after the Direction stage)

| File | Use |
|---|---|
| `src/app/globals.css` | tokens (`bg-bg`, `bg-surface`, `bg-surface-2`, `text-ink`, `text-muted`, `border-line`, `border-line-strong`, `text-signal`, `text-warning`, `text-notice`, `text-verified`, `text-fault`), type scale (`text-caption … text-display`), voices (`.face`, `.human`, `.ledger`, `.readout`), `.link`, `.press`, `.receipt`, wipe/tremble motion, `max-w-frame`, `max-w-measure` |
| `src/lib/data.ts` | server-only loaders: `listRuns()`, `listAlerts()` (index first, honest fallbacks), `getRun`, `getRunAttempt`, `getAlert`, `getEvidencePack`, `getStoredBody`, `getAftermath`, `getDigest`, `getChainHead`, `getUniverse`, `getCases`, `getSeen`, `getPending`, `getCursors`, `getAnchorPending`, `getFeed`, `publicDataUrl(ref)`, `publicDataBase()`, `readLiveJson/readImmutableJson` |
| `src/lib/receipts.ts` | `fromEvidence(pack, idOrKey)`, `fromRecord({ref, pointer, …})`, `computed({…})`, `display(r)` |
| `src/lib/alert-view.ts` | `alertView(alert)`: receipts by meaning + the tripline event; `DEX_LABEL` |
| `src/lib/heartbeat.ts` | `buildHeartbeat(runs, nowMs)`, `quantiles(xs)`, `LATE_AFTER_MIN`, `MISSED_AFTER_MIN` |
| `src/lib/verify.ts` | browser checks (`verifyAlert`, `sha256Hex`); `/run/[slot]` adds its chain walk on top |
| `src/components/receipt.tsx` | `<Num r voice?>` (server component), `<ReceiptBody>` |
| `src/components/address.tsx` | `<Address>`, `<Sig>`, `<Hash>` |
| `src/components/untrusted-text.tsx` | `<UntrustedText value>` |
| `src/components/severity-badge.tsx` | `<SeverityBadge>`, `<SeverityGlyph>` |
| `src/components/tripline.tsx` | `<Tripline events window stroke>`, `<TriplineField>` |
| `src/components/verify-tripline.tsx` | client: `<VerifyTripline dataBase alertId recorded solid mismatchLine axis>` |
| `src/components/heartbeat.tsx` | `<HeartbeatStrip hb>` |
| `src/components/site-header.tsx`, `site-footer.tsx`, `wordmark.tsx`, `icons.tsx` | shell (already in the root layout) |
| `src/lib/nav.ts`, `src/components/nav-links.tsx` | the five sections and the active-section match (`/run/*` belongs to Runs) |
| `src/components/line-end.tsx` | `<LineEnd>` and `<DeadEnd>`: the drawing and layout for not-found and error pages |
| `src/app/data/[...path]/route.ts` | serves data-branch files verbatim when reading the local DATA_DIR |

Pages use `"use cache"` + `cacheLife({ stale: 60, revalidate: 60, expire: 3600 })` at the page level (see `/`);
Cache Components is on, so uncached reads must sit in a cached scope or behind `<Suspense>`.
