/**
 * `pnpm replay <slot>`: re-runs the pure decide() on a run's stored inputs (hash-checked) against the run's own
 * policy version and diffs the result with the findings logged in the run file (and the stored stateNext hash).
 * Earlier attempts of a re-run slot are replayed too. CI replays the last 24 runs of the data branch.
 */
import { canonicalJson } from "./act/canonical";
import { DataStore, hashCanonical } from "./act/store";
import { decide } from "./policy/decide";
import { policyByVersion } from "./policy/policy";
import type { Finding, RunFile, SlotId } from "./types";

export interface ReplayDiff {
  findingId: string;
  problem: string;
}

export interface ReplayResult {
  slot: SlotId;
  attempt: number;
  ref: string;
  findings: number;
  reproduced: number;
  diffs: ReplayDiff[];
  stateNextChecked: boolean;
}

function firstDifference(a: unknown, b: unknown, path = ""): string | null {
  if (canonicalJson(a) === canonicalJson(b)) return null;
  if (a && b && typeof a === "object" && typeof b === "object" && !Array.isArray(a) === !Array.isArray(b)) {
    const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
    for (const k of [...keys].sort()) {
      const d = firstDifference((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k], `${path}/${k}`);
      if (d) return d;
    }
  }
  const show = (v: unknown) => {
    const s = canonicalJson(v) ?? "undefined";
    return s.length > 80 ? s.slice(0, 77) + "..." : s;
  };
  return `${path || "/"}: logged ${show(b)}, replay ${show(a)}`;
}

export function replayRun(store: DataStore, run: RunFile, ref: string): ReplayResult {
  const { observations, prevState } = store.readRunInputs(run);
  const policy = policyByVersion(run.policyVersion);
  const result = decide(prevState, observations, policy);
  const diffs: ReplayDiff[] = [];
  const logged = new Map<string, Finding>(run.findings.map((f) => [f.id, f]));
  const replayed = new Map<string, Finding>(result.findings.map((f) => [f.id, f]));
  let reproduced = 0;
  for (const [id, f] of logged) {
    const r = replayed.get(id);
    if (!r) {
      diffs.push({ findingId: id, problem: "logged finding not produced by replay" });
      continue;
    }
    const d = firstDifference(r, f);
    if (d) diffs.push({ findingId: id, problem: d });
    else reproduced++;
  }
  for (const id of replayed.keys()) if (!logged.has(id)) diffs.push({ findingId: id, problem: "replay produced a finding that was not logged" });
  if (canonicalJson(result.findings.map((f) => f.id)) !== canonicalJson(run.findings.map((f) => f.id)) && diffs.length === 0) {
    diffs.push({ findingId: "*", problem: "finding order differs" });
  }
  let stateNextChecked = false;
  if (run.decideStateNextSha256) {
    stateNextChecked = true;
    if (hashCanonical(result.stateNext) !== run.decideStateNextSha256) diffs.push({ findingId: "*", problem: "stateNext hash differs from the logged decideStateNextSha256" });
  }
  return { slot: run.slot, attempt: run.attempt ?? 1, ref, findings: run.findings.length, reproduced, diffs, stateNextChecked };
}

/** Replays a slot (its current run file and every archived earlier attempt). */
export function replaySlot(store: DataStore, slot: SlotId): ReplayResult[] {
  const run = store.readRun(slot);
  if (!run) throw new Error(`no run file for slot ${slot}`);
  const out: ReplayResult[] = [];
  for (const a of run.rerunOf ?? []) {
    const old = store.readJson<RunFile>(a.ref);
    if (old) out.push(replayRun(store, old, a.ref));
  }
  out.push(replayRun(store, run, `runs/${slot.slice(0, 10)}/${slot.slice(11, 13)}${slot.slice(14, 16)}.json`));
  return out;
}

export function replayLast(store: DataStore, n: number): ReplayResult[] {
  const slots = store.listRunSlots().slice(-n);
  return slots.flatMap((s) => replaySlot(store, s));
}
