"use client";

import { useEffect, useState } from "react";
import { ago, utcDateTime } from "@/lib/time";

/**
 * "14 min ago", with the reader's local time on hover. The first render uses the server's `nowMs` and the UTC
 * time (identical on server and client, so hydration never mismatches); after mount it switches to the reader's
 * clock and local time. Recomputed once a minute while the tab is open. No motion: the words just change.
 */
export function RelativeTimeText({ iso, nowMs }: { iso: string; nowMs: number }) {
  const thenMs = Date.parse(iso);
  const [clock, setClock] = useState<{ now: number; local: string | null }>({ now: nowMs, local: null });
  useEffect(() => {
    if (!Number.isFinite(thenMs)) return;
    const local = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" }).format(new Date(thenMs));
    const tick = () => setClock({ now: Date.now(), local });
    tick();
    const t = window.setInterval(tick, 60_000);
    return () => window.clearInterval(t);
  }, [thenMs]);
  if (!Number.isFinite(thenMs)) return <span className="text-muted">n/a</span>;
  const utc = utcDateTime(thenMs);
  return (
    <time dateTime={new Date(thenMs).toISOString()} title={clock.local ? `${clock.local} (your time) · ${utc}` : utc}>
      {ago(thenMs, clock.now)}
    </time>
  );
}
