import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { SYS_HELPERS } from "../systems/adapter.js";

export const chatTools = [
  {
    name: "get_dice_rolls",
    description:
      "The most recent dice rolls from Foundry's chat log, newest first. Each entry: who rolled (character/alias), what it was for (flavor — e.g. a skill check, save, or attack), the formula, the total, and a system-aware outcome when detectable (PF2e degree-of-success; dnd5e nat-20 'critical' / nat-1 'fumble'). Use to see how recent checks and attacks landed.",
    schema: {
      limit: z.number().int().positive().max(100).optional().describe("How many rolls to return (default 20)."),
    },
    handler: (args) =>
      foundry.run(
        SYS_HELPERS + `
        const n = Math.min(Math.max(args.limit || 20, 1), 100);
        const strip = (s) => (s || "").replace(/<[^>]*>/g, " ").replace(/\\s+/g, " ").trim();
        const msgs = game.messages.contents;
        const out = [];
        for (let i = msgs.length - 1; i >= 0 && out.length < n; i--) {
          const m = msgs[i];
          const rolls = m.rolls ?? [];
          if (!rolls.length) continue;
          out.push({
            when: m.timestamp ? new Date(m.timestamp).toISOString() : null,
            by: m.speaker?.alias || m.author?.name || "?",
            flavor: strip(m.flavor) || null,
            outcome: sysRollOutcome(m),
            rolls: rolls.map((r) => ({ formula: r.formula, total: r.total })),
          });
        }
        return out; // newest first
      `,
        { limit: args.limit }
      ),
  },
];
