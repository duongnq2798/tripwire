import Link from "next/link";
import { ATTRIBUTION, ATTRIBUTION_URL, REPO_URL } from "@/lib/site";
import { GlossaryTerm } from "./glossary-term";
import policy from "../../agent/policy/policy.v1.json";

const SITE = [
  { href: "/how-it-works", label: "How it works, in 60 seconds" },
  { href: "/#feed", label: "Money taken out, last 24 hours" },
  { href: "/runs", label: "Runs and heartbeat" },
  { href: "/check", label: "Check a coin" },
  { href: "/limits", label: "What it cannot see" },
  { href: "/sources", label: "Where each number comes from" },
  { href: "/glossary", label: "Glossary: the words, in plain English" },
] as const;

const MACHINES = [
  { href: "/feed.xml", label: "RSS feed", ext: false },
  { href: "/feed.json", label: "JSON feed", ext: false },
  { href: "/check#bots-title", label: "Check API and Solana Action", ext: false },
  { href: `${REPO_URL}/tree/main/mcp#readme`, label: "MCP server for agents", ext: true },
  { href: `${REPO_URL}/tree/data`, label: "Data branch (every file)", ext: true },
] as const;

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-line bg-surface-2">
      <div className="mx-auto grid max-w-frame gap-8 px-4 py-10 text-small sm:grid-cols-2 sm:px-6 lg:grid-cols-[1.5fr_1fr_1fr]">
        <div className="flex flex-col gap-2 sm:col-span-2 lg:col-span-1">
          <a href={ATTRIBUTION_URL} target="_blank" rel="noopener noreferrer" className="face link w-fit font-semibold">
            {ATTRIBUTION}
          </a>
          <p className="human max-w-measure text-muted">
            Taking money out is not proof of wrongdoing. Sometimes it is routine, like moving to another exchange. We show what happened, not why. Nothing here is financial advice.
          </p>
          <p className="face text-caption text-muted">
            Scheduled every 15 minutes, not real-time. Clock times are in <GlossaryTerm id="utc">UTC</GlossaryTerm>, world standard time; hover a relative time such as &ldquo;… min
            ago&rdquo; to see it in yours. No trackers, no cookies.
          </p>
          <p className="face mt-2 flex flex-wrap gap-x-4 gap-y-1">
            <Link href="/policy" className="link">
              Policy <span className="ledger">{policy.version}</span>
            </Link>
            <a href={REPO_URL} target="_blank" rel="noopener noreferrer" className="link">
              Source on GitHub
            </a>
            <a href={`${REPO_URL}/issues/new?title=${encodeURIComponent("Report a mistake")}`} target="_blank" rel="noopener noreferrer" className="link text-muted">
              Report a mistake
            </a>
          </p>
        </div>
        <FooterList title="On this site" items={SITE.map((s) => ({ ...s, ext: false }))} />
        <FooterList title="For bots and agents" items={[...MACHINES]} />
      </div>
    </footer>
  );
}

function FooterList({ title, items }: { title: string; items: Array<{ href: string; label: string; ext: boolean }> }) {
  return (
    <div>
      <h2 className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">{title}</h2>
      <ul className="face mt-2 flex flex-col gap-1.5">
        {items.map((i) => (
          <li key={i.href}>
            {i.ext ? (
              <a href={i.href} target="_blank" rel="noopener noreferrer" className="link">
                {i.label}
              </a>
            ) : i.href.startsWith("/feed.") ? (
              <a href={i.href} className="link">
                {i.label}
              </a>
            ) : (
              <Link href={i.href} className="link">
                {i.label}
              </Link>
            )}
          </li>
        ))}
      </ul>
    </div>
  );
}
