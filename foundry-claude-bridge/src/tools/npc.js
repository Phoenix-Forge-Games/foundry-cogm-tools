import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * Actor + folder creation tools for building module content.
 */
export const npcTools = [
  {
    name: "create_folder",
    description:
      "Create (or reuse) a folder for organizing documents. type e.g. 'Actor','JournalEntry','Scene','Item'. Optional parent folder name. Returns the folder id.",
    schema: {
      name: z.string(),
      type: z.string().optional().describe("Document type; default 'Actor'."),
      parent: z.string().optional().describe("Parent folder name (optional)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, type = "Actor", parent } = args;
        let parentId = null;
        if (parent) { const pf = game.folders.find(f => f.type === type && f.name === parent); parentId = pf?.id ?? null; }
        let f = game.folders.find(x => x.type === type && x.name === name && (parent ? x.folder?.id === parentId : true));
        if (!f) f = await Folder.create({ name, type, folder: parentId });
        return { id: f.id, name: f.name, type };
        `,
        args
      ),
  },

  {
    name: "list_folders",
    description:
      "List folders (id, name, type, parent, item count) to discover names/hierarchy before create_folder / delete_folder. Optional type filter ('Actor','JournalEntry','Scene','Item',…) and name substring.",
    schema: {
      type: z.string().optional().describe("Document type filter."),
      name: z.string().optional().describe("Name substring filter."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { type, name } = args;
        let fs = game.folders.contents;
        if (type) fs = fs.filter(f => f.type === type);
        if (name) { const n = name.toLowerCase(); fs = fs.filter(f => f.name.toLowerCase().includes(n)); }
        return fs.map(f => ({ id: f.id, name: f.name, type: f.type, parent: f.folder?.name ?? null, contents: f.contents?.length ?? null }));
        `,
        args
      ),
  },

  {
    name: "create_actor",
    description:
      "Create an actor from scratch. Provide name, type (npc default), optional img/tokenImg, folder name (created if missing), and PF2e system data + items. For mechanically-correct creatures, prefer clone_actor instead.",
    schema: {
      name: z.string(),
      type: z.string().optional().describe("npc (default), character, loot, hazard, vehicle, familiar."),
      img: z.string().optional().describe("Portrait path, e.g. from generate_image."),
      tokenImg: z.string().optional().describe("Token image path (defaults to img)."),
      folder: z.string().optional(),
      system: z.record(z.any()).optional().describe("PF2e system data object."),
      items: z.array(z.record(z.any())).optional().describe("Embedded items (attacks, actions, gear)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, type = "npc", img, tokenImg, folder, system, items } = args;
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "Actor" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "Actor" }); folderId = f.id; }
        const data = { name, type };
        if (img) data.img = img;
        if (system) data.system = system;
        if (items) data.items = items;
        if (folderId) data.folder = folderId;
        data.prototypeToken = { texture: { src: tokenImg || img || undefined } };
        const actor = await Actor.create(data);
        return { id: actor.id, name: actor.name, type: actor.type, folder: folder || null };
        `,
        args
      ),
  },

  {
    name: "clone_actor",
    description:
      "Duplicate an existing actor (by id or name) into a new actor — renaming, re-foldering, and reskinning (img/tokenImg). Best way to make mechanically-valid NPCs: clone a suitable creature, then reskin its art.",
    schema: {
      sourceId: z.string().optional(),
      sourceName: z.string().optional(),
      newName: z.string(),
      folder: z.string().optional(),
      img: z.string().optional(),
      tokenImg: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { sourceId, sourceName, newName, folder, img, tokenImg } = args;
        let src = sourceId ? game.actors.get(sourceId) : null;
        if (!src && sourceName) { const n = sourceName.toLowerCase(); src = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!src) return { error: "Source actor not found." };
        const data = src.toObject();
        delete data._id;
        data.name = newName;
        if (img) data.img = img;
        if (tokenImg) foundry.utils.setProperty(data, "prototypeToken.texture.src", tokenImg);
        if (folder) { let f = game.folders.find(x => x.type === "Actor" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "Actor" }); data.folder = f.id; }
        const actor = await Actor.create(data);
        return { id: actor.id, name: actor.name };
        `,
        args
      ),
  },

  {
    name: "set_actor_image",
    description: "Attach/replace an actor's portrait (img) and/or prototype token image.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      img: z.string().optional(),
      tokenImg: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, img, tokenImg } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const n = name.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        const u = {};
        if (img) u.img = img;
        if (tokenImg) u["prototypeToken.texture.src"] = tokenImg;
        if (!Object.keys(u).length) return { error: "Provide img and/or tokenImg." };
        await a.update(u);
        return { id: a.id, name: a.name, img: a.img, tokenSrc: a.prototypeToken?.texture?.src };
        `,
        args
      ),
  },

  {
    name: "add_actor_items",
    description:
      "Add embedded items (gear, loot, coins, etc.) to an existing actor by id or name. items: array of PF2e item data objects (each needs name + type). For coins, use type 'treasure' with system.price.value.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      items: z.array(z.record(z.any())).describe("PF2e item data objects."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, items } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const n = name.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        const docs = await a.createEmbeddedDocuments("Item", items);
        return { actor: a.name, added: docs.map(d => d.name) };
        `,
        args
      ),
  },

  {
    name: "update_actor_item",
    description:
      "Update fields on an embedded item of an actor (by item id or name) — e.g. set img, runes, quantity. `data` is a dot-path object like {\"img\":\"assets/x.png\"} or {\"system.runes.potency\":1}.",
    schema: {
      actorId: z.string().optional(),
      actorName: z.string().optional(),
      itemId: z.string().optional(),
      itemName: z.string().optional(),
      data: z.record(z.any()),
    },
    handler: (args) =>
      foundry.run(
        `
        const { actorId, actorName, itemId, itemName, data } = args;
        let a = actorId ? game.actors.get(actorId) : null;
        if (!a && actorName) { const n = actorName.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        let i = itemId ? a.items.get(itemId) : null;
        if (!i && itemName) { const n = itemName.toLowerCase(); i = a.items.find(x => x.name.toLowerCase() === n) || a.items.find(x => x.name.toLowerCase().includes(n)); }
        if (!i) return { error: "Item not found on actor." };
        await a.updateEmbeddedDocuments("Item", [{ _id: i.id, ...data }]);
        return { actor: a.name, item: i.name, updated: Object.keys(data) };
        `,
        args
      ),
  },

  {
    name: "add_currency",
    description:
      "Add coins directly to an actor's PF2e currency (real gp/sp/cp/pp via the system's coin handling), NOT as a separate item. Amounts default to 0.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      pp: z.number().optional(),
      gp: z.number().optional(),
      sp: z.number().optional(),
      cp: z.number().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, pp = 0, gp = 0, sp = 0, cp = 0 } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const n = name.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        if (!a.inventory?.addCoins) return { error: "This actor/system has no coin API (not PF2e?)." };
        await a.inventory.addCoins({ pp, gp, sp, cp });
        return { actor: a.name, added: { pp, gp, sp, cp }, totalGp: a.inventory.coins?.goldValue ?? null };
        `,
        args
      ),
  },

  {
    name: "remove_actor_items",
    description: "Remove embedded items from an actor by exact name (removes all matches). itemNames: array of names.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      itemNames: z.array(z.string()),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, itemNames } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const n = name.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        const ids = a.items.filter(i => itemNames.includes(i.name)).map(i => i.id);
        if (ids.length) await a.deleteEmbeddedDocuments("Item", ids);
        return { actor: a.name, removed: ids.length };
        `,
        args
      ),
  },

  {
    name: "delete_actor",
    description:
      "Delete an actor by id (preferred) or exact name. DESTRUCTIVE — two-step: the first call deletes nothing and returns a preview + a one-time `confirm` token; call again with that token to actually delete. Refuses ambiguous name matches.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const m = game.actors.filter(x => x.name === name); if (m.length > 1) return { error: "Multiple actors named '" + name + "'; use id." }; a = m[0]; }
        if (!a) return { error: "Actor not found." };
        return { id: a.id, name: a.name, type: a.type, items: a.items.size };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "actor:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const a = game.actors.get(args.id);
        if (!a) return { error: "Actor no longer exists (id " + args.id + ")." };
        const info = { id: a.id, name: a.name };
        await a.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },

  {
    name: "delete_folder",
    description:
      "Delete a folder by name + type (default Actor). deleteContents:true also deletes documents & subfolders inside; false moves contents up a level. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes.",
    schema: {
      name: z.string(),
      type: z.string().optional(),
      deleteContents: z.boolean().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { name, type = "Actor" } = args;
        const f = game.folders.find(x => x.type === type && x.name === name);
        if (!f) return { error: "Folder not found." };
        return { id: f.id, name: f.name, type, contents: f.contents?.length ?? 0, subfolders: f.children?.length ?? 0, deleteContents: !!args.deleteContents };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "folder:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const f = game.folders.get(args.id);
        if (!f) return { error: "Folder no longer exists (id " + args.id + ")." };
        const info = { id: f.id, name: f.name, type: f.type };
        await f.delete({ deleteSubfolders: args.deleteContents, deleteContents: args.deleteContents });
        return { deleted: info, deleteContents: !!args.deleteContents };
        `,
        { id: found.id, deleteContents: args.deleteContents }
      );
    },
  },
];
