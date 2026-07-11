import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * Macro tools. A Macro is either type "script" (JS run in the Foundry client with
 * the standard macro context: actor/token/character/game/canvas/speaker) or type
 * "chat" (chat text / roll expression). Full CRUD + execute.
 */
export const macroTools = [
  {
    name: "list_macros",
    description:
      "List macros (id, name, type [script|chat], folder, author). Optional name substring and type filter.",
    schema: {
      name: z.string().optional(),
      type: z.string().optional().describe("'script' or 'chat'."),
      limit: z.number().int().positive().max(300).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, type, limit = 200 } = args;
        let ms = game.macros.contents;
        if (type) ms = ms.filter(m => m.type === type);
        if (name) { const n = name.toLowerCase(); ms = ms.filter(m => m.name.toLowerCase().includes(n)); }
        return ms.slice(0, limit).map(m => ({ id: m.id, name: m.name, type: m.type, folder: m.folder?.name ?? null, author: m.author?.name ?? null }));
        `,
        args
      ),
  },

  {
    name: "get_macro",
    description: "Get a macro's full detail including its command/code, by id or name.",
    schema: { id: z.string().optional(), name: z.string().optional() },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let m = id ? game.macros.get(id) : null;
        if (!m && name) { const n = name.toLowerCase(); m = game.macros.find(x => x.name.toLowerCase() === n) || game.macros.find(x => x.name.toLowerCase().includes(n)); }
        if (!m) return { error: "Macro not found." };
        return { id: m.id, name: m.name, type: m.type, scope: m.scope, img: m.img, folder: m.folder?.name ?? null, command: m.command };
        `,
        args
      ),
  },

  {
    name: "create_macro",
    description:
      "Create a macro. type 'script' = JS in `command`, executed in the Foundry client with the standard macro context (actor, token, character, speaker, game, canvas); type 'chat' = chat text or a roll expression like '/r 1d20+5'. Optional img + folder (created if missing). Returns id.",
    schema: {
      name: z.string(),
      command: z.string().describe("Macro body: JS for 'script', or chat/roll text for 'chat'."),
      type: z.enum(["script", "chat"]).optional().describe("Default 'script'."),
      img: z.string().optional(),
      folder: z.string().optional().describe("Macro folder name (created if missing)."),
      scope: z.enum(["global", "actors", "actor"]).optional().describe("Default 'global'."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, command, type = "script", img, folder, scope = "global" } = args;
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "Macro" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "Macro" }); folderId = f.id; }
        const data = { name, type, command, scope };
        if (img) data.img = img;
        if (folderId) data.folder = folderId;
        const m = await Macro.create(data);
        return { id: m.id, name: m.name, type: m.type, folder: folder || null };
        `,
        args
      ),
  },

  {
    name: "update_macro",
    description:
      "Update a macro by id or name. `data` is a dot-path update object, e.g. {\"command\":\"…new code…\",\"name\":\"…\",\"img\":\"…\"}.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      data: z.record(z.any()).describe("Foundry update object with dot-path keys."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, data } = args;
        let m = id ? game.macros.get(id) : null;
        if (!m && name) { const n = name.toLowerCase(); m = game.macros.find(x => x.name.toLowerCase() === n) || game.macros.find(x => x.name.toLowerCase().includes(n)); }
        if (!m) return { error: "Macro not found." };
        await m.update(data || {});
        return { id: m.id, name: m.name, updated: Object.keys(data || {}) };
        `,
        args
      ),
  },

  {
    name: "delete_macro",
    description:
      "Delete a macro by id (preferred) or exact name. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses ambiguous name matches.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let m = id ? game.macros.get(id) : null;
        if (!m && name) { const arr = game.macros.filter(x => x.name === name); if (arr.length > 1) return { error: "Multiple macros named '" + name + "'; use id." }; m = arr[0]; }
        if (!m) return { error: "Macro not found." };
        return { id: m.id, name: m.name, type: m.type };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "macro:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const m = game.macros.get(args.id);
        if (!m) return { error: "Macro no longer exists (id " + args.id + ")." };
        const info = { id: m.id, name: m.name };
        await m.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },

  {
    name: "execute_macro",
    description:
      "Run a macro (by id or name) in the Foundry client as the bridge's GM user. Script macros execute their code; chat macros post to chat. Optional actorName runs it 'as' that actor (sets actor/token/speaker context). Note: a script macro runs whatever code it contains.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      actorName: z.string().optional().describe("Run with this actor as context (its first token if placed)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, actorName } = args;
        let m = id ? game.macros.get(id) : null;
        if (!m && name) { const n = name.toLowerCase(); m = game.macros.find(x => x.name.toLowerCase() === n) || game.macros.find(x => x.name.toLowerCase().includes(n)); }
        if (!m) return { error: "Macro not found." };
        let scope = {};
        if (actorName) {
          const an = actorName.toLowerCase();
          const a = game.actors.find(x => x.name.toLowerCase() === an) || game.actors.find(x => x.name.toLowerCase().includes(an));
          if (!a) return { error: "Actor not found: " + actorName };
          const token = a.getActiveTokens?.()[0] ?? null;
          scope = { actor: a, token: token ?? undefined, speaker: token ? { token: token.id } : { actor: a.id } };
        }
        let result;
        try { result = await m.execute(scope); } catch (e) { return { error: "Macro threw: " + e.message }; }
        return { executed: m.name, type: m.type, result: (result && typeof result === "object") ? "(returned object)" : (result ?? null) };
        `,
        args
      ),
  },
];
