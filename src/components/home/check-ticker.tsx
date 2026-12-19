"use client";

/**
 * The checks strip: the latest scheduled 15-minute checks, newest first, and the time left to the next scheduled
 * slot. The server renders it from index/runs.json; every number is the run's own (the slot links to the run page,
 * where each one has its receipt). In the browser it only:
 *  - counts down to the next scheduled slot (a schedule, not a promise: GitHub may start a run late);
 *  - once a slot has passed with no run on the page, reads chain/head.json from the public data branch (at most
 *    once a minute, visible tab only) and, when the head names a newer run, that run's file (or the run index when
 *    more than one slot may be new). Nothing is shown that the data branch does not say.
 * Motion means "a newer check was recorded while you were here": the new tile slides in from the left and the others
 * move over by one (FLIP, transform only); a tile that changes state (due → OK) crossfades in place. When the page
 * itself is older than a slot (a cached copy), the first look runs at once and the strip is brought up to date
 * quietly, with no motion: that is catching up, not news, and it never competes with the line drawing in.
 * Reduced motion: a 120 ms crossfade, no travel. States and wording follow the heartbeat (docs/DESIGN.md 2.4).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { AnchorStatus, RunFile, SlotId } from "../../../agent/types";
import type { RunsIndex } from "../../../agent/act/index";
import {
  countdown,
  dueNote,
  lookPlan,
  mergeRuns,
  nextSlotAfter,
  recentChecks,
  runRefOf,
  runsForStrip,
  shouldLook,
  stripRun,
  stripRunFromFile,
  type CheckState,
  type CheckTile,
  type StripRun,
} from "@/lib/check-strip";
import { runHref } from "@/lib/run-slot";
import { TICKER, EASE_OUT } from "@/lib/motion";

const STATE: Record<CheckState, { word: string; cls: string }> = {
  ok: { word: "OK", cls: "text-ink" },
  degraded: { word: "Degraded", cls: "text-warning" },
  failed: { word: "Failed", cls: "text-fault" },
  due: { word: "Due", cls: "text-muted" },
  missed: { word: "Missed", cls: "text-fault" },
};

/** The heartbeat's tick for the state, small (shape + word + colour, never colour alone). */
function StateGlyph({ state }: { state: CheckState }) {
  return (
    <svg width="6" height="13" viewBox="0 0 6 13" aria-hidden="true" className="shrink-0">
      {state === "ok" ? <rect x="1" y="0.5" width="4" height="12" fill="currentColor" /> : null}
      {state === "degraded" ? (
        <>
          <rect x="1" y="0.5" width="4" height="5" fill="currentColor" />
          <rect x="1" y="7.5" width="4" height="5" fill="currentColor" />
        </>
      ) : null}
      {state === "failed" ? <rect x="1" y="8.5" width="4" height="4" fill="currentColor" /> : null}
      {/* Missed and due are both an empty slot (dashed outline); the colour and the word tell them apart. */}
      {state === "missed" || state === "due" ? (
        <rect x="1.5" y="1" width="3" height="11" fill="none" stroke="currentColor" strokeWidth="1" strokeDasharray="2 1.5" />
      ) : null}
    </svg>
  );
}

const STAMP: Record<AnchorStatus, { word: string; cls: string }> = {
  anchored: { word: "Stamped", cls: "text-verified" },
  pending: { word: "Stamp pending", cls: "text-muted" },
  failed: { word: "Stamp failed", cls: "text-fault" },
  "not-configured": { word: "Not stamped", cls: "text-muted" },
};

/** The run's anchor status as its file states it (the memo transaction is on the run page). */
function Stamp({ run }: { run: StripRun }) {
  const anchored = run.anchor === "anchored" && !!run.memoSig;
  const s = anchored ? STAMP.anchored : run.anchor === "anchored" ? STAMP["not-configured"] : STAMP[run.anchor];
  return (
    <span className={`face inline-flex items-center gap-1 ${s.cls} ${anchored ? "font-semibold" : ""}`}>
      <svg width="7" height="7" viewBox="0 0 7 7" aria-hidden="true" className="shrink-0">
        {anchored ? <rect x="1" y="1" width="5" height="5" fill="currentColor" /> : null}
        {run.anchor === "pending" || run.anchor === "failed" ? <rect x="1.5" y="1.5" width="4" height="4" fill="none" stroke="currentColor" strokeWidth="1" /> : null}
      </svg>
      {s.word}
    </span>
  );
}

