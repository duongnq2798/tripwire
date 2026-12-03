/**
 * The Action's picture (SVG, 1:1). It is data, not decoration: one tripline per pool over the last 24 hours,
 * stepping down at each verified removal by the share of the quote vault that left (same geometry as the site).
 *  - ?mint=…: the pools of that token (up to six).
 *  - no mint: the six pools with the most recent alerts.
 * No numbers and no untrusted text (pool names) are drawn: numbers live in the inline answer and its evidence,
 * where each has a receipt. Fixed light palette (an image cannot follow the reader's theme).
 */
import { ACTION_HEADERS } from "@/lib/actions";
import { checkMint, mintProblem } from "@/lib/check";
import { listAlerts } from "@/lib/data";
import { stepGeometry, type TripEvent } from "@/components/tripline-geometry";
import type { Severity } from "../../../../../../agent/types";

const C = {
  bg: "#F2F1EC",
  surface: "#FBFAF7",
  ink: "#16181B",
  muted: "#565A60",
  line: "#D8D5CD",
  hair: "#B9B6AE",
  signal: "#B13A0A",
  warning: "#875600",
  notice: "#2B5A86",
};
const SEV: Record<Severity, string> = { NOTICE: C.notice, WARNING: C.warning, CRITICAL: C.signal };
const DAY = 86_400_000;
const SIZE = 600;
const PAD = 44;
const W = SIZE - PAD * 2;

interface Line {
  events: TripEvent[];
  pending: boolean;
}

function triangle(x: number, y: number, sev: Severity): string {
  const c = SEV[sev];
  const p = `M${x} ${y - 7} L${x + 6.5} ${y + 5} L${x - 6.5} ${y + 5} Z`;
  if (sev === "NOTICE") return `<path d="${p}" fill="${C.surface}" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`;
  if (sev === "WARNING")
    return `<path d="M${x} ${y - 7} L${x + 6.5} ${y + 5} L${x} ${y + 5} Z" fill="${c}"/><path d="${p}" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`;
  return `<path d="${p}" fill="${c}" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`;
}

function svg(lines: Line[], headline: [string, string], nowMs: number): string {
  const w = { fromMs: nowMs - DAY, toMs: nowMs };
  const top = 236;
  const bottom = 504;
  const n = Math.max(1, lines.length);
  const rowH = Math.min(84, (bottom - top) / n);
  const parts: string[] = [];
  const start = top + Math.max(0, (bottom - top - n * rowH) / 2);
  lines.forEach((l, i) => {
    const y0 = start + i * rowH;
    const g = stepGeometry(l.events, w, rowH - 10, { top: 4, bottom: 4 }, W);
    const tripped = l.events.length > 0;
    parts.push(
      `<g transform="translate(${PAD} ${y0})"><path d="${g.d}" fill="none" stroke="${tripped ? C.ink : C.hair}" stroke-width="${tripped ? 3 : 2}" stroke-dasharray="${tripped ? "10 7" : l.pending ? "2 7" : "0"}" stroke-linecap="round" stroke-linejoin="round"/>` +
        g.marks
          .map((m) => (m.event.severity ? triangle((m.xPct / 100) * W, -2, m.event.severity) : ""))
          .join("") +
        `<circle cx="${W}" cy="${(g.endYPct / 100) * (rowH - 10)}" r="5" fill="${C.surface}" stroke="${tripped ? C.ink : C.hair}" stroke-width="2"/></g>`,
    );
  });
  if (lines.length === 0) {
    const y = (top + bottom) / 2;
    parts.push(`<line x1="${PAD}" x2="${SIZE - PAD}" y1="${y}" y2="${y}" stroke="${C.hair}" stroke-width="2"/>`);
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${SIZE}" height="${SIZE}" viewBox="0 0 ${SIZE} ${SIZE}">
<rect width="${SIZE}" height="${SIZE}" fill="${C.bg}"/>
<rect x="0.5" y="0.5" width="${SIZE - 1}" height="${SIZE - 1}" fill="none" stroke="${C.line}"/>
<g font-family="Archivo, 'Arial Narrow', Helvetica, Arial, sans-serif" fill="${C.ink}">
<path d="M${PAD} 66 H${PAD + 34} L${PAD + 42} 76 L${PAD + 50} 66 H${PAD + 62}" fill="none" stroke="${C.signal}" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>
<text x="${PAD + 74}" y="74" font-size="22" font-weight="700" letter-spacing="1.5">TRIPWIRE</text>
<text x="${PAD}" y="140" font-size="40" font-weight="700" letter-spacing="-0.5">${headline[0]}</text>
<text x="${PAD}" y="188" font-size="40" font-weight="700" letter-spacing="-0.5">${headline[1]}</text>
</g>
${parts.join("\n")}
<g font-family="ui-monospace, Menlo, Consolas, monospace" font-size="15" fill="${C.muted}">
<text x="${PAD}" y="${SIZE - 44}">24 h ago</text>
<text x="${SIZE - PAD}" y="${SIZE - 44}" text-anchor="end">now</text>
<text x="${PAD}" y="${SIZE - 20}">Read-only · nothing to sign</text>
<text x="${SIZE - PAD}" y="${SIZE - 20}" text-anchor="end">Data by CoinGecko API</text>
</g>
</svg>`;
}

export async function GET(req: Request) {
  const nowMs = Date.now();
  const mint = (new URL(req.url).searchParams.get("mint") ?? "").trim();
  let lines: Line[] = [];
  let headline: [string, string] = ["Has liquidity left", "this token’s pools?"];
  try {
    if (mint && !mintProblem(mint)) {
      const d = await checkMint(mint, nowMs);
      headline = ["Liquidity removals,", d.watched ? "last 24 hours" : "not watched"];
      lines = d.pools.slice(0, 6).map((p) => {
        const rs = d.removals.filter((r) => r.pool === p.address);
        return {
          pending: rs.some((r) => r.status === "pending"),
          events: rs
            .filter((r) => r.status === "verified")
            .map((r) => ({ id: r.sig, atMs: Date.parse(r.at), sharePct: r.sharePct, kind: "remove" as const, severity: r.severity, backfilled: r.backfilled })),
        };
      });
    } else {
      const alerts = await listAlerts();
      const byPool = new Map<string, TripEvent[]>();
      for (const a of alerts.items) {
        const t = Date.parse(a.eventAt);
        if (t < nowMs - DAY || t > nowMs) continue;
        if (!byPool.has(a.pool) && byPool.size >= 6) continue;
        const l = byPool.get(a.pool) ?? [];
        l.push({ id: a.id, atMs: t, sharePct: a.sharePct, kind: "remove", severity: a.severity, backfilled: a.backfilled });
        byPool.set(a.pool, l);
      }
      lines = [...byPool.values()].map((events) => ({ events, pending: false }));
    }
  } catch {
    lines = [];
  }
  const headers = new Headers(ACTION_HEADERS);
  headers.set("content-type", "image/svg+xml; charset=utf-8");
  headers.set("cache-control", "public, max-age=60, s-maxage=60");
  headers.set("x-content-type-options", "nosniff");
  headers.set("content-security-policy", "default-src 'none'; style-src 'unsafe-inline'");
  return new Response(svg(lines, headline, nowMs), { status: 200, headers });
}
