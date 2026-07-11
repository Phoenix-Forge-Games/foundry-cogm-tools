import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

export const sceneTools = [
  {
    name: "list_scenes",
    description:
      "List scenes (id, name, whether active/viewed, dimensions, token count). Optional name substring filter.",
    schema: {
      name: z.string().optional(),
      limit: z.number().int().positive().max(200).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, limit = 100 } = args;
        let scenes = game.scenes.contents;
        if (name) {
          const n = name.toLowerCase();
          scenes = scenes.filter(s => s.name.toLowerCase().includes(n));
        }
        return scenes.slice(0, limit).map(s => ({
          id: s.id,
          name: s.name,
          active: s.active,
          navigation: s.navigation,
          tokens: s.tokens?.size ?? 0,
          width: s.width,
          height: s.height,
        }));
        `,
        args
      ),
  },

  {
    name: "get_scene",
    description:
      "Get a scene's detail including the tokens present (name + linked actor). Provide id or name.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let s = id ? game.scenes.get(id) : null;
        if (!s && name) {
          const n = name.toLowerCase();
          s = game.scenes.find(x => x.name.toLowerCase() === n)
            || game.scenes.find(x => x.name.toLowerCase().includes(n));
        }
        if (!s) return { error: "Scene not found." };
        return {
          id: s.id,
          name: s.name,
          active: s.active,
          width: s.width,
          height: s.height,
          tokens: s.tokens.contents.map(t => ({
            name: t.name,
            actorId: t.actorId,
            hidden: t.hidden,
            disposition: t.disposition,
          })),
        };
        `,
        args
      ),
  },

  {
    name: "activate_scene",
    description:
      "Activate a scene (makes it the live scene for all players). Provide id or name. Use with care during a live session.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let s = id ? game.scenes.get(id) : null;
        if (!s && name) {
          const n = name.toLowerCase();
          s = game.scenes.find(x => x.name.toLowerCase() === n)
            || game.scenes.find(x => x.name.toLowerCase().includes(n));
        }
        if (!s) return { error: "Scene not found." };
        await s.activate();
        return { id: s.id, name: s.name, active: true };
        `,
        args
      ),
  },

  {
    name: "create_scene",
    description:
      "Create a Scene (map) from a background image, with dimensions + a square grid, in an optional Scene folder. GM will fine-align the grid in Foundry. Returns id.",
    schema: {
      name: z.string(),
      background: z.string().describe("Background image path, e.g. from generate_image."),
      width: z.number().optional().describe("Scene width in px (default 1536)."),
      height: z.number().optional().describe("Scene height in px (default 1024)."),
      gridSize: z.number().optional().describe("Grid square size in px (default 100)."),
      folder: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, background, width = 1536, height = 1024, gridSize = 100, folder } = args;
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "Scene" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "Scene" }); folderId = f.id; }
        const data = {
          name,
          width, height,
          padding: 0, // 0 so wall/token coords map cleanly: (0,0) = image top-left
          background: { src: background },
          grid: { type: 1, size: gridSize },
          folder: folderId,
        };
        const scene = await Scene.create(data);
        return { id: scene.id, name: scene.name, folder: folder || null };
        `,
        args
      ),
  },

  {
    name: "place_tokens",
    description:
      "Place actor tokens onto a scene at pixel coordinates (top-left origin; scenes made by create_scene use padding 0). tokens: array of {actor (name/id), x, y, count?}. Copies beyond 1 are offset one grid square right.",
    schema: {
      scene: z.string(),
      tokens: z.array(z.object({ actor: z.string(), x: z.number(), y: z.number(), count: z.number().optional() })),
    },
    handler: (args) =>
      foundry.run(
        `
        const { scene, tokens } = args;
        const findScene = (q) => game.scenes.get(q) || game.scenes.find(x => x.name === q) || game.scenes.find(x => x.name.toLowerCase().includes(q.toLowerCase()));
        const s = findScene(scene);
        if (!s) return { error: "Scene not found." };
        const grid = s.grid?.size || 100;
        const findActor = (q) => game.actors.get(q) || game.actors.find(x => x.name === q) || game.actors.find(x => x.name.toLowerCase().includes(q.toLowerCase()));
        const results = [];
        for (const t of tokens) {
          const a = findActor(t.actor);
          if (!a) { results.push({ actor: t.actor, error: "not found" }); continue; }
          const n = t.count || 1;
          const datas = [];
          for (let i = 0; i < n; i++) {
            const td = await a.getTokenDocument({ x: t.x + i * grid, y: t.y });
            datas.push(td.toObject());
          }
          const docs = await s.createEmbeddedDocuments("Token", datas);
          results.push({ actor: a.name, placed: docs.length });
        }
        return { scene: s.name, results };
        `,
        args
      ),
  },

  {
    name: "add_walls",
    description:
      "Add wall segments to a scene (block sight/movement/sound/light). walls: array of [x1,y1,x2,y2] pixel segments. perimeter:true adds a boundary rectangle. Placement is approximate on illustrative maps — GM can nudge. doors: array of [x1,y1,x2,y2] added as door walls.",
    schema: {
      scene: z.string(),
      walls: z.array(z.array(z.number())).optional(),
      doors: z.array(z.array(z.number())).optional(),
      perimeter: z.boolean().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { scene, walls = [], doors = [], perimeter } = args;
        const s = game.scenes.get(scene) || game.scenes.find(x => x.name === scene) || game.scenes.find(x => x.name.toLowerCase().includes(scene.toLowerCase()));
        if (!s) return { error: "Scene not found." };
        const segs = walls.map(c => ({ c, sight: 20, move: 20, sound: 20, light: 20, door: 0 }));
        if (perimeter) {
          const w = s.width, h = s.height;
          for (const c of [[0,0,w,0],[w,0,w,h],[w,h,0,h],[0,h,0,0]]) segs.push({ c, sight: 20, move: 20, sound: 20, light: 20, door: 0 });
        }
        for (const c of doors) segs.push({ c, sight: 20, move: 20, sound: 20, light: 20, door: 1, ds: 0 });
        const docs = await s.createEmbeddedDocuments("Wall", segs);
        return { scene: s.name, wallsAdded: docs.length };
        `,
        args
      ),
  },

  {
    name: "update_scene",
    description:
      "Update a scene's fields by id or name. `data` is a Foundry update object with dot-path keys, e.g. {\"name\":\"New Map\",\"background.src\":\"assets/…\",\"width\":2000,\"height\":1500,\"grid.size\":120}. Handy after generate_image produces a better map.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional().describe("Scene name (substring) if id unknown."),
      data: z.record(z.any()).describe("Foundry update object with dot-path keys."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, data } = args;
        let s = id ? game.scenes.get(id) : null;
        if (!s && name) { const n = name.toLowerCase(); s = game.scenes.find(x => x.name.toLowerCase() === n) || game.scenes.find(x => x.name.toLowerCase().includes(n)); }
        if (!s) return { error: "Scene not found." };
        await s.update(data || {});
        return { id: s.id, name: s.name, updated: Object.keys(data || {}) };
        `,
        args
      ),
  },

  {
    name: "delete_scene",
    description:
      "Delete a scene by id (preferred) or exact name. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses ambiguous name matches and the active scene.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let s = id ? game.scenes.get(id) : null;
        if (!s && name) { const m = game.scenes.filter(x => x.name === name); if (m.length > 1) return { error: "Multiple scenes named '" + name + "'; use id." }; s = m[0]; }
        if (!s) return { error: "Scene not found." };
        if (s.active) return { error: "Refusing to delete the active scene; activate another first." };
        return { id: s.id, name: s.name, tokens: s.tokens.size, walls: s.walls.size };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "scene:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const s = game.scenes.get(args.id);
        if (!s) return { error: "Scene no longer exists (id " + args.id + ")." };
        if (s.active) return { error: "Scene is now active; refusing to delete." };
        const info = { id: s.id, name: s.name };
        await s.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },

  {
    name: "delete_tokens",
    description:
      "Remove tokens from a scene — to undo a bad place_tokens run. Provide scene (id/name) and one of: tokenIds (array), actor (name/id — removes all its tokens), or all:true. DESTRUCTIVE — two-step: first call previews the tokens + returns a `confirm` token, second call with the token removes them.",
    schema: {
      scene: z.string(),
      tokenIds: z.array(z.string()).optional(),
      actor: z.string().optional(),
      all: z.boolean().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { scene, tokenIds, actor, all } = args;
        const s = game.scenes.get(scene) || game.scenes.find(x => x.name === scene) || game.scenes.find(x => x.name.toLowerCase().includes(scene.toLowerCase()));
        if (!s) return { error: "Scene not found." };
        let toks = [];
        if (all) toks = s.tokens.contents;
        else if (tokenIds?.length) toks = s.tokens.filter(t => tokenIds.includes(t.id));
        else if (actor) { const al = actor.toLowerCase(); toks = s.tokens.filter(t => t.actorId === actor || (t.name||"").toLowerCase().includes(al) || (t.actor?.name||"").toLowerCase().includes(al)); }
        else return { error: "Specify tokenIds, actor, or all:true." };
        return { sceneId: s.id, scene: s.name, ids: toks.map(t => t.id), tokens: toks.map(t => t.name), count: toks.length };
        `,
        args
      );
      if (found?.error) return found;
      if (!found.count) return { scene: found.scene, removed: 0 };
      const gate = requireConfirm(args, "tokens:" + found.sceneId + ":" + found.ids.join(","), { scene: found.scene, count: found.count, tokens: found.tokens });
      if (gate) return gate;
      return await foundry.run(
        `
        const s = game.scenes.get(args.sceneId);
        if (!s) return { error: "Scene no longer exists." };
        await s.deleteEmbeddedDocuments("Token", args.ids);
        return { scene: s.name, removed: args.ids.length };
        `,
        { sceneId: found.sceneId, ids: found.ids }
      );
    },
  },

  {
    name: "clear_walls",
    description:
      "Remove ALL walls from a scene (id/name) so add_walls can be redone. DESTRUCTIVE — two-step: first call previews the wall count + returns a `confirm` token, second call with the token clears them.",
    schema: {
      scene: z.string(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { scene } = args;
        const s = game.scenes.get(scene) || game.scenes.find(x => x.name === scene) || game.scenes.find(x => x.name.toLowerCase().includes(scene.toLowerCase()));
        if (!s) return { error: "Scene not found." };
        return { sceneId: s.id, scene: s.name, wallCount: s.walls.size };
        `,
        args
      );
      if (found?.error) return found;
      if (!found.wallCount) return { scene: found.scene, wallsRemoved: 0 };
      const gate = requireConfirm(args, "walls:" + found.sceneId, { scene: found.scene, wallCount: found.wallCount });
      if (gate) return gate;
      return await foundry.run(
        `
        const s = game.scenes.get(args.sceneId);
        if (!s) return { error: "Scene no longer exists." };
        const ids = s.walls.map(w => w.id);
        if (ids.length) await s.deleteEmbeddedDocuments("Wall", ids);
        return { scene: s.name, wallsRemoved: ids.length };
        `,
        { sceneId: found.sceneId }
      );
    },
  },
];
