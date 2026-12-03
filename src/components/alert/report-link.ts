import { REPO_URL } from "@/lib/site";

/** Prefilled GitHub issue for "report a mistake" on one record. Carries only public record ids, no reader data. */
export function reportMistakeUrl(args: { kind: "alert" | "pool"; id: string; slot?: string | null; hash?: string | null; policyVersion?: string | null }): string {
  const title = args.kind === "alert" ? `Mistake in alert ${args.id.slice(0, 8)}` : `Mistake on pool page ${args.id.slice(0, 8)}`;
  const lines = [
    args.kind === "alert" ? `Alert: ${args.id}` : `Pool: ${args.id}`,
    `Page: /${args.kind}/${args.id}`,
    args.slot ? `Run slot: ${args.slot}` : null,
    args.hash ? `Record hash: ${args.hash}` : null,
    args.policyVersion ? `Policy: ${args.policyVersion}` : null,
    "",
    "Which value looks wrong (open its receipt and paste the JSON pointer if you can):",
    "",
    "What you expected, and the source you checked:",
    "",
  ].filter((l): l is string => l !== null);
  const q = new URLSearchParams({ title, body: lines.join("\n"), labels: "report-a-mistake" });
  return `${REPO_URL}/issues/new?${q.toString()}`;
}
