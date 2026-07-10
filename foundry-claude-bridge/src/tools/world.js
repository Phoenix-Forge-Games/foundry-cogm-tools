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
];
