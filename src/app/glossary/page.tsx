import type { Metadata } from "next";
import Link from "next/link";
import { GLOSSARY } from "@/lib/glossary";

export const metadata: Metadata = {
  title: "Glossary",
  description: "Every word Tripwire uses, in plain English first: coin, pool, liquidity, wallet, transaction, receipt, and the rest. Data by CoinGecko API.",
};

/** Static: every term once, with an anchor GlossaryTerm popovers link to. */
export default function GlossaryPage() {
  return (
    <main className="mx-auto w-full max-w-frame px-4 pb-16 sm:px-6">
      <section aria-labelledby="glossary-title" className="pt-8 pb-8 sm:pt-12 lg:pt-14">
        <p className="face text-caption font-semibold uppercase tracking-[0.08em] text-muted">Glossary</p>
        <h1 id="glossary-title" className="face mt-3 max-w-[22ch] text-h1 font-bold">
          The words on this site, in plain English
        </h1>
        <p className="mt-4 max-w-measure text-lead">
          No crypto knowledge needed. Each word has a one-line meaning, an everyday comparison, and the technical name for experts. Underlined words across the site open the same definitions.
        </p>
        <nav aria-label="Terms" className="mt-6">
          <ul className="face flex flex-wrap gap-x-4 gap-y-1.5 text-small">
            {GLOSSARY.map((e) => (
              <li key={e.id}>
                <a href={`#${e.id}`} className="link">
                  {e.term}
                </a>
              </li>
            ))}
          </ul>
        </nav>
      </section>

      <dl className="grid gap-px overflow-hidden rounded-md border border-line bg-line">
        {GLOSSARY.map((e) => (
          <div key={e.id} id={e.id} className="scroll-mt-24 bg-surface p-4 sm:grid sm:grid-cols-[minmax(10rem,14rem)_1fr] sm:gap-6 sm:p-5">
            <dt className="face text-title font-semibold">
              {e.term}
              {e.aliases?.length ? <span className="face mt-1 block text-caption font-normal text-muted">also: {e.aliases.join(", ")}</span> : null}
            </dt>
            <dd className="mt-2 sm:mt-0">
              <p className="face max-w-measure text-body">{e.plain}</p>
              <p className="human mt-1.5 max-w-measure text-body italic text-muted">{e.analogy}</p>
              <p className="face mt-3 max-w-measure text-small text-muted">
                <span className="font-semibold uppercase tracking-[0.08em] text-caption">Technical: </span>
                {e.technical}
              </p>
            </dd>
          </div>
        ))}
      </dl>

      <p className="face mt-8 max-w-measure text-small text-muted">
        Taking money out of a pool is not proof of wrongdoing. Tripwire shows what happened, not why. See{" "}
        <Link href="/limits" className="link">
          what it cannot see
        </Link>{" "}
        and{" "}
        <Link href="/sources" className="link">
          where every number comes from
        </Link>
        .
      </p>
    </main>
  );
}
