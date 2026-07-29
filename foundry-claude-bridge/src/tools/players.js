import { z } from "zod";
import { writeFile, mkdir } from "node:fs/promises";
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import { foundry } from "../foundry-client.js";
import { config } from "../config.js";
import { playerKeysFile, readPlayerKeys, worldId } from "../campaign.js";

/**
 * Per-world player-key management. Player API keys are scoped to a world (Foundry
 * user ids are world-specific), so they live in that world's player_keys.json next
 * to its Worldstate.md. All tools here are GM-only (not listed in access.js
 * PLAYER_RULES) and take effect immediately — the auth path re-reads the file (it's
 * cached by mtime), so no bridge restart is needed after a change.
 */

const genKey = () => randomBytes(24).toString("base64url"); // ~32-char URL-safe secret

// Cross-world linking: if a player of the same NAME already has a key in ANOTHER
// world's player_keys.json, return that key so they can reuse ONE key everywhere
// (the same token resolves to the right per-world userId in each world's file).
function crossWorldKeyForName(name, excludeWorldId) {
  const root = config.cogm.worldstateRoot;
  const n = (name || "").trim().toLowerCase();
  if (!n) return null;
  let worlds = [];
  try { worlds = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); }
  catch { return null; }
  for (const w of worlds) {
    if (w === excludeWorldId) continue;
    try {
      const arr = JSON.parse(readFileSync(path.join(root, w, "player_keys.json"), "utf8"));
      if (Array.isArray(arr)) {
        const hit = arr.find((e) => e && e.key && (e.name || "").trim().toLowerCase() === n);
        if (hit) return hit.key;
      }
    } catch { /* skip unreadable/absent files */ }
  }
  return null;
}

// Propagate a player's new key to every OTHER world where a same-named entry exists,
// so a linked player stays on one key everywhere. Returns the world ids updated.
function propagateKeyToWorlds(name, newKey, excludeWorldId) {
  const root = config.cogm.worldstateRoot;
  const n = (name || "").trim().toLowerCase();
  const updated = [];
  if (!n) return updated;
  let worlds = [];
  try { worlds = readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); }
  catch { return updated; }
  for (const w of worlds) {
    if (w === excludeWorldId) continue;
    const file = path.join(root, w, "player_keys.json");
    let arr;
    try { arr = JSON.parse(readFileSync(file, "utf8")); } catch { continue; }
    if (!Array.isArray(arr)) continue;
    let changed = false;
    for (const e of arr) {
      if (e && (e.name || "").trim().toLowerCase() === n) { e.key = newKey; changed = true; }
    }
    if (changed) {
      try { writeFileSync(file, JSON.stringify(arr, null, 2) + "\n"); updated.push(w); }
      catch { /* skip unwritable files */ }
    }
  }
  return updated;
}

async function loadUsers() {
  const data = await foundry.run(`
    return {
      meId: game.user?.id,
      users: game.users.contents.map(u => ({ id: u.id, name: u.name, role: u.role, isGM: u.isGM, active: u.active })),
    };
  `);
  return data && Array.isArray(data.users) ? data : { meId: null, users: [] };
}

async function saveKeys(keys) {
  const p = playerKeysFile();
  await mkdir(path.dirname(p), { recursive: true });
  await writeFile(p, JSON.stringify(keys, null, 2) + "\n", "utf8");
  return p;
}

// Match a single Foundry user (for add): by userId, else exact name, else unique substring.
function resolveUser(users, args) {
  if (args.userId) {
    const u = users.find((x) => x.id === args.userId);
    return u || { error: `No user with id ${args.userId} in this world.` };
  }
  if (args.name) {
    const n = args.name.toLowerCase();
    const exact = users.filter((x) => (x.name || "").toLowerCase() === n);
    if (exact.length === 1) return exact[0];
    if (exact.length > 1) return { error: `Multiple users named "${args.name}"; use userId.` };
    const partial = users.filter((x) => (x.name || "").toLowerCase().includes(n));
    if (partial.length === 1) return partial[0];
    if (partial.length > 1) return { error: `Multiple users match "${args.name}"; use userId.` };
    return { error: `No user matching "${args.name}" in this world.` };
  }
  return { error: "Provide userId, name, or all:true." };
}

// Find the index of a single entry within the key file (for remove/regenerate/set_write).
function indexInKeys(keys, args) {
  if (args.userId) {
    const i = keys.findIndex((k) => k.userId === args.userId);
    return i >= 0 ? { i } : { error: `No keyed player with userId ${args.userId}.` };
  }
  if (args.name) {
    const n = args.name.toLowerCase();
    let hits = keys.map((k, i) => ({ k, i })).filter((x) => (x.k.name || "").toLowerCase() === n);
    if (hits.length === 0) hits = keys.map((k, i) => ({ k, i })).filter((x) => (x.k.name || "").toLowerCase().includes(n));
    if (hits.length === 1) return { i: hits[0].i };
    if (hits.length > 1) return { error: `Multiple keyed players match "${args.name}"; use userId.` };
    return { error: `No keyed player matching "${args.name}".` };
  }
  return { error: "Provide userId, name, or all:true." };
}

