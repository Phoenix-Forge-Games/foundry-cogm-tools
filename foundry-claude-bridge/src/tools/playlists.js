import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * Playlist tools: CRUD over game.playlists plus playback control (play/stop).
 * Sound `path`s point to audio files under the Foundry Data dir (see list_assets).
 * Playback affects what connected players hear — a live, in-session action.
 */
export const playlistTools = [
  {
    name: "list_playlists",
    description: "List playlists (id, name, mode, playing, sound count, folder). Optional name substring.",
    schema: { name: z.string().optional(), limit: z.number().int().positive().max(200).optional() },
    handler: (args) =>
      foundry.run(
        `
        const { name, limit = 100 } = args;
        let ps = game.playlists.contents;
        if (name) { const n = name.toLowerCase(); ps = ps.filter(p => p.name.toLowerCase().includes(n)); }
        return ps.slice(0, limit).map(p => ({ id: p.id, name: p.name, mode: p.mode, playing: p.playing, sounds: p.sounds.size, folder: p.folder?.name ?? null }));
        `,
        args
      ),
  },

  {
    name: "get_playlist",
    description: "Get a playlist with its sounds (id, name, path, playing, volume, repeat), by id or name.",
    schema: { id: z.string().optional(), name: z.string().optional() },
    handler: (args) =>
      foundry.run(
        `
        const { id, name } = args;
        let p = id ? game.playlists.get(id) : null;
        if (!p && name) { const n = name.toLowerCase(); p = game.playlists.find(x => x.name.toLowerCase() === n) || game.playlists.find(x => x.name.toLowerCase().includes(n)); }
        if (!p) return { error: "Playlist not found." };
        return { id: p.id, name: p.name, mode: p.mode, playing: p.playing, folder: p.folder?.name ?? null,
          sounds: p.sounds.contents.map(s => ({ id: s.id, name: s.name, path: s.path, playing: s.playing, volume: s.volume, repeat: s.repeat })) };
        `,
        args
      ),
  },

  {
    name: "create_playlist",
    description:
      "Create a playlist. mode: 'sequential' (default), 'shuffle', or 'simultaneous'. sounds: array of {path, name?, volume?, repeat?} — paths are audio files under Foundry Data (see list_assets). Optional folder. Returns id.",
    schema: {
      name: z.string(),
      mode: z.enum(["sequential", "shuffle", "simultaneous"]).optional(),
      sounds: z.array(z.object({
        path: z.string(),
        name: z.string().optional(),
        volume: z.number().optional(),
        repeat: z.boolean().optional(),
      })).optional(),
      folder: z.string().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, mode = "sequential", sounds = [], folder } = args;
        const MODES = { sequential: 0, shuffle: 1, simultaneous: 2 };
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "Playlist" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "Playlist" }); folderId = f.id; }
        const data = {
          name,
          mode: MODES[mode] ?? 0,
          sounds: sounds.map(s => ({ name: s.name || (s.path || "").split("/").pop() || "Sound", path: s.path, volume: s.volume ?? 0.8, repeat: !!s.repeat })),
        };
        if (folderId) data.folder = folderId;
        const p = await Playlist.create(data);
        return { id: p.id, name: p.name, mode, sounds: p.sounds.size, folder: folder || null };
        `,
        args
      ),
  },

  {
    name: "update_playlist",
    description: "Update a playlist by id or name. `data` is a dot-path update object, e.g. {\"name\":\"…\",\"mode\":1}.",
    schema: { id: z.string().optional(), name: z.string().optional(), data: z.record(z.any()) },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, data } = args;
        let p = id ? game.playlists.get(id) : null;
        if (!p && name) { const n = name.toLowerCase(); p = game.playlists.find(x => x.name.toLowerCase() === n) || game.playlists.find(x => x.name.toLowerCase().includes(n)); }
        if (!p) return { error: "Playlist not found." };
        await p.update(data || {});
        return { id: p.id, name: p.name, updated: Object.keys(data || {}) };
        `,
        args
      ),
  },

  {
    name: "add_playlist_sound",
    description: "Add a sound (audio file path under Foundry Data) to an existing playlist (by id or name).",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      path: z.string().describe("Audio file path under Foundry Data."),
      soundName: z.string().optional(),
      volume: z.number().optional(),
      repeat: z.boolean().optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, path, soundName, volume, repeat } = args;
        let p = id ? game.playlists.get(id) : null;
        if (!p && name) { const n = name.toLowerCase(); p = game.playlists.find(x => x.name.toLowerCase() === n) || game.playlists.find(x => x.name.toLowerCase().includes(n)); }
        if (!p) return { error: "Playlist not found." };
        const [s] = await p.createEmbeddedDocuments("PlaylistSound", [{ name: soundName || path.split("/").pop(), path, volume: volume ?? 0.8, repeat: !!repeat }]);
        return { playlist: p.name, soundId: s.id, sound: s.name };
        `,
        args
      ),
  },

  {
    name: "play_playlist",
    description:
      "Start playing a playlist (all sounds per its mode) or a specific sound in it by name. By id or name. LIVE: connected players hear this.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      sound: z.string().optional().describe("Play only this sound (name substring) instead of the whole playlist."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, sound } = args;
        let p = id ? game.playlists.get(id) : null;
        if (!p && name) { const n = name.toLowerCase(); p = game.playlists.find(x => x.name.toLowerCase() === n) || game.playlists.find(x => x.name.toLowerCase().includes(n)); }
        if (!p) return { error: "Playlist not found." };
        if (sound) {
          const sn = sound.toLowerCase();
          const s = p.sounds.find(x => x.name.toLowerCase().includes(sn));
          if (!s) return { error: "Sound not found in playlist: " + sound };
          await p.playSound(s);
          return { playing: p.name, sound: s.name };
        }
        await p.playAll();
        return { playing: p.name, mode: p.mode, sounds: p.sounds.size };
        `,
        args
      ),
  },

  {
    name: "stop_playlist",
    description: "Stop a playlist (all its sounds), or a specific sound by name. By id or name.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      sound: z.string().optional().describe("Stop only this sound (name substring)."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, sound } = args;
        let p = id ? game.playlists.get(id) : null;
        if (!p && name) { const n = name.toLowerCase(); p = game.playlists.find(x => x.name.toLowerCase() === n) || game.playlists.find(x => x.name.toLowerCase().includes(n)); }
        if (!p) return { error: "Playlist not found." };
        if (sound) {
          const sn = sound.toLowerCase();
          const s = p.sounds.find(x => x.name.toLowerCase().includes(sn));
          if (!s) return { error: "Sound not found in playlist: " + sound };
          await p.stopSound(s);
          return { stopped: p.name, sound: s.name };
        }
        await p.stopAll();
        return { stopped: p.name };
        `,
        args
      ),
  },

  {
    name: "delete_playlist",
    description:
      "Delete a playlist by id (preferred) or exact name. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses ambiguous name matches.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let p = id ? game.playlists.get(id) : null;
        if (!p && name) { const m = game.playlists.filter(x => x.name === name); if (m.length > 1) return { error: "Multiple playlists named '" + name + "'; use id." }; p = m[0]; }
        if (!p) return { error: "Playlist not found." };
        return { id: p.id, name: p.name, sounds: p.sounds.size };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "playlist:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const p = game.playlists.get(args.id);
        if (!p) return { error: "Playlist no longer exists (id " + args.id + ")." };
        const info = { id: p.id, name: p.name };
        await p.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },
];
