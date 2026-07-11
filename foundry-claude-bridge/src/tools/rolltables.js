import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * RollTable tools: CRUD over game.tables plus draw (roll on the table). Results
 * are text entries with a weight and a numeric range; ranges auto-assign 1..N by
 * weight when not given, and the formula defaults to "1d<max>".
 */
const RESULT_SCHEMA = z.object({
  text: z.string(),
  weight: z.number().int().positive().optional().describe("Relative weight (default 1)."),
  range: z.array(z.number()).length(2).optional().describe("[low, high] on the formula; auto-assigned if omitted."),
});

export const rolltableTools = [
  {
    name: "list_rolltables",
    description: "List roll tables (id, name, formula, result count, folder). Optional name substring.",
    schema: { name: z.string().optional(), limit: z.number().int().positive().max(200).optional() },
    handler: (args) =>
      foundry.run(
        `
        const { name, limit = 100 } = args;
        let ts = game.tables.contents;
        if (name) { const n = name.toLowerCase(); ts = ts.filter(t => t.name.toLowerCase().includes(n)); }
        return ts.slice(0, limit).map(t => ({ id: t.id, name: t.name, formula: t.formula, results: t.results.size, folder: t.folder?.name ?? null }));
        `,
        args
      ),
  },

  {
    name: "get_rolltable",
    description: "Get a roll table with its results (range, text, weight), by id or name.",
    schema: { id: z.string().optional(), name: z.string().optional() },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let t = id ? game.tables.get(id) : null;
        if (!t && name) { const n = name.toLowerCase(); t = game.tables.find(x => x.name.toLowerCase() === n) || game.tables.find(x => x.name.toLowerCase().includes(n)); }
        if (!t) return { error: "Roll table not found." };
        return { id: t.id, name: t.name, formula: t.formula, description: t.description ?? null, folder: t.folder?.name ?? null,
          results: t.results.contents.sort((a,b)=>(a.range?.[0]??0)-(b.range?.[0]??0)).map(r => ({ range: r.range, text: r.text ?? r.name ?? "", weight: r.weight })) };
        `,
        args
      ),
  },

  {
    name: "create_rolltable",
    description:
      "Create a roll table. results: array of {text, weight?, range?}. Ranges auto-assign 1..N by weight when omitted; formula defaults to '1d<max>'. Optional description + folder. Returns id.",
    schema: {
      name: z.string(),
      results: z.array(RESULT_SCHEMA),
      formula: z.string().optional().describe("Dice formula; default '1d<max range>'."),
      description: z.string().optional(),
      folder: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, results = [], formula, description, folder } = args;
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "RollTable" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "RollTable" }); folderId = f.id; }
        let cursor = 1; const built = [];
        for (const r of results) {
          const weight = r.weight ?? 1;
          const range = Array.isArray(r.range) ? r.range : [cursor, cursor + weight - 1];
          cursor = range[1] + 1;
          built.push({ type: CONST.TABLE_RESULT_TYPES.TEXT, text: r.text, weight, range });
        }
        const max = built.length ? Math.max(...built.map(b => b.range[1])) : 1;
        const data = { name, formula: formula || ("1d" + max), results: built };
        if (description) data.description = description;
        if (folderId) data.folder = folderId;
        const t = await RollTable.create(data);
        return { id: t.id, name: t.name, entries: t.results.size, formula: t.formula, folder: folder || null };
        `,
        args
      ),
  },

  {
    name: "add_rolltable_results",
    description:
      "Append results to an existing roll table (by id or name). New ranges continue after the current max; pass reformula:true to bump the table's formula to '1d<newMax>'.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      results: z.array(RESULT_SCHEMA),
      reformula: z.boolean().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, results = [], reformula } = args;
        let t = id ? game.tables.get(id) : null;
        if (!t && name) { const n = name.toLowerCase(); t = game.tables.find(x => x.name.toLowerCase() === n) || game.tables.find(x => x.name.toLowerCase().includes(n)); }
        if (!t) return { error: "Roll table not found." };
        let cursor = 1;
        for (const r of t.results) cursor = Math.max(cursor, (r.range?.[1] ?? 0) + 1);
        const built = [];
        for (const r of results) {
          const weight = r.weight ?? 1;
          const range = Array.isArray(r.range) ? r.range : [cursor, cursor + weight - 1];
          cursor = range[1] + 1;
          built.push({ type: CONST.TABLE_RESULT_TYPES.TEXT, text: r.text, weight, range });
        }
        await t.createEmbeddedDocuments("TableResult", built);
        if (reformula) await t.update({ formula: "1d" + (cursor - 1) });
        return { table: t.name, added: built.length, entries: t.results.size, formula: t.formula };
        `,
        args
      ),
  },

  {
    name: "update_rolltable",
    description: "Update a roll table's own fields by id or name. `data` is a dot-path object, e.g. {\"name\":\"…\",\"formula\":\"1d20\",\"description\":\"…\"}. (For entries use add_rolltable_results.)",
    schema: { id: z.string().optional(), name: z.string().optional(), data: z.record(z.any()) },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, data } = args;
        let t = id ? game.tables.get(id) : null;
        if (!t && name) { const n = name.toLowerCase(); t = game.tables.find(x => x.name.toLowerCase() === n) || game.tables.find(x => x.name.toLowerCase().includes(n)); }
        if (!t) return { error: "Roll table not found." };
        await t.update(data || {});
        return { id: t.id, name: t.name, updated: Object.keys(data || {}) };
        `,
        args
      ),
  },

  {
    name: "draw_rolltable",
    description:
      "Draw (roll) from a roll table by id or name. Returns the rolled total and the result text(s). toChat:true (default) also posts the draw to chat.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      toChat: z.boolean().optional().describe("Post the draw to chat (default true)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, toChat = true } = args;
        let t = id ? game.tables.get(id) : null;
        if (!t && name) { const n = name.toLowerCase(); t = game.tables.find(x => x.name.toLowerCase() === n) || game.tables.find(x => x.name.toLowerCase().includes(n)); }
        if (!t) return { error: "Roll table not found." };
        const draw = await t.draw({ displayChat: toChat });
        return { table: t.name, roll: draw.roll?.total ?? null, results: draw.results.map(r => r.text ?? r.name ?? "(result)") };
        `,
        args
      ),
  },

  {
    name: "delete_rolltable",
    description:
      "Delete a roll table by id (preferred) or exact name. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses ambiguous name matches.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let t = id ? game.tables.get(id) : null;
        if (!t && name) { const m = game.tables.filter(x => x.name === name); if (m.length > 1) return { error: "Multiple tables named '" + name + "'; use id." }; t = m[0]; }
        if (!t) return { error: "Roll table not found." };
        return { id: t.id, name: t.name, results: t.results.size };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "rolltable:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const t = game.tables.get(args.id);
        if (!t) return { error: "Roll table no longer exists (id " + args.id + ")." };
        const info = { id: t.id, name: t.name };
        await t.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },
];
