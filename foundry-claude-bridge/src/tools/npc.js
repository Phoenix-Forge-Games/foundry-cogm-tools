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
      "Create (or reuse) a folder, with REAL nesting. type e.g. 'Actor','JournalEntry','Scene','Item'. Nest by any of: parentId (a folder id — most reliable, from list_folders), parent (a single parent folder NAME), or a slash path in `name` (e.g. 'Part 3/Part 4/Area G' — each level is created/reused). Missing ancestors are auto-created. Returns the folder id and its full path so you can verify nesting without looking at the sidebar.",
    schema: {
      name: z.string().describe("Folder name, or a slash path like 'Part 4/Area G' to nest."),
      type: z.string().optional().describe("Document type; default 'Actor'."),
      parent: z.string().optional().describe("Single parent folder name (one level up)."),
      parentId: z.string().optional().describe("Parent folder id — unambiguous; preferred for deep/ambiguous trees."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name: rawName, type = "Actor", parent, parentId } = args;
        const segs = String(rawName).split("/").map(s => s.trim()).filter(Boolean);
        const finalName = segs.pop();
        if (!finalName) return { error: "Empty folder name." };
        const ancestors = [];
        if (parent) ancestors.push(...String(parent).split("/").map(s => s.trim()).filter(Boolean));
        ancestors.push(...segs); // any leading segments from a slashed name
        let parentFolderId = null;
        if (parentId) {
          const pf = game.folders.get(parentId);
          if (!pf) return { error: "parentId not found: " + parentId };
          if (pf.type !== type) return { error: "parentId is a '" + pf.type + "' folder, not '" + type + "'." };
          parentFolderId = pf.id;
        }
        const childOf = (nm, pid) => game.folders.find(f => f.type === type && f.name === nm && (f.folder?.id ?? null) === (pid ?? null));
        for (const nm of ancestors) {
          let f = childOf(nm, parentFolderId);
          if (!f) f = await Folder.create({ name: nm, type, folder: parentFolderId });
          parentFolderId = f.id;
        }
        let leaf = childOf(finalName, parentFolderId);
        if (!leaf) leaf = await Folder.create({ name: finalName, type, folder: parentFolderId });
        const pathOf = (f) => { const p = []; let c = f; while (c) { p.unshift(c.name); c = c.folder; } return p.join(" / "); };
        return { id: leaf.id, name: leaf.name, type, parentId: parentFolderId, path: pathOf(leaf) };
        `,
        args
      ),
  },

  {
    name: "list_folders",
    description:
      "List folders with their FULL path (id, name, type, path, parent, item count) to discover names/hierarchy before create_folder / move_to_folder / delete_folder. Optional type filter ('Actor','JournalEntry','Scene','Item',…) and name substring.",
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
        const pathOf = (f) => { const p = []; let c = f; while (c) { p.unshift(c.name); c = c.folder; } return p.join(" / "); };
        return fs.map(f => ({ id: f.id, name: f.name, type: f.type, path: pathOf(f), parent: f.folder?.name ?? null, contents: f.contents?.length ?? null }));
        `,
        args
      ),
  },

  {
    name: "move_to_folder",
    description:
      "Move a document (or a folder) into a folder — for organizing, non-destructive. documentType: Actor|Item|JournalEntry|Scene|Folder. Identify it by id or name (must be unambiguous). Destination: folderId (preferred) or folder (name), or toRoot:true for the top level. Moving a Folder RE-PARENTS it (nest one folder under another). Returns the new full path.",
    schema: {
      documentType: z.enum(["Actor", "Item", "JournalEntry", "Scene", "Folder"]),
      id: z.string().optional(),
      name: z.string().optional().describe("Name (substring) if id unknown; must be unambiguous."),
      folderId: z.string().optional().describe("Destination folder id (preferred)."),
      folder: z.string().optional().describe("Destination folder name (must be unambiguous for the type)."),
      toRoot: z.boolean().optional().describe("Move to the top level (no folder)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { documentType, id, name, folderId, folder, toRoot } = args;
        const cols = { Actor: game.actors, Item: game.items, JournalEntry: game.journal, Scene: game.scenes, Folder: game.folders };
        const col = cols[documentType];
        if (!col) return { error: "Unsupported documentType: " + documentType };
        let doc = id ? col.get(id) : null;
        if (!doc && name) {
          const n = name.toLowerCase();
          let m = col.filter(x => x.name.toLowerCase() === n);
          if (!m.length) m = col.filter(x => x.name.toLowerCase().includes(n));
          if (m.length > 1) return { error: m.length + " '" + name + "' matches for " + documentType + "; use id." };
          doc = m[0];
        }
        if (!doc) return { error: documentType + " not found." };
        // Destination folder must match the moved thing's document-type.
        const destType = documentType === "Folder" ? doc.type : documentType;
        let target = null;
        if (!toRoot) {
          if (folderId) { target = game.folders.get(folderId); if (!target) return { error: "folderId not found: " + folderId }; }
          else if (folder) {
            const fn = folder.toLowerCase();
            let fm = game.folders.filter(f => f.type === destType && f.name.toLowerCase() === fn);
            if (!fm.length) fm = game.folders.filter(f => f.type === destType && f.name.toLowerCase().includes(fn));
            if (fm.length > 1) return { error: fm.length + " '" + folder + "' folders of type " + destType + "; use folderId." };
            target = fm[0];
          } else return { error: "Specify folderId, folder, or toRoot:true." };
          if (!target) return { error: "Destination folder not found (type " + destType + ")." };
          if (target.type !== destType) return { error: "Destination is a '" + target.type + "' folder, but this is a " + destType + "." };
        }
        // Cycle guard: a folder can't move into itself or a descendant.
        if (documentType === "Folder" && target) {
          let c = target;
          while (c) { if (c.id === doc.id) return { error: "Cannot move a folder into itself or its own descendant." }; c = c.folder; }
        }
        await doc.update({ folder: toRoot ? null : target.id });
        const pathOf = (f) => { const p = []; let c = f; while (c) { p.unshift(c.name); c = c.folder; } return p.join(" / "); };
        const location = documentType === "Folder" ? pathOf(doc) : (toRoot ? "(root)" : pathOf(target));
        return { moved: doc.name, documentType, location, folderId: toRoot ? null : target.id };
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
      "Add coins to an actor's currency (system-aware). pf2e uses its coin API (pp/gp/sp/cp); dnd5e updates system.currency (pp/gp/ep/sp/cp). Amounts default to 0; negatives subtract (floored at 0).",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      pp: z.number().optional(),
      gp: z.number().optional(),
      ep: z.number().optional().describe("Electrum (dnd5e only)."),
      sp: z.number().optional(),
      cp: z.number().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, pp = 0, gp = 0, ep = 0, sp = 0, cp = 0 } = args;
        let a = id ? game.actors.get(id) : null;
        if (!a && name) { const n = name.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        const sysId = game.system?.id;
        if (sysId === "pf2e") {
          if (!a.inventory?.addCoins) return { error: "PF2e coin API unavailable on this actor." };
          await a.inventory.addCoins({ pp, gp, sp, cp });
          return { system: "pf2e", actor: a.name, added: { pp, gp, sp, cp }, totalGp: a.inventory.coins?.goldValue ?? null };
        }
        if (sysId === "dnd5e") {
          const cur = a.system?.currency || {};
          const upd = {};
          const bump = (k, d) => { if (d) upd["system.currency." + k] = Math.max(0, (cur[k] || 0) + d); };
          bump("pp", pp); bump("gp", gp); bump("ep", ep); bump("sp", sp); bump("cp", cp);
          if (!Object.keys(upd).length) return { error: "No amounts given." };
          await a.update(upd);
          const c = a.system?.currency || {};
          return { system: "dnd5e", actor: a.name, added: { pp, gp, ep, sp, cp }, currency: { pp: c.pp, gp: c.gp, ep: c.ep, sp: c.sp, cp: c.cp } };
        }
        return { error: "add_currency supports pf2e and dnd5e; this world runs '" + (sysId || "unknown") + "'. Use update_actor for its currency path." };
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
