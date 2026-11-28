import { createHash } from "node:crypto";

/** SHA-256 hex of a string. Used so the trace records what was seen without
 *  storing full untrusted text in every event. */
export function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Short hash prefix for readable log lines. */
export function shortHash(text: string): string {
  return sha256(text).slice(0, 12);
}
