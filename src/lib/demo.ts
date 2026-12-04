/**
 * The demo video on the home page. It plays from /public only when pressed (preload none), so the page never
 * fetches its ~16 MB on load. `seconds` is the real length (ffprobe: 170.48 s); test/site/demo.test.ts reads the
 * file itself and fails if a recut leaves this label stale.
 */
export const DEMO = {
  src: "/demo.mp4",
  poster: "/demo-poster.jpg",
  seconds: 170,
  width: 1280,
  height: 720,
  youtube: "https://youtu.be/cqVyIscHXlw",
} as const;

/** A running time as a clock reads it: 170 → "2:50". */
export function clock(seconds: number): string {
  const s = Math.round(seconds);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** The same length read aloud, for a screen reader: 170 → "2 minutes 50 seconds". */
export function spokenLength(seconds: number): string {
  const s = Math.round(seconds);
  const m = Math.floor(s / 60);
  const r = s % 60;
  const min = `${m} minute${m === 1 ? "" : "s"}`;
  return r ? `${min} ${r} second${r === 1 ? "" : "s"}` : min;
}
