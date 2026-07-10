import { foundry } from "../foundry-client.js";

/**
 * Proper-noun glossary for transcription keyterm prompting (and general use).
 * Returns categorized, deduped candidate terms. Excludes the Backups folder
 * and "(Copy)" actors, and filters out room-code / DM-note journal titles that
 * aren't proper nouns.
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
];
