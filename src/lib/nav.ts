/** Site sections, in reading order: what it caught, whether it runs, ask it, its rules, its limits, its sources. */
export const NAV = [
  { href: "/runs", label: "Runs" },
  { href: "/check", label: "Check" },
  { href: "/policy", label: "Policy" },
  { href: "/limits", label: "Limits" },
  { href: "/sources", label: "Sources" },
] as const;

/** Which nav item a path belongs to (a run page belongs to Runs). Alerts and pools belong to the home feed. */
export function navMatch(path: string): string | null {
  if (path === "/runs" || path.startsWith("/run/")) return "/runs";
  for (const n of NAV) if (path === n.href || path.startsWith(n.href + "/")) return n.href;
  return null;
}
