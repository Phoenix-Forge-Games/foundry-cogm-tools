import { z } from "zod";
import { rename, mkdir, access } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";
import { foundry } from "../foundry-client.js";

// Page-context relinker: GENERIC — flattens every document + embedded document
// and replaces path strings in ANY field (incl. flags and journal HTML). Runs
// as GM. Per-update errors are collected, never abort the whole pass.
const RELINK_BODY = `
  const { rules, dryRun } = args;
  const applyStr = (s) => {
    if (typeof s !== "string" || !s) return s;
    let out = s;
    for (const r of rules) out = out.split(r.from).join(r.to);
    return out;
  };
  const changes = [];
  const errors = [];
  const clone = foundry.utils.deepClone;
  const safe = async (fn, label) => { try { await fn(); } catch (e) { errors.push({ label, error: String(e?.message || e) }); } };
  // Fully recursive: descends into arrays AND objects (flattenObject stops at
  // arrays, missing e.g. PF2e system.rules[] image paths).
  const deepReplace = (v) => {
    if (typeof v === "string") { const nv = applyStr(v); return { changed: nv !== v, value: nv }; }
    if (Array.isArray(v)) { let ch = false; const a = v.map((x) => { const r = deepReplace(x); if (r.changed) ch = true; return r.value; }); return { changed: ch, value: a }; }
    if (v && typeof v === "object") { let ch = false; const o = {}; for (const k of Object.keys(v)) { const r = deepReplace(v[k]); if (r.changed) ch = true; o[k] = r.value; } return { changed: ch, value: o }; }
    return { changed: false, value: v };
  };
  const computeUpdates = (obj) => {
    const rep = deepReplace(obj);
    if (!rep.changed) return {};
    return foundry.utils.diffObject(obj, rep.value);
  };

  // Headless audio is locked; unlocking lets PlaylistSound updates through.
  try { if (game.audio?.unlock) await game.audio.unlock(); } catch {}

  const EMBEDDED = {
    Actor: [["items", "Item"], ["effects", "ActiveEffect"]],
    Item: [["effects", "ActiveEffect"]],
    JournalEntry: [["pages", "JournalEntryPage"]],
    Scene: [["tokens", "Token"], ["tiles", "Tile"], ["drawings", "Drawing"], ["lights", "AmbientLight"], ["sounds", "AmbientSound"], ["notes", "Note"], ["templates", "MeasuredTemplate"], ["regions", "Region"]],
    Playlist: [["sounds", "PlaylistSound"]],
    RollTable: [["results", "TableResult"]],
    Cards: [["cards", "Card"]],
    Combat: [["combatants", "Combatant"]],
  };

  const processDoc = async (doc) => {
    const dn = doc.documentName;
    const embList = EMBEDDED[dn] || [];
    const data = doc.toObject();
    const primary = clone(data);
    for (const [coll] of embList) delete primary[coll];
    const upd = computeUpdates(primary);
    if (Object.keys(upd).length) {
      changes.push({ doc: dn + ":" + (doc.name || doc.id), fields: Object.keys(upd) });
      if (!dryRun) await safe(() => doc.update(upd), dn + " " + (doc.name || doc.id));
    }
    for (const [coll, embName] of embList) {
      const c = doc[coll];
      if (!c || !c.size) continue;
      const ups = [];
      for (const ed of c) {
        const eupd = computeUpdates(ed.toObject());
        if (Object.keys(eupd).length) { ups.push({ _id: ed.id, ...eupd }); changes.push({ doc: dn + "." + coll + ":" + (ed.name || ed.id), fields: Object.keys(eupd) }); }
      }
      if (ups.length && !dryRun) await safe(() => doc.updateEmbeddedDocuments(embName, ups), dn + "." + coll);
    }
  };

  const collections = [
    ["Actor", game.actors], ["Item", game.items], ["JournalEntry", game.journal],
    ["Scene", game.scenes], ["Macro", game.macros], ["Playlist", game.playlists],
    ["RollTable", game.tables], ["Cards", game.cards], ["User", game.users], ["Combat", game.combats],
  ];
  for (const [, coll] of collections) {
    if (!coll) continue;
    for (const doc of coll) await processDoc(doc);
  }

  return { changeCount: changes.length, changes, errors };
`;

