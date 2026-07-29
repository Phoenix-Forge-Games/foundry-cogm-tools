import { z } from "zod";
import { readFile, writeFile, mkdir, readdir, stat, access } from "node:fs/promises";
import path from "node:path";
import { worldstateFile, worldstateReadFile, recordingsSearchDirs, worldId } from "../campaign.js";

/**
 * Co-GM tools: the living campaign Worldstate.md and read access to the
 * session-recorder's transcripts — both scoped to the CONNECTED world (campaign)
 * automatically via ../campaign.js, so one server hosting several campaigns keeps
 * their data separate. A legacy single-file/flat layout is read as a fallback.
 */
export const cogmTools = [
  {
    name: "get_worldstate",
    description:
      "Read the living Worldstate.md for the CURRENT world (situation, party, threads, NPCs, factions, session log). The shared source of truth — read it for campaign context before answering.",
    schema: {},
    handler: async () => {
      const p = worldstateReadFile();
      try {
        const content = await readFile(p, "utf8");
        const s = await stat(p);
        return { world: worldId(), path: p, exists: true, updated: s.mtime.toISOString(), bytes: content.length, content };
      } catch {
        return { world: worldId(), path: p, exists: false, content: "" };
      }
    },
  },

  {
    name: "update_worldstate",
    description:
      "Write the CURRENT world's Worldstate.md. mode 'replace' overwrites with the full new content (read it, edit, write back); mode 'append' adds to the end (e.g. a new session-log entry). Creates the file/folder if missing.",
    schema: {
      content: z.string().describe("Full markdown (replace) or the block to add (append)."),
      mode: z.enum(["replace", "append"]).describe("'replace' = overwrite; 'append' = add to end."),
    },
    handler: async (args) => {
      const p = worldstateFile();
      await mkdir(path.dirname(p), { recursive: true });
      if (args.mode === "append") {
        let existing = "";
        try { existing = await readFile(p, "utf8"); }
        catch {
          // Seed from a legacy single-file worldstate if this world has none yet.
          const rp = worldstateReadFile();
          if (rp !== p) { try { existing = await readFile(rp, "utf8"); } catch {} }
        }
        await writeFile(p, existing + (existing && !existing.endsWith("\n") ? "\n" : "") + args.content + "\n");
      } else {
        await writeFile(p, args.content.endsWith("\n") ? args.content : args.content + "\n");
      }
      const s = await stat(p);
      return { world: worldId(), path: p, mode: args.mode, bytes: s.size, updated: s.mtime.toISOString() };
    },
  },

  {
    name: "list_sessions",
    description:
      "List recorded sessions for the CURRENT world (from the session-recorder), newest first, with whether each has a transcript yet.",
    schema: { limit: z.number().int().positive().max(100).optional() },
    handler: async (args) => {
      const sessions = [];
      const seen = new Set();
      for (const dir of recordingsSearchDirs()) {
        let entries = [];
        try { entries = await readdir(dir); } catch { continue; }
        for (const name of entries) {
          if (!name.startsWith("session-") || seen.has(name)) continue;
          const full = path.join(dir, name);
          let st;
          try { st = await stat(full); } catch { continue; }
          if (!st.isDirectory()) continue;
          seen.add(name);
          let hasTranscript = false;
          try { await access(path.join(full, "transcript.txt")); hasTranscript = true; } catch {}
          sessions.push({ session: name, mtime: st.mtimeMs, updated: st.mtime.toISOString(), hasTranscript });
        }
      }
      sessions.sort((a, b) => b.mtime - a.mtime);
      return sessions.slice(0, args.limit || 30).map(({ mtime, ...r }) => r);
    },
  },

  {
    name: "search_transcripts",
    description:
      "Full-text search across ALL session transcripts for the CURRENT world. Returns matching lines with which session and line, oldest-first. Use to recover something said or a seed planted sessions ago (an NPC name, a promise, a rumor).",
    schema: {
      query: z.string().describe("Case-insensitive text to find."),
      limit: z.number().int().positive().max(200).optional(),
    },
    handler: async (args) => {
      const q = args.query.toLowerCase();
      const limit = args.limit || 50;
      const found = new Map(); // session name -> full dir path (per-world wins over legacy flat)
      for (const dir of recordingsSearchDirs()) {
        let entries = [];
        try { entries = await readdir(dir); } catch { continue; }
        for (const name of entries) {
          if (!name.startsWith("session-") || found.has(name)) continue;
          found.set(name, path.join(dir, name));
        }
      }
      const names = [...found.keys()].sort(); // ISO names => chronological
      const matches = [];
      for (const name of names) {
        let content;
        try { content = await readFile(path.join(found.get(name), "transcript.txt"), "utf8"); } catch { continue; }
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            matches.push({ session: name, line: i + 1, text: lines[i].trim() });
            if (matches.length >= limit) break;
          }
        }
        if (matches.length >= limit) break;
      }
      return { world: worldId(), query: args.query, matchCount: matches.length, matches };
    },
  },

  {
    name: "get_transcript",
    description:
      "Read a session's transcript for the CURRENT world. Pass a session folder name (e.g. 'session-2026-07-10T16-13-58') or 'latest' for the newest transcribed session.",
    schema: { session: z.string().describe("Session folder name, or 'latest'.") },
    handler: async (args) => {
      const dirs = recordingsSearchDirs();
      let target = args.session;
      let dirForTarget = null;

      if (target === "latest") {
        const withT = [];
        const seen = new Set();
        for (const dir of dirs) {
          let entries = [];
          try { entries = await readdir(dir); } catch { continue; }
          for (const name of entries) {
            if (!name.startsWith("session-") || seen.has(name)) continue;
            try {
              await access(path.join(dir, name, "transcript.txt"));
              const s = await stat(path.join(dir, name));
              withT.push({ name, dir, t: s.mtimeMs });
              seen.add(name);
            } catch {}
          }
        }
        withT.sort((a, b) => b.t - a.t);
        if (!withT.length) return { error: "No transcribed sessions found for this world." };
        target = withT[0].name;
        dirForTarget = withT[0].dir;
      } else {
        for (const dir of dirs) {
          try { await access(path.join(dir, target, "transcript.txt")); dirForTarget = dir; break; } catch {}
        }
        if (!dirForTarget) dirForTarget = dirs[0]; // clean error path below
      }

      const p = path.join(dirForTarget, target, "transcript.txt");
      try {
        const content = await readFile(p, "utf8");
        return { world: worldId(), session: target, path: p, bytes: content.length, content };
      } catch (e) {
        return { error: `No transcript for ${target}: ${e.message}` };
      }
    },
  },
];
