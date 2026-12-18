import { ImageResponse } from "next/og";
import { cacheLife } from "next/cache";
import { listAlerts } from "@/lib/data";
import { ogFonts } from "@/lib/og-fonts";
import { CARD_DATA_TIMEOUT_MS, homeCardModel, withTimeout, type HomeCardInput } from "@/lib/share-card";
import { ATTRIBUTION, CANONICAL_SITE_URL } from "@/lib/site";

/*
 * Share card for the site (every page without its own card inherits it; /alert/[sig] keeps its own).
 * One idea: money leaving a new coin trips the line. Dark palette of docs/DESIGN.md section 5, Archivo for the
 * product voice, Martian Mono for the one number. The number is the alerts on record (index/alerts.json, the count
 * the home page shows), with the UTC day it was read; without a complete listing the card carries no number.
 */
export const alt =
  "Tripwire share card: a dashed line steps down where money is pulled from a new Solana coin, an orange flag planted where it drops, the headline “Money leaves a coin. The line trips.”, and the count of withdrawals on record with the date it was read (without data: “New Solana coins, checked every 15 min.”).";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

/** Dark tokens (globals.css, prefers-color-scheme: dark). Contrast on bg (WCAG): ink 15.6, muted 7.7, signal 8.1. */
const C = { bg: "#111214", ink: "#ECEAE4", muted: "#A3A6AB", signal: "#FF8B50" };
const HOST = new URL(CANONICAL_SITE_URL).host;

/** Alerts on record, read at most once an hour; a failed read is retried after five minutes. */
async function homeCardInput(): Promise<HomeCardInput | null> {
  "use cache";
  try {
    const r = await withTimeout(listAlerts(), CARD_DATA_TIMEOUT_MS);
    cacheLife({ stale: 3600, revalidate: 3600, expire: 86_400 });
    return { alerts: r.items.length, source: r.source, readAtMs: Date.now() };
  } catch {
    cacheLife({ stale: 60, revalidate: 300, expire: 3600 });
    return null;
  }
}

/* The tripline, full bleed: taut on the left, one trip, lower on the right. Long dashes = recorded by the agent. */
const LINE_Y = 372;
const DROP = 78;
const STEP_X = 820;
const SLANT = 16;
/* The flag: a pennant on a pole planted in the kink's top corner, flying toward the drop; a soft glow behind it. */
const POLE_TOP = LINE_Y - 104;
const FLAG_W = 78;
const FLAG_H = 54;
const GLOW_R = 170;

export default async function Image() {
  const [input, fonts] = await Promise.all([homeCardInput(), ogFonts()]);
  const m = homeCardModel(input);
  const lineD = `M-20 ${LINE_Y} L${STEP_X} ${LINE_Y} L${STEP_X + SLANT} ${LINE_Y + DROP} L1220 ${LINE_Y + DROP}`;
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", position: "relative", background: C.bg, color: C.ink, fontFamily: "Archivo", padding: "62px 72px 60px" }}>
        <div
          style={{
            display: "flex",
            position: "absolute",
            left: STEP_X + 24 - GLOW_R,
            top: POLE_TOP + FLAG_H / 2 - GLOW_R,
            width: GLOW_R * 2,
            height: GLOW_R * 2,
            backgroundImage: "radial-gradient(circle, rgba(255,139,80,0.16) 0%, rgba(255,139,80,0) 70%)",
          }}
        />
        <svg width="1200" height="630" viewBox="0 0 1200 630" style={{ position: "absolute", left: 0, top: 0 }}>
          <path d={lineD} fill="none" stroke={C.ink} strokeWidth="7" strokeDasharray="34 16" strokeLinejoin="round" />
          {/* The flag planted on the trip (severity is a flag on the kink, never the kink itself). */}
          <path d={`M${STEP_X} ${LINE_Y} L${STEP_X} ${POLE_TOP}`} stroke={C.signal} strokeWidth="5" strokeLinecap="round" />
          <path d={`M${STEP_X} ${POLE_TOP} L${STEP_X + FLAG_W} ${POLE_TOP + FLAG_H / 2} L${STEP_X} ${POLE_TOP + FLAG_H} Z`} fill={C.signal} />
        </svg>

        <div style={{ display: "flex", alignItems: "center" }}>
          <svg width="62" height="29" viewBox="0 0 30 14">
            <path d="M1 4 H15 L17.5 11 H29" fill="none" stroke={C.ink} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M20.5 1 L23.6 6.4 L17.4 6.4 Z" fill={C.signal} />
          </svg>
          <div style={{ display: "flex", marginLeft: 16, fontSize: 36, fontWeight: 800, letterSpacing: -0.5 }}>Tripwire</div>
          <div style={{ display: "flex", marginLeft: "auto", fontSize: 22, fontWeight: 600, color: C.muted }}>{ATTRIBUTION}</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", marginTop: 30, fontSize: 100, fontWeight: 800, lineHeight: 0.98, letterSpacing: -3.5 }}>
          <div style={{ display: "flex" }}>Money leaves a coin.</div>
          <div style={{ display: "flex" }}>The line trips.</div>
        </div>

        <div style={{ display: "flex", flexDirection: "column", marginTop: "auto" }}>
          {m.kind === "live" ? (
            <div style={{ display: "flex", alignItems: "center" }}>
              <div style={{ display: "flex", fontFamily: "Martian Mono", fontWeight: 600, fontSize: 80, lineHeight: 1, letterSpacing: -3, color: C.signal }}>{m.count}</div>
              <div style={{ display: "flex", flexDirection: "column", marginLeft: 26, lineHeight: 1.25 }}>
                <div style={{ display: "flex", fontSize: 30, fontWeight: 800, color: C.ink }}>{m.noun} on record</div>
                <div style={{ display: "flex", fontSize: 24, fontWeight: 600, color: C.muted }}>
                  as of {m.asOf} · {HOST}
                </div>
              </div>
            </div>
          ) : (
            <div style={{ display: "flex", flexDirection: "column", lineHeight: 1.25 }}>
              <div style={{ display: "flex", alignItems: "center", fontSize: 30, fontWeight: 800, color: C.ink }}>
                <div style={{ display: "flex", width: 14, height: 14, borderRadius: 7, marginRight: 14, background: C.signal }} />
                New Solana coins, checked every 15 min.
              </div>
              <div style={{ display: "flex", fontSize: 24, fontWeight: 600, color: C.muted }}>Not real-time · {HOST}</div>
            </div>
          )}
        </div>
      </div>
    ),
    { ...size, fonts },
  );
}
