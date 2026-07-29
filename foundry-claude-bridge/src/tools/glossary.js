import { z } from "zod";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { foundry } from "../foundry-client.js";
import { recordingsDir, worldId } from "../campaign.js";

/**
 * Proper-noun glossary for transcription keyterm prompting (and general use).
 * Returns categorized, deduped candidate terms. Excludes the Backups folder
 * and "(Copy)" actors, and filters out room-code / DM-note journal titles that
 * aren't proper nouns. build_keyterms turns this into a Deepgram-budgeted,
 * per-campaign keyterms.txt the recorder uses automatically.
 */
export const glossaryTools = [
  {
    name: "export_glossary",
    description:
      "Export campaign proper nouns (actor/NPC names, place & faction folder names, meaningful journal titles, scene names) as a categorized, deduped list. Intended as a transcription keyterm glossary and general entity reference.",
    schema: {},
    handler: () =>
      foundry.run(`
        const folderPath = (f) => {
          if (!f) return "";
          const parts = [f.name];
          let cur = f.folder;
          while (cur) { parts.unshift(cur.name); cur = cur.folder; }
          return parts.join(" / ");
        };
        const uniqSorted = (arr) =>
          [...new Set(arr.filter(Boolean).map(s => s.trim()))].sort((a,b)=>a.localeCompare(b));

        // Actors: skip Backups folder and "(Copy)" duplicates.
        const actorNames = uniqSorted(
          game.actors.contents
            .filter(a => !folderPath(a.folder).toLowerCase().includes("backups"))
            .filter(a => !/\\(copy\\)/i.test(a.name))
            .map(a => a.name)
        );

        // Journal folder names — usually places, factions, chapters, characters.
        const journalFolders = uniqSorted(
          game.journal.contents.map(e => e.folder?.name)
        );

        // Journal entry titles, minus room codes ("D9. Reactor Core", "A1. ..."),
        // "General Information", and DM session notes — keep likely proper nouns.
        const roomCode = /^[A-Za-z]?\\d+[.:]/;
        const journalTitles = uniqSorted(
          game.journal.contents
            .map(e => e.name)
            .filter(n => !roomCode.test(n))
            .filter(n => !/^dm notes/i.test(n))
            .filter(n => !/^session \\d/i.test(n))
            .filter(n => !/^general info/i.test(n))
        );

        const sceneNames = uniqSorted(game.scenes.contents.map(s => s.name));

        const total = new Set([
          ...actorNames, ...journalFolders, ...journalTitles, ...sceneNames
        ]).size;

        return {
          counts: {
            actorNames: actorNames.length,
            journalFolders: journalFolders.length,
            journalTitles: journalTitles.length,
            sceneNames: sceneNames.length,
            uniqueTotal: total,
          },
          actorNames,
          journalFolders,
          journalTitles,
          sceneNames,
        };
      `),
  },

  {
    name: "build_keyterms",
    description:
      "Review the CURRENT world and build a transcription keyterm list from its proper nouns (actor/NPC names, place & faction folders, journal titles, scenes), ordered most-valuable first and BUDGETED to fit Deepgram's keyterm cap (~500 sub-word tokens; default budget ~280 est). With write:true it saves the list to this world's recordings folder as keyterms.txt, which the session-recorder then uses automatically for that campaign. Returns the chosen terms + token estimate.",
    schema: {
      budget: z.number().int().positive().max(500).optional().describe("Estimated Deepgram keyterm-token budget (default 280; hard cap ~500)."),
      maxTerms: z.number().int().positive().optional().describe("Optional hard cap on number of terms."),
      write: z.boolean().optional().describe("Write keyterms.txt into this world's recordings folder for the recorder to use."),
    },
    handler: async (args) => {
      const { budget = 280, maxTerms = 0, write = false } = args;
      const cand = await foundry.run(`
        const folderPath = (f) => { if(!f) return ""; const parts=[f.name]; let cur=f.folder; while(cur){parts.unshift(cur.name);cur=cur.folder;} return parts.join(" / "); };
        const clean = (arr) => arr.filter(Boolean).map(s => String(s).trim()).filter(Boolean);
        const roomCode = /^[A-Za-z]?\\d+[.:]/;
        const actorNames = clean(game.actors.contents
          .filter(a => !folderPath(a.folder).toLowerCase().includes("backups"))
          .filter(a => !/\\(copy\\)/i.test(a.name))
          .map(a => a.name));
        const journalFolders = clean(game.journal.contents.map(e => e.folder?.name));
        const journalTitles = clean(game.journal.contents.map(e => e.name)
          .filter(n => !roomCode.test(n))
          .filter(n => !/^dm notes/i.test(n))
          .filter(n => !/^session \\d/i.test(n))
          .filter(n => !/^general info/i.test(n)));
        const sceneNames = clean(game.scenes.contents.map(s => s.name));
        const seen = new Set(); const ordered = [];
        for (const t of [...actorNames, ...journalFolders, ...journalTitles, ...sceneNames]) {
          const k = t.toLowerCase(); if (seen.has(k)) continue; seen.add(k); ordered.push(t);
        }
        return ordered;
      `);
      if (cand && cand.error) return cand;
      const list = Array.isArray(cand) ? cand : [];
      const chosen = [];
      let est = 0;
      for (const t of list) {
        if (maxTerms && chosen.length >= maxTerms) break;
        const words = t.split(/\s+/).length;
        const cost = Math.ceil(words * 2.5) + 1; // rare proper nouns cost several sub-word tokens
        if (est + cost > budget) continue;
        chosen.push(t);
        est += cost;
      }
      const out = { world: worldId(), candidates: list.length, used: chosen.length, estTokens: est, budget, terms: chosen };
      if (write) {
        const dir = recordingsDir();
        await mkdir(dir, { recursive: true });
        const p = path.join(dir, "keyterms.txt");
        await writeFile(p, chosen.join("\n") + "\n");
        out.path = p;
      }
      return out;
    },
  },
];
