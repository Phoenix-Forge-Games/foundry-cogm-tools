// Near-verbatim copy of the proven-stable voice-test.js probe. Same imports,
// same token source, same Client, same connect, same inline decode->WAV capture,
// same [hold] interval. The ONLY change: the 90s auto-destroy is replaced by
// /session stop. No config.js, no transcribe, no class — those get added back
// one at a time only after this holds.
import {
  Client,
  GatewayIntentBits,
  REST,
  Routes,
  SlashCommandBuilder,
} from "discord.js";
import {
  joinVoiceChannel,
  entersState,
  EndBehaviorType,
  VoiceConnectionStatus,
  generateDependencyReport,
} from "@discordjs/voice";
import prism from "prism-media";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import "dotenv/config";
import { config } from "./config.js";
import { transcribeSession } from "./transcribe.js";

const token = process.env.DISCORD_BOT_TOKEN;
if (!token) { console.error("No DISCORD_BOT_TOKEN in .env"); process.exit(1); }
const RECORDINGS = process.env.RECORDINGS_DIR || "recordings";

// Ask the bridge which Foundry world (campaign) is loaded, so recordings are
// filed per-campaign — matching the bridge's per-world transcript scoping.
const BRIDGE_BASE = (config.bridge?.url || "").replace(/\/mcp\/?$/, "");
async function fetchWorldId() {
  if (!BRIDGE_BASE) return "unknown-world";
  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const res = await fetch(BRIDGE_BASE + "/world", {
      headers: config.bridge?.apiKey ? { Authorization: "Bearer " + config.bridge.apiKey } : {},
      signal: ctrl.signal,
    });
    clearTimeout(timer);
    if (!res.ok) return "unknown-world";
    const j = await res.json();
    const id = (j && j.id) ? String(j.id).replace(/[^A-Za-z0-9._-]/g, "") : "";
    return id || "unknown-world";
  } catch { return "unknown-world"; }
}

function wavBuffer(pcm, sampleRate, channels) {
  const bps = 2, blockAlign = channels * bps;
  const h = Buffer.alloc(44);
  h.write("RIFF", 0); h.writeUInt32LE(36 + pcm.length, 4); h.write("WAVE", 8);
  h.write("fmt ", 12); h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20);
  h.writeUInt16LE(channels, 22); h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * blockAlign, 28); h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(bps * 8, 34); h.write("data", 36); h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

console.log("Node", process.version);
console.log(generateDependencyReport());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMembers],
});

const sessions = new Map();

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  // Flat commands, NO subcommands (subcommands were the difference from the
  // working probe, and the other session found removing them is what fixed it).
  const startCmd = new SlashCommandBuilder().setName("session-start").setDescription("Start recording your current voice channel").toJSON();
  const stopCmd = new SlashCommandBuilder().setName("session-stop").setDescription("Stop the recording").toJSON();
  const rest = new REST({ version: "10" }).setToken(token);
  for (const [, g] of client.guilds.cache)
    await rest.put(Routes.applicationGuildCommands(client.user.id, g.id), { body: [startCmd, stopCmd] });
  console.log("Ready. Join a voice channel, then run /session-start.");
});

