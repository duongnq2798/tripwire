import type { EvidencePack, EvidenceRow } from "../../../agent/types";
import { Rc as Num } from "./rc";
import { UntrustedText } from "@/components/untrusted-text";
import { fromEvidence, rowLabel } from "@/lib/receipts";
import { publicDataUrl } from "@/lib/data";
import { Eyebrow } from "./section";
import { ruleListText } from "@/lib/rules";

/**
 * Every row of an evidence pack, grouped by where it came from. Each value opens its receipt. Stored bodies are
 * listed underneath so a reader can fetch exactly what was hashed.
 */
const GROUPS: Array<{ id: string; title: string; note: string; test: (r: EvidenceRow) => boolean }> = [
  { id: "cg", title: "From CoinGecko", note: "Fields as returned by the CoinGecko API, with the request and JSON pointer.", test: (r) => r.source === "coingecko" },
  { id: "rpc", title: "From the Solana transaction", note: "Fields read from Solana RPC responses.", test: (r) => r.source === "solana-rpc" },
  { id: "calc", title: "Tripwire computation", note: "Computed by Tripwire from the rows above; not CoinGecko fields.", test: (r) => r.source === "tripwire" || r.kind === "computed" },
];

function Value({ pack, row }: { pack: EvidencePack; row: EvidenceRow }) {
  const r = fromEvidence(pack, row.id);
  if (row.unit === "text" && row.source === "coingecko") {
    return (
      <Num r={r}>
        <UntrustedText value={typeof row.value === "string" ? row.value : null} />
      </Num>
    );
  }
  // A null transaction error is the success value, not missing data: never show it as "n/a".
  if (row.key === "tx.err" && row.value === null) return <Num r={r}>null, no error</Num>;
  // Rule lists in the site's rule names; the receipt shows the stored text.
  if (row.key === "finding.rules" && typeof row.value === "string") return <Num r={r}>{ruleListText(row.value)}</Num>;
  return <Num r={r} />;
}

export function EvidenceTable({ pack }: { pack: EvidencePack }) {
  const seen = new Set<string>();
  return (
    <div className="flex flex-col gap-8">
      {GROUPS.map((g) => {
        const rows = pack.rows.filter((r) => !seen.has(r.id) && g.test(r));
        rows.forEach((r) => seen.add(r.id));
        if (!rows.length) return null;
        return (
          <div key={g.id}>
            <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-line-strong pb-2">
              <h3 className="face text-title font-semibold">{g.title}</h3>
              <p className="text-small text-muted">{g.note}</p>
            </div>
            <table className="block w-full border-collapse text-small md:table md:table-fixed">
              <caption className="sr-only-text">{g.title}</caption>
              <colgroup>
                <col className="w-14" />
                <col className="w-[36%]" />
                <col />
                <col className="w-[30%]" />
              </colgroup>
              <thead className="sr-only-text">
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">What</th>
                  <th scope="col">Value</th>
                  <th scope="col">Where</th>
                </tr>
              </thead>
              <tbody className="block md:table-row-group">
                {rows.map((row) => (
                  <tr key={row.id} className="grid grid-cols-[2.75rem_minmax(0,1fr)] gap-x-3 border-b border-line py-2.5 md:table-row md:py-0">
                    <td className="ledger align-baseline text-muted md:py-2.5">{row.id}</td>
                    <td className="align-baseline md:py-2.5 md:pr-4">{rowLabel(row.label)}</td>
                    <td className="col-start-2 min-w-0 align-baseline [overflow-wrap:anywhere] md:py-2.5 md:pr-4">
                      <Value pack={pack} row={row} />
                    </td>
                    <td className="ledger col-start-2 min-w-0 align-baseline text-caption text-muted [overflow-wrap:anywhere] md:py-2.5">
                      {row.jsonPointer ?? (row.formula ? row.formula : "")}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      })}
      <div>
        <Eyebrow>Stored response bodies</Eyebrow>
        <ul className="mt-2 flex flex-col gap-1 text-small">
          {pack.bodies.map((ref) => (
            <li key={ref} className="min-w-0">
              <a href={publicDataUrl(ref)} target="_blank" rel="noopener noreferrer" className="ledger link [overflow-wrap:anywhere]">
                {ref.split("/").pop()}
              </a>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
