// Transcribe a recorded session's per-utterance Ogg/Opus files with Deepgram
// Nova-3, applying the campaign keyterm glossary, and merge into one timestamped,
// speaker-labeled transcript.
//
//   node src/transcribe.js [sessionDir]
//
// If sessionDir is omitted, uses the newest folder under recordings/.
import { readFileSync, writeFileSync, readdirSync, statSync, existsSync, unlinkSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const RECORDINGS = path.resolve(config.recordingsDir);

function newestSession() {
  // Sessions may live directly under RECORDINGS (legacy) or one level deep in a
  // per-world (campaign) subfolder. Search both.
  const candidates = [];
  const consider = (full) => { try { candidates.push({ full, t: statSync(full).mtimeMs }); } catch {} };
  let top; try { top = readdirSync(RECORDINGS, { withFileTypes: true }); } catch { top = []; }
  for (const e of top) {
    if (!e.isDirectory()) continue;
    const full = path.join(RECORDINGS, e.name);
    if (e.name.startsWith("session-")) { consider(full); continue; }
    let sub; try { sub = readdirSync(full, { withFileTypes: true }); } catch { sub = []; }
    for (const e2 of sub) if (e2.isDirectory() && e2.name.startsWith("session-")) consider(path.join(full, e2.name));
  }
  candidates.sort((a, b) => b.t - a.t);
  if (!candidates.length) throw new Error(`No session-* folders under ${RECORDINGS}`);
  return candidates[0].full;
}

function loadKeyterms(sessionDir) {
  // Prefer a per-campaign keyterms.txt (written by the bridge's build_keyterms
  // into the world's recordings folder), then fall back to the repo default.
  const candidates = [];
  if (sessionDir) candidates.push(path.join(sessionDir, "..", "keyterms.txt"));
  candidates.push(path.join(ROOT, "keyterms.txt"));
  const f = candidates.find((c) => existsSync(c));
  if (!f) return [];
  const terms = readFileSync(f, "utf8").split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
  // Deepgram caps at 500 total tokens across all keyterms; budget by word count
  // (conservative), keeping file order (most-valuable proper nouns first).
  // Deepgram caps at 500 total sub-word tokens across all keyterms, and our
  // terms are rare proper nouns (many sub-tokens each). Budget conservatively by
  // estimated tokens (~2.5 per word for rare terms), keeping file order.
  const out = [];
  let est = 0;
  const BUDGET = 280; // estimated tokens (100 real terms already exceeded Deepgram's 500-token cap)
  for (const t of terms) {
    const words = t.split(/\s+/).length;
    const cost = Math.ceil(words * 2.5) + 1;
    if (est + cost > BUDGET) continue;
    out.push(t);
    est += cost;
  }
  console.error(`[keyterms] using ${out.length} terms from ${f}, ~${est} est. tokens`);
  return out;
}

function fmt(sec) {
  const s = Math.floor(sec % 60), m = Math.floor(sec / 60) % 60, h = Math.floor(sec / 3600);
  const p = (n) => String(n).padStart(2, "0");
  return h ? `${h}:${p(m)}:${p(s)}` : `${m}:${p(s)}`;
}

async function transcribeTrack(wavPath, keyterms) {
  const audio = readFileSync(wavPath);
  const params = new URLSearchParams({ model: "nova-3", smart_format: "true", punctuate: "true", utterances: "true", language: "en" });
  for (const k of keyterms) params.append("keyterm", k);
  const ext = path.extname(wavPath).toLowerCase();
  const ctype = ext === ".mp3" ? "audio/mpeg" : ext === ".ogg" ? "audio/ogg" : "audio/wav";
  const res = await fetch(`https://api.deepgram.com/v1/listen?${params}`, {
    method: "POST",
    headers: { Authorization: `Token ${config.deepgramKey}`, "Content-Type": ctype },
    body: audio,
  });
  if (!res.ok) throw new Error(`Deepgram ${res.status}: ${(await res.text()).slice(0, 300)}`);
  const json = await res.json();
  const utts = json.results?.utterances;
  if (utts?.length) return utts.map((u) => ({ start: u.start, end: u.end, text: u.transcript.trim() }));
  const alt = json.results?.channels?.[0]?.alternatives?.[0];
  return alt?.transcript ? [{ start: 0, end: 0, text: alt.transcript.trim() }] : [];
}

export async function transcribeSession(sessionDir) {
  if (!config.deepgramKey) throw new Error("DEEPGRAM_API_KEY not set in .env");
  const manifest = JSON.parse(readFileSync(path.join(sessionDir, "manifest.json"), "utf8"));
  const keyterms = loadKeyterms(sessionDir);
  // New format: one Ogg/Opus file per utterance, each tagged with its session
  // offset. (Falls back to the legacy per-track WAV manifest if present.)
  const items = manifest.utterances
    ? manifest.utterances.map((u) => ({ file: u.file, speaker: u.username, offset: (u.startOffsetMs ?? 0) / 1000 }))
    : (manifest.tracks ?? []).map((t) => ({ file: t.file, speaker: t.username, offset: 0 }));
  console.log(`Session: ${sessionDir}`);
  console.log(`Utterances: ${items.length} | keyterms: ${keyterms.length}`);

  const all = [];
  let done = 0;
  for (const it of items) {
    const file = path.join(sessionDir, it.file);
    if (!existsSync(file)) { console.warn(`  skip ${it.speaker}: missing ${it.file}`); continue; }
    try {
      const segs = await transcribeTrack(file, keyterms);
      for (const s of segs) if (s.text) all.push({ start: s.start + it.offset, end: s.end + it.offset, text: s.text, speaker: it.speaker });
    } catch (e) { console.log(`  ${it.speaker} (${it.file}) ERROR ${e.message}`); }
    if (++done % 10 === 0 || done === items.length) process.stdout.write(`\r  transcribed ${done}/${items.length}`);
  }
  process.stdout.write("\n");

  all.sort((a, b) => a.start - b.start);
  const lines = all.map((u) => `[${fmt(u.start)}] ${u.speaker}: ${u.text}`);
  const header = `# Session transcript\n# ${manifest.startTime} | channel: ${manifest.channel}\n\n`;
  writeFileSync(path.join(sessionDir, "transcript.txt"), header + lines.join("\n") + "\n");
  writeFileSync(path.join(sessionDir, "transcript.json"), JSON.stringify({ session: manifest, utterances: all }, null, 2));
  console.log(`Wrote transcript.txt (${lines.length} lines) and transcript.json to the session folder.`);

  // Delete audio after a successful transcription unless KEEP_AUDIO=true.
  if (all.length && !config.keepAudio) {
    let freed = 0;
    for (const it of items) {
      try { unlinkSync(path.join(sessionDir, it.file)); freed++; } catch {}
    }
    console.log(`Deleted ${freed} audio file(s) (KEEP_AUDIO not set). Transcript retained.`);
  }
  return { sessionDir, lineCount: lines.length, transcriptPath: path.join(sessionDir, "transcript.txt") };
}

// CLI entry: node src/transcribe.js [sessionDir]
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const dir = process.argv[2] ? path.resolve(process.argv[2]) : newestSession();
  transcribeSession(dir).catch((e) => { console.error("FAILED:", e.message); process.exit(1); });
}
