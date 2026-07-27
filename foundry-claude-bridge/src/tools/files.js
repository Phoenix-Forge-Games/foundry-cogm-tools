import { z } from "zod";
import { readdir, stat, unlink, writeFile, appendFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { requireConfirm } from "../confirm.js";

/**
 * Filesystem tools operating on Foundry's Data directory (Node-side, since the
 * bridge runs on the same box as Foundry). All paths are sandboxed to the Data
 * root — no escaping it.
 */
function resolveSafe(sub) {
  const root = path.resolve(config.foundry.dataPath);
  const target = path.resolve(root, sub || ".");
  if (target !== root && !target.startsWith(root + path.sep)) {
    throw new Error(`Path "${sub}" escapes the Foundry Data directory.`);
  }
  return target;
}

export const fileTools = [
  {
    name: "list_assets",
    description:
      "List files and folders under the Foundry Data directory (default 'Assets'). Read-only. Use to inventory loose asset files before organizing them.",
    schema: {
      subpath: z
        .string()
        .optional()
        .describe("Path relative to the Data root, e.g. 'Assets' or 'Assets/NPCs'. Default 'Assets'."),
      recursive: z.boolean().optional().describe("If true, walk subfolders too (files only, with relative paths)."),
    },
    handler: async (args) => {
      const sub = args.subpath || "Assets";
      const base = resolveSafe(sub);

      if (args.recursive) {
        const files = [];
        const walk = async (dir, rel) => {
          const entries = await readdir(dir, { withFileTypes: true });
          for (const e of entries) {
            const full = path.join(dir, e.name);
            const r = rel ? `${rel}/${e.name}` : e.name;
            if (e.isDirectory()) await walk(full, r);
            else {
              const st = await stat(full);
              files.push({ path: r, ext: path.extname(e.name).toLowerCase(), sizeKB: Math.round(st.size / 1024) });
            }
          }
        };
        await walk(base, "");
        return { root: sub, recursive: true, fileCount: files.length, files: files.sort((a, b) => a.path.localeCompare(b.path)) };
      }

      const entries = await readdir(base, { withFileTypes: true });
      const dirs = [];
      const files = [];
      for (const e of entries) {
        if (e.isDirectory()) dirs.push(e.name);
        else {
          const st = await stat(path.join(base, e.name));
          files.push({ name: e.name, ext: path.extname(e.name).toLowerCase(), sizeKB: Math.round(st.size / 1024) });
        }
      }
      return {
        path: sub,
        dirCount: dirs.length,
        fileCount: files.length,
        dirs: dirs.sort(),
        files: files.sort((a, b) => a.name.localeCompare(b.name)),
      };
    },
  },

  {
    name: "delete_asset",
    description:
      "Delete a file under the Foundry Data/Assets directory. Sandboxed to Assets; does not update references — only for unused/generated files. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes.",
    schema: {
      path: z.string().describe("Path relative to the Data root, e.g. 'Assets/AI/smoke-test-portrait.png'."),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const root = path.resolve(config.foundry.dataPath);
      const assetsDir = path.join(root, "Assets");
      const target = path.resolve(root, args.path);
      if (!target.startsWith(assetsDir + path.sep)) {
        throw new Error("Only files under Assets can be deleted.");
      }
      let sizeKB = null;
      try {
        const st = await stat(target);
        if (!st.isFile()) return { error: `Not a file: ${args.path}` };
        sizeKB = Math.round(st.size / 1024);
      } catch { return { error: `File not found: ${args.path}` }; }
      const gate = requireConfirm(args, "asset:" + target, { path: args.path, sizeKB });
      if (gate) return gate;
      await unlink(target);
      return { deleted: args.path };
    },
  },

  {
    name: "upload_asset",
    description:
      "Upload a file (audio, image, any binary) INTO Foundry's Data directory so it can be referenced by playlists, tiles, journals, scenes, etc. GM-only. Pass the bytes as base64 in `dataBase64`; returns the Data-relative path (e.g. 'music/song.mp3') to use as a src. For files larger than the request-size limit, upload IN ORDER in pieces: first chunk with append:false, each later chunk with append:true, and final:true on the last chunk. `filename` is reduced to a basename; `folder` is sandboxed to the Data root and created if missing.",
    schema: {
      folder: z
        .string()
        .optional()
        .describe("Destination subfolder under the Data root, e.g. 'music' or 'Assets/audio'. Default 'uploads'. Created if missing."),
      filename: z.string().describe("Target filename (basename only), e.g. 'my-song.mp3'."),
      dataBase64: z.string().describe("Base64-encoded file bytes — this chunk, or the whole file."),
      append: z
        .boolean()
        .optional()
        .describe("false/omitted = create or overwrite (use for the first/only chunk); true = append this chunk to the existing file."),
      final: z.boolean().optional().describe("Set true on the last (or only) chunk to get the final total size back. Default true."),
    },
    handler: async (args) => {
      const { folder = "uploads", filename, dataBase64, append = false, final = true } = args;
      if (!filename) return { error: "filename is required." };
      if (typeof dataBase64 !== "string" || !dataBase64.length) return { error: "dataBase64 (base64 file bytes) is required." };
      const safeName = path.basename(filename);
      if (!safeName || safeName === "." || safeName === "..") return { error: "Invalid filename." };
      const destDir = resolveSafe(folder || "uploads");
      const dest = path.join(destDir, safeName);
      if (dest !== destDir && !dest.startsWith(destDir + path.sep)) return { error: "Destination escapes the target folder." };
      let buf;
      try { buf = Buffer.from(dataBase64, "base64"); } catch { return { error: "dataBase64 is not valid base64." }; }
      await mkdir(destDir, { recursive: true });
      if (append) await appendFile(dest, buf); else await writeFile(dest, buf);
      const relFolder = String(folder || "uploads").replace(/\\/g, "/").replace(/\/+$/, "");
      const rel = (relFolder ? relFolder + "/" : "") + safeName;
      const out = { path: rel, chunkBytes: buf.length, append: !!append };
      if (final) { try { out.totalBytes = (await stat(dest)).size; } catch {} }
      return out;
    },
  },
];

