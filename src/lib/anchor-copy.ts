/**
 * One sentence for "this run is not on Solana yet", used on every page that shows the anchor state (/runs,
 * /run/[slot], /limits, /sources), so four pages no longer give four explanations. The technical detail (status,
 * attempts, the RPC error) stays below it, for experts.
 *
 * True while the agent wallet holds no SOL: every memo send then fails its simulation (fee unpaid). Pure.
 */
export const ANCHOR_NOT_YET = "Not yet stamped on Solana’s public ledger: the agent’s wallet needs a few cents of SOL for the fee.";

/** The same, for a run that is stamped. */
export const ANCHOR_DONE = "Stamped on Solana’s public ledger: this run’s fingerprint is in a memo from the agent’s wallet.";