const RELINK_BODY_OLD = `
  const { rules, dryRun } = args;
  const applyStr = (s) => {
    if (typeof s !== "string" || !s) return s;
    let out = s;
    for (const r of rules) out = out.split(r.from).join(r.to);
    return out;
  };
  const changes = [];
  const log = (collection, name, field, from, to) =>
    changes.push({ collection, name, field, from, to });

  // ---- Actors: img, prototype token, owned items, effects ----
  for (const a of game.actors) {
    const u = {};
    const nimg = applyStr(a.img); if (nimg !== a.img) { u.img = nimg; log("actor", a.name, "img", a.img, nimg); }
    const pt = a.prototypeToken?.texture?.src;
    if (pt) { const n = applyStr(pt); if (n !== pt) { u["prototypeToken.texture.src"] = n; log("actor", a.name, "token", pt, n); } }
    if (Object.keys(u).length && !dryRun) await a.update(u);
    const itemUpd = [];
    for (const it of a.items) { const n = applyStr(it.img); if (n !== it.img) { itemUpd.push({ _id: it.id, img: n }); log("actor.item", a.name + " / " + it.name, "img", it.img, n); } }
    if (itemUpd.length && !dryRun) await a.updateEmbeddedDocuments("Item", itemUpd);
    const fxUpd = [];
    for (const fx of a.effects) { const n = applyStr(fx.img); if (n && n !== fx.img) { fxUpd.push({ _id: fx.id, img: n }); log("actor.effect", a.name, "img", fx.img, n); } }
    if (fxUpd.length && !dryRun) await a.updateEmbeddedDocuments("ActiveEffect", fxUpd);
  }

  // ---- World items ----
  for (const it of game.items) {
    const n = applyStr(it.img); if (n !== it.img) { log("item", it.name, "img", it.img, n); if (!dryRun) await it.update({ img: n }); }
  }

  // ---- Journal pages: image src + HTML content ----
  for (const j of game.journal) {
    const pageUpd = [];
    for (const p of j.pages) {
      const pu = { _id: p.id }; let ch = false;
      if (p.src) { const n = applyStr(p.src); if (n !== p.src) { pu.src = n; ch = true; log("journal.page", j.name + " / " + p.name, "src", p.src, n); } }
      const content = p.text?.content;
      if (content) { const n = applyStr(content); if (n !== content) { pu["text.content"] = n; ch = true; log("journal.page", j.name + " / " + p.name, "html", "(embedded)", "(updated)"); } }
      if (ch) pageUpd.push(pu);
    }
    if (pageUpd.length && !dryRun) await j.updateEmbeddedDocuments("JournalEntryPage", pageUpd);
  }

  // ---- Scenes: background/foreground + tokens, tiles, notes, sounds ----
  for (const s of game.scenes) {
    const u = {};
    const bg = s.background?.src; if (bg) { const n = applyStr(bg); if (n !== bg) { u["background.src"] = n; log("scene", s.name, "background", bg, n); } }
    const fg = s.foreground?.src ?? s.foreground; if (fg && typeof fg === "string") { const n = applyStr(fg); if (n !== fg) { u["foreground"] = n; log("scene", s.name, "foreground", fg, n); } }
    if (Object.keys(u).length && !dryRun) await s.update(u);
    const tok = []; for (const t of s.tokens) { const src = t.texture?.src; if (src) { const n = applyStr(src); if (n !== src) { tok.push({ _id: t.id, "texture.src": n }); log("scene.token", s.name + " / " + t.name, "texture", src, n); } } }
    if (tok.length && !dryRun) await s.updateEmbeddedDocuments("Token", tok);
    const til = []; for (const t of s.tiles) { const src = t.texture?.src; if (src) { const n = applyStr(src); if (n !== src) { til.push({ _id: t.id, "texture.src": n }); log("scene.tile", s.name, "texture", src, n); } } }
    if (til.length && !dryRun) await s.updateEmbeddedDocuments("Tile", til);
    const nts = []; for (const nt of s.notes) { const src = nt.texture?.src; if (src) { const n = applyStr(src); if (n !== src) { nts.push({ _id: nt.id, "texture.src": n }); log("scene.note", s.name, "texture", src, n); } } }
    if (nts.length && !dryRun) await s.updateEmbeddedDocuments("Note", nts);
    const snd = []; for (const so of s.sounds) { const p = so.path; if (p) { const n = applyStr(p); if (n !== p) { snd.push({ _id: so.id, path: n }); log("scene.sound", s.name, "path", p, n); } } }
    if (snd.length && !dryRun) await s.updateEmbeddedDocuments("AmbientSound", snd);
  }

  // ---- Macros ----
  for (const m of game.macros) { const n = applyStr(m.img); if (n && n !== m.img) { log("macro", m.name, "img", m.img, n); if (!dryRun) await m.update({ img: n }); } }

  // ---- Playlists (sounds) ----
  for (const pl of game.playlists) {
    const su = []; for (const so of pl.sounds) { const n = applyStr(so.path); if (n !== so.path) { su.push({ _id: so.id, path: n }); log("playlist.sound", pl.name + " / " + so.name, "path", so.path, n); } }
    if (su.length && !dryRun) await pl.updateEmbeddedDocuments("PlaylistSound", su);
  }

  // ---- Roll tables ----
  for (const t of game.tables) {
    const n = applyStr(t.img); if (n !== t.img) { log("table", t.name, "img", t.img, n); if (!dryRun) await t.update({ img: n }); }
    const ru = []; for (const r of t.results) { const rn = applyStr(r.img); if (rn && rn !== r.img) { ru.push({ _id: r.id, img: rn }); log("table.result", t.name, "img", r.img, rn); } }
    if (ru.length && !dryRun) await t.updateEmbeddedDocuments("TableResult", ru);
  }

  return { changeCount: changes.length, changes };
`;


