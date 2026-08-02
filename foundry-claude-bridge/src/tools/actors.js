import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { SYS_HELPERS } from "../systems/adapter.js";

/**
 * Actor tools. System-aware (pf2e / dnd5e via ../systems/adapter.js) and
 * defensive about data paths so they degrade gracefully on other systems.
 */
export const actorTools = [
  {
    name: "list_actors",
    description:
      "List actors in the world. Optionally filter by type (system-dependent, e.g. 'character' or 'npc') and/or a name substring. Returns compact summaries (level/CR, HP, AC adapt to the world's game system).",
    schema: {
      type: z.string().optional().describe("Actor type filter, e.g. 'character' or 'npc'."),
      name: z.string().optional().describe("Case-insensitive substring match on actor name."),
      folder: z.string().optional().describe("Filter by folder path substring, e.g. 'Party' or 'NPCs/Town'."),
      limit: z.number().int().positive().max(400).optional().describe("Max results (default 50)."),
    },
    handler: (args) =>
      foundry.run(
        SYS_HELPERS + `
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
        return actors.slice(0, limit).map(a => {
          const sm = sysActorSummary(a);
          return {
            id: a.id,
            name: a.name,
            type: a.type,
            folder: folderPath(a.folder),
            level: sm.level,
            hp: sm.hp,
            ac: sm.ac,
            hasPlayerOwner: a.hasPlayerOwner,
          };
        });
        `,
        args
      ),
  },

  {
    name: "get_actor",
    description:
      "Get detailed data for one actor by id or exact/substring name. Includes abilities, saves, skills, key defenses, an item list, AND the character's biography/background tab — read in the shape of the world's game system. Biography (pf2e: appearance, backstory, birthplace, attitude, edicts/anathema, likes/dislikes, allies/enemies, campaign notes; dnd5e: biography, appearance, personality traits, ideals, bonds, flaws) is returned in full for the GM; for a player key it's returned for player-characters but withheld for NPCs (whose bio tab may hold GM-hidden notes). Use list_actors first if unsure of the id.",
    schema: {
      id: z.string().optional().describe("Actor id (preferred, unambiguous)."),
      name: z.string().optional().describe("Name if id unknown; substring match, first hit wins."),
    },
    handler: (args, principal) =>
      foundry.run(
        SYS_HELPERS + `
        const { id, name } = args;
        let a = null;
        if (id) a = game.actors.get(id);
        if (!a && name) {
          const n = name.toLowerCase();
          a = game.actors.find(x => x.name.toLowerCase() === n)
            || game.actors.find(x => x.name.toLowerCase().includes(n));
        }
        if (!a) return { error: "Actor not found." };
        // For a player, GM-tagged .secret sections in the bio are stripped (hideSecrets).
        const f = sysActorFull(a, args.viewerIsPlayer);
        // GM gets every biography; a player key gets PC biographies (secrets already
        // stripped) but not NPC bio tabs, which can hold GM-hidden notes.
        let biography = f.biography;
        if (args.viewerIsPlayer && a.type !== "character") biography = null;
        return {
          id: a.id,
          name: a.name,
          type: a.type,
          level: f.level,
          hp: f.hp,
          ac: f.ac,
          speed: f.speed,
          abilities: f.abilities,
          saves: f.saves,
          skills: f.skills,
          traits: f.traits,
          items: a.items.map(i => ({ id: i.id, name: i.name, type: i.type, img: i.img, hasImg: !!i.img && !i.img.includes("mystery-man") && !i.img.includes("icons/svg") })),
          notes: f.notes,
          biography,
        };
        `,
        { ...args, viewerIsPlayer: principal?.role === "player" }
      ),
  },

  {
    name: "set_actor_hp",
    description:
      "Set an actor's current HP to an absolute value, or apply a delta (damage/healing). Provide exactly one of `value` or `delta`. Uses the shared `system.attributes.hp` path (works on pf2e, dnd5e, and most systems).",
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
        if (!hp) return { error: "Actor has no system.attributes.hp on this system." };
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
      "Low-level actor update. Pass a `data` object of Foundry update paths to values (paths are game-system-specific), e.g. {\"system.attributes.hp.max\": 40}. Powerful but unguarded — prefer specific tools when one exists.",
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
