import { z } from "zod";
import { foundry } from "../foundry-client.js";

export const worldTools = [
  {
    name: "get_world_info",
    description:
      "Health check and overview: world title, game system + version, connected bot user, and counts of actors/journals/items/scenes.",
    schema: {},
    handler: () =>
      foundry.run(`
        return {
          world: game.world?.title ?? game.world?.id,
          system: game.system?.id,
          systemVersion: game.system?.version,
          foundryVersion: game.version ?? game.release?.version,
          user: game.user?.name,
          isGM: game.user?.isGM,
          counts: {
            actors: game.actors.size,
            journals: game.journal.size,
            items: game.items.size,
            scenes: game.scenes.size,
            combats: game.combats?.size ?? 0,
          },
        };
      `),
  },

  {
    name: "list_users",
    description:
      "List Foundry users (id, name, role, active, isGM). Use a user's id to bind a player API key to that user for permission-scoped access.",
    schema: {},
    handler: () =>
      foundry.run(`
        return game.users.contents.map(u => ({
          id: u.id, name: u.name, role: u.role, isGM: u.isGM, active: u.active,
        }));
      `),
  },

  {
    name: "set_ownership",
    description:
      "Set a document's ownership / player visibility (GM-only). documentType: Actor|Item|JournalEntry|Scene|RollTable|Playlist|Macro. Identify by id (preferred) or name. `default` sets the baseline level for ALL players; `users` is a map of Foundry user id OR user name → level for specific users (merged onto existing, so unlisted users keep their level). Levels: none|limited|observer|owner (or 0-3). Get user ids from list_users. Example — make a journal readable by everyone but owned by one player: default='observer', users={\"BrandinPlayer\":\"owner\"}.",
    schema: {
      documentType: z.enum(["Actor", "Item", "JournalEntry", "Scene", "RollTable", "Playlist", "Macro"]),
      id: z.string().optional(),
      name: z.string().optional().describe("Name (substring) if id unknown; must be unambiguous."),
      default: z.union([z.string(), z.number()]).optional().describe("Baseline level for all players: none|limited|observer|owner or 0-3."),
      users: z.record(z.union([z.string(), z.number()])).optional().describe("Map of user id or user name → level."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { documentType, id, name, default: def, users } = args;
        const cols = { Actor: game.actors, Item: game.items, JournalEntry: game.journal, Scene: game.scenes, RollTable: game.tables, Playlist: game.playlists, Macro: game.macros };
        const col = cols[documentType];
        if (!col) return { error: "Unsupported documentType: " + documentType };
        let doc = id ? col.get(id) : null;
        if (!doc && name) {
          const n = name.toLowerCase();
          let m = col.filter(x => x.name.toLowerCase() === n);
          if (!m.length) m = col.filter(x => x.name.toLowerCase().includes(n));
          if (m.length > 1) return { error: m.length + " '" + name + "' matches for " + documentType + "; use id." };
          doc = m[0];
        }
        if (!doc) return { error: documentType + " not found." };
        const L = CONST.DOCUMENT_OWNERSHIP_LEVELS; // NONE 0, LIMITED 1, OBSERVER 2, OWNER 3
        const toLevel = (v) => {
          if (v === null || v === undefined) return undefined;
          if (typeof v === "number") return v;
          const k = String(v).trim().toUpperCase();
          if (k in L) return L[k];
          const num = Number(v);
          return Number.isNaN(num) ? undefined : num;
        };
        const ownership = foundry.utils.deepClone(doc.ownership || {});
        if (def !== undefined) {
          const lv = toLevel(def);
          if (lv === undefined) return { error: "Bad default level: " + def };
          ownership.default = lv;
        }
        if (users && typeof users === "object") {
          for (const [key, val] of Object.entries(users)) {
            const u = game.users.get(key) || game.users.find(x => x.name.toLowerCase() === String(key).toLowerCase());
            if (!u) return { error: "User not found: " + key };
            const lv = toLevel(val);
            if (lv === undefined) return { error: "Bad level for " + key + ": " + val };
            ownership[u.id] = lv;
          }
        }
        await doc.update({ ownership });
        const levelName = (n) => Object.keys(L).find(key => L[key] === n) ?? n;
        const nameFor = (k) => k === "default" ? "default" : (game.users.get(k)?.name || k);
        return {
          documentType, id: doc.id, name: doc.name,
          ownership: Object.fromEntries(Object.entries(doc.ownership).map(([k, v]) => [nameFor(k), levelName(v)])),
        };
        `,
        args
      ),
  },
];