client.on("interactionCreate", async (i) => {
  if (!i.isChatInputCommand()) return;

  if (i.commandName === "session-stop") {
    const s = sessions.get(i.guild.id);
    if (!s) { i.reply({ content: "Not recording.", flags: 1 << 6 }).catch(() => {}); return; }
    i.reply({ content: "⏹️ Stopping…", flags: 1 << 6 }).catch(() => {});
    sessions.delete(i.guild.id);
    clearInterval(s.iv);
    try { s.conn.destroy(); } catch {}
    await new Promise((r) => setTimeout(r, 500)); // let final utterance writes flush

    const byUser = new Map();
    for (const u of s.utterances) {
      if (!byUser.has(u.userId)) byUser.set(u.userId, { userId: u.userId, username: u.username, utterances: 0 });
      byUser.get(u.userId).utterances++;
    }
    const durationMs = Date.now() - s.startTime;
    const manifest = {
      guildId: i.guild.id,
      channel: s.channel.name,
      startTime: new Date(s.startTime).toISOString(),
      durationMs,
      format: "wav/pcm",
      audio: { sampleRate: 48000, channels: 2, bytesPerSample: 2 },
      speakers: [...byUser.values()],
      utterances: s.utterances.sort((a, b) => a.startOffsetMs - b.startOffsetMs),
    };
    await writeFile(path.join(s.dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    console.log("Stopped. Saved to", s.dir);

    const mins = Math.round(durationMs / 60000);
    const summary = manifest.speakers.map((sp) => `• ${sp.username}: ${sp.utterances} utterance(s)`).join("\n") || "• (no speech captured)";
    if (config.autoTranscribe && config.deepgramKey) {
      i.followUp({ content: `⏹️ **Stopped** (~${mins}m).\n${summary}\n\n⏳ Transcribing…`, flags: 1 << 6 }).catch(() => {});
      try {
        const r = await transcribeSession(s.dir);
        i.followUp({ content: `📝 **Transcribed** — ${r.lineCount} lines${config.keepAudio ? "" : " (audio deleted)"}.`, flags: 1 << 6 }).catch(() => {});
        console.log("Transcribed:", r.transcriptPath);
      } catch (e) {
        console.error("transcribe failed:", e.message);
        i.followUp({ content: `⚠️ Transcription failed: ${e.message}. Run \`npm run transcribe\` manually.`, flags: 1 << 6 }).catch(() => {});
      }
    } else {
      i.followUp({ content: `⏹️ **Stopped** (~${mins}m).\n${summary}\nRun \`npm run transcribe\`.`, flags: 1 << 6 }).catch(() => {});
    }
    return;
  }

  if (i.commandName !== "session-start") return;

  // start
  const ch = i.member?.voice?.channel;
  if (!ch) { i.reply({ content: "Join a voice channel first.", flags: 1 << 6 }).catch(() => {}); return; }
  if (sessions.get(i.guild.id)) { i.reply({ content: "Already recording. `/session stop` first.", flags: 1 << 6 }).catch(() => {}); return; }
  i.reply({ content: `🔴 Recording **${ch.name}** until \`/session stop\`.`, flags: 1 << 6 }).catch(() => {});

  const startTime = Date.now();
  const stamp = new Date(startTime).toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const world = await fetchWorldId();
  const dir = path.resolve(RECORDINGS, world, `session-${stamp}`);

  const conn = joinVoiceChannel({
    channelId: ch.id,
    guildId: ch.guild.id,
    adapterCreator: ch.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: true,
  });
  let hookedNet = null;
  conn.on("stateChange", (o, n) => {
    console.log(`[voice] ${o.status} -> ${n.status}`);
    // Hook the underlying networking to surface the actual WS close code that
    // triggers the ready->signalling reset (4006 session invalid, 4014 kicked,
    // 4015 server crashed, 4009 session timeout, etc.).
    const net = n.networking;
    if (net && net !== hookedNet) {
      hookedNet = net;
      try {
        net.on("stateChange", (a, b) => console.log(`[net] ${a?.code ?? "?"} -> ${b?.code ?? "?"}`));
        net.on("error", (e) => console.error("[net] error:", e?.message));
        net.on("close", (code) => console.error(`[net] *** WEBSOCKET CLOSED code=${code} ***`));
      } catch (e) { console.error("[net] hook failed:", e.message); }
    }
  });
  conn.on("error", (e) => console.error("[voice error]", e.message));

  try {
    await entersState(conn, VoiceConnectionStatus.Ready, 30_000);
    console.log("✅ Ready — recording. /session stop when done.");
  } catch (e) {
    console.error(`❌ Never reached Ready: ${e.message} (last state: ${conn.state.status})`);
    try { conn.destroy(); } catch {}
    return;
  }

  await mkdir(dir, { recursive: true });
  const capturing = new Set();
  const session = { channel: ch, startTime, dir, conn, capturing, utterances: [] };

  conn.receiver.speaking.on("start", (userId) => {
    try {
      if (capturing.has(userId)) return;
      capturing.add(userId);
      const member = ch.members.get(userId);
      const username = (member?.displayName || member?.user?.username || userId)
        .replace(/[^a-z0-9 _-]/gi, "").trim() || userId;
      const offset = Date.now() - startTime;
      const file = `${username}-${userId}-${offset}.wav`;
      const opusStream = conn.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 800 } });
      const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
      const chunks = [];
      let done = false;
      const finish = async (err) => {
        if (done) return; done = true;
        capturing.delete(userId);
        if (err) { console.log(`[rec] ${username} error: ${err.message}`); return; }
        const pcm = Buffer.concat(chunks);
        if (!pcm.length) return;
        try {
          await writeFile(path.join(dir, file), wavBuffer(pcm, 48000, 2));
          session.utterances.push({ userId, username, file, startOffsetMs: offset });
          console.log(`[rec] ${username} utterance (${pcm.length} bytes)`);
        } catch (e) { console.log(`[rec] write error: ${e.message}`); }
      };
      decoder.on("data", (c) => chunks.push(c));
      decoder.on("error", (e) => finish(e));
      decoder.on("end", () => finish());
      opusStream.on("error", (e) => finish(e));
      opusStream.pipe(decoder);
    } catch (e) { console.error("[rec] capture threw:", e.message); }
  });

  // Kept from the probe (an active interval + state logging) — the ONLY thing
  // besides the 90s destroy that the recorder was missing. Cleared on /session stop.
  session.iv = setInterval(() => console.log(`[hold] state: ${conn.state.status}`), 15_000);
  sessions.set(i.guild.id, session);
  console.log("Recording to", dir);
});

client.login(token);
