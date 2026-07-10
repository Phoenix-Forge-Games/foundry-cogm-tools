// Transcribe a recorded session's per-speaker WAV tracks with Deepgram Nova-3,
// applying the campaign keyterm glossary, and merge into one timestamped,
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
  const dirs = readdirSync(RECORDINGS)
    .filter((d) => d.startsWith("session-"))
    .map((d) => ({ d, t: statSync(path.join(RECORDINGS, d)).mtimeMs }))
    .sort((a, b) => b.t - a.t);
  if (!dirs.length) throw new Error(`No session-* folders in ${RECORDINGS}`);
  return path.join(RECORDINGS, dirs[0].d);
}

function loadKeyterms() {
  const f = path.join(ROOT, "keyterms.txt");
  if (!existsSync(f)) return [];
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
  console.error(`[keyterms] using ${out.length} terms, ~${est} est. tokens`);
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
  const keyterms = loadKeyterms();
  console.log(`Session: ${sessionDir}`);
  console.log(`Tracks: ${manifest.tracks.length} | keyterms: ${keyterms.length}`);

  const all = [];
  for (const tr of manifest.tracks) {
    const wav = path.join(sessionDir, tr.file);
    if (!existsSync(wav)) { console.warn(`  skip ${tr.username}: missing ${tr.file}`); continue; }
    process.stdout.write(`  transcribing ${tr.username} (${Math.round(tr.durationMs / 1000)}s)... `);
    try {
      const segs = await transcribeTrack(wav, keyterms);
      for (const s of segs) all.push({ ...s, speaker: tr.username });
      console.log(`${segs.length} utterances`);
    } catch (e) { console.log(`ERROR ${e.message}`); }
  }

  all.sort((a, b) => a.start - b.start);
  const lines = all.map((u) => `[${fmt(u.start)}] ${u.speaker}: ${u.text}`);
  const header = `# Session transcript\n# ${manifest.startTime} | channel: ${manifest.channel}\n\n`;
  writeFileSync(path.join(sessionDir, "transcript.txt"), header + lines.join("\n") + "\n");
  writeFileSync(path.join(sessionDir, "transcript.json"), JSON.stringify({ session: manifest, utterances: all }, null, 2));
  console.log(`\nWrote transcript.txt (${lines.length} lines) and transcript.json to the session folder.`);

  // Delete audio after a successful transcription unless KEEP_AUDIO=true.
  if (all.length && !config.keepAudio) {
    let freed = 0;
    for (const tr of manifest.tracks) {
      const f = path.join(sessionDir, tr.file);
      try { unlinkSync(f); freed++; } catch {}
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
