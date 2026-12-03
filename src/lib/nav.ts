/**
 * Site sections, in reading order: how it works, ask it, whether it runs, its rules, its limits, its sources, its
 * words. `wide`: shown from sm only (on phones the row holds six; Sources stays in the footer).
 */
export const NAV: ReadonlyArray<{ href: string; label: string; wide?: boolean }> = [
  { href: "/how-it-works", label: "How it works" },
  { href: "/check", label: "Check" },
  { href: "/runs", label: "Runs" },
  { href: "/policy", label: "Policy" },
  { href: "/limits", label: "Limits" },
  { href: "/sources", label: "Sources", wide: true },
  { href: "/glossary", label: "Glossary" },
];

/** Which nav item a path belongs to (a run page belongs to Runs). Alerts and pools belong to the home feed. */
export function navMatch(path: string): string | null {
  if (path === "/runs" || path.startsWith("/run/")) return "/runs";
  for (const n of NAV) if (path === n.href || path.startsWith(n.href + "/")) return n.href;
  return null;
}