/**
 * Asset reference tools. Scans world documents for references to files, so we
 * can safely move/relink assets without breaking links. Read-only for now.
 */
export const assetTools = [
  {
    name: "scan_asset_references",
    description:
      "Find every world document that references given asset file(s), searched by filename. Read-only. Covers actors (incl. prototype tokens & owned items), items, journal pages (incl. HTML embeds), scenes (backgrounds, tiles, tokens, notes, sounds, drawings), macros, playlists, roll tables, and cards. Returns each referencing document. Run this before moving any file.",
    schema: {
      filenames: z
        .array(z.string())
        .describe("File basenames to search for, e.g. ['goblin-token.webp','torch-map.jpg']."),
    },
    handler: (args) =>
      foundry.run(
        `
        const { filenames } = args;
        // For each filename, build case-insensitive variants (raw + URL-encoded
        // + %20-for-space), since Foundry stores paths URL-encoded.
        const variantsFor = (f) => {
          const set = new Set([f, encodeURIComponent(f), f.replace(/ /g, "%20")]);
          return [...set].map((s) => s.toLowerCase());
        };
        const queries = filenames.map((f) => ({ file: f, variants: variantsFor(f) }));

        const results = [];
        const samplePaths = {}; // file -> Set of exact stored strings
        for (const f of filenames) samplePaths[f] = [];
        // Extract the path-ish token surrounding a match index.
        const extract = (json, idx, len) => {
          const stops = new Set(['"', "'", "(", ")", "<", ">", " ", "\\t", ","]);
          let s = idx, e = idx + len;
          while (s > 0 && !stops.has(json[s - 1])) s--;
          while (e < json.length && !stops.has(json[e])) e++;
          return json.slice(s, e);
        };
        const scan = (collName, coll) => {
          if (!coll) return;
          for (const doc of coll) {
            let json;
            try { json = JSON.stringify(doc.toObject()); } catch { continue; }
            const lower = json.toLowerCase();
            for (const q of queries) {
              let hit = false;
              for (const v of q.variants) {
                const idx = lower.indexOf(v);
                if (idx !== -1) {
                  hit = true;
                  if (samplePaths[q.file].length < 4) {
                    const sample = extract(json, idx, v.length);
                    if (!samplePaths[q.file].includes(sample)) samplePaths[q.file].push(sample);
                  }
                }
              }
              if (hit) results.push({ file: q.file, collection: collName, id: doc.id, name: doc.name ?? null });
            }
          }
        };

        scan("actors", game.actors);
        scan("items", game.items);
        scan("journal", game.journal);
        scan("scenes", game.scenes);
        scan("macros", game.macros);
        scan("playlists", game.playlists);
        scan("tables", game.tables);
        scan("cards", game.cards);

        // Summarize per file so we can see which are safe to move and which are orphans.
        const byFile = {};
        for (const f of filenames) byFile[f] = 0;
        for (const r of results) byFile[r.file] = (byFile[r.file] || 0) + 1;

        return {
          queried: filenames.length,
          totalReferences: results.length,
          referenceCountByFile: byFile,
          samplePaths,
          references: results,
        };
        `,
        args
      ),
  },

  {
    name: "move_and_relink",
    description:
      "Move loose asset files into subfolders AND rewrite every document reference to match, in one operation. ALWAYS dry-run first (dryRun:true) to preview file moves + link changes before committing. Each move is {file, folder} relative to Assets/. Self-reports all link changes.",
    schema: {
      moves: z
        .array(z.object({ file: z.string(), folder: z.string() }))
        .describe("e.g. [{file:'Battery.jpg', folder:'Items'}]. 'file' is the current basename directly under Assets/."),
      dryRun: z.boolean().describe("true = preview only (no files moved, no docs changed). Do this first."),
      relinkOnly: z
        .boolean()
        .optional()
        .describe("If true, do NOT move files — only relink references for files already moved (dest exists, src gone). For repair passes."),
    },
    handler: async (args) => {
      const { moves, dryRun, relinkOnly } = args;
      const root = path.resolve(config.foundry.dataPath);
      const assetsDir = path.join(root, "Assets");

      // Build literal string rules and validate/move files.
      // Foundry stores paths lowercase-rooted ("assets/...") and %20-encoded for
      // spaces. We match both prefix cases and both encodings, preserving each.
      const enc = (s) => s.replaceAll(" ", "%20");
      const rules = [];
      const fsResults = [];
      for (const m of moves) {
        const src = path.join(assetsDir, m.file);
        const destDir = path.join(assetsDir, m.folder);
        const dest = path.join(destDir, m.file);
        if (!dest.startsWith(assetsDir + path.sep)) {
          fsResults.push({ file: m.file, status: "error", reason: "escapes Assets" });
          continue;
        }
        let srcExists = false, destExists = false;
        try { await access(src); srcExists = true; } catch {}
        try { await access(dest); destExists = true; } catch {}

        const addRules = () => {
          for (const prefix of ["assets", "Assets"]) {
            rules.push({ from: `${prefix}/${m.file}`, to: `${prefix}/${m.folder}/${m.file}` });
            rules.push({ from: `${prefix}/${enc(m.file)}`, to: `${prefix}/${enc(m.folder)}/${enc(m.file)}` });
          }
        };

        if (relinkOnly) {
          // Repair mode: relink only files already at their destination.
          if (destExists && !srcExists) { addRules(); fsResults.push({ file: m.file, status: "relink" }); }
          else if (srcExists && destExists) fsResults.push({ file: m.file, status: "skip-dest-exists" });
          else if (!srcExists && !destExists) fsResults.push({ file: m.file, status: "missing-both" });
          else fsResults.push({ file: m.file, status: "not-moved-skip" });
          continue;
        }

        if (!srcExists) { fsResults.push({ file: m.file, status: "missing-source" }); continue; }
        if (destExists) { fsResults.push({ file: m.file, status: "dest-exists", to: `${m.folder}/${m.file}` }); continue; }

        addRules();
        if (dryRun) {
          fsResults.push({ file: m.file, status: "would-move", to: `Assets/${m.folder}/${m.file}` });
        } else {
          await mkdir(destDir, { recursive: true });
          await rename(src, dest);
          fsResults.push({ file: m.file, status: "moved", to: `Assets/${m.folder}/${m.file}` });
        }
      }

      // Relink document references (page context).
      const relink = await foundry.run(RELINK_BODY, { rules, dryRun });

      return {
        dryRun,
        relinkOnly: !!relinkOnly,
        filesConsidered: moves.length,
        fsResults,
        linkChangeCount: relink.changeCount,
        linkChanges: relink.changes,
        errorCount: relink.errors.length,
        errors: relink.errors,
      };
    },
  },
];
