import { z } from "zod";
import { foundry } from "../foundry-client.js";

/**
 * World settings tools. Foundry settings are keyed by "namespace" (module/system
 * id or "core") and a key. list_settings helps discover what's registered.
 */
export const settingTools = [
  {
    name: "list_settings",
    description:
      "List registered world-scope settings (namespace, key, current value). Optional namespace filter, e.g. 'core' or a system/module id.",
    schema: {
      namespace: z.string().optional(),
      limit: z.number().int().positive().max(500).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { namespace, limit = 200 } = args;
        const out = [];
        for (const [fullKey, cfg] of game.settings.settings.entries()) {
          if (cfg.scope !== "world") continue;
          const [ns, key] = fullKey.split(".");
          if (namespace && ns !== namespace) continue;
          let value = null;
          try { value = game.settings.get(ns, key); } catch {}
          out.push({ namespace: ns, key, value });
          if (out.length >= limit) break;
        }
        return out;
        `,
        args
      ),
  },

  {
    name: "get_setting",
    description: "Get a single world setting value by namespace and key.",
    schema: {
      namespace: z.string().describe("e.g. 'core', the game system id, or a module id."),
      key: z.string(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { namespace, key } = args;
        try {
          return { namespace, key, value: game.settings.get(namespace, key) };
        } catch (e) {
          return { error: "Setting not found or not readable: " + e.message };
        }
        `,
        args
      ),
  },

  {
    name: "set_setting",
    description:
      "Set a world setting value. Powerful and unguarded — changing system/core settings can affect all players. Use deliberately.",
    schema: {
      namespace: z.string(),
      key: z.string(),
      value: z.any().describe("New value (type must match the setting's type)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { namespace, key, value } = args;
        try {
          await game.settings.set(namespace, key, value);
          return { namespace, key, value: game.settings.get(namespace, key) };
        } catch (e) {
          return { error: "Failed to set: " + e.message };
        }
        `,
        args
      ),
  },
];
