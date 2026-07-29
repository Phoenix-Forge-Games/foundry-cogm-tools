import { z } from "zod";
import { readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";
import { foundry } from "../foundry-client.js";
import { config } from "../config.js";

/**
 * Player-key management. GM-only (not listed in access.js PLAYER_RULES, so player
 * keys are default-denied). Pulls the connected world's users and writes a
 * BRIDGE_PLAYER_KEYS array into the bridge's .env — one scoped key per player —
 * preserving any keys already assigned. The bridge must be RESTARTED to load them.
 */

const KEY = "BRIDGE_PLAYER_KEYS";

// Resolve the .env the running process actually loaded (dotenv reads cwd/.env),
// falling back to the one next to package.json.
function resolveEnvPath() {
  const cwdEnv = path.resolve(process.cwd(), ".env");
  if (existsSync(cwdEnv)) return cwdEnv;
  const modEnv = fileURLToPath(new URL("../../.env", import.meta.url));
  return existsSync(modEnv) ? modEnv : cwdEnv;
}

const genKey = () => randomBytes(24).toString("base64url"); // ~32-char URL-safe secret

// Replace (or append) a single KEY=value line, preserving all other lines/comments.
function setEnvLine(envText, key, value) {
  const lines = (envText || "").split(/\r?\n/);
  let found = false;
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].startsWith(key + "=")) { lines[i] = `${key}=${value}`; found = true; break; }
  }
  if (!found) lines.push(`${key}=${value}`);
  while (lines.length && lines[lines.length - 1] === "") lines.pop(); // trim trailing blanks
  return lines.join("\n") + "\n";
}

function readEnvValue(envText, key) {
  const line = (envText || "").split(/\r?\n/).find((l) => l.startsWith(key + "="));
  return line ? line.slice(key.length + 1) : "";
}

export const playerTools = [
  {
    name: "sync_player_keys",
    description:
      "Pull the connected world's users (players) and write them into the bridge's .env as BRIDGE_PLAYER_KEYS — one permission-scoped API key per player. Existing keys/write-flags are preserved (matched by Foundry user id); brand-new players get a freshly generated key. Excludes the bridge's own bot user (and other Gamemasters unless includeGM). GM-only. The bridge must be RESTARTED afterward to load the new keys. Returns the full resulting list (including keys) so the GM can distribute them, plus a summary of what changed.",
    schema: {
      write: z.boolean().optional().describe("Default write access (edit docs they Own) for NEWLY added players. Default true."),
      includeGM: z.boolean().optional().describe("Also create scoped keys for other Gamemaster users (the bridge bot is always excluded). Default false — GMs normally use the GM key."),
      regenerate: z.boolean().optional().describe("Force a brand-new key for EVERY player, replacing existing ones. Default false."),
      prune: z.boolean().optional().describe("Drop existing entries whose userId is no longer a user in this world. Default false (kept and reported as orphans)."),
      dryRun: z.boolean().optional().describe("Compute the new list but do NOT modify .env. Default false."),
    },
    handler: async (args) => {
      const defWrite = args.write !== false; // default true
      const envPath = resolveEnvPath();

      // 1) Pull users + this bot's id from the live world.
      const data = await foundry.run(`
        return {
          meId: game.user?.id,
          users: game.users.contents.map(u => ({ id: u.id, name: u.name, role: u.role, isGM: u.isGM })),
        };
      `);
      if (!data || !Array.isArray(data.users)) return { error: "Could not read users from Foundry." };

      const candidates = data.users.filter(
        (u) => u.id !== data.meId && (args.includeGM ? true : !u.isGM)
      );

      // 2) Read current .env + existing player keys.
      let envText;
      try { envText = await readFile(envPath, "utf8"); }
      catch (e) { return { error: `Could not read .env at ${envPath}: ${e.message}` }; }

      let current = [];
      try {
        const parsed = JSON.parse(readEnvValue(envText, KEY) || "[]");
        if (Array.isArray(parsed)) current = parsed;
      } catch { current = []; }
      const byId = new Map(current.filter((e) => e && e.userId).map((e) => [e.userId, e]));

      // 3) Build the new list.
      const result = [];
      const added = [], kept = [], regenerated = [];
      for (const u of candidates) {
        const prev = byId.get(u.id);
        if (prev) byId.delete(u.id); // consume; whatever remains is orphaned
        const key = prev && !args.regenerate && prev.key ? prev.key : genKey();
        const write = prev ? prev.write !== false : defWrite;
        result.push({ key, userId: u.id, name: u.name || (prev && prev.name) || "", write });
        if (!prev) added.push(u.name);
        else if (args.regenerate) regenerated.push(u.name);
        else kept.push(u.name);
      }
      const orphans = [...byId.values()];
      if (!args.prune) result.push(...orphans); // keep unknown entries unless pruning

      // 4) Write back (unless dry run).
      if (!args.dryRun) {
        try {
          await writeFile(envPath, setEnvLine(envText, KEY, JSON.stringify(result)), "utf8");
        } catch (e) {
          return { error: `Could not write .env at ${envPath}: ${e.message}` };
        }
      }

      return {
        envPath,
        written: !args.dryRun,
        restartRequired: !args.dryRun,
        counts: {
          total: result.length,
          added: added.length,
          kept: kept.length,
          regenerated: regenerated.length,
          orphans: orphans.length,
          pruned: args.prune ? orphans.length : 0,
        },
        added, kept, regenerated,
        orphans: orphans.map((o) => ({ userId: o.userId, name: o.name })),
        players: result,
        note: args.dryRun
          ? "Dry run — .env was NOT modified."
          : "Wrote BRIDGE_PLAYER_KEYS to .env. RESTART the bridge to load the new keys.",
      };
    },
  },
];
