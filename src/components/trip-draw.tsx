/**
 * The newest catch's line, drawn on first view (docs/DESIGN.md section 6). Pure render, no hooks: the server
 * renders the line in its final, recorded geometry (correct without JavaScript, nothing shifts). A few hundred
 * bytes of inline script (<TripDrawStart>) then decide, before first paint, whether to play the drawing now (the
 * line is in view), wait until it scrolls into view, or do nothing (reduced motion, no IntersectionObserver).
 *
 * The pieces come from `tripDrawPlan`, which is `stepGeometry` cut where it moves: the line sweeps in taut from
 * the left, then at the removal it trips (the part after the removal drops to the share of the pot that was
 * left), the severity flag appears at the removal and the end cap lands with the line. Only transform and
 * opacity animate (globals.css `.trip-*`); the drawing never moves anything around it.
 */
import { SeverityGlyph } from "./severity-badge";
import { VB_W, type TripEvent, type TripDrawPlan } from "./tripline-geometry";

/**
 * The moment's stroke: heavier than the static recorded line (2 px, "7 5") so it reads at a glance, and still
 * clearly dashed (recorded, not yet verified by you): round caps add the stroke width to every dash, so "9 5" at
 * 2.5 px leaves a 2.5 px gap, where "8 4" would leave 1.5 px and read as solid.
 */
const WEIGHT = 2.5;
const DASH = "9 5";
/** One dash period in px (non-scaling stroke), for the start script's dash phase. */
export const DASH_PERIOD = 14;

export function TriplineDraw({
  plan,
  event,
  height,
  className = "",
}: {
  plan: TripDrawPlan;
  event: TripEvent;
  height: number;
  className?: string;
}) {
  const colour = event.backfilled ? "var(--c-muted)" : "var(--c-ink)";
  // `dashAt`: where the piece starts along the line (viewBox x); the start script sets its dash phase from it, so
  // the taut line reads as one wire before the trip (no restart of the dashes at the cut).
  const path = (d: string, dashAt?: number) => (
    <svg viewBox={`0 0 ${VB_W} ${height}`} preserveAspectRatio="none" className="absolute inset-0 h-full w-full overflow-visible" aria-hidden="true">
      <path d={d} className="tl-stroke" stroke={colour} strokeWidth={WEIGHT} strokeDasharray={DASH} data-dash-at={dashAt} suppressHydrationWarning />
    </svg>
  );
  const lift = { ["--trip-lift" as string]: `${plan.liftPct}%` };
  return (
    <div className={`relative w-full ${className}`} style={{ height }} data-trip-line="">
      {/* The sweep: a window slides in from the left while its content counter-moves, so the drawing stays put. */}
      <div className="trip-reveal absolute inset-0 overflow-hidden" aria-hidden="true">
        <div className="trip-reveal-inner absolute inset-0">
          <div className="trip-tremble absolute inset-0">{path(plan.taut)}</div>
          <div className="trip-kink absolute inset-0" style={{ transformOrigin: `${plan.xPct}% ${plan.startYPct}%` }}>
            {path(plan.kink, plan.x)}
          </div>
          <div className="trip-fall absolute inset-0" style={lift} data-lift={plan.liftPct} suppressHydrationWarning>
            {path(plan.rest, plan.x2)}
          </div>
        </div>
      </div>
      {event.severity ? (
        <span className="trip-flag pointer-events-none absolute -translate-x-1/2" style={{ left: `${plan.xPct}%`, top: -2 }} aria-hidden="true">
          <span className="trip-tremble block">
            <SeverityGlyph severity={event.severity} size={11} />
          </span>
        </span>
      ) : null}
      {/* End cap (ring: checked on Solana by the agent), lowered with the line. */}
      <div className="trip-fall pointer-events-none absolute inset-0" style={lift} data-lift={plan.liftPct} suppressHydrationWarning aria-hidden="true">
        <span className="trip-cap absolute right-0 flex h-2.5 w-2.5 -translate-y-1/2 translate-x-1/2 items-center justify-center" style={{ top: `${plan.endYPct}%` }}>
          <span className={`block h-2 w-2 rounded-pill border-[1.5px] bg-bg ${event.backfilled ? "border-muted" : "border-ink"}`} />
        </span>
      </div>
    </div>
  );
}

/**
 * Runs during parsing, before first paint. It first sets each cut piece's dash phase from the drawn width (so the
 * dashes run on across the cuts) and then decides how the drawing inside `#targetId` starts:
 *  - reduced motion, or no IntersectionObserver: nothing more (the final drawing is already there);
 *  - the line is in view: paint the start pose, play from the next frames, and the headline settles with the trip
 *    (`data-draw-from="load"`);
 *  - otherwise: hold the start pose (below the fold) and play once 60% of the line is visible.
 * The lift before the trip is rounded to whole pixels so the raised part of the line stays crisp. The script only
 * sets attributes and custom properties; CSS does the rest, so a click or scroll mid-way is never blocked.
 */
export function TripDrawStart({ targetId }: { targetId: string }) {
  const id = JSON.stringify(targetId);
  const js =
    `(function(){var e=document.getElementById(${id});if(!e)return;var l=e.querySelector("[data-trip-line]");if(!l)return;` +
    `var r=l.getBoundingClientRect(),i,s=l.querySelectorAll("[data-dash-at]"),f=l.querySelectorAll("[data-lift]");` +
    `for(i=0;i<s.length;i++)s[i].style.strokeDashoffset=((r.width*s[i].getAttribute("data-dash-at"))/${VB_W})%${DASH_PERIOD};` +
    `if(!window.matchMedia||matchMedia("(prefers-reduced-motion: reduce)").matches||!("IntersectionObserver"in window)||!window.requestAnimationFrame)return;` +
    `for(i=0;i<f.length;i++)f[i].style.setProperty("--trip-lift",Math.round((f[i].getAttribute("data-lift")*r.height)/100)+"px");` +
    `var q=window.requestAnimationFrame;function go(){e.setAttribute("data-draw","play")}` +
    // In view: the start pose is painted first (headline included) and the drawing plays from the next frames,
    // so no part of the sweep runs before the reader can see it.
    `if(r.bottom>0&&r.top<innerHeight*0.92){e.setAttribute("data-draw-from","load");e.setAttribute("data-draw","wait");q(function(){q(go)});return}` +
    `e.setAttribute("data-draw-from","view");e.setAttribute("data-draw","wait");` +
    `var o=new IntersectionObserver(function(x){for(var j=0;j<x.length;j++)if(x[j].isIntersecting){o.disconnect();go()}},{threshold:0.6});o.observe(l)})()`;
  return <script dangerouslySetInnerHTML={{ __html: js }} />;
}
