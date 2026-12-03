import { ImageResponse } from "next/og";
import { stepGeometry } from "@/components/tripline-geometry";
import { alertView, DEX_LABEL } from "@/lib/alert-view";
import { getAlert, isSig } from "@/lib/data";
import { display } from "@/lib/receipts";
import { cleanUntrusted } from "@/lib/text";

/*
 * Share card for one alert: the tripped line, the share removed (from the evidence row), the pool name as plain
 * text (cleaned, truncated), confirmed on Solana, and the attribution. Light palette (docs/DESIGN.md section 5).
 */
export const alt = "A Tripwire alert: the share of a Solana pool's quote side withdrawn in one transaction, confirmed on Solana";
export const size = { width: 1200, height: 630 };
export const contentType = "image/png";

const C = { bg: "#F2F1EC", surface: "#FBFAF7", ink: "#16181B", muted: "#565A60", line: "#D8D5CD", signal: "#B13A0A", warning: "#875600", notice: "#2B5A86", verified: "#1C6A44" };
/** Printable ASCII and Latin-1/Extended-A: the default image font's coverage. */
const LATIN_ONLY = /[^\u0020-\u007e\u00a0-\u017f]/g;
const SEV = { NOTICE: C.notice, WARNING: C.warning, CRITICAL: C.signal } as const;

export default async function Image({ params }: { params: Promise<{ sig: string }> }) {
  const { sig } = await params;
  const a = isSig(sig) ? await getAlert(sig).catch(() => null) : null;
  if (!a) {
    return new ImageResponse(
      (
        <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", justifyContent: "center", padding: 72, background: C.bg, color: C.ink, fontSize: 56, fontWeight: 700 }}>
          <div style={{ display: "flex", fontSize: 28, letterSpacing: 6, color: C.muted }}>TRIPWIRE</div>
          <div style={{ display: "flex", marginTop: 24 }}>No alert for this transaction</div>
        </div>
      ),
      size,
    );
  }
  const v = alertView(a);
  const W = 1056;
  const H = 150;
  const span = Math.max(60 * 60_000, 2 * 3_600_000);
  const w = { fromMs: v.eventMs - span * 0.55, toMs: v.eventMs + span * 0.45 };
  const g = stepGeometry([v.event], w, H, { top: 10, bottom: 10 }, W);
  const share = v.share ? display(v.share) : "n/a";
  const amount = v.quoteRemoved ? display(v.quoteRemoved) : null;
  const usd = v.quoteRemovedUsd ? display(v.quoteRemovedUsd) : null;
  // Untrusted text, and the image font covers Latin only: anything else becomes "?" (no runtime font fetch).
  const name = cleanUntrusted(v.poolName, 36).replace(LATIN_ONLY, "?") || "(no name)";
  const sev = SEV[a.severity];
  return new ImageResponse(
    (
      <div style={{ width: "100%", height: "100%", display: "flex", flexDirection: "column", padding: "56px 72px", background: C.bg, color: C.ink }}>
        <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center", fontSize: 26 }}>
          <div style={{ display: "flex", letterSpacing: 6, fontWeight: 700 }}>TRIPWIRE</div>
          <div style={{ display: "flex", alignItems: "center", color: sev, fontWeight: 700, letterSpacing: 2 }}>
            <svg width="26" height="26" viewBox="0 0 12 12" style={{ marginRight: 10 }}>
              <path d="M6 1.6 L10.8 10.4 L1.2 10.4 Z" fill={a.severity === "NOTICE" ? "none" : sev} stroke={sev} strokeWidth="1.2" />
            </svg>
            {a.severity}
          </div>
        </div>
        <div style={{ display: "flex", alignItems: "baseline", marginTop: 40 }}>
          <div style={{ display: "flex", fontSize: 132, fontWeight: 800, letterSpacing: -4, lineHeight: 1 }}>{share}</div>
          <div style={{ display: "flex", flexDirection: "column", marginLeft: 28, fontSize: 34, fontWeight: 600, lineHeight: 1.2 }}>
            <div style={{ display: "flex" }}>of the pool&rsquo;s {a.pool.quoteSymbol}</div>
            <div style={{ display: "flex" }}>withdrawn in one transaction</div>
          </div>
        </div>
        <div style={{ display: "flex", marginTop: 18, fontSize: 30, color: C.muted }}>
          {name} · {DEX_LABEL[a.pool.dex]}
          {amount ? ` · ${amount}` : ""}
          {usd ? ` (${usd})` : ""}
        </div>
        <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`} style={{ marginTop: 30 }}>
          <path d={g.d} fill="none" stroke={C.ink} strokeWidth="5" strokeDasharray="18 12" strokeLinejoin="round" />
          <circle cx={W - 4} cy={(g.endYPct / 100) * H} r="7" fill={C.bg} stroke={C.ink} strokeWidth="4" />
        </svg>
        <div style={{ display: "flex", justifyContent: "space-between", marginTop: "auto", fontSize: 24, color: C.muted }}>
          <div style={{ display: "flex", alignItems: "center", color: C.verified, fontWeight: 700 }}>
            <svg width="24" height="24" viewBox="0 0 14 14" style={{ marginRight: 10 }}>
              <path d="M2.5 7.5 L5.6 10.5 L11.5 3.5" fill="none" stroke={C.verified} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            </svg>
            Confirmed on Solana · every number has a receipt
          </div>
          <div style={{ display: "flex" }}>Data by CoinGecko API</div>
        </div>
      </div>
    ),
    size,
  );
}