/** Slot time (a link to the run page when there is a run: the tile's one tab stop) and the state. */
function SlotHead({ t }: { t: CheckTile }) {
  const s = STATE[t.state];
  const time = t.slot.slice(11);
  return (
    <>
      {t.run ? (
        <a href={runHref(t.slot)} className="ledger link text-small font-medium" aria-label={`The ${time} UTC check, with a receipt for every number`}>
          {time}
        </a>
      ) : (
        <span className="ledger text-small font-medium text-muted">{time}</span>
      )}
      <span className={`face inline-flex items-center gap-1 text-caption font-semibold ${s.cls}`}>
        <StateGlyph state={t.state} />
        {s.word}
        {t.late ? (
          <>
            <span className="sr-only-text">, started</span>
            <span className="font-normal text-muted"> late</span>
          </>
        ) : null}
      </span>
    </>
  );
}

function TileBody({ t, nowMs }: { t: CheckTile; nowMs: number }) {
  const r = t.run;
  return (
    <>
      <span className="flex flex-wrap items-center justify-between gap-x-2 gap-y-0.5">
        <SlotHead t={t} />
      </span>
      {r ? (
        <>
          <span className="ledger mt-1 block text-caption text-muted" title={`${r.scanned} read from CoinGecko + ${r.quiet} unchanged on Solana, of ${r.universe} watched`}>
            {r.scanned + r.quiet}/{r.universe} checked
          </span>
          <span className="ledger block text-caption">
            {r.alerts} {r.alerts === 1 ? "alert" : "alerts"}
          </span>
          <span className="mt-0.5 block text-caption">
            <Stamp run={r} />
          </span>
        </>
      ) : (
        <>
          <span className="face mt-1 block text-caption text-muted">{t.state === "due" ? "No record yet" : "No run file"}</span>
          <span className="face block text-caption text-muted">{t.state === "due" ? dueNote(t.atMs, nowMs) : "not checked"}</span>
          <span className="mt-0.5 block text-caption" aria-hidden="true">
            &nbsp;
          </span>
        </>
      )}
    </>
  );
}

const reduced = () => typeof window !== "undefined" && !!window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

async function getJson<T>(url: string): Promise<T | null> {
  try {
    const res = await fetch(url, { cache: "no-store" });
    return res.ok ? ((await res.json()) as T) : null;
  } catch {
    return null;
  }
}

const SLOT_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/;

/**
 * Reads chain/head.json and, when it names a newer run, what is needed to show it. Returns the runs to show (the
 * page's plus the newer ones), or null when there is nothing newer or the data could not be read.
 */
async function readNewer(dataBase: string, before: StripRun[], atMs: number): Promise<StripRun[] | null> {
  const head = await getJson<{ slot?: string }>(`${dataBase}/chain/head.json`);
  if (!head?.slot || !SLOT_RE.test(head.slot)) return null;
  const plan = lookPlan(before, head.slot);
  if (plan === "none") return null;
  const more: StripRun[] = [];
  if (plan === "index") {
    const idx = await getJson<RunsIndex>(`${dataBase}/index/runs.json`);
    if (!Array.isArray(idx?.runs)) return null;
    for (const e of idx.runs) if (e && SLOT_RE.test(e.slot)) more.push(stripRun(e));
  }
  if (!more.some((r) => r.slot === head.slot)) {
    const file = await getJson<RunFile>(`${dataBase}/${runRefOf(head.slot)}`);
    if (file?.slot === head.slot && file.pools) more.push(stripRunFromFile(file));
    else if (plan === "run") return null; // the head's run file is not readable yet: look again next minute
  }
  return runsForStrip(mergeRuns(before, more), atMs);
}

/** A one-second clock for the countdown. The server snapshot is null, so hydration matches the server's HTML. */
const subscribeClock = (tick: () => void) => {
  const id = window.setInterval(tick, 1000);
  return () => window.clearInterval(id);
};
const clientNow = () => Math.floor(Date.now() / 1000) * 1000;
const serverNow = () => null;
const noClock = () => () => {};

