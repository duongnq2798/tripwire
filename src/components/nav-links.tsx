"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { NAV, navMatch } from "@/lib/nav";

/**
 * Main navigation with the current section marked (aria-current + an underline drawn as a short taut line).
 * The server fallback (NavLinksStatic) renders the same boxes with nothing marked, so swapping in this
 * client version never moves anything.
 */
export function NavLinks() {
  const path = usePathname() ?? "/";
  return <NavList current={navMatch(path)} />;
}

export function NavLinksStatic() {
  return <NavList current={null} />;
}

function NavList({ current }: { current: string | null }) {
  return (
    <ul className="face flex w-full items-center justify-between text-small font-semibold sm:w-auto sm:justify-end sm:gap-x-4 lg:gap-x-6">
      {NAV.map((n) => {
        const on = current === n.href;
        return (
          <li key={n.href} className={n.wide ? "hidden sm:block" : undefined}>
            <Link
              href={n.href}
              aria-current={on ? "page" : undefined}
              className={`nav-link relative inline-flex h-10 items-center whitespace-nowrap rounded-sm px-0.5 ${on ? "text-ink" : "text-muted hover:text-ink"}`}
            >
              {n.label}
            </Link>
          </li>
        );
      })}
    </ul>
  );
}
