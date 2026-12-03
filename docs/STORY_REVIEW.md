# Story critique

# Tripwire as a data story: critique and the 10 highest-leverage changes

I read the live site page by page, read-only: /, the alert 3pSt…MpKT (PQC), its pool page 9dhL…4RWc, /runs, /run/2026-12-03T0737, /check?mint=39j2…, /policy, /limits and /sources. I also read `E:/1Hackathon2026/coingecko-sol-hackathon/apps/tripwire/docs/DESIGN.md`. I edited nothing.

## What the story is today

Today the site tells the story of **how we know**, and leaves out **what happened to whom**. Every page is ordered like this:

1. Mechanism ("liquidity leaves a pool, this line trips")
2. Proof (Verify, receipts, hash chain)
3. Disclaimer ("not proof of wrongdoing")
4. The instrument's own health (heartbeat, anchor, latency)

A reader gets the resolution (trust us, it's checked) before they have felt the conflict, which is that someone took the money and the holders were left holding a coin worth nothing. The emotional fact behind every alert is already in the data, but it never appears as a headline:

- **The same wallet created the pool** (07:16) **and emptied it 35 minutes later** (07:51). Today this is evidence row e51 "context only" and the last block of the pool page.
- **The coin's price went from $0.0000455 to $0.00000000027**, a fall of about 99.9994%. Today this is rows e10 and e39 out of 62.
- **One SOL was worth $67.03.** Today this is row e9.

Three more problems break the story for a newcomer:

- **Every card repeats the same thing.** The big idea on each card is ">99.9% of the pool's SOL", written in the units of the plumbing (pool, SOL side, quote vault) rather than in human terms (money, holders, can't sell). 50 of 52 alerts are CRITICAL and all 20 visible rows say BACKFILLED, so the cards carry no contrast. Nothing tells the reader which one matters.
- **The best chart is cut short.** The cliff-shaped step line on the alert and pool pages is the best visual on the site, but its window starts at 07:36 or 07:43. It never shows that the pool lived only 35 minutes.
- **The home-page summary chart contradicts that cliff.** In the 24-hour chart, each removal is drawn as a V that springs back to the baseline. That tells the reader "it recovered", which is the opposite of what happened to a pool that was emptied.

## What the story should be (one sentence)

> **New crypto coins trade against a shared pot of money; Tripwire watches the 107 busiest pots on Solana every 15 minutes and, when someone empties one (often the coin's own creator, minutes after launch), shows you who, how much, what it did to the price, and the public record that proves it.**

Every page should keep the order **conflict → stakes → proof → caveat**. The expert material stays, one click lower.

---

## The 10 changes, ranked by leverage

### 1. Rewrite the hero as a 3-panel story strip ("Before → What happened → After") above the current hero card
- **Where:** / (first screen), and the top of every /alert/[sig].
- **What:** Make the headline the consequence, and move the current line ("When liquidity leaves…this line trips") to the subhead. Proposed headline: *"When the money behind a new coin is pulled out, holders are left with a coin nobody can buy. Tripwire catches it and shows the proof."* Under it, add three panels with real numbers from the newest alert:
  - **Before (07:16):** "PQC launched. Its pot held 253 SOL ($16,982)."
  - **What happened (07:51, 35 min later):** "The wallet that created it took out 99.9%+ in one transfer."
  - **After:** "PQC's price fell 99.9994%. Selling now returns almost nothing."
  
  Each number keeps its receipt popover. Below the strip, show one neutral line: *"This is how a rug pull usually looks. Sometimes the reason is innocent (moving to another exchange). We show the facts, not the motive."*
- **Why:** This gives a zero-knowledge reader setup, conflict and stakes in five seconds, with no vocabulary needed. Experts lose nothing: every fact is still a receipt-backed number, and "creator = remover" is a fact, not an accusation. It also names the word "rug pull", which holders actually search for and which the site never uses.

### 2. Promote the three buried story facts to every alert card and alert header
- **Where:** the feed cards on /, the alert header, the pool page header, and the /check answer.
- **What:** Each card gets three chips: **"Creator pulled it"** (from e51, the "remover is pool creator" row), **"Pool lived 35 min"** (pool created → removal), and **"Price −99.99%"** (e10 → e39). Then sort or group the feed by those facts and by dollars removed, not by severity. Severity is uniform, so it does not separate cards. Example group heading: *"31 of 52: the coin's creator emptied its own pot"* (compute the real number).
- **Why:** These facts create contrast between cards that look identical today. One fact answers the question every reader asked ("who took it?"), the other answers "what did it do to me?". Experts get a sharper signal than CRITICAL alone.

### 3. Lead with dollars and people, and push the plumbing units to second place
- **Where:** every big number (hero card, feed, alert H1, /check tiles).
- **What:**
  - Swap the hierarchy. Primary: **"$16,982 taken out, essentially all of it."** Secondary, small: "253.32 SOL (Solana's own currency, $67 each) · >99.9% of the pool's SOL side."
  - Add one fixed scale anchor near the feed: *"A pot is the money buyers and sellers trade against. 100% removed = nothing left to sell into."*
  - Add a mini **"cash left to sell into" bar**: $16,982 → $0, a full bar shrinking to a sliver.
  - Drop the 4-decimal SOL figure from headlines. Keep it in receipts.
- **Why:** Dollars are the only unit a layperson can feel. The percentage becomes meaningful once "100% of the pot" means "nothing to sell into". Experts still get SOL, the share and the receipt on the second line.

### 4. Fix the home 24-hour chart so it tells the same truth as the cliff, and state its takeaway in words
- **Where:** / "Every watched pool, last 24 hours".
- **What:**
  - **Draw the right shape.** A removal steps down and stays down, as on the pool page. A notch that springs back reads as "it recovered".
  - **Put the takeaway in the title:** *"In 24 hours, 43 of the 107 busiest new pots were emptied."* Even better, use a unit chart: 107 dots, 43 filled.
  - **Annotate:** label the three largest cases directly (e.g. S-CLAUDIA $99k, OpenAI-named coin $81k, ZOTH $73k), add tap-to-name on every line, and give the reader one "this drop = the pot was emptied" callout.
  - **Fix the start marker.** Anchor the "Tripwire started watching 04:52" label to the marker line itself (today the label sits mid-axis while the line is at about 87% of the width), and darken the shaded "before we watched" region.
  - Add a single comparison anchor if the data supports one, such as "about 4 in 10" or the share versus yesterday.
- **Why:** Today the chart needs a paragraph of design vocabulary ("hairline", "notch") to decode and still yields only "43 of 107". A headline stat plus annotation makes it the shareable "how common is this?" chart that two of the three readers asked for.

### 5. Extend the cliff chart back to the pool's birth and annotate it like a news graphic
- **Where:** /alert/[sig] hero chart, the /pool/[address] "step by step" chart, and the /check answer line. The /check version is currently a 24-hour window with the drop squashed against the right edge.
- **What:**
  - **Start the x-axis at pool creation.** For PQC that is 07:16. Today the alert chart starts at 07:36 and the pool chart at 07:43.
  - **Add three direct labels on the line:** "Created by FQbs…h617 · 07:16", "Same wallet takes 99.9%+ · 07:51", "Nothing put back since".
  - **Overlay the coin's price** as a faint second line, or add a before/after price pair, from the candles already fetched.
  - On /check, crop to the event (±1 h), not 24 h.
- **Why:** This is the visual every reader understood instantly. Giving it a beginning (birth), a middle (the cliff) and an end (flat at zero, price gone) makes the chart tell the whole story on its own, which is ideal for the 3-minute demo.

### 6. Split every deep page into "The story" and "The proof", and keep the proof one click down
- **Where:** /alert (7 sections, 62 evidence rows), /run/[slot], /pool, /sources.
- **What:**
  - **Layer 1, "The story" (open by default):** the story strip, a plain 3-sentence "What happened" without inline e49/e53 codes (make the refs superscript chips), the Verify button, and a **"What should I do if I hold this?"** box. The box answers in plain terms: don't buy more; any sale now returns roughly $0; this is not financial advice.
  - **Layer 2, "The proof: for auditors and developers" (collapsed):** rules with thresholds, CoinGecko vs chain, On Solana, Case, Evidence, narrator/template/number-lock details, and JSON pointers.
  - Rename **"The case"** to **"Follow-up: we keep watching this wallet and pot for 3 days and alert again only if it gets worse."**
  - Rename **"What happened, in words"** to "What happened". Move the current technical paragraph under "Technical version".
- **Why:** A newcomer needs to see where the answer ends and the audit begins. An expert loses nothing, because everything is still on the page. This is the decluttering principle: emphasis by subtraction, not deletion.

### 7. Make "Is it running?" a one-sentence answer, and fix the facts it reports before judging
- **Where:** the / heartbeat panel, /runs, /run/[slot].
- **What:**
  - **Fix the operations first.** No copy can tell this story honestly until the facts change:
    - Get unattended cron runs going for 24–48 h. Today 10 of 12 slots are missed, and both runs say "started by hand (dispatch)".
    - Fund the anchor wallet.
    - Capture one live, non-backfilled alert with a measured latency.
  - **Lead the panel with one line:** *"Running on its own. Last check 07:37 UTC (3 lookups to retry), next 08:07. 24 of the last 24 checks ran on schedule; median catch time 14 min."* Move the four tiles (Degraded / n/a / Pending) under it as detail.
  - **Use one consistent anchor sentence everywhere.** Today four pages give four explanations: "memo has not landed", "not started (wallet not funded)", "simulation failed", "not called". Replace them all with: *"Not yet stamped on Solana's public ledger: the agent's wallet needs a few cents of SOL for the fee."*
  - Make the watchdog's "healthy" mean the same thing as the heartbeat. Today it calls the Degraded 07:37 run "healthy".
  - On /run, stop printing "No errors recorded" next to 7 getTransaction errors. Say *"7 lookups failed because the free public server was busy (code 429); retried next run."*
- **Why:** The AI Agents track judges reliability on its own. Right now the panel's honest answer reads as "mostly no", and three of its four tiles show bad states. Fix the facts, then put the plain verdict first. That turns the candour from a liability into the strongest proof.

### 8. Fix the timestamp and number contradictions a careful reader catches
- **Where:** the alert page and pool page.
- **What:**
  - The alert says it was written "3 Dec, 07:50 UTC" and the case "OPENED 07:50", for a removal at **07:51**. Stamp the decision commit time, or label it "run started".
  - The pool page says "started watching at 07:50" yet calls the 07:51 removal "**backfilled: happened before Tripwire was watching**". Fix either the definition or the label (e.g. "found in the first scan").
  - Rows e60/e61 read "0 removals / $0" beside a case holding one 253 SOL removal. Fill them after the case is updated, or label them "before this removal".
  - Explain the "2 × $16,982" doubling in one plain line: "CoinGecko counts both halves of the pot."
  - "1 removals" should read "1 removal".
- **Why:** In data storytelling, one number that doesn't reconcile poisons every other number. The accountant persona stopped trusting the site at exactly this point. For a product whose pitch is "a receipt for every number", these are story-breaking bugs, not polish.

### 9. Turn /check into the "Is my coin OK?" front door, with a verdict first
- **Where:** /check, plus a search box on / directly under the story strip.
- **What:**
  - **Show the input on screen at load.** On load the right column is a grey skeleton and there is no visible text box above the fold.
  - **Help people find the ID.** Use the label *"Paste your coin's ID (in Phantom: tap the coin → copy the address)"*, show a 3-step mini illustration, and allow search by ticker or name against the watched list.
  - **Put a traffic-light verdict sentence above the stat tiles:**
    - **RED:** *"In the last 24 h the wallet that created this coin's pot took out almost all of it ($16,982). Price −99.99%."*
    - **GREY:** *"We don't watch this coin. No record does NOT mean it is safe."* This replaces the idiom "no record is not a clean bill", which a non-native reader read as an invoice.
  - Rename the "Open cases" tile to "Still being watched".
  - Move the Blink / curl / JSON / Action spec under a "For developers and bots" heading.
  - Fix the Blink card's domain. It shows `tripwire-omega-beryl.vercel.app` on a site served from `tripwire-sol.vercel.app`, which looks like phishing on a safety tool.
- **Why:** This is the "would I use it next week" call to action. Today it gives three numbers and no conclusion, and it talks to bots before it talks to people.

### 10. Add one site-wide plain-language layer: banner, glossary drawer, labels, relative time, and a way to get alerts
- **Where:** global, plus /policy, /pool and /sources openers.
- **What:**
  - **Banner.** Change "Rules frozen in policy v1 · every number opens its receipt · each run is hash-chained" to *"Fixed public rules · every number links to its source · records can't be edited later."*
  - **Glossary drawer**, with dotted-underline tooltips on first use per page:
    - pool → pot
    - liquidity → the money in the pot
    - SOL
    - wallet
    - transaction / tx → transfer ID
    - mint → coin ID
    - backfilled → found on first look
    - hash → fingerprint
  - **Labels:**
    - BACKFILLED → "Found on first look (before we watched)"
    - "Verify in your browser / Re-hashes…" → *"Double-check it yourself: your browser re-downloads the original records and proves nobody edited them."* Make it secondary to "See what happened".
    - "Checked on Solana · tx" → "Confirmed on Solana's public ledger · transfer ID"
    - narrator line → *"Worded by an AI; every number is filled in by code and can't be changed by the AI"*, with model and template names in a tooltip.
    - "rank 71 on page 4 of the megafilter" → "#71 of the 107 busiest pots by 24 h trading"
    - Coin names → add the note *"Names are typed by whoever creates the coin; 'OpenAI / SOL' has nothing to do with OpenAI."*
  - **/policy.** Give each rule a "what it means for holders" line:
    - NOTICE = a big chunk taken
    - CRITICAL = the pot is basically empty, selling is near impossible
    
    Replace the formula with a worked example: "50%, then 50% of what's left = 75% gone." Delete the designer note "A flag on the kink, never the kink itself".
  - **/sources.** Open with "This page is for people who want to audit every number."
  - **Times.** Show relative time first ("14 min ago"), with local time on hover. Keep UTC in receipts.
  - **"Get alerts" block near the top.** Offer a Telegram or X channel if possible; at minimum, prominent RSS/JSON links. Pair it with *"Before you buy, paste the coin here."*
- **Why:** Defining the vocabulary once, consistently, lets a zero-knowledge reader follow every page without rewriting expert content. The expert term stays visible in the tooltip, so the site is not dumbed down. The alert channel answers "how do I use this next week?", which all three readers asked and nothing on the site answers above the footer.

---

## What to keep, which the readers agreed on
- The giant ">99.9%" plus the dollar figure.
- The flat-then-cliff step line.
- The Verify ritual: the line turning solid is a strong demo moment.
- Receipts on every number.
- The "CoinGecko and the chain, side by side" table.
- /limits as the most honest page.
- "Nothing to sign, nothing to connect".
- The calm visual language.

None of the changes above removes any of these. They reorder the pages so the reader feels the harm first and sees the proof second.

## Suggested 3-minute demo arc these changes enable
1. **The conflict (0:00–0:40).** The hero story strip for PQC: creator took $16,982, 35 minutes after launch, price −99.99%.
2. **How common (0:40–1:10).** The home stat "43 of 107 emptied in 24 h", using the unit or step chart with annotated top cases.
3. **The proof (1:10–2:00).** Open the alert, see the annotated cliff, press Verify, and watch the line turn solid. Open one receipt to show the CoinGecko endpoint.
4. **Use it (2:00–2:40).** Go to /check, paste a coin, get the RED verdict sentence, and mention the "Get alerts" channel.
5. **It runs itself (2:40–3:00).** Show the heartbeat: "N runs in a row on schedule, median catch time X min, stamped on Solana".

# Reader reports

```json
[
 {
  "persona": "zero",
  "tenSecondUnderstanding": "Something that watches a kind of crypto coin on \"Solana\" and sounds an alarm when \"liquidity leaves a pool\". I see a big orange CRITICAL, \">99.9%\" and \"$16,982\", so I guess about 17 thousand dollars, almost all of it, was taken out of something. It looks like a fraud alarm, but the page itself says it is \"not proof of wrongdoing\". After 10 seconds I can't tell whose money it was, where it was taken from, who took it, or why I should care. \"Pool\", \"liquidity\", \"SOL\", \"PumpSwap\", \"Meteora DAMM v2\" and \"unattended agent\" mean nothing to me. \"DAMM\" looks like a typo.",
  "stumbles": [
   {
    "where": "Home, hero headline",
    "text": "When liquidity leaves a new Solana token's pool, this line trips.",
    "whatYouThought": "I know 'liquidity' from accounting (cash on hand). A 'pool' could be a swimming pool or a car pool. 'This line trips' sounds like an electrical breaker. I don't know what a 'token' is, and I don't know Solana. The sentence names no person and no harm.",
    "fix": "Lead with a plain story and keep the expert sentence as the subtitle. For example: 'New crypto coins are bought and sold through a shared pot of money. When whoever filled the pot suddenly empties it, people holding the coin are left with something nobody can buy back. Tripwire spots this within about 15 minutes and shows the proof.' Add a 3-icon diagram: coin + cash pot -> pot emptied -> holders stuck."
   },
   {
    "where": "Home, hero paragraph",
    "text": "Tripwire is an unattended agent... 107 busy PumpSwap and Meteora DAMM v2 pools",
    "whatYouThought": "An 'agent' is a person, like a travel or insurance agent. 'Unattended' sounds like a bag left at the airport. PumpSwap, Meteora and 'DAMM v2' are brand names I can't place, and 'DAMM' reads like a misspelled swear word.",
    "fix": "'A program that runs by itself every 15 minutes, with no one pressing a button. It watches the 107 busiest trading pots on two Solana exchanges.' Move 'PumpSwap / Meteora DAMM v2' to a small caption or to /sources."
   },
   {
    "where": "Home hero card and every feed card",
    "text": ">99.9% of the pool's SOL withdrawn in one transaction · 253.3228 SOL ($16,982)",
    "whatYouThought": "The dollar figure is the only part I understand. I don't know what SOL is or what one SOL is worth (the $67.03 price is buried in evidence row e9). 'Withdrawn' by whom, from whose account? Four decimal places look precise but tell me nothing.",
    "fix": "Put dollars first and name who did it: '$16,982 taken out, basically all of it, by the wallet that created this coin 35 minutes earlier.' Show '253 SOL (SOL is Solana's currency, about $67 each)' as the secondary line."
   },
   {
    "where": "Feed cards and the hero card",
    "text": "BACKFILLED",
    "whatYouThought": "In accounting, 'backfilled' means records filled in after the fact. It made me suspect the data was added or made up later.",
    "fix": "Use 'found on first look' or 'happened before we started watching this coin', with a tooltip."
   },
   {
    "where": "Home hero card, alert page",
    "text": "Verify in your browser / Re-hashes the stored evidence here, without trusting this site.",
    "whatYouThought": "I don't know what 'hash' or 're-hash' means. 'Without trusting this site' made me distrust the site.",
    "fix": "'Double-check it yourself: your browser re-downloads the original records and proves nobody edited them, like matching a receipt to the bank statement.' After it runs, show a plain result: 'Records unchanged since 07:52 UTC'."
   },
   {
    "where": "Home hero card, feed, alert header",
    "text": "Checked on Solana · tx 3pSt…MpKT",
    "whatYouThought": "'tx' and '3pSt…MpKT' look like a broken password. I can't tell whether 'checked' means approved, audited or flagged.",
    "fix": "'Confirmed on Solana's public ledger. Transfer ID 3pSt…MpKT (like a bank transfer reference).' Make it a tooltip."
   },
   {
    "where": "Home, alert, check, limits (repeated)",
    "text": "A removal of liquidity is not proof of wrongdoing.",
    "whatYouThought": "It reads like a legal disclaimer. So is it bad or not? The site never says what usually happens to people who hold the coin, so I can't tell why the alarm exists.",
    "fix": "Keep the caveat, but first give the stakes: 'This is often how a rug pull looks: the coin's price collapses because there is no money left to sell into. Sometimes it is innocent, for example moving to another exchange. We show the facts, not the motive.' Add a short 'What is a rug pull?' explainer."
   },
   {
    "where": "Home feed, coin names",
    "text": "OpenAI / SOL, Buffett / SOL, AGI / SOL, S-CLAUDIA / SOL",
    "whatYouThought": "Is OpenAI or Warren Buffett involved? It looks like big companies or famous people had money pulled out.",
    "fix": "Add a note near the feed: 'Coin names are typed by whoever creates the coin. \"OpenAI / SOL\" has nothing to do with OpenAI.' The pool page already says 'untrusted text', but only at the bottom."
   },
   {
    "where": "Home, 'Is it running?' panel and slot strip",
    "text": "Slot Degraded · MEASURED LATENCY n/a, not counted · SOLANA ANCHOR Pending · 1 OK · 1 degraded · 0 failed · 10 missed",
    "whatYouThought": "I asked 'is it running?' and the answer looks like 'mostly no': 10 of 12 checks missed, the last one 'degraded', everything else n/a or pending. I don't know what 'slot', 'latency', 'anchor' or 'memo' mean.",
    "fix": "Give a one-sentence status first: 'Last check 07:37 UTC (finished with 3 items to retry). Next check 08:07. Since launch, 2 of 12 scheduled checks ran.' Then explain why, and fix the scheduler so the strip shows mostly green before the demo."
   },
   {
    "where": "Home vs /runs vs /run/2026-12-03T0737",
    "text": "'Tripwire is an unattended agent. Scheduled every 15 minutes' vs 'Started by hand on GitHub Actions (workflow dispatch)' on both runs",
    "whatYouThought": "Both runs that exist were started by a person, so it is not running by itself. That contradicts the first sentence on the home page.",
    "fix": "Get real scheduled runs into the log, or say plainly: 'The first two runs were started manually during setup. Automatic runs start from X.'"
   },
   {
    "where": "Home, 'Every watched pool, last 24 hours' chart",
    "text": "Each hairline is one pool. A notch is a removal; the deeper it cuts, the more of the pool's SOL or USDC side left",
    "whatYouThought": "I see about 100 grey lines with little V marks, no names, and almost every V the same depth. The label 'Tripwire started watching 04:52 UTC' sits in the middle of the axis while the white marker line is near the right edge. I couldn't see the 'shaded' part. I learned nothing beyond '43 of 107'.",
    "fix": "Lead with the takeaway in words: '43 of the 107 pots we watch were emptied in the last 24 hours.' Add hover or tap labels for the coin name, put the start label on the marker, and darken the 'before we watched' shading. Or replace the chart with a simple count bar plus the 3 biggest cases."
   },
   {
    "where": "Top banner on every page",
    "text": "Rules frozen in policy v1 · every number opens its receipt · each run is hash-chained",
    "whatYouThought": "Three phrases of jargon before I even see the logo. 'Hash-chained' means nothing to me.",
    "fix": "'Fixed public rules · every number links to its source · records can't be edited later'."
   },
   {
    "where": "Alert page, first lines and breadcrumb",
    "text": "Pool 9dhL…4RWc / Alert 3pSt…MpKT ... withdrawn by FQbs…h617",
    "whatYouThought": "Who or what is FQbs…h617? A person, a company, a bank? Every label is a code.",
    "fix": "'Taken out by wallet FQbs…h617, the same wallet that created this pot 35 minutes earlier (07:16 to 07:51 UTC).' That fact is the whole story, and today it is buried in evidence row e51 'context only' and at the bottom of the pool page."
   },
   {
    "where": "Alert page, 'What happened, in words'",
    "text": "removed 253.3228 SOL from the pool's quote vault ... slot 476893488 ... pool program pAMM…fXEA ... e49 ... Rules fired: R1..., R2 e53",
    "whatYouThought": "The heading promises 'in words' but it isn't my words: quote vault, slot, program, e49, R1. I gave up halfway through.",
    "fix": "Put a 3-sentence plain version first: 'At 07:51 UTC someone took out essentially all the money backing PQC, about $17,000. The same wallet had set up the coin 35 minutes earlier. Anyone still holding PQC now has almost nothing to sell into.' Keep the technical paragraph under 'Technical version'."
   },
   {
    "where": "Alert page, narration controls",
    "text": "narrator: deepseek (deepseek-flash) · Narrated, DeepSeek / Template · number lock · template alert.long.v1",
    "whatYouThought": "What is DeepSeek? Is a chatbot writing the alert? Is it trustworthy?",
    "fix": "One line: 'Text worded by an AI. Every number in it is filled in by code from the records and can't be changed by the AI.' Hide the model and template names in a tooltip."
   },
   {
    "where": "Alert page, timestamps",
    "text": "'removal, 07:51 UTC' vs 'when the alert was written (3 Dec, 07:50 UTC)' vs 'Backfilled: this removal happened before Tripwire was watching the pool' vs pool page 'Tripwire started watching at 2026-12-03 07:50 UTC'",
    "whatYouThought": "As an accountant this is the biggest red flag. The alert is dated a minute before the event it reports. The removal (07:51) came after the watch started (07:50), yet the page says it happened before Tripwire was watching. The dates don't reconcile, so I stop trusting the rest.",
    "fix": "Show the alert-written time as the moment the decision was committed (after 07:51), not the run or scan start. Fix the 'backfilled' definition or the label for removals that land during the first scan."
   },
   {
    "where": "Alert page, evidence rows e60/e61 vs case section",
    "text": "e60 Removals by this address from this pool in the window: 0 · e61 Quote side removed in the window, USD: $0 — while the case lists 1 removal of 253.3228 SOL",
    "whatYouThought": "Two numbers on the same page disagree: 0 removals and $0 against one removal of 253 SOL. In an audit that is a reconciliation error.",
    "fix": "Fill e60/e61 after this removal is added to the case, or label them 'before this removal'."
   },
   {
    "where": "Alert page, sections 02 and 03",
    "text": "GATE: MUST PASS BEFORE ANY RULE RUNS ... vaultDeltaTolerance ... blockTimeToleranceSec ... tx_from_address ... Value in USD (both sides) $33,998 / $33,965 · 2 × $16,982",
    "whatYouThought": "Code variable names inside sentences. And why is the dollar value doubled, when $16,982 was the amount taken?",
    "fix": "Plain labels: 'Amounts match within 0.5%', 'Times match within 2 minutes'. Explain the doubling: 'CoinGecko counts both halves of the pot (SOL plus the coin), so its figure is about twice the SOL side.'"
   },
   {
    "where": "Alert page, sections 06 and 07",
    "text": "The case · case 9ba66881626bde83 · NO RE-ALERT BEFORE ... 62 rows ... JSON pointer /result/meta/preTokenBalances/2/uiTokenAmount/uiAmountString ... LP tokens",
    "whatYouThought": "'Case' sounds like a police case. I like the audit-trail idea, but I can't read any of it.",
    "fix": "Rename it 'Follow-up file' and say what it does: 'We keep watching this pot for 3 days and alert again only if things get worse.' Collapse Evidence under 'For auditors and developers: 62 source records'."
   },
   {
    "where": "Pool page header",
    "text": "watched as rank 71 on page 4 of CoinGecko's busiest pools · token 39j2…Y8XT · quote SOL · 1 removals · 0 adds recorded",
    "whatYouThought": "'Rank 71 on page 4' sounds like a search-results page. 'Quote SOL' and 'mint' are unknown words. '1 removals' is a grammar slip.",
    "fix": "Lead with the key facts: 'Created 07:16 UTC by wallet FQbs…h617. Emptied by that same wallet at 07:51 UTC (35 min later). Nothing put back since.' Fix the pluralization."
   },
   {
    "where": "Pool page receipts (tap a number)",
    "text": "Tripwire state file · JSON pointer /pools/68/inclusion/0/rank · From Tripwire's state, rewritten by every run (not hash-chained)",
    "whatYouThought": "I tapped a simple number and got a developer popup. 'Not hash-chained' sounds like a warning.",
    "fix": "Start the receipt with one plain line ('Where this comes from: CoinGecko's list of the busiest pots, checked hourly'), then the technical details."
   },
   {
    "where": "/runs and /run page, Solana anchor",
    "text": "Home: 'The memo... has not landed yet; it is retried next run' · /runs: 'Solana anchoring has not started (agent wallet not funded)' · run page: 'send failed: RPC sendTransaction: Transaction simulation failed' · /sources: 'not called in the last run'",
    "whatYouThought": "Four pages give four different explanations of the same thing. Which one is true? And what is a memo?",
    "fix": "One consistent plain sentence everywhere: 'Not yet stamped on the public ledger. The program's wallet needs a few cents of SOL to pay the fee; once it is funded, every run is stamped.' Better still, fund the wallet."
   },
   {
    "where": "/run/2026-12-03T0737, 'Errors and notes'",
    "text": "'Errors: No errors recorded.' while the call table shows getTransaction 7 errors, 6 429s",
    "whatYouThought": "It says no errors right next to 7 errors. And what is '429'?",
    "fix": "'7 lookups failed because the free public server was busy (code 429); they are retried next run.' Don't say 'No errors' when the table shows some."
   },
   {
    "where": "/run page, middle",
    "text": "decide() ... sha256 of its canonical JSON ... pnpm replay 2026-12-03T07:37 ... hex blocks 73e5ee05 17f5e89d ...",
    "whatYouThought": "Walls of code and hexadecimal. I assumed this page isn't for me.",
    "fix": "Put a plain summary card at the top ('Checked 107 pots in 2 minutes, found 12 withdrawals, 9 serious, 3 waiting for a retry') and collapse the hashes and replay command under 'For developers'."
   },
   {
    "where": "/check, intro and input",
    "text": "Paste a token's mint address ... SOLANA ACTION · READ-ONLY ... Blink client preview · GET card",
    "whatYouThought": "What is a mint address, and where would I find one? 'Mint' sounds like the place that prints money. Blink and GET card mean nothing to me.",
    "fix": "'Paste the coin's ID (the long code you can copy from the exchange or wallet app).' Allow search by coin name too. Move 'Solana Action / Blink / curl / CORS' below a 'For developers and bots' heading."
   },
   {
    "where": "/check, Blink preview card",
    "text": "tripwire-omega-beryl.vercel.app · Solana Action",
    "whatYouThought": "That is a different web address from the site I'm on (tripwire-sol.vercel.app). It smells like a copycat or phishing site.",
    "fix": "Show the same domain as the live site, or explain that it is the API host."
   },
   {
    "where": "/check, answer block",
    "text": "REMOVALS, LAST 24 HOURS 1 · LARGEST SHARE REMOVED >99.9% · OPEN CASES 1",
    "whatYouThought": "Three stats and no verdict. Should I worry about this coin?",
    "fix": "Start with a one-line verdict in color and words: 'Warning: in the last 24 hours, almost all the money backing this coin was taken out by the wallet that created it.' Show the stats below it."
   },
   {
    "where": "/policy",
    "text": "Severity: A flag on the kink, never the kink itself. Shape carries the level, so it reads without colour. ... Compounded share = 100 × (1 − the product of (1 − each share))",
    "whatYouThought": "'Kink' is design talk and the formula is unreadable. I also can't tell what NOTICE, WARNING and CRITICAL mean for someone who holds the coin.",
    "fix": "Use a worked example: 'Take 50%, then 50% of what's left = 75% gone in total.' Add a column 'What it means for holders': NOTICE = a big chunk was pulled; CRITICAL = the pot is basically empty and selling may be impossible."
   },
   {
    "where": "/limits and /sources",
    "text": "Meteora DLMM, token-to-token pools, public RPC, Memo, getTokenAccountBalance, megafilter",
    "whatYouThought": "/limits is the most honest, readable page, but it still assumes I know the vocabulary. /sources is entirely for programmers.",
    "fix": "Open /sources with one line: 'This page is for people who want to audit every number.' Add a small glossary drawer used across the site (pool, liquidity, SOL, wallet, transaction, mint, backfilled), with dotted-underline tooltips on first use."
   }
  ],
  "missingQuestions": [
   "What is a 'pool' and why is there money in it? Who puts the money in, and who loses when it is taken out?",
   "Why should I care? Am I at risk if I don't own any of these coins?",
   "Is this a scam detector or not? What usually happens to people holding a coin after a CRITICAL alert?",
   "Who is FQbs…h617? Is it the person who made the coin? (The answer is buried in evidence row e51 and at the bottom of the pool page.)",
   "What is SOL, and what is one SOL worth in dollars?",
   "How do I actually receive alerts? The home page says it 'posts alerts', but where: email, Telegram, X, an app? I only found /feed.xml and /feed.json at the bottom.",
   "If a coin I hold shows up here, what should I do?",
   "Is this run by CoinGecko, or is it an independent project that uses CoinGecko data? Who built it?",
   "Is it really running by itself? Why were 10 of 12 scheduled checks missed, and why were both runs started by hand?",
   "Is 43 of 107 pools emptied in 24 hours normal or unusual? Is that good or bad news?",
   "What happened to the coin's price after the money was taken out? How many people held it?",
   "Where do I find a token's 'mint address' to use the Check page?",
   "Why is the alert time (07:50) earlier than the removal time (07:51), and why is it called 'backfilled' when the removal came after the watch started?"
  ],
  "whatWorked": [
   "The big number plus the dollar amount (>99.9% and $16,982) gets through even without understanding SOL: nearly all of it, about 17 thousand dollars, is gone.",
   "The flat-then-drop step line on the alert and pool pages is understood instantly: something emptied all at once. It is the best visual on the site.",
   "Honesty builds trust. Showing missed runs instead of hiding them, the numbered /limits page, 'no answer is not a clean bill', and 'Report a mistake' all feel like a real audit, not marketing.",
   "The receipt-for-every-number idea suits an accountant: each figure traces to a source, and 'Tripwire computation' is clearly separated from 'CoinGecko' data.",
   "The 'Verify in your browser' button worked and gave a green line ('Matches: run hash and 1 earlier run. Not anchored on Solana yet.'), which is reassuring even if I didn't understand the hash part.",
   "'Nothing to sign, nothing to connect' on /check tells me it's safe to try. No wallet or login needed.",
   "The 4-step structure on /policy (gate, flag, trigger, adjust) is a clear mental model once the words are made plain.",
   "The design is clean and calm: readable type, one accent color for severity, and consistent UTC times."
  ]
 },
 {
  "persona": "holder",
  "tenSecondUnderstanding": "Some robot watches Solana coins and posts a red CRITICAL card when '>99.9% of the pool's SOL' is 'withdrawn'. I can tell it's bad news and that about $17k moved, but I don't know what a 'pool' or 'liquidity' is, so I can't tell whether the coin crashed, got rugged, or whether my coins are affected. I can't find a place that just says 'type your coin, we tell you if it's safe'. The 'Check a token' link asks for a 'mint address', and I don't know what that is. My honest 10-second read: 'a scary-looking log of something called liquidity removals, made for developers'. I only guessed 'this is a rug-pull detector' because of the red cards, not because the site says so.",
  "stumbles": [
   {
    "where": "Home, sticky top banner (first thing on every page)",
    "text": "Rules frozen in policy v1 · every number opens its receipt · each run is hash-chained · what it cannot see",
    "whatYouThought": "This is for programmers. 'Hash-chained', 'policy v1' and 'receipt' mean nothing to me, and it's the first line I read.",
    "fix": "Put a human promise in the banner, e.g. 'We catch rug pulls on new Solana coins, about 15 min after they happen. Every number can be checked.' Move 'policy v1 / hash-chained' to the footer or the Runs page."
   },
   {
    "where": "Home hero headline",
    "text": "When liquidity leaves a new Solana token’s pool, this line trips.",
    "whatYouThought": "What is liquidity, what is a pool, what line? I know the word 'rug', and the site never uses it, so I can't connect this to the thing I'm afraid of.",
    "fix": "Lead with the outcome in the user's own words: 'Did the dev just pull the money out of your memecoin? Tripwire catches it.' Below it, one line of plain explanation: 'Every coin you buy on a DEX trades against a pot of SOL. When someone empties that pot, you can't sell for real money any more. That is a rug pull.' Keep 'liquidity' as the expert word, in brackets."
   },
   {
    "where": "Home hero card and every feed card",
    "text": ">99.9% of the pool’s SOL withdrawn in one transaction",
    "whatYouThought": "Did the price drop 99.9%? Did someone sell 99.9% of the coins? 'Of the pool' is too abstract. I don't learn what it means for people holding PQC.",
    "fix": "Add a consequence line from data the site already has (price before $0.0000455, price now $0.00000000027): 'PQC price: -99.9999%. Holders can now sell for almost nothing.' Also put a small 'cash left to sell into: $16,982 → $0' bar under the percentage."
   },
   {
    "where": "Home feed, nearly every row",
    "text": "BACKFILLED",
    "whatYouThought": "'Back' + 'filled' sounded like the money was put back, so I thought the pool was refilled and safe again. It means the opposite: the removal happened before Tripwire started watching.",
    "fix": "Rename to 'found late (before we started watching)' or 'caught on first look-back'. Keep 'backfilled' as a tooltip for experts."
   },
   {
    "where": "Home feed and alert header",
    "text": "CRITICAL / NOTICE badges (19 of the 20 rows are CRITICAL)",
    "whatYouThought": "Everything is critical, so nothing stands out, and no badge says what I should do. I can't tell CRITICAL from NOTICE.",
    "fix": "Use plain-meaning labels with an action, e.g. CRITICAL = 'Pot emptied: selling is basically impossible'; NOTICE = 'Part of the pot taken: watch closely'. Add a small legend above the feed."
   },
   {
    "where": "Home, Alert, Check (repeated many times)",
    "text": "A removal of liquidity is not proof of wrongdoing.",
    "whatYouThought": "So is it a rug or not? The site keeps saying 'not proof', so I'm left with no conclusion and nothing to act on.",
    "fix": "Keep the disclaimer, but pair it with the pattern facts the data already holds: 'The wallet that removed it is the same wallet that created the pool (35 minutes earlier). That is the classic rug-pull pattern, though not proof of intent.' Fact plus pattern is still neutral."
   },
   {
    "where": "Pool page, bottom, and alert Evidence row e51",
    "text": "POOL CREATED (COINGECKO) 2026-12-03 07:16 UTC ... creator FQbs…h617 / 'Remover is the pool creator (context only): yes'",
    "whatYouThought": "This was the most useful fact for me, the creator pulled everything 35 minutes after launch, and it sits at the very bottom of the pool page or as row 51 of 62.",
    "fix": "Promote it to the alert headline and the feed card: 'Creator pulled 100% of the cash 35 min after launch.' Add a lifespan chip ('pool lived 35 min')."
   },
   {
    "where": "Home hero card, primary-looking button",
    "text": "Verify in your browser: Re-hashes the stored evidence here, without trusting this site.",
    "whatYouThought": "I clicked it expecting it to check MY token. 'Re-hashes' means nothing to me. It's the biggest button on the card but it isn't for me.",
    "fix": "Make 'See what happened' (Open the alert) the main button. Restyle Verify as a quieter secondary link: 'Don't trust us? Check the math yourself'."
   },
   {
    "where": "Home 'Is it running?' panel and /runs",
    "text": "Slot Degraded · 10 missed · SOLANA ANCHOR Pending · MEASURED LATENCY n/a, not counted · started by hand (dispatch)",
    "whatYouThought": "It looks broken: degraded, missed, pending, n/a. I wonder whether I can rely on it at all. As a judge I'd also notice that both runs were 'started by hand' while the site claims it is unattended.",
    "fix": "Lead with one plain health line: 'Running. Last check 11 min ago, next in 4 min.' Move missed/degraded/anchor detail into the expandable heartbeat. Before judging, get scheduled runs going so the log no longer shows only manual dispatches and 10 of 12 missed."
   },
   {
    "where": "Home, 24-hour chart",
    "text": "43 of 107 pools tripped. Each hairline is one pool. A notch is a removal; the deeper it cuts...",
    "whatYouThought": "'Hairline' and 'notch' are design words. I don't read a chart from a written description. The striking story here (4 in 10 of the busiest new pools were emptied in one day) is hidden.",
    "fix": "Headline the stat in words above the chart: '43 of the 107 busiest new pools had their cash pulled in the last 24 h.' Add a tiny annotated example: one line with a callout saying 'this drop = the pot was emptied'."
   },
   {
    "where": "Home and alert, everywhere",
    "text": "PQC / SOL on PumpSwap; Meteora DAMM v2; quote vault; base token; LP; slot",
    "whatYouThought": "I know PQC is the coin. I don't know why it's 'PQC / SOL', what PumpSwap or DAMM v2 are, or what a 'quote vault' is.",
    "fix": "Write 'PQC coin (traded on PumpSwap)'. Add a 5-term glossary drawer ('pool = the pot of SOL your coin trades against', 'liquidity = the money in that pot', 'removal = someone took money out'), with tooltips on first use."
   },
   {
    "where": "Check a token page",
    "text": "Paste a token’s mint address ... SOLANA ACTION · READ-ONLY ... curl https://<this site>/api/check/<mint>",
    "whatYouThought": "What is a mint address and where do I find it in Phantom? The page talks to bots (curl, JSON, headers) right under the question. In my session no visible text box rendered, only the example list in the HTML, so I wasn't sure where to type.",
    "fix": "Add a big search box at the top of the home page: 'Paste your coin's address (in Phantom: tap the coin → copy address)', with a 3-step image. Also allow search by ticker or name. Move the curl/JSON/Action spec under 'For developers'. Make sure the input renders on the server, not only after client JS."
   },
   {
    "where": "Check answer (e.g. ?mint=39j2…Y8XT)",
    "text": "Removals, last 24 hours: 1 · Largest share removed >99.9% · Open cases 1",
    "whatYouThought": "These are three numbers with no verdict. What is an 'open case'? I wanted one sentence telling me whether I'm in trouble.",
    "fix": "Put a verdict sentence first, traffic-light style: 'RED: 15 minutes ago the wallet that created this coin's pool took out nearly all its SOL ($16,982). The price fell 99.99%. Selling now returns almost nothing.' Put the stats below it. For no record: 'GREY: we don't watch this coin, so no news is not good news.'"
   },
   {
    "where": "Check and Limits",
    "text": "no record is not a clean bill / no answer is not a clean bill",
    "whatYouThought": "I'm Vietnamese and don't know the idiom 'clean bill' (of health). I read it as something about an invoice.",
    "fix": "Write it plainly: 'No record does NOT mean the coin is safe. We only watch 107 pools.'"
   },
   {
    "where": "Alert page, 'What happened, in words'",
    "text": "window still open until 3 Dec, 08:51 UTC e49 ... narrator: deepseek (deepseek-flash) ... number lock ... template alert.long.v102",
    "whatYouThought": "'e49' and 'e53' in the middle of sentences look like typos. The bits about the narrator model and template version are noise to me, even though this is the only paragraph that's nearly plain English.",
    "fix": "Show evidence refs as small superscript chips (¹), not raw 'e49'. Hide model name, number lock and template version behind 'How this text was written'. Start the brief with 'What this means for holders'."
   },
   {
    "where": "Alert page structure",
    "text": "Tabs: Brief · Rules fired · Two sources · On Solana · After · Case · Evidence (62 rows), with each popover repeating the alert hash and JSON pointer",
    "whatYouThought": "It's endless. After the first screen I'm lost in JSON pointers and sha256 values, and the 'what now' part never comes.",
    "fix": "Split the page into two layers. Layer 1, for everyone: a 3-panel story (Before: pot $16,982 → What happened: creator took it all → After: price -99.99%, you can't sell), plus a 'What should I do?' box. Layer 2: an 'Expert evidence' accordion holding everything that is there today."
   },
   {
    "where": "Alert 'After the removal'",
    "text": "Did the remover sell? n/a, not counted ... One hour later: Not yet",
    "whatYouThought": "Everything I care about (what happened next, did the dev dump) says n/a or not yet.",
    "fix": "Even before the R4 window closes, show the 5-minute price candles already fetched (price before vs now) as a small sparkline, and say 'we'll update this at 08:50'."
   },
   {
    "where": "Pool page",
    "text": "watched as rank 71 on page 4 of CoinGecko’s busiest pools / NAME (COINGECKO, UNTRUSTED TEXT) / Cases: Open case · Escalated · Refilled · Closed",
    "whatYouThought": "'Untrusted text' made me think the coin name itself was fake. 'Page 4, rank 71' and 'case lifecycle' are internal words.",
    "fix": "Use 'Name as the creator typed it (anyone can name a coin anything)'. Use 'one of the 107 busiest pools we watch'. Explain a case as 'Tripwire keeps following this wallet for 3 days to see if the money comes back'."
   },
   {
    "where": "Policy page",
    "text": "R1 R2 / D0 / R3 R4 R5 · compounded share within the window · quote vault",
    "whatYouThought": "It reads like a legal code. I'd like one sentence per rule.",
    "fix": "Lead each rule with a plain line, e.g. R2: 'Red alert if someone takes 90% or more of the pot at once.' Keep the codes and thresholds underneath."
   },
   {
    "where": "All pages",
    "text": "All times in UTC (07:51 UTC)",
    "whatYouThought": "I'm in Vietnam (UTC+7), so I have to do math to know whether this happened 5 minutes or 5 hours ago.",
    "fix": "Show relative time first ('14 min ago') and local time on hover. Keep UTC for receipts."
   }
  ],
  "missingQuestions": [
   "Is MY coin safe right now? I can't search by the name or ticker I see in my wallet.",
   "Where do I find a 'mint address' in Phantom or another phone wallet?",
   "What does 'liquidity removed' actually do to my money? Can I still sell, and at roughly what price?",
   "Is this a rug pull or not? The site never uses the word, even when the creator emptied the pool 35 minutes after launch.",
   "What should I do if my coin shows up here: sell anything left, not buy more, report it somewhere?",
   "Can I get a push, Telegram or X notification when one of MY coins trips? Only RSS, JSON and MCP exist, all for bots.",
   "Can I paste my wallet address and check all my coins at once?",
   "How quickly will I find out after it happens? Latency shows 'n/a', and missed runs make me unsure.",
   "What happened to the price afterwards? The candles are fetched but not shown up front.",
   "How common is this? What share of new memecoins get rugged? (43 of 107 hints at it but isn't framed.)",
   "Does it cover pump.fun coins before they graduate, or Raydium? I only learned 'two DEXes' on the Limits page.",
   "Who is the remover: the coin's creator or a random LP? (Answered only in row e51 and at the bottom of the pool page.)"
  ],
  "whatWorked": [
   "The huge '>99.9%' with a dollar figure ($16,982) next to SOL reads instantly as 'something very bad and big happened', with no knowledge needed.",
   "The step chart on the alert and pool pages that drops straight to zero and stays flat works as a visual 'cliff'. It's the most intuitive element on the site and could carry the whole story with one caption.",
   "The green 'Checked on Solana' badge gives me a feeling of proof without needing to understand it.",
   "'What happened, in words' on the alert page is the closest thing to plain English. Its shape (who, how much, when, checked) is good.",
   "The Limits page is honest and mostly readable. Numbered plain sections like 'Addresses are not people' and 'Scheduled every 15 minutes, not real-time' build trust.",
   "The Check page lists example tokens with recent alerts, so I can try it without knowing a mint.",
   "Showing missed and degraded runs instead of hiding them, every number opening a receipt, hash-chained runs and in-browser verify: experts and judges will respect the rigor. It just needs to sit one layer down for people like me.",
   "Dollar values next to SOL amounts everywhere help a lot."
  ]
 },
 {
  "persona": "judge",
  "tenSecondUnderstanding": "A bot that watches about 100 new Solana token pools and flags it when someone pulls the money out of one. The big \">99.9% of the pool's SOL withdrawn\" card says \"someone just emptied this pool\", and the dashed line drops like a cliff. As a judge I get it in about 10 seconds. A zero-crypto reader probably does not: \"liquidity\", \"pool\", \"SOL side\", \"PumpSwap\", \"Meteora DAMM v2\" and \"backfilled\" are all unexplained above the fold, and nothing says why this matters to a person (the token they bought can no longer be sold for much, and its price drops to roughly zero). The honest disclaimer (\"not proof of wrongdoing\") comes before any plain statement of the harm.",
  "stumbles": [
   {
    "where": "Home, hero headline",
    "text": "When liquidity leaves a new Solana token's pool, this line trips.",
    "whatYouThought": "A clever line for an expert. A newcomer is left asking what liquidity and a pool are, and which line trips. The metaphor needs the reader to already know the harm.",
    "fix": "Lead with the consequence in everyday words, then the mechanism. For example: \"Some new crypto tokens get emptied by the person who launched them. Tripwire spots it within about 15 minutes and shows the proof.\" Put the current line underneath as the subhead."
   },
   {
    "where": "Home, hero card and every feed row",
    "text": ">99.9% of the pool's SOL withdrawn ... BACKFILLED",
    "whatYouThought": "\"SOL side\" and \"quote vault\" are jargon. \"BACKFILLED\" on every single row (20 of 20 visible) suggests that nothing has been caught live yet.",
    "fix": "Say \"Almost all the money in this token's market was taken out ($16,982)\". Rename BACKFILLED to \"found in the look-back, before we were watching\", or group those rows under one heading so the live catches stand out once they exist."
   },
   {
    "where": "Alert page and pool page: the key story facts are buried",
    "text": "e51 Remover is the pool creator (context only) yes; Pool created 07:16 UTC; removal 07:51; base price $0.0000455 -> $0.0000000002742; locked liquidity <0.1%",
    "whatYouThought": "This is the headline a human cares about: the wallet that created this token's market 35 minutes earlier took all the money back out, and the price fell about 100%. Today it sits as evidence row e51 and in section 04 of the pool page.",
    "fix": "Add a 3-line \"What happened\" story strip at the top of each alert: (1) created by wallet X at 07:16, (2) the same wallet removed 99.9% of the money at 07:51, 35 minutes later, (3) token price before and after (-99.99%). Mark each fact as context, not accusation, and keep receipts on each number."
   },
   {
    "where": "Home 'Is it running?' panel and /runs",
    "text": "1 OK · 1 degraded · 0 failed · 10 missed · 0 late ... started by hand (dispatch) ... Measured latency n/a ... Solana anchor Pending",
    "whatYouThought": "In the AI Agents track, the question is whether it acts reliably on its own. The site's own record answers no: only 2 runs exist, both started by hand, 10 of 12 slots were missed, latency has never been measured, and nothing is anchored on Solana yet. The candour is admirable, but this is the first hard fact a judge sees after the hero.",
    "fix": "Before judging, get the cron running unattended for 24 to 48 hours so the heartbeat shows a solid run of OK ticks. Fund the wallet so anchors land, and get at least one live (not backfilled) alert with a measured latency. Then lead the panel with \"N runs in a row on schedule\" and the median latency."
   },
   {
    "where": "/runs watchdog block",
    "text": "Watchdog: quiet. Last healthy run finished 12 min ago (07:37 UTC)",
    "whatYouThought": "The 07:37 run is labelled Degraded everywhere else, yet the watchdog calls it healthy. And with 10 missed slots, a \"quiet\" watchdog reads as a contradiction.",
    "fix": "Define \"healthy\" (completed, even if degraded) or use the same word as the heartbeat. Show the watchdog's own history (issues opened and closed) next to the missed slots."
   },
   {
    "where": "Alert page, timeline and case",
    "text": "Case OPENED 2026-12-03 07:50 UTC ... removal 2026-12-03 07:51 UTC; 'The agent wrote this ... (3 Dec, 07:50 UTC)'",
    "whatYouThought": "An expert notices that the case and narration are stamped 16 seconds before the on-chain removal happened. The run start time seems to be used as \"now\". It quietly undermines the 'receipt for every number' claim.",
    "fix": "Stamp alerts and cases with the actual decision time, after the event fetch. Or label the time \"run started\" so it is not read as \"alert written\"."
   },
   {
    "where": "/check, Blink client preview card",
    "text": "tripwire-omega-beryl.vercel.app · Solana Action · read-only",
    "whatYouThought": "A different domain from tripwire-sol.vercel.app. It looks like a stale deployment or a lookalike site, which is exactly the trust signal a safety tool cannot afford.",
    "fix": "Derive the host shown on the card from the request, or hard-code the canonical domain."
   },
   {
    "where": "Home, pool hairline chart",
    "text": "| Tripwire started watching 04:52 UTC (label centered under the chart while the actual marker line sits near the right edge)",
    "whatYouThought": "I read the shaded region as the left half of the chart. The marker really sits at about 87% of the width, so almost every notch is backfilled. The label placement hides that.",
    "fix": "Anchor the label to the marker line itself. Use a stronger contrast between the shaded \"before watching\" region and the watched region."
   },
   {
    "where": "Home feed and /policy",
    "text": "R1 fired in 52 alerts, R2 in 50 ... nearly every row is CRITICAL",
    "whatYouThought": "When 50 of 52 alerts are CRITICAL, the severity scale carries little information. A newcomer cannot tell which one to worry about.",
    "fix": "Add a one-line explainer of what CRITICAL means for a holder (\"the pool is now nearly empty; selling this token is close to impossible\"). Consider sorting or highlighting by dollars removed or by creator-pulled, not severity alone."
   },
   {
    "where": "/policy severity section",
    "text": "A flag on the kink, never the kink itself. Shape carries the level, so it reads without colour.",
    "whatYouThought": "A design note addressed to designers, not readers. It means nothing to a user.",
    "fix": "Replace it with \"Notice / Warning / Critical: what each means for someone holding the token\"."
   },
   {
    "where": "Pool page header",
    "text": "watched as rank 71 on page 4 of CoinGecko's busiest pools ... megafilter",
    "whatYouThought": "\"Megafilter page 4\" is internal API vocabulary.",
    "fix": "Say \"one of the ~100 busiest new pools on CoinGecko (#71 by 24h volume)\"."
   },
   {
    "where": "/check answer",
    "text": "OPEN CASES 1",
    "whatYouThought": "I'm not sure what a case is, or whether 1 open case is good or bad.",
    "fix": "Add a verdict sentence above the tiles, such as \"Yes. In the last 24h, the wallet that created this pool removed almost all of its money.\" Rename the tile to \"Still being watched\"."
   },
   {
    "where": "Alert page section nav",
    "text": "Brief · Rules fired · Two sources · On Solana · After · Case · Evidence",
    "whatYouThought": "Seven sections plus 62 evidence rows. Experts will love it, but a newcomer does not know where the answer stops and the audit starts.",
    "fix": "Split it into two visible layers: \"The story\" (what happened, who, how much, the price effect, is it confirmed) and \"The proof\" (the rest, collapsed by default except for Verify)."
   },
   {
    "where": "Home, how to use it next week",
    "text": "RSS feed / JSON feed (footer only)",
    "whatYouThought": "The brief says it 'posts alerts', but I could not find a channel a normal person follows (Telegram, X or Discord). Usefulness next week depends on getting alerts pushed to me.",
    "fix": "Add a visible \"Get alerts\" block near the top with a Telegram or X channel, or at least prominent RSS and webhook links. Pair it with the pre-trade /check use case: \"Before you buy, paste the token here\"."
   }
  ],
  "missingQuestions": [
   "Why should a normal person care? What happens to someone holding this token after the pool is emptied (they cannot sell, the price goes to about zero)?",
   "Was the remover the same wallet that created the token's pool? (The answer is in the data as e51, but it is never stated up top.)",
   "Has the agent ever caught a removal live, and how many minutes after it happened? The latency is n/a and all 52 alerts are backfilled.",
   "Is it actually running unattended? Both recorded runs say 'started by hand (dispatch)', and 10 of 12 slots were missed.",
   "Where do I subscribe to get these alerts pushed to me (Telegram, X, Discord, webhook)?",
   "What did the token's price do before and after the removal, in one number?",
   "What does 'liquidity', 'pool', 'SOL side' or 'PumpSwap' mean? There is no glossary or hover definition for newcomers.",
   "How many of the 52 alerts were the creator pulling their own pool, versus ordinary LPs leaving?",
   "Which run or transaction anchors on Solana? The wallet is not funded, so nothing on-chain is shown yet.",
   "What is the 3-minute demo path? There is no 'start here' or guided tour for a judge."
  ],
  "whatWorked": [
   "The hero alert card is excellent data storytelling for anyone who knows the domain. One giant number (>99.9%), one sentence and a cliff-shaped line give an instant gut read.",
   "'Verify in your browser' really works. It re-hashed 7 stored bodies, re-read 34 values and checked 8 computations, and the dashed line turned solid. That is a memorable, demo-able trust moment.",
   "Every number opens a receipt with the exact CoinGecko endpoint, JSON pointer, fetch time and body sha256. It is the strongest 'grounded in data' showing I would expect from 40 entries.",
   "The 'CoinGecko and the chain, side by side' table makes the two-source verification concrete and easy to scan.",
   "The 24-hour pool hairline chart (43 of 107 pools tripped) is a distinctive, shareable visual of how common this is.",
   "/limits is the clearest plain-language page on the site. It is honest about scope, schedule, missed slots and RPC limits, which builds expert respect.",
   "/sources maps each UI element to a CoinGecko endpoint and call count. That directly scores the 'CoinGecko data at work' criterion.",
   "/check offers a pre-trade guard for people, bots (JSON API) and a Solana Action/Blink. This is real 'use it next week' utility, and the API and actions.json both return 200.",
   "The LLM narration runs under a number lock, with template and narrated versions side by side. It is a thoughtful answer to whether you can trust an AI-written alert.",
   "Responsible framing is used throughout ('not proof of wrongdoing', 'addresses are not people').",
   "The mobile layout holds up at 375px, with readable type and no horizontal scroll."
  ]
 }
]
```
