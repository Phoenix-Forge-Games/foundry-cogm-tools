import { z } from "zod";
import { readFile, writeFile, mkdir, readdir, stat, access } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/**
 * Co-GM tools: the living campaign worldstate file, and read access to the
 * session-recorder's transcripts. Both any Claude session (player's or GM's) and
 * the recap pipeline use these to keep a shared, current source of truth.
 */
export const cogmTools = [
  {
    name: "get_worldstate",
    description:
      "Read the living campaign Worldstate.md (current situation, party, threads, NPCs, factions, session log). Returns its full contents. This is the shared source of truth — read it for campaign context before answering.",
    schema: {},
    handler: async () => {
      const p = config.cogm.worldstatePath;
      try {
        const content = await readFile(p, "utf8");
        const s = await stat(p);
        return { path: p, exists: true, updated: s.mtime.toISOString(), bytes: content.length, content };
      } catch {
        return { path: p, exists: false, content: "" };
      }
    },
  },

  {
    name: "update_worldstate",
    description:
      "Write the campaign Worldstate.md. mode 'replace' overwrites with the full new content (normal way to update — read it, edit, write back); mode 'append' adds content to the end (e.g. a new session-log entry). Creates the file/folder if missing.",
    schema: {
      content: z.string().describe("Full markdown (replace) or the block to add (append)."),
      mode: z.enum(["replace", "append"]).describe("'replace' = overwrite; 'append' = add to end."),
    },
    handler: async (args) => {
      const p = config.cogm.worldstatePath;
      await mkdir(path.dirname(p), { recursive: true });
      if (args.mode === "append") {
        let existing = "";
        try { existing = await readFile(p, "utf8"); } catch {}
        await writeFile(p, existing + (existing && !existing.endsWith("\n") ? "\n" : "") + args.content + "\n");
      } else {
        await writeFile(p, args.content.endsWith("\n") ? args.content : args.content + "\n");
      }
      const s = await stat(p);
      return { path: p, mode: args.mode, bytes: s.size, updated: s.mtime.toISOString() };
    },
  },

  {
    name: "list_sessions",
    description:
      "List recorded sessions (from the session-recorder), newest first, with whether each has a transcript yet.",
    schema: { limit: z.number().int().positive().max(100).optional() },
    handler: async (args) => {
      const dir = config.cogm.recordingsPath;
      let entries = [];
      // No recordings dir yet (fresh setup / nothing recorded) => no sessions.
      try { entries = await readdir(dir); } catch { return []; }
      const sessions = [];
      for (const name of entries) {
        if (!name.startsWith("session-")) continue;
        const full = path.join(dir, name);
        let hasTranscript = false;
        try { await access(path.join(full, "transcript.txt")); hasTranscript = true; } catch {}
        const s = await stat(full);
        sessions.push({ session: name, mtime: s.mtimeMs, updated: s.mtime.toISOString(), hasTranscript });
      }
      sessions.sort((a, b) => b.mtime - a.mtime);
      return sessions.slice(0, args.limit || 30).map(({ mtime, ...r }) => r);
    },
  },

  {
    name: "search_transcripts",
    description:
      "Full-text search across ALL session transcripts (the whole spoken record of the campaign). Returns matching lines with which session and line, oldest-first. Use to recover something said or a seed planted sessions ago (e.g. an NPC name, a promise, a rumor).",
    schema: {
      query: z.string().describe("Case-insensitive text to find."),
      limit: z.number().int().positive().max(200).optional(),
    },
    handler: async (args) => {
      const dir = config.cogm.recordingsPath;
      const q = args.query.toLowerCase();
      const limit = args.limit || 50;
      let entries = [];
      try { entries = await readdir(dir); } catch { return { query: args.query, matchCount: 0, matches: [] }; }
      const sessions = entries.filter((n) => n.startsWith("session-")).sort(); // ISO names => chronological
      const matches = [];
      for (const name of sessions) {
        let content;
        try { content = await readFile(path.join(dir, name, "transcript.txt"), "utf8"); } catch { continue; }
        const lines = content.split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          if (lines[i].toLowerCase().includes(q)) {
            matches.push({ session: name, line: i + 1, text: lines[i].trim() });
            if (matches.length >= limit) break;
          }
        }
        if (matches.length >= limit) break;
      }
      return { query: args.query, matchCount: matches.length, matches };
    },
  },

  {
    name: "get_transcript",
    description:
      "Read a session's transcript. Pass a session folder name (e.g. 'session-2026-07-10T16-13-58') or 'latest' for the newest transcribed session.",
    schema: { session: z.string().describe("Session folder name, or 'latest'.") },
    handler: async (args) => {
      const dir = config.cogm.recordingsPath;
      let target = args.session;
      if (target === "latest") {
        const entries = await readdir(dir).catch(() => []);
        const withT = [];
        for (const name of entries) {
          if (!name.startsWith("session-")) continue;
          try { await access(path.join(dir, name, "transcript.txt")); const s = await stat(path.join(dir, name)); withT.push({ name, t: s.mtimeMs }); } catch {}
        }
        withT.sort((a, b) => b.t - a.t);
        if (!withT.length) return { error: "No transcribed sessions found." };
        target = withT[0].name;
      }
      const p = path.join(dir, target, "transcript.txt");
      try {
        const content = await readFile(p, "utf8");
        return { session: target, path: p, bytes: content.length, content };
      } catch (e) {
        return { error: `No transcript for ${target}: ${e.message}` };
      }
    },
  },
];
