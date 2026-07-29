import { z } from "zod";
import { foundry } from "../foundry-client.js";

/**
 * dnd5e-native extras. Each tool refuses cleanly on any other system, so they're
 * safe to register everywhere. Core actor/item/currency reads live in the shared
 * system-aware tools (see ../systems/adapter.js); these cover 5e-specific niceties.
 */
export const dnd5eTools = [
  {
    name: "dnd5e_spell_slots",
    description:
      "dnd5e only. Read a character's spell slots, or change them. Omit changes to just read. `restore:true` sets every level (and pact) back to max (as after a long rest). Or set a specific `level` (1-9, or 'pact') to `value`.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      restore: z.boolean().optional().describe("Reset all slots to max."),
      level: z.union([z.number(), z.string()]).optional().describe("Slot level 1-9, or 'pact'."),
      value: z.number().int().optional().describe("New current slots for `level`."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, restore, level, value } = args;
        if (game.system?.id !== "dnd5e") return { error: "dnd5e_spell_slots is dnd5e only (world runs '" + (game.system?.id || "?") + "')." };
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const n = name.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        const spells = a.system?.spells || {};
        const read = () => {
          const out = {};
          for (const [k, v] of Object.entries(a.system?.spells || {})) if (v && (v.max != null || v.value != null)) out[k] = { value: v.value, max: v.max, level: v.level };
          return out;
        };
        const upd = {};
        if (restore) {
          for (const [k, v] of Object.entries(spells)) if (v && v.max != null) upd["system.spells." + k + ".value"] = v.max;
        } else if (level != null && value != null) {
          const key = (String(level).toLowerCase() === "pact") ? "pact" : ("spell" + level);
          if (!(key in spells)) return { error: "No slot level '" + key + "' on this actor." };
          upd["system.spells." + key + ".value"] = value;
        }
        if (Object.keys(upd).length) await a.update(upd);
        return { system: "dnd5e", actor: a.name, changed: Object.keys(upd).length > 0, slots: read() };
        `,
        args
      ),
  },

  {
    name: "dnd5e_encounter_xp",
    description:
      "dnd5e only. Total the raw XP of a set of monsters by CR (5e CR->XP table). Provide `names` (actor/NPC names) and/or `fromCombat:true` to use the active combat's NPCs. Returns total raw XP and a per-creature breakdown (NOT the encounter-multiplier-adjusted value).",
    schema: {
      names: z.array(z.string()).optional(),
      fromCombat: z.boolean().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        if (game.system?.id !== "dnd5e") return { error: "dnd5e_encounter_xp is dnd5e only." };
        const CR_XP = { "0":10,"0.125":25,"0.25":50,"0.5":100,"1":200,"2":450,"3":700,"4":1100,"5":1800,"6":2300,"7":2900,"8":3900,"9":5000,"10":5900,"11":7200,"12":8400,"13":10000,"14":11500,"15":13000,"16":15000,"17":18000,"18":20000,"19":22000,"20":25000,"21":33000,"22":41000,"23":50000,"24":62000,"25":75000,"26":90000,"27":105000,"28":120000,"29":135000,"30":155000 };
        const crKey = (cr) => { if (cr == null) return null; const n = Number(cr); if (Number.isNaN(n)) return String(cr); if (n === 0.125) return "0.125"; if (n === 0.25) return "0.25"; if (n === 0.5) return "0.5"; return String(n); };
        const xpOf = (a) => { const cr = a.system?.details?.cr; const k = crKey(cr); const xp = (a.system?.details?.xp?.value != null) ? a.system.details.xp.value : (k != null ? CR_XP[k] : null); return { cr, xp: xp != null ? xp : 0 }; };
        const { names, fromCombat } = args;
        const actors = [];
        if (fromCombat && game.combat) for (const t of game.combat.turns) if (t.actor && t.actor.type === "npc") actors.push(t.actor);
        if (names && names.length) for (const nm of names) { const n = nm.toLowerCase(); const a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); if (a) actors.push(a); }
        if (!actors.length) return { error: "No creatures found (give names[] or fromCombat:true with an active combat)." };
        const breakdown = actors.map(a => { const o = xpOf(a); return { name: a.name, cr: o.cr, xp: o.xp }; });
        const total = breakdown.reduce((s, b) => s + (b.xp || 0), 0);
        return { system: "dnd5e", count: breakdown.length, totalXp: total, breakdown };
        `,
        args
      ),
  },

  {
    name: "dnd5e_award_xp",
    description:
      "dnd5e only. Add (or set) XP on player characters (system.details.xp.value). Provide `names` (character names; omit to award ALL player-owned characters) and `xp` (amount to add, or `set:true` to set the absolute value).",
    schema: {
      names: z.array(z.string()).optional(),
      xp: z.number().int(),
      set: z.boolean().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        if (game.system?.id !== "dnd5e") return { error: "dnd5e_award_xp is dnd5e only." };
        const { names, xp, set } = args;
        if (xp == null) return { error: "xp is required." };
        let targets = [];
        if (names && names.length) { for (const nm of names) { const n = nm.toLowerCase(); const a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); if (a) targets.push(a); } }
        else targets = game.actors.contents.filter(a => a.type === "character" && a.hasPlayerOwner);
        if (!targets.length) return { error: "No target characters found." };
        const results = [];
        for (const a of targets) {
          const cur = a.system?.details?.xp?.value ?? 0;
          const next = set ? xp : cur + xp;
          await a.update({ "system.details.xp.value": next });
          results.push({ actor: a.name, previous: cur, current: next });
        }
        return { system: "dnd5e", awarded: results };
        `,
        args
      ),
  },
];
