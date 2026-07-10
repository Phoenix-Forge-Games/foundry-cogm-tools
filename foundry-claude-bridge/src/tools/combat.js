import { z } from "zod";
import { foundry } from "../foundry-client.js";

/**
 * Combat tracker tools. Operates on the active combat encounter.
 */
export const combatTools = [
  {
    name: "get_combat",
    description:
      "Get the current combat encounter: round, whose turn it is, and the initiative order with each combatant's HP. Returns {active:false} if no combat is running.",
    schema: {},
    handler: () =>
      foundry.run(`
        const c = game.combat;
        if (!c) return { active: false };
        return {
          active: true,
          round: c.round,
          turn: c.turn,
          started: c.started,
          current: c.combatant?.name ?? null,
          combatants: c.turns.map((t, idx) => ({
            index: idx,
            name: t.name,
            actorId: t.actorId,
            initiative: t.initiative,
            isCurrent: idx === c.turn,
            defeated: t.isDefeated,
            hp: t.actor?.system?.attributes?.hp
              ? { value: t.actor.system.attributes.hp.value, max: t.actor.system.attributes.hp.max }
              : null,
          })),
        };
      `),
  },

  {
    name: "advance_combat",
    description:
      "Advance the combat tracker. action: 'next' (next turn), 'previous', 'nextRound', 'start', or 'end'. Requires an active combat (except 'start').",
    schema: {
      action: z.enum(["next", "previous", "nextRound", "start", "end"]),
    },
    handler: (args) =>
      foundry.run(
        `
        const { action } = args;
        const c = game.combat;
        if (!c) return { error: "No active combat." };
        if (action === "next") await c.nextTurn();
        else if (action === "previous") await c.previousTurn();
        else if (action === "nextRound") await c.nextRound();
        else if (action === "start") await c.startCombat();
        else if (action === "end") await c.endCombat();
        return {
          action,
          round: game.combat?.round ?? null,
          current: game.combat?.combatant?.name ?? null,
        };
        `,
        args
      ),
  },

  {
    name: "set_initiative",
    description:
      "Set a combatant's initiative by actor name or combatant name in the current combat.",
    schema: {
      name: z.string().describe("Combatant or actor name (substring match)."),
      value: z.number().describe("Initiative value."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, value } = args;
        const c = game.combat;
        if (!c) return { error: "No active combat." };
        const n = name.toLowerCase();
        const t = c.turns.find(x => x.name.toLowerCase().includes(n));
        if (!t) return { error: "Combatant not found." };
        await c.setInitiative(t.id, value);
        return { combatant: t.name, initiative: value };
        `,
        args
      ),
  },
];
