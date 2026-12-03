/**
 * Canonical JSON: the one serialisation every Tripwire hash is computed over.
 *
 * Rules (chosen so that hash(x) === hash(JSON.parse(JSON.stringify(x))), i.e. a file read back from disk
 * hashes the same as the object that was written):
 *  - Object keys sorted by UTF-16 code unit order (Array.prototype.sort default), at every depth.
 *  - No whitespace.
 *  - Same value semantics as JSON.stringify: `toJSON()` is honoured (Dates), object properties whose value is
 *    undefined / a function / a symbol are omitted, the same inside arrays become null, NaN and ±Infinity
 *    become null, strings and numbers are encoded exactly as JSON.stringify encodes them.
 *  - BigInt throws (as JSON.stringify does).
 *
 * This file has no Node imports so the site (browser Verify button) can import it and hash with WebCrypto.
 */

export function canonicalJson(value: unknown): string {
  const out = encode(value, "");
  // Top-level undefined/function: JSON.stringify returns undefined; we return "null" so a hash always exists.
  return out ?? "null";
}

function encode(value: unknown, key: string): string | undefined {
  if (value !== null && typeof value === "object" && typeof (value as { toJSON?: unknown }).toJSON === "function") {
    value = (value as { toJSON: (k: string) => unknown }).toJSON(key);
  }
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "boolean":
      return value ? "true" : "false";
    case "bigint":
      throw new TypeError("canonicalJson: BigInt is not serialisable; store it as a decimal string");
    case "undefined":
    case "function":
    case "symbol":
      return undefined;
  }
  if (value === null) return "null";
  if (Array.isArray(value)) {
    return "[" + value.map((v, i) => encode(v, String(i)) ?? "null").join(",") + "]";
  }
  const obj = value as Record<string, unknown>;
  const parts: string[] = [];
  for (const k of Object.keys(obj).sort()) {
    const v = encode(obj[k], k);
    if (v !== undefined) parts.push(JSON.stringify(k) + ":" + v);
  }
  return "{" + parts.join(",") + "}";
}

/** Returns a deep copy with object keys sorted (for stable, diff-friendly pretty files). */
export function sortKeysDeep<T>(value: T): T {
  return JSON.parse(canonicalJson(value)) as T;
}

/** Fields excluded from the run hash: they are filled in after the hash exists (memo sent later). */
export const RUN_HASH_EXCLUDED = ["hash", "memoSig", "anchor"] as const;
/** Fields excluded from the alert hash. */
export const ALERT_HASH_EXCLUDED = ["hash"] as const;

/** The exact string a run hash is sha256 of: canonicalJson(run without hash, memoSig, anchor). */
export function runHashPreimage(run: object): string {
  return canonicalJson(omit(run as Record<string, unknown>, RUN_HASH_EXCLUDED));
}

/** The exact string an alert hash is sha256 of: canonicalJson(alert without hash). */
export function alertHashPreimage(alert: object): string {
  return canonicalJson(omit(alert as Record<string, unknown>, ALERT_HASH_EXCLUDED));
}

/** The mainnet memo that anchors a run: "tripwire v1|{slot}|{hash}|alerts:{n}". */
export function anchorMemo(slot: string, hash: string, alertCount: number): string {
  return `tripwire v1|${slot}|${hash}|alerts:${alertCount}`;
}

function omit(obj: Record<string, unknown>, keys: readonly string[]): Record<string, unknown> {
  const copy: Record<string, unknown> = {};
  for (const k of Object.keys(obj)) if (!keys.includes(k)) copy[k] = obj[k];
  return copy;
}
