/** Motion tokens (mirror of the CSS custom properties in globals.css). See docs/DESIGN.md section 6. */
export const DUR = { instant: 90, quick: 160, base: 240, slow: 420, reduced: 120 } as const;
export const EASE_OUT = "cubic-bezier(0.16, 1, 0.3, 1)";
export const EASE_IN_OUT = "cubic-bezier(0.37, 0, 0.63, 1)";

/**
 * The newest catch's line on first view (globals.css `.trip-*`, docs/DESIGN.md section 6), in ms from the start.
 * The line runs in taut from the left (in-out-sine); the moment it arrives (`tripAt`) the part after the removal
 * drops to the level left, the wire twangs once, the severity flag appears and the dollar headline settles.
 * Every duration and delay is a token.
 */
export const TRIP_DRAW = {
  sweep: DUR.slow,
  tripAt: DUR.slow,
  fall: DUR.slow,
  tremble: DUR.quick,
  flag: DUR.base,
  cap: DUR.quick,
  settle: DUR.slow,
} as const;

/** When the trip is over (the line rests at its recorded level). */
export const TRIP_DONE_MS = TRIP_DRAW.tripAt + Math.max(TRIP_DRAW.fall, TRIP_DRAW.tremble, TRIP_DRAW.flag, TRIP_DRAW.cap, TRIP_DRAW.settle);

/** A new check sliding into the checks strip, and a check changing state in place. */
export const TICKER = { enter: DUR.slow, change: DUR.base } as const;
