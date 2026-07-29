import { appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { auditLogFile } from "./campaign.js";
import { log } from "./log.js";

// Player actions performed via the bridge that the GM hasn't been shown yet.
// Drained onto the GM's next bridge response (so the GM's Claude surfaces them).
const pending = [];

export function recordPlayerAction(entry) {
  const e = { at: new Date().toISOString(), ...entry };
  pending.push(e);
  const line =
    `${e.at} [${e.player}${e.userId ? " " + e.userId : ""}] ` +
    `${e.denied ? "DENIED " : ""}${e.tool}` +
    `${e.target ? " -> " + e.target : ""}` +
    `${e.summary ? " :: " + e.summary : ""}` +
    `${e.reason ? " (" + e.reason + ")" : ""}`;
  // Append to the per-campaign audit log (created on demand).
  const file = auditLogFile();
  mkdir(path.dirname(file), { recursive: true })
    .then(() => appendFile(file, line + "\n"))
    .catch((err) => log.warn("audit log write failed:", err.message));
}

export function drainPendingForGm() {
  return pending.splice(0);
}

// Human-readable block appended to the GM's tool result.
export function renderAlertsForGm(alerts) {
  const lines = alerts.map((a) => {
    const t = a.at.slice(11, 19);
    return `- ${t} [${a.player}] ${a.denied ? "⛔ DENIED " : ""}${a.tool}` +
      `${a.target ? " → " + a.target : ""}${a.summary ? "  " + a.summary : ""}` +
      `${a.reason ? " (" + a.reason + ")" : ""}`;
  });
  return `\n\n---\n🔔 PLAYER ACTIVITY since your last bridge request (${alerts.length}):\n` + lines.join("\n");
}
