import { z } from "zod";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * Item tools. Covers the world item directory (game.items). Items owned by an
 * actor are visible via get_actor's item list; use get_actor_item for detail.
 */
export const itemTools = [
  {
    name: "list_items",
    description:
      "List items in the world item directory. Filter by type (weapon, armor, equipment, consumable, spell, feat, action, etc.) and/or name substring.",
    schema: {
      type: z.string().optional(),
      name: z.string().optional(),
      limit: z.number().int().positive().max(300).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { type, name, limit = 100 } = args;
        let items = game.items.contents;
        if (type) items = items.filter(i => i.type === type);
        if (name) {
          const n = name.toLowerCase();
          items = items.filter(i => i.name.toLowerCase().includes(n));
        }
        return items.slice(0, limit).map(i => ({
          id: i.id,
          name: i.name,
          type: i.type,
          level: i.system?.level?.value ?? null,
          rarity: i.system?.traits?.rarity ?? null,
        }));
        `,
        args
      ),
  },

  {
    name: "get_item",
    description:
      "Get full detail for a world item by id or name. Includes description, level, price, traits, and system data.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let i = id ? game.items.get(id) : null;
        if (!i && name) {
          const n = name.toLowerCase();
          i = game.items.find(x => x.name.toLowerCase() === n)
            || game.items.find(x => x.name.toLowerCase().includes(n));
        }
        if (!i) return { error: "Item not found." };
        const strip = (html) => {
          const div = document.createElement("div");
          div.innerHTML = html || "";
          return (div.textContent || "").trim();
        };
        const sys = i.system ?? {};
        return {
          id: i.id,
          name: i.name,
          type: i.type,
          level: sys.level?.value ?? null,
          price: sys.price?.value ?? null,
          traits: sys.traits?.value ?? [],
          rarity: sys.traits?.rarity ?? null,
          description: strip(sys.description?.value),
        };
        `,
        args
      ),
  },

  {
    name: "get_actor_item",
    description:
      "Get detail for an item owned by a specific actor. Provide actor id/name and the item id or name.",
    schema: {
      actorId: z.string().optional(),
      actorName: z.string().optional(),
      itemId: z.string().optional(),
      itemName: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { actorId, actorName, itemId, itemName } = args;
        let a = actorId ? game.actors.get(actorId) : null;
        if (!a && actorName) {
          const n = actorName.toLowerCase();
          a = game.actors.find(x => x.name.toLowerCase() === n)
            || game.actors.find(x => x.name.toLowerCase().includes(n));
        }
        if (!a) return { error: "Actor not found." };
        let i = itemId ? a.items.get(itemId) : null;
        if (!i && itemName) {
          const n = itemName.toLowerCase();
          i = a.items.find(x => x.name.toLowerCase() === n)
            || a.items.find(x => x.name.toLowerCase().includes(n));
        }
        if (!i) return { error: "Item not found on actor." };
        const strip = (html) => {
          const div = document.createElement("div");
          div.innerHTML = html || "";
          return (div.textContent || "").trim();
        };
        const sys = i.system ?? {};
        return {
          actor: a.name,
          id: i.id,
          name: i.name,
          type: i.type,
          level: sys.level?.value ?? null,
          quantity: sys.quantity ?? null,
          traits: sys.traits?.value ?? [],
          description: strip(sys.description?.value),
        };
        `,
        args
      ),
  },

  {
    name: "create_item",
    description:
      "Create a world item (weapon, armor, equipment, consumable, etc.) with PF2e system data, in an optional Item folder. Returns id. `description` (HTML) is placed into system.description.value.",
    schema: {
      name: z.string(),
      type: z.string().describe("weapon, armor, equipment, consumable, treasure, backpack, shield, etc."),
      img: z.string().optional(),
      folder: z.string().optional(),
      system: z.record(z.any()).optional().describe("PF2e system data object."),
      description: z.string().optional().describe("HTML description; sets system.description.value."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, type, img, folder, system, description } = args;
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "Item" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "Item" }); folderId = f.id; }
        const sys = system ? foundry.utils.deepClone(system) : {};
        if (description) { sys.description = Object.assign({}, sys.description, { value: description }); }
        const data = { name, type, system: sys };
        if (img) data.img = img;
        if (folderId) data.folder = folderId;
        const item = await Item.create(data);
        return { id: item.id, name: item.name, type: item.type, folder: folder || null };
        `,
        args
      ),
  },

  {
    name: "grant_item",
    description:
      "Grant a copy of an EXISTING item to an actor, by item name, with optional quantity — searched first in world items, then across compendium packs. Uses the canonical definition (icon, value, rules). E.g. grant 'Silverdisk' x25. Returns where it was found.",
    schema: {
      actorId: z.string().optional(),
      actorName: z.string().optional(),
      itemName: z.string(),
      quantity: z.number().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { actorId, actorName, itemName, quantity } = args;
        let a = actorId ? game.actors.get(actorId) : null;
        if (!a && actorName) { const n = actorName.toLowerCase(); a = game.actors.find(x => x.name.toLowerCase() === n) || game.actors.find(x => x.name.toLowerCase().includes(n)); }
        if (!a) return { error: "Actor not found." };
        const q = itemName.toLowerCase();
        let src = game.items.find(i => i.name.toLowerCase() === q) || game.items.find(i => i.name.toLowerCase().includes(q));
        let from = src ? "world" : null;
        if (!src) {
          for (const pack of game.packs) {
            if (pack.documentName !== "Item") continue;
            let idx; try { idx = await pack.getIndex(); } catch { continue; }
            const hit = idx.find(e => e.name.toLowerCase() === q) || idx.find(e => e.name.toLowerCase().includes(q));
            if (hit) { try { src = await pack.getDocument(hit._id); from = pack.collection; } catch {} if (src) break; }
          }
        }
        if (!src) return { error: "Item not found in world or compendia: " + itemName };
        const data = src.toObject(); delete data._id;
        if (quantity != null) { data.system = data.system || {}; data.system.quantity = quantity; }
        const [doc] = await a.createEmbeddedDocuments("Item", [data]);
        return { actor: a.name, granted: doc.name, from, quantity: doc.system?.quantity ?? null };
        `,
        args
      ),
  },

  {
    name: "apply_item_icons",
    description:
      "Bulk-attach icons to items across the world by matching item NAMES to art files in an Assets subfolder (default 'Items'). Only touches items currently on a default/placeholder icon. dryRun:true (default) previews. Scans all actors' inventories and (optionally) the world item directory.",
    schema: {
      assetsFolder: z.string().optional().describe("Assets subfolder holding the art (default 'Items')."),
      includeWorldItems: z.boolean().optional().describe("Also fix the world item directory (default true)."),
      dryRun: z.boolean().optional().describe("Preview only (default true)."),
    },
    handler: async (args) => {
      const { assetsFolder = "Items", includeWorldItems = true, dryRun = true } = args;
      const root = path.resolve(config.foundry.dataPath);
      const dir = path.join(root, "Assets", assetsFolder);
      let files = [];
      try { files = await readdir(dir); } catch (e) { return { error: `Cannot read ${dir}: ${e.message}` }; }
      const norm = (s) => s.replace(/\.[^.]+$/, "").toLowerCase().replace(/[^a-z0-9]/g, "");
      const map = {};
      for (const f of files) { if (/\.(png|jpe?g|webp|gif|svg)$/i.test(f)) map[norm(f)] = `assets/${assetsFolder}/${f}`; }
      return await foundry.run(
        `
        const { map, includeWorldItems, dryRun } = args;
        const norm = (s) => s.toLowerCase().replace(/[^a-z0-9]/g, "");
        const isDefault = (img) => !img || img.includes("mystery-man") || img.includes("icons/svg") || img.includes("default-icons") || img.includes("/default");
        const changes = [];
        for (const a of game.actors) {
          const ups = [];
          for (const it of a.items) {
            if (!isDefault(it.img)) continue;
            const tgt = map[norm(it.name)];
            if (!tgt) continue;
            ups.push({ _id: it.id, img: tgt });
            changes.push({ owner: "actor:" + a.name, item: it.name, img: tgt });
          }
          if (ups.length && !dryRun) await a.updateEmbeddedDocuments("Item", ups);
        }
        if (includeWorldItems) {
          for (const it of game.items) {
            if (!isDefault(it.img)) continue;
            const tgt = map[norm(it.name)];
            if (!tgt) continue;
            changes.push({ owner: "world", item: it.name, img: tgt });
            if (!dryRun) await it.update({ img: tgt });
          }
        }
        return { dryRun, changeCount: changes.length, changes };
        `,
        { map, includeWorldItems, dryRun }
      );
    },
  },

  {
    name: "update_item",
    description:
      "Update a world item's fields by id or name. `data` is a Foundry update object with dot-path keys, e.g. {\"name\":\"Frost Longsword\",\"system.level.value\":5,\"system.price.value\":{\"gp\":50},\"system.description.value\":\"<p>…</p>\",\"img\":\"assets/…\"}. Does NOT touch copies already on actors (use update_actor_item for those).",
    schema: {
      id: z.string().optional(),
      name: z.string().optional().describe("World item name (substring) if id unknown."),
      data: z.record(z.any()).describe("Foundry update object with dot-path keys."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, data } = args;
        let i = id ? game.items.get(id) : null;
        if (!i && name) {
          const n = name.toLowerCase();
          i = game.items.find(x => x.name.toLowerCase() === n)
            || game.items.find(x => x.name.toLowerCase().includes(n));
        }
        if (!i) return { error: "Item not found." };
        await i.update(data || {});
        return { id: i.id, name: i.name, type: i.type, updated: Object.keys(data || {}) };
        `,
        args
      ),
  },

  {
    name: "delete_item",
    description:
      "Delete a world item by id (preferred) or exact name. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses ambiguous name matches. Does NOT affect copies already on actors.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let i = id ? game.items.get(id) : null;
        if (!i && name) { const m = game.items.filter(x => x.name === name); if (m.length > 1) return { error: "Multiple world items named '" + name + "'; use id." }; i = m[0]; }
        if (!i) return { error: "Item not found." };
        return { id: i.id, name: i.name, type: i.type };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "item:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const i = game.items.get(args.id);
        if (!i) return { error: "Item no longer exists (id " + args.id + ")." };
        const info = { id: i.id, name: i.name, type: i.type };
        await i.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },

  {
    name: "search_compendium",
    description:
      "READ-ONLY lookup: search the world item directory AND compendium packs by name and return every match with its UUID, pack, name, and type — WITHOUT creating or modifying anything (unlike grant_item, which grants a copy to an actor). Use to resolve @UUID[...] links for journals/handouts/loot text, or to find a document's pack + id. Optional documentType (Item, Actor, JournalEntry, RollTable, Macro, Scene, Adventure, Card, Playlist) and pack (id/label substring, e.g. 'spells-srd') filters narrow the search and keep it fast. Returns ALL matches up to limit so you can disambiguate (e.g. legacy vs. remastered).",
    schema: {
      query: z.string().describe("Name to search for (case-insensitive substring, or set exact:true)."),
      documentType: z.string().optional().describe("Restrict to one type: Item, Actor, JournalEntry, RollTable, Macro, Scene, Adventure, Card, Playlist. Omit to search all packs."),
      pack: z.string().optional().describe("Only packs whose id (e.g. 'pf2e.spells-srd') or label contains this substring."),
      exact: z.boolean().optional().describe("Exact (case-insensitive) name match instead of substring."),
      includeWorld: z.boolean().optional().describe("Also search the world item directory (default true)."),
      limit: z.number().int().positive().max(100).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { query, documentType, pack, exact = false, includeWorld = true, limit = 25 } = args;
        const q = String(query || "").toLowerCase();
        if (!q) return { error: "query is required." };
        const hit = (nm) => { nm = (nm || "").toLowerCase(); return exact ? nm === q : nm.includes(q); };
        const matches = [];
        if (includeWorld && (!documentType || documentType === "Item")) {
          for (const i of game.items) {
            if (!hit(i.name)) continue;
            matches.push({ name: i.name, uuid: i.uuid, type: i.type, source: "world", pack: null, packLabel: "World Items" });
            if (matches.length >= limit) return { query, count: matches.length, matches };
          }
        }
        for (const p of game.packs) {
          if (documentType && p.documentName !== documentType) continue;
          if (pack) { const pf = pack.toLowerCase(); if (!p.collection.toLowerCase().includes(pf) && !String(p.metadata?.label || "").toLowerCase().includes(pf)) continue; }
          let idx; try { idx = await p.getIndex(); } catch { continue; }
          for (const e of idx) {
            if (!hit(e.name)) continue;
            matches.push({ name: e.name, uuid: e.uuid || ("Compendium." + p.collection + "." + e._id), type: e.type ?? null, source: "compendium", pack: p.collection, packLabel: p.metadata?.label ?? p.collection });
            if (matches.length >= limit) return { query, count: matches.length, matches };
          }
        }
        return { query, count: matches.length, matches };
        `,
        args
      ),
  },
];
