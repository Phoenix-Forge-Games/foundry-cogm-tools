import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * Journal tools. In v13 a JournalEntry contains one or more JournalEntryPages;
 * text lives at page.text.content as HTML.
 */
export const journalTools = [
  {
    name: "list_journals",
    description:
      "List journal entries (id, name, page count, folder). Optional name substring filter.",
    schema: {
      name: z.string().optional().describe("Case-insensitive substring on entry name."),
      limit: z.number().int().positive().max(300).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { name, limit = 100 } = args;
        let entries = game.journal.contents;
        if (name) {
          const n = name.toLowerCase();
          entries = entries.filter(e => e.name.toLowerCase().includes(n));
        }
        return entries.slice(0, limit).map(e => ({
          id: e.id,
          name: e.name,
          pages: e.pages.size,
          folder: e.folder?.name ?? null,
        }));
        `,
        args
      ),
  },

  {
    name: "get_journal",
    description:
      "Get a journal entry with the full text of its pages. Provide id or name (substring, first match). HTML is returned as-is unless strip=true.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      strip: z.boolean().optional().describe("If true, strip HTML tags to plain text."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, strip } = args;
        let e = id ? game.journal.get(id) : null;
        if (!e && name) {
          const n = name.toLowerCase();
          e = game.journal.find(x => x.name.toLowerCase() === n)
            || game.journal.find(x => x.name.toLowerCase().includes(n));
        }
        if (!e) return { error: "Journal entry not found." };
        const clean = (html) => {
          if (!html) return "";
          if (!strip) return html;
          const div = document.createElement("div");
          div.innerHTML = html;
          return (div.textContent || "").replace(/\\n{3,}/g, "\\n\\n").trim();
        };
        return {
          id: e.id,
          name: e.name,
          folder: e.folder?.name ?? null,
          pages: e.pages.contents.map(p => ({
            id: p.id,
            name: p.name,
            type: p.type,
            content: p.type === "text" ? clean(p.text?.content) : null,
          })),
        };
        `,
        args
      ),
  },

  {
    name: "search_journals",
    description:
      "Full-text search across all journal page contents. Returns matching entries with a short snippet around each hit. Great for finding lore, NPCs, or past events.",
    schema: {
      query: z.string().describe("Text to search for (case-insensitive)."),
      limit: z.number().int().positive().max(50).optional(),
    },
    handler: (args) =>
      foundry.run(
        `
        const { query, limit = 20 } = args;
        const q = query.toLowerCase();
        const strip = (html) => {
          const div = document.createElement("div");
          div.innerHTML = html || "";
          return (div.textContent || "");
        };
        const results = [];
        for (const e of game.journal.contents) {
          for (const p of e.pages.contents) {
            if (p.type !== "text") continue;
            const text = strip(p.text?.content);
            const idx = text.toLowerCase().indexOf(q);
            if (idx !== -1) {
              const start = Math.max(0, idx - 80);
              const snippet = text.slice(start, idx + q.length + 120).replace(/\\s+/g, " ").trim();
              results.push({
                journalId: e.id,
                journal: e.name,
                pageId: p.id,
                page: p.name,
                snippet: (start > 0 ? "…" : "") + snippet + "…",
              });
              if (results.length >= limit) return results;
            }
          }
        }
        return results;
        `,
        args
      ),
  },

  {
    name: "create_journal",
    description:
      "Create a new journal entry with a single text page. Returns the new entry id. Use for session recaps, NPC notes, lore, handouts.",
    schema: {
      name: z.string().describe("Title of the journal entry."),
      content: z.string().describe("Page body. Plain text or HTML; newlines become paragraphs if plain."),
      pageName: z.string().optional().describe("Name of the page (defaults to the entry name)."),
      folder: z.string().optional().describe("JournalEntry folder name (created if missing)."),
    },
    handler: (args, principal) =>
      foundry.run(
        `
        const { name, content, pageName, folder, ownerUserId } = args;
        const looksHtml = /<[a-z][\\s\\S]*>/i.test(content);
        const html = looksHtml
          ? content
          : content.split(/\\n{2,}/).map(p => "<p>" + p.replace(/\\n/g, "<br>") + "</p>").join("");
        let folderId = null;
        if (folder) { let f = game.folders.find(x => x.type === "JournalEntry" && x.name === folder); if (!f) f = await Folder.create({ name: folder, type: "JournalEntry" }); folderId = f.id; }
        const data = { name, pages: [{ name: pageName || name, type: "text", text: { content: html } }] };
        if (folderId) data.folder = folderId;
        // When a player creates a journal, give THEM ownership (GMs always retain full
        // access) so they can maintain it as a personal log; default others to none.
        if (ownerUserId) data.ownership = { default: CONST.DOCUMENT_OWNERSHIP_LEVELS.NONE, [ownerUserId]: CONST.DOCUMENT_OWNERSHIP_LEVELS.OWNER };
        const entry = await JournalEntry.create(data);
        return { id: entry.id, name: entry.name, folder: folder || null, pageId: entry.pages.contents[0]?.id, ownedBy: ownerUserId || null };
        `,
        { ...args, ownerUserId: principal?.role === "player" ? principal.userId : null }
      ),
  },

  {
    name: "append_journal_page",
    description:
      "Add a new page to an existing journal entry (by id or name). Text page by default (content = plain text or HTML). For an IMAGE page, pass `img` (a path/URL under Foundry Data) and optional `caption` instead of content. To move an existing non-text page between entries, use copy_journal_page.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional().describe("Entry name if id unknown."),
      pageName: z.string().describe("Title of the new page."),
      content: z.string().optional().describe("Text/HTML body (for a text page). Omit when adding an image page."),
      img: z.string().optional().describe("Image path/URL for an IMAGE page (e.g. 'assets/handouts/map.webp'). If set, an image page is created instead of text."),
      caption: z.string().optional().describe("Optional caption for the image page."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, pageName, content, img, caption } = args;
        let e = id ? game.journal.get(id) : null;
        if (!e && name) {
          const n = name.toLowerCase();
          e = game.journal.find(x => x.name.toLowerCase() === n)
            || game.journal.find(x => x.name.toLowerCase().includes(n));
        }
        if (!e) return { error: "Journal entry not found." };
        let pageData;
        if (img) {
          pageData = { name: pageName, type: "image", src: img };
          if (caption) pageData.image = { caption };
        } else {
          if (content == null) return { error: "Provide content (text page) or img (image page)." };
          const looksHtml = /<[a-z][\\s\\S]*>/i.test(content);
          const html = looksHtml
            ? content
            : content.split(/\\n{2,}/).map(p => "<p>" + p.replace(/\\n/g, "<br>") + "</p>").join("");
          pageData = { name: pageName, type: "text", text: { content: html } };
        }
        const [page] = await e.createEmbeddedDocuments("JournalEntryPage", [pageData]);
        return { journalId: e.id, pageId: page.id, pageName: page.name, type: page.type };
        `,
        args
      ),
  },

  {
    name: "update_journal_page",
    description:
      "Edit an EXISTING journal page: overwrite its text ('replace', default) or add to the end ('append'), and/or rename the page or the entry. Find the entry by id or name, and the page by pageId or pageName (defaults to the only page if the entry has just one). Run get_journal first to see page ids. Omit content to only rename.",
    schema: {
      id: z.string().optional().describe("Journal entry id."),
      name: z.string().optional().describe("Journal entry name (substring) if id unknown."),
      pageId: z.string().optional().describe("Page id — preferred when the entry has multiple pages."),
      pageName: z.string().optional().describe("Page name (substring) if pageId unknown."),
      content: z.string().optional().describe("New page body (plain text or HTML). Omit to only rename."),
      mode: z.enum(["replace", "append"]).optional().describe("'replace' overwrites the page (default); 'append' adds to the end."),
      newPageName: z.string().optional().describe("Rename the page."),
      newEntryName: z.string().optional().describe("Rename the journal entry."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { id, name, pageId, pageName, content, mode = "replace", newPageName, newEntryName } = args;
        let e = id ? game.journal.get(id) : null;
        if (!e && name) {
          const n = name.toLowerCase();
          e = game.journal.find(x => x.name.toLowerCase() === n)
            || game.journal.find(x => x.name.toLowerCase().includes(n));
        }
        if (!e) return { error: "Journal entry not found." };

        let page = pageId ? e.pages.get(pageId) : null;
        if (!page && pageName) {
          const pn = pageName.toLowerCase();
          page = e.pages.find(p => p.name.toLowerCase() === pn)
            || e.pages.find(p => p.name.toLowerCase().includes(pn));
        }
        if (!page && e.pages.size === 1) page = e.pages.contents[0];
        if (!page) return { error: e.pages.size + " pages in this entry; specify pageId or pageName." };
        if (page.type !== "text") return { error: "Page '" + page.name + "' is type '" + page.type + "', not editable text." };

        const update = {};
        if (content !== undefined && content !== null) {
          const looksHtml = /<[a-z][\\s\\S]*>/i.test(content);
          const html = looksHtml
            ? content
            : content.split(/\\n{2,}/).map(p => "<p>" + p.replace(/\\n/g, "<br>") + "</p>").join("");
          update["text.content"] = mode === "append" ? (page.text?.content || "") + html : html;
        }
        if (newPageName) update["name"] = newPageName;
        if (Object.keys(update).length) await page.update(update);
        if (newEntryName) await e.update({ name: newEntryName });

        return {
          journalId: e.id,
          journal: e.name,
          pageId: page.id,
          page: page.name,
          change: content != null ? mode : "rename-only",
          bytes: (page.text?.content || "").length,
        };
        `,
        args
      ),
  },

  {
    name: "delete_journal_page",
    description:
      "Delete a single page from a journal entry (entry by id/name, page by pageId/pageName). DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses the entry's only page (use delete_journal instead).",
    schema: {
      id: z.string().optional(),
      name: z.string().optional().describe("Entry name (substring) if id unknown."),
      pageId: z.string().optional(),
      pageName: z.string().optional().describe("Page name (substring) if pageId unknown."),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name, pageId, pageName } = args;
        let e = id ? game.journal.get(id) : null;
        if (!e && name) { const n = name.toLowerCase(); e = game.journal.find(x => x.name.toLowerCase() === n) || game.journal.find(x => x.name.toLowerCase().includes(n)); }
        if (!e) return { error: "Journal entry not found." };
        let page = pageId ? e.pages.get(pageId) : null;
        if (!page && pageName) { const pn = pageName.toLowerCase(); page = e.pages.find(p => p.name.toLowerCase() === pn) || e.pages.find(p => p.name.toLowerCase().includes(pn)); }
        if (!page) return { error: "Page not found; specify pageId or pageName." };
        if (e.pages.size <= 1) return { error: "That's the entry's only page — use delete_journal to remove the whole entry." };
        return { journalId: e.id, journal: e.name, pageId: page.id, page: page.name };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "jpage:" + found.pageId, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const e = game.journal.get(args.journalId);
        if (!e) return { error: "Journal entry no longer exists." };
        const page = e.pages.get(args.pageId);
        if (!page) return { error: "Page no longer exists." };
        const info = { pageId: page.id, page: page.name };
        await e.deleteEmbeddedDocuments("JournalEntryPage", [page.id]);
        return { journalId: e.id, journal: e.name, deleted: info };
        `,
        { journalId: found.journalId, pageId: found.pageId }
      );
    },
  },

  {
    name: "delete_journal",
    description:
      "Delete a journal entry by id (preferred) or exact name. DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses ambiguous name matches.",
    schema: {
      id: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { id, name } = args;
        let e = id ? game.journal.get(id) : null;
        if (!e && name) { const m = game.journal.filter(x => x.name === name); if (m.length > 1) return { error: "Multiple entries named '" + name + "'; use id." }; e = m[0]; }
        if (!e) return { error: "Journal entry not found." };
        return { id: e.id, name: e.name, pages: e.pages.size };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "journal:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const e = game.journal.get(args.id);
        if (!e) return { error: "Journal entry no longer exists (id " + args.id + ")." };
        const info = { id: e.id, name: e.name };
        await e.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },

  {
    name: "copy_journal_page",
    description:
      "Copy a page of ANY type (text, image, video, PDF, …) from one journal entry to another — the reliable way to move or merge pages, since append/update only handle text. Source entry by sourceId/sourceName, page by pageId or pageName (defaults to the only page if the source has just one); destination entry by destId/destName. Optionally rename with newPageName. This COPIES (source is untouched) — delete the source page separately with delete_journal_page for a true move.",
    schema: {
      sourceId: z.string().optional(),
      sourceName: z.string().optional().describe("Source entry name (substring) if sourceId unknown."),
      pageId: z.string().optional(),
      pageName: z.string().optional().describe("Source page name (substring) if pageId unknown."),
      destId: z.string().optional(),
      destName: z.string().optional().describe("Destination entry name (substring) if destId unknown."),
      newPageName: z.string().optional().describe("Rename the copied page."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { sourceId, sourceName, pageId, pageName, destId, destName, newPageName } = args;
        let src = sourceId ? game.journal.get(sourceId) : null;
        if (!src && sourceName) { const n = sourceName.toLowerCase(); src = game.journal.find(x => x.name.toLowerCase() === n) || game.journal.find(x => x.name.toLowerCase().includes(n)); }
        if (!src) return { error: "Source journal entry not found." };
        let page = pageId ? src.pages.get(pageId) : null;
        if (!page && pageName) { const pn = pageName.toLowerCase(); page = src.pages.find(p => p.name.toLowerCase() === pn) || src.pages.find(p => p.name.toLowerCase().includes(pn)); }
        if (!page && src.pages.size === 1) page = src.pages.contents[0];
        if (!page) return { error: src.pages.size + " pages in source; specify pageId or pageName." };
        let dest = destId ? game.journal.get(destId) : null;
        if (!dest && destName) { const n = destName.toLowerCase(); dest = game.journal.find(x => x.name.toLowerCase() === n) || game.journal.find(x => x.name.toLowerCase().includes(n)); }
        if (!dest) return { error: "Destination journal entry not found." };
        if (dest.id === src.id) return { error: "Source and destination are the same entry." };
        const data = page.toObject();
        delete data._id;
        delete data.sort;
        if (newPageName) data.name = newPageName;
        const [copied] = await dest.createEmbeddedDocuments("JournalEntryPage", [data]);
        return { from: src.name, fromPage: page.name, to: dest.name, pageId: copied.id, page: copied.name, type: copied.type };
        `,
        args
      ),
  },
];