const targetSchema = {
  userId: z.string().optional().describe("Target one player by Foundry user id."),
  name: z.string().optional().describe("Target one player by name (exact, else unique substring) if userId unknown."),
  all: z.boolean().optional().describe("Target every applicable player instead of one."),
};

export const playerTools = [
  {
    name: "list_player_keys",
    description:
      "List the CONNECTED world's player API keys (from its player_keys.json), including each player's key, name, userId and write flag. Also reports Foundry users in this world who have no key yet (missing) and keyed entries whose user no longer exists (orphans). GM-only. Player keys are per-world.",
    schema: {},
    handler: async () => {
      const keys = readPlayerKeys();
      const { users, meId } = await loadUsers();
      const players = users.filter((u) => !u.isGM && u.id !== meId);
      const haveIds = new Set(keys.map((k) => k.userId));
      const playerIds = new Set(players.map((u) => u.id));
      return {
        world: worldId(),
        path: playerKeysFile(),
        count: keys.length,
        players: keys,
        missing: players.filter((u) => !haveIds.has(u.id)).map((u) => ({ userId: u.id, name: u.name })),
        orphans: keys.filter((k) => !playerIds.has(k.userId)).map((k) => ({ userId: k.userId, name: k.name })),
      };
    },
  },

  {
    name: "get_player_key",
    description:
      "Get ONE player's current API key (and write flag) from the CONNECTED world's player_keys.json — e.g. to re-send a player their key. Target by userId or name. GM-only.",
    schema: {
      userId: z.string().optional().describe("Target by Foundry user id."),
      name: z.string().optional().describe("Target by name (exact, else unique substring) if userId unknown."),
    },
    handler: async (args) => {
      const keys = readPlayerKeys();
      const r = indexInKeys(keys, args);
      if (r.error) return r;
      const e = keys[r.i];
      return { world: worldId(), userId: e.userId, name: e.name, key: e.key, write: e.write !== false };
    },
  },

  {
    name: "set_player_key",
    description:
      "Set a player's API key to a SPECIFIC value in the CONNECTED world's player_keys.json (GM-only). Use to align a player's key across worlds (give them the exact key they already use in another campaign) or to import a known key. Target by userId or name; if they aren't keyed yet, they're added (resolving the Foundry user). Takes effect immediately.",
    schema: {
      userId: z.string().optional().describe("Target by Foundry user id."),
      name: z.string().optional().describe("Target by name (exact, else unique substring)."),
      key: z.string().min(8).describe("The exact API key value to set for this player."),
      write: z.boolean().optional().describe("Optional: also set write access (edit owned docs)."),
    },
    handler: async (args) => {
      const keys = readPlayerKeys();
      const r = indexInKeys(keys, args);
      let entry;
      if (!r.error) {
        entry = keys[r.i];
        entry.key = args.key;
        if (args.write !== undefined) entry.write = args.write;
      } else {
        // Not keyed yet — resolve the Foundry user and add them with this key.
        const { users, meId } = await loadUsers();
        const candidates = users.filter((u) => !u.isGM && u.id !== meId);
        const u = resolveUser(candidates, args);
        if (u.error) return u;
        entry = { key: args.key, userId: u.id, name: u.name, write: args.write !== false };
        keys.push(entry);
      }
      const p = await saveKeys(keys);
      return { world: worldId(), path: p, player: entry, players: keys };
    },
  },

  {
    name: "add_player_keys",
    description:
      "Add player(s) to the CONNECTED world's player_keys.json and give each an API key. Target ONE player (userId or name) or all:true (every non-GM Foundry user in this world not already keyed). Players already present are skipped — use regenerate_player_keys to rotate. CROSS-WORLD LINKING: if a player of the same NAME already has a key in another world, that same key is reused so they don't have to swap keys between campaigns (pass newKey:true to force a fresh one instead). write defaults true (they can edit documents they Own). Takes effect immediately (no restart). GM-only. Returns the added entries WITH keys so you can distribute them.",
    schema: {
      ...targetSchema,
      write: z.boolean().optional().describe("Grant write access (edit owned docs) to the added players. Default true."),
      newKey: z.boolean().optional().describe("Force a brand-new key even if this player has one in another world (default false: reuse the same key across worlds)."),
    },
    handler: async (args) => {
      const { users, meId } = await loadUsers();
      const candidates = users.filter((u) => !u.isGM && u.id !== meId);
      let targets;
      if (args.all) targets = candidates;
      else {
        const u = resolveUser(candidates, args);
        if (u.error) return u;
        targets = [u];
      }
      const keys = readPlayerKeys();
      const have = new Set(keys.map((k) => k.userId));
      const write = args.write !== false;
      const added = [];
      const linked = [];
      for (const u of targets) {
        if (have.has(u.id)) continue;
        let key = null;
        if (!args.newKey) {
          key = crossWorldKeyForName(u.name, worldId());
          if (key) linked.push(u.name);
        }
        if (!key) key = genKey();
        const entry = { key, userId: u.id, name: u.name, write };
        keys.push(entry);
        added.push(entry);
        have.add(u.id);
      }
      const p = await saveKeys(keys);
      return { world: worldId(), path: p, addedCount: added.length, added, linkedFromOtherWorlds: linked, players: keys };
    },
  },

  {
    name: "remove_player_keys",
    description:
      "Remove player key entries from the CONNECTED world's player_keys.json. Target ONE (userId or name) or all:true (clear every entry). Revokes access immediately (no restart). GM-only.",
    schema: { ...targetSchema },
    handler: async (args) => {
      let keys = readPlayerKeys();
      let removed;
      if (args.all) {
        removed = keys;
        keys = [];
      } else {
        const r = indexInKeys(keys, args);
        if (r.error) return r;
        removed = [keys[r.i]];
        keys.splice(r.i, 1);
      }
      const p = await saveKeys(keys);
      return {
        world: worldId(),
        path: p,
        removedCount: removed.length,
        removed: removed.map((r) => ({ userId: r.userId, name: r.name })),
        players: keys,
      };
    },
  },

  {
    name: "regenerate_player_keys",
    description:
      "Generate a fresh API key for existing player entries in the CONNECTED world's player_keys.json (invalidating the old key). Target ONE (userId or name) or all:true. CROSS-WORLD by default: the new key is also written to every OTHER world where a same-named player has a key, so a linked player stays on one key everywhere — pass thisWorldOnly:true to rotate only this world. Takes effect immediately (no restart) — redistribute the new key(s). GM-only. Returns the new keys and which worlds were updated.",
    schema: {
      ...targetSchema,
      thisWorldOnly: z.boolean().optional().describe("Only rotate this world's key; don't propagate to the player's other worlds. Default false."),
    },
    handler: async (args) => {
      const keys = readPlayerKeys();
      let targets;
      if (args.all) targets = keys;
      else {
        const r = indexInKeys(keys, args);
        if (r.error) return r;
        targets = [keys[r.i]];
      }
      if (!targets.length) return { error: "No matching player entries to regenerate." };
      for (const t of targets) t.key = genKey();
      const p = await saveKeys(keys);
      const propagated = [];
      if (!args.thisWorldOnly) {
        for (const t of targets) {
          const worlds = propagateKeyToWorlds(t.name, t.key, worldId());
          if (worlds.length) propagated.push({ name: t.name, worlds });
        }
      }
      return {
        world: worldId(),
        path: p,
        regenerated: targets.map((t) => ({ userId: t.userId, name: t.name, key: t.key })),
        propagatedToWorlds: propagated,
        players: keys,
      };
    },
  },

  {
    name: "set_player_write",
    description:
      "Toggle write access (whether a player may edit documents they Own; false = read-only) for entries in the CONNECTED world's player_keys.json. Target ONE (userId or name) or all:true. Set write true or false. Takes effect immediately (no restart). GM-only.",
    schema: {
      ...targetSchema,
      write: z.boolean().describe("true = can edit owned docs; false = read-only."),
    },
    handler: async (args) => {
      const keys = readPlayerKeys();
      let targets;
      if (args.all) targets = keys;
      else {
        const r = indexInKeys(keys, args);
        if (r.error) return r;
        targets = [keys[r.i]];
      }
      if (!targets.length) return { error: "No matching player entries to update." };
      for (const t of targets) t.write = args.write;
      const p = await saveKeys(keys);
      return {
        world: worldId(),
        path: p,
        write: args.write,
        updated: targets.map((t) => ({ userId: t.userId, name: t.name, write: t.write })),
        players: keys,
      };
    },
  },

  {
    name: "set_player_transcripts",
    description:
      "Toggle whether player(s) may READ this world's session transcripts (list_sessions / get_transcript / search_transcripts) — e.g. so they can build their own recaps or in-character logs. The living worldstate stays GM-only regardless. Target ONE (userId or name) or all:true. Takes effect immediately (no restart). GM-only.",
    schema: {
      ...targetSchema,
      transcripts: z.boolean().describe("true = this player may read session transcripts; false = cannot (default for new players)."),
    },
    handler: async (args) => {
      const keys = readPlayerKeys();
      let targets;
      if (args.all) targets = keys;
      else {
        const r = indexInKeys(keys, args);
        if (r.error) return r;
        targets = [keys[r.i]];
      }
      if (!targets.length) return { error: "No matching player entries to update." };
      for (const t of targets) t.transcripts = args.transcripts;
      const p = await saveKeys(keys);
      return {
        world: worldId(),
        path: p,
        transcripts: args.transcripts,
        updated: targets.map((t) => ({ userId: t.userId, name: t.name, transcripts: t.transcripts === true })),
        players: keys,
      };
    },
  },
];