const word = (r: StripRun) => STATE[r.status === "OK" ? "ok" : r.status === "DEGRADED" ? "degraded" : "failed"].word;
const stateMap = (tiles: CheckTile[]) => new Map(tiles.map((t) => [t.slot, t.state]));
/** How long the first look may hold the server's tiles before the strip shows what the clock says. */
const FIRST_LOOK_CAP_MS = 2000;

export function CheckTicker({
  dataBase,
  runs: initialRuns,
  since,
  renderedAtMs,
  count = 6,
  className = "",
  archivedAtMs,
}: {
  /** Set on the static archive: the clock stays at this moment, nothing is fetched and no countdown is shown. */
  archivedAtMs?: number;
  dataBase: string;
  runs: StripRun[];
  since: SlotId | null;
  renderedAtMs: number;
  count?: number;
  className?: string;
}) {
  const [runs, setRuns] = useState(initialRuns);
  const [dataAsOf, setDataAsOf] = useState(renderedAtMs);
  const [news, setNews] = useState("");
  const now = useSyncExternalStore(
    archivedAtMs ? noClock : subscribeClock,
    archivedAtMs ? () => archivedAtMs : clientNow,
    archivedAtMs ? () => archivedAtMs : serverNow,
  );
  // Until the first look has settled, the strip is exactly what the server drew (hydration, and a stale copy).
  const [settled, setSettled] = useState(false);
  // The tiles the reader has already seen: only tiles that differ from these move (entrance, state change).
  const [seen, setSeen] = useState(() => stateMap(recentChecks(initialRuns, renderedAtMs, renderedAtMs, since, count)));
  const clock = settled && now !== null ? now : renderedAtMs;
  const tiles = useMemo(() => recentChecks(runs, clock, dataAsOf, since, count), [runs, clock, dataAsOf, since, count]);
  const next = nextSlotAfter(now ?? renderedAtMs);
  const quietUntil = useRef(0);

  /** Brings the strip up to date without motion (catching up with a page older than a slot, not news). */
  const settleQuietly = (rs: StripRun[], asOf: number) => {
    const at = Date.now();
    quietUntil.current = at + 1000;
    setRuns(rs);
    setDataAsOf(asOf);
    setSeen(stateMap(recentChecks(rs, Math.floor(at / 1000) * 1000, asOf, since, count)));
    setSettled(true);
  };

  // First tick: when a slot has passed since the page was made with no run on it, look at once (no one-minute
  // gate) and hold the server's tiles until the answer comes (at most 2 s); either way, no motion.
  const lastLook = useRef<number | null>(null);
  const looking = useRef(false);
  const started = useRef(false);
  useEffect(() => {
    if (now === null || started.current) return;
    started.current = true;
    const before = runs;
    const need = shouldLook(before, now, null, true);
    let done = false;
    const cap = need
      ? window.setTimeout(() => {
          if (!done) settleQuietly(before, renderedAtMs);
        }, FIRST_LOOK_CAP_MS)
      : undefined;
    if (need) {
      looking.current = true;
      lastLook.current = now;
    }
    (need ? readNewer(dataBase, before, now) : Promise.resolve(null))
      .then((merged) => {
        done = true;
        window.clearTimeout(cap);
        settleQuietly(merged ?? before, merged ? now : renderedAtMs);
      })
      .finally(() => {
        looking.current = false;
      });
    // Runs once, on the first client tick.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [now]);

  // Afterwards: look for a newer run once a slot has passed with none on the page (at most once a minute, visible tab).
  useEffect(() => {
    if (now === null || !settled || looking.current) return;
    if (!shouldLook(runs, now, lastLook.current, document.visibilityState === "visible")) return;
    looking.current = true;
    lastLook.current = now;
    const startedAt = now;
    const before = runs;
    readNewer(dataBase, before, startedAt)
      .then((merged) => {
        if (!merged) return;
        const added = merged.filter((r) => !before.some((b) => b.slot === r.slot)).sort((a, b) => (a.slot < b.slot ? 1 : -1));
        setRuns(merged);
        setDataAsOf(startedAt);
        if (added[0]) setNews(`New check recorded: ${added[0].slot.slice(11)} UTC, ${word(added[0])}.`);
      })
      .finally(() => {
        looking.current = false;
      });
  }, [now, settled, runs, dataBase]);

  // FLIP: tiles that stay move over from where they were (transform only), only when the list of slots changes
  // while the reader is here (never while the strip is catching up quietly).
  const els = useRef(new Map<SlotId, HTMLLIElement>());
  const lefts = useRef(new Map<SlotId, number>());
  const order = tiles.map((t) => t.slot).join(",");
  useLayoutEffect(() => {
    const fresh = new Map<SlotId, number>();
    for (const [slot, el] of els.current) {
      const r = el.getBoundingClientRect();
      if (r.width > 0) fresh.set(slot, r.left);
    }
    if (!reduced() && Date.now() >= quietUntil.current) {
      for (const [slot, left] of fresh) {
        const was = lefts.current.get(slot);
        const el = els.current.get(slot);
        if (was === undefined || !el || Math.abs(was - left) < 1 || typeof el.animate !== "function") continue;
        el.animate([{ transform: `translateX(${was - left}px)` }, { transform: "none" }], { duration: TICKER.enter, easing: EASE_OUT });
      }
    }
    lefts.current = fresh;
  }, [order]);

  const motion = (t: CheckTile) => {
    const was = seen.get(t.slot);
    return { isNew: was === undefined, changed: was !== t.state };
  };

  return (
    <section aria-label="Scheduled checks" className={className}>
      <div className="overflow-hidden rounded-md border border-line bg-line lg:flex">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 bg-surface-2 px-3 py-2 sm:px-4 sm:py-2.5 lg:w-[15.5rem] lg:shrink-0 lg:flex-col lg:justify-center lg:gap-y-1">
          <p className="face text-caption text-muted">
            <span className="font-semibold uppercase tracking-[0.08em]">Scheduled checks</span> (UTC)
            <span className="sm:hidden">{archivedAtMs ? ", every 15\u00a0min until 19\u00a0Dec." : ", every 15\u00a0min, not real-time."}</span>
          </p>
          <p className="face text-caption text-muted max-sm:hidden">{archivedAtMs ? "Every 15\u00a0minutes, until 19\u00a0Dec." : "Every 15\u00a0minutes, not real-time."}</p>
          {/* Phones: the two newest checks in one line (the full tiles from 640 px). */}
          <ul className="flex gap-x-3 sm:hidden" aria-label="Latest checks">
            {tiles.slice(0, 2).map((t) => {
              const m = motion(t);
              return (
                <li key={t.slot} className="flex items-baseline gap-1.5">
                  <span key={t.state} className={`inline-flex items-baseline gap-1.5 ${m.changed ? "tick-change" : ""}`}>
                    <SlotHead t={t} />
                  </span>
                </li>
              );
            })}
          </ul>
          {/* Server HTML (and no-JS) shows "--:--" in the countdown's place: same width in the mono face, nothing shifts. */}
          {archivedAtMs ? (
            <p className="face text-small">
              <span className="font-medium">Stopped.</span> <span className="text-muted">No checks after 07:52, 19&nbsp;Dec.</span>
            </p>
          ) : (
            <p className="face text-small">
              <span className="max-sm:hidden">Next scheduled</span>
              <span className="sm:hidden">Next</span> <span className="ledger font-medium">{next.slot.slice(11)}</span>
              <span className="lg:hidden"> · </span>
              <span className="ledger text-muted lg:block">in {now === null ? "--:--" : countdown(next.atMs - now)}</span>
            </p>
          )}
        </div>
        <ol className="grid flex-1 grid-cols-6 gap-px border-line max-sm:hidden sm:border-t lg:border-t-0 lg:border-l">
          {tiles.map((t) => {
            const m = motion(t);
            return (
              <li
                key={t.slot}
                ref={(el) => {
                  if (el) els.current.set(t.slot, el);
                  else els.current.delete(t.slot);
                }}
                className={`min-w-0 bg-surface px-3 py-2.5 ${m.isNew ? "tick-enter" : ""}`}
              >
                <span key={t.state} className={`block ${m.changed ? "tick-change" : ""}`}>
                  <TileBody t={t} nowMs={clock} />
                </span>
              </li>
            );
          })}
        </ol>
      </div>
      <p className="sr-only-text" role="status" aria-live="polite">
        {news}
      </p>
    </section>
  );
}
