import { foundry } from "./foundry-client.js";
import { config } from "./config.js";
import { readPlayerKeys } from "./campaign.js";

// Foundry ownership levels.
const OBSERVER = 2;
const OWNER = 3;

// Tools a PLAYER key may use. Everything not listed here is GM-only (default
// deny). For get/write, the target document is permission-checked against the
// player's Foundry user; for lists, results are filtered to what they can see.
//   kind: "info" (no doc) | "get" (need OBSERVER) | "write" (need OWNER) | "list"
const PLAYER_RULES = {
  get_world_info: { kind: "info" },

  get_actor: { kind: "get", collection: "actors", refArgs: ["id", "name"], level: OBSERVER },
  get_actor_item: { kind: "get", collection: "actors", refArgs: ["actorId", "actorName"], level: OBSERVER },
  get_item: { kind: "get", collection: "items", refArgs: ["id", "name"], level: OBSERVER },
  get_journal: { kind: "get", collection: "journal", refArgs: ["id", "name"], level: OBSERVER },
  get_scene: { kind: "get", collection: "scenes", refArgs: ["id", "name"], level: OBSERVER },

  list_actors: { kind: "list", collection: "actors", level: OBSERVER, idField: "id" },
  list_items: { kind: "list", collection: "items", level: OBSERVER, idField: "id" },
  list_journals: { kind: "list", collection: "journal", level: OBSERVER, idField: "id" },
  list_scenes: { kind: "list", collection: "scenes", level: OBSERVER, idField: "id" },

  update_actor: { kind: "write", collection: "actors", refArgs: ["id", "name"], level: OWNER },
  set_actor_hp: { kind: "write", collection: "actors", refArgs: ["id", "name"], level: OWNER },
  add_actor_items: { kind: "write", collection: "actors", refArgs: ["id", "name"], level: OWNER },
  remove_actor_items: { kind: "write", collection: "actors", refArgs: ["id", "name"], level: OWNER },
  add_currency: { kind: "write", collection: "actors", refArgs: ["id", "name"], level: OWNER },
  update_actor_item: { kind: "write", collection: "actors", refArgs: ["actorId", "actorName"], level: OWNER },

  // Co-GM session transcripts — read-only, gated by the per-player `transcripts` flag
  // (the worldstate stays GM-only; only the raw session record is opened up).
  list_sessions: { kind: "transcripts" },
  get_transcript: { kind: "transcripts" },
  search_transcripts: { kind: "transcripts" },

  // Personal logs — a player may create journals (they end up owning the result) and
  // append to / edit journals they OWN. Requires write access; ownership-checked.
  create_journal: { kind: "create" },
  append_journal_page: { kind: "write", collection: "journal", refArgs: ["id", "name"], level: OWNER },
  update_journal_page: { kind: "write", collection: "journal", refArgs: ["id", "name"], level: OWNER },
};

export function resolvePrincipal(token) {
  if (!token) return null;
  if (token === config.bridge.apiKey) return { role: "gm", name: "GM" };
  // Player keys are per-world: match against the CONNECTED world's player_keys.json
  // first, then fall back to the legacy global .env BRIDGE_PLAYER_KEYS.
  const p =
    readPlayerKeys().find((k) => k && k.key === token) ||
    (config.bridge.playerKeys || []).find((k) => k && k.key === token);
  if (p && p.userId) return { role: "player", userId: p.userId, name: p.name || "player", write: p.write !== false, transcripts: p.transcripts === true };
  return null;
}

function firstRef(args, refArgs) {
  for (const a of refArgs) if (args && args[a] != null && args[a] !== "") return args[a];
  return null;
}

// A player's Foundry permission level on one document (by id or name).
async function levelFor(userId, collection, ref) {
  return await foundry.run(
    `
    const { userId, collection, ref } = args;
    const cols = { actors: game.actors, journal: game.journal, items: game.items, scenes: game.scenes };
    const col = cols[collection]; if (!col) return { level: -1, error: "bad collection" };
    const user = game.users.get(userId); if (!user) return { level: -1, error: "unknown user" };
    let doc = col.get(ref);
    if (!doc && ref != null) { const n = String(ref).toLowerCase(); doc = col.find(d => d.name?.toLowerCase() === n) || col.find(d => d.name?.toLowerCase().includes(n)); }
    if (!doc) return { level: -1, notFound: true };
    return { level: doc.getUserLevel(user), id: doc.id, name: doc.name };
    `,
    { userId, collection, ref }
  );
}

// Of the given ids, which can the player at least OBSERVE.
async function observableIds(userId, collection, ids, level) {
  return await foundry.run(
    `
    const { userId, collection, ids, level } = args;
    const cols = { actors: game.actors, journal: game.journal, items: game.items, scenes: game.scenes };
    const col = cols[collection]; const user = game.users.get(userId);
    if (!col || !user) return [];
    return ids.filter(id => { const d = col.get(id); return d && d.getUserLevel(user) >= level; });
    `,
    { userId, collection, ids, level }
  );
}

/**
 * Decide whether `principal` may call `toolName` with `args`.
 * @returns { allow, reason?, kind?, target?, postFilter? }
 */
export async function authorize(principal, toolName, args) {
  if (principal.role === "gm") return { allow: true };
  const rule = PLAYER_RULES[toolName];
  if (!rule) return { allow: false, reason: "This tool is GM-only." };
  if (rule.kind === "info") return { allow: true, kind: "info" };
  if (rule.kind === "transcripts") {
    return principal.transcripts
      ? { allow: true, kind: "info" }
      : { allow: false, reason: "Transcript access isn't enabled for your key — ask your GM to turn it on." };
  }
  if (rule.kind === "create") {
    return principal.write
      ? { allow: true, kind: "create", target: "journal" }
      : { allow: false, reason: "Your access is read-only." };
  }
  if (rule.kind === "write" && !principal.write) return { allow: false, reason: "Your access is read-only." };
  if (rule.kind === "list") {
    return { allow: true, kind: "list", postFilter: { collection: rule.collection, level: rule.level, idField: rule.idField } };
  }
  const ref = firstRef(args, rule.refArgs);
  if (ref == null) return { allow: false, reason: "Missing target identifier." };
  const r = await levelFor(principal.userId, rule.collection, ref);
  if (r.notFound) return { allow: false, reason: "Not found, or not visible to you." };
  if ((r.level ?? -1) < rule.level) {
    return { allow: false, reason: rule.level === OWNER ? "You don't own that (need Owner)." : "You can't view that (need Observer)." };
  }
  return { allow: true, kind: rule.kind, target: r.name };
}

// Filter a list tool's array result to what the player can observe.
export async function filterResult(principal, postFilter, result) {
  if (!postFilter || !Array.isArray(result)) return result;
  const ids = result.map((x) => x?.[postFilter.idField]).filter(Boolean);
  if (!ids.length) return result;
  const ok = new Set(await observableIds(principal.userId, postFilter.collection, ids, postFilter.level));
  return result.filter((x) => ok.has(x?.[postFilter.idField]));
}
