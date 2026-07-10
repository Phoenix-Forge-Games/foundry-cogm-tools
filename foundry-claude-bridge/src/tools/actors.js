import { z } from "zod";
import { foundry } from "../foundry-client.js";

/**
 * Actor tools. PF2e-aware but defensive about data paths so they degrade
 * gracefully if a value is missing.
 */
export const actorTools = [
  {
    name: "list_actors",
    description:
      "List actors in the world. Optionally filter by type (character, npc, hazard, familiar, loot, vehicle, party) and/or a name substring. Returns compact summaries.",
    schema: {
      type: z.string().optional().describe("Actor type filter, e.g. 'character' or 'npc'."),
      name: z.string().optional().describe("Case-insensitive substring match on actor name."),
      folder: z.string().optional().describe("Filter by folder path substring, e.g. 'Party' or 'NPCs/Torch'."),
      limit: z.number().int().positive().max(400).optional().describe("Max results (default 50)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { type, name, folder, limit = 50 } = args;
        const folderPath = (f) => {
          if (!f) return null;
          const parts = [f.name];
          let cur = f.folder; // parent Folder document
          while (cur) { parts.unshift(cur.name); cur = cur.folder; }
          return parts.join(" / ");
        };
        let actors = game.actors.contents;
        if (type) actors = actors.filter(a => a.type === type);
        if (name) {
          const n = name.toLowerCase();
          actors = actors.filter(a => a.name.toLowerCase().includes(n));
        }
        if (folder) {
          const f = folder.toLowerCase();
          actors = actors.filter(a => (folderPath(a.folder) || "").toLowerCase().includes(f));
        }
        return actors.slice(0, limit).map(a => ({
          id: a.id,
          name: a.name,
          type: a.type,
          folder: folderPath(a.folder),
          level: a.system?.details?.level?.value ?? null,
          hp: a.system?.attributes?.hp
            ? { value: a.system.attributes.hp.value, max: a.system.attributes.hp.max }
            : null,
          ac: a.system?.attributes?.ac?.value ?? null,
          hasPlayerOwner: a.hasPlayerOwner,
        }));
        `,
        args
      ),
  },

  {
    name: "get_actor",
    description:
      "Get detailed data for one actor by id or exact/substring name. Includes abilities, saves, skills, key defenses, and an item list. Use list_actors first if unsure of the id.",
    schema: {
      id: z.string().optional().describe("Actor id (preferred, unambiguous)."),
      name: z.string().optional().describe("Name if id unknown; substring match, first hit wins."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let a = null;
        if (id) a = game.actors.get(id);
        if (!a && name) {
          const n = name.toLowerCase();
          a = game.actors.find(x => x.name.toLowerCase() === n)
            || game.actors.find(x => x.name.toLowerCase().includes(n));
        }
        if (!a) return { error: "Actor not found." };
        const sys = a.system ?? {};
        const abil = sys.abilities ?? {};
        const saves = sys.saves ?? {};
        const skills = sys.skills ?? {};
        return {
          id: a.id,
          name: a.name,
          type: a.type,
          level: sys.details?.level?.value ?? null,
          hp: sys.attributes?.hp ?? null,
          ac: sys.attributes?.ac?.value ?? null,
          speed: sys.attributes?.speed?.value ?? null,
          abilities: Object.fromEntries(
            Object.entries(abil).map(([k, v]) => [k, v?.mod ?? v?.value ?? null])
          ),
          saves: Object.fromEntries(
            Object.entries(saves).map(([k, v]) => [k, v?.value ?? v?.mod ?? null])
          ),
          skills: Object.fromEntries(
            Object.entries(skills).map(([k, v]) => [k, v?.value ?? v?.mod ?? null])
          ),
          traits: sys.traits?.value ?? [],
          items: a.items.map(i => ({ id: i.id, name: i.name, type: i.type, img: i.img, hasImg: !!i.img && !i.img.includes("mystery-man") && !i.img.includes("icons/svg") })),
          notes: sys.details?.publicNotes ?? sys.details?.biography?.value ?? null,
        };
        `,
        args
      ),
  },

  {
    name: "set_actor_hp",
    description:
      "Set an actor's current HP to an absolute value, or apply a delta (damage/healing). Provide exactly one of `value` or `delta`.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      value: z.number().int().optional().describe("Absolute new current HP."),
      delta: z.number().int().optional().describe("Change to apply; negative = damage."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, value, delta } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) {
          const n = name.toLowerCase();
          a = game.actors.find(x => x.name.toLowerCase() === n)
            || game.actors.find(x => x.name.toLowerCase().includes(n));
        }
        if (!a) return { error: "Actor not found." };
        const hp = a.system?.attributes?.hp;
        if (!hp) return { error: "Actor has no HP attribute." };
        let next = value != null ? value : hp.value + (delta ?? 0);
        next = Math.max(0, Math.min(next, hp.max ?? next));
        await a.update({ "system.attributes.hp.value": next });
        return { id: a.id, name: a.name, previous: hp.value, current: next, max: hp.max };
        `,
        args
      ),
  },

  {
    name: "update_actor",
    description:
      "Low-level actor update. Pass a `data` object of Foundry update paths to values, e.g. {\"system.details.level.value\": 5}. Powerful but unguarded — prefer specific tools when one exists.",
    schema: {
      id: z.string().describe("Actor id (required for safety)."),
      data: z.record(z.any()).describe("Foundry document update object (dot-path keys)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, data } = args;
        const a = game.actors.get(id);
        if (!a) return { error: "Actor not found." };
        await a.update(data);
        return { id: a.id, name: a.name, updated: Object.keys(data) };
        `,
        args
      ),
  },
];
