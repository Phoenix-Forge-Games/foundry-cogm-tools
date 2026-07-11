// Built directly from the proven-stable voice-test.js probe: same imports, same
// Client, same connect (single joinVoiceChannel + entersState Ready), same
// inline decode->WAV recording. The only additions are the /session command,
// stop, manifest, and transcription — none of which touch the live connection.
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
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import "dotenv/config";
import { config } from "./config.js";
import { transcribeSession } from "./transcribe.js";

// Same as the working probe: read the token straight from the environment.
const token = process.env.DISCORD_BOT_TOKEN;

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

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMembers],
});

console.log(generateDependencyReport());

// One active session per guild.
const sessions = new Map(); // guildId -> { channel, startTime, dir, conn, utterances, capturing, openStreams }

const sessionCommand = new SlashCommandBuilder()
  .setName("session")
  .setDescription("Control the D&D session recorder")
  .addSubcommand((s) => s.setName("start").setDescription("Start recording your current voice channel"))
  .addSubcommand((s) => s.setName("stop").setDescription("Stop recording and transcribe"))
  .addSubcommand((s) => s.setName("status").setDescription("Show whether a recording is in progress"))
  .toJSON();

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const rest = new REST({ version: "10" }).setToken(token);
  for (const [, g] of client.guilds.cache)
    await rest.put(Routes.applicationGuildCommands(client.user.id, g.id), { body: [sessionCommand] });
  console.log("Recorder ready. Join a voice channel and run /session start.");
});

client.on("error", (e) => console.error("[client error]", e.message));
process.on("unhandledRejection", (e) => console.error("[unhandledRejection]", e));
process.on("uncaughtException", (e) => console.error("[uncaughtException]", e));

client.on("interactionCreate", async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== "session") return;
  const sub = i.options.getSubcommand();
  const guild = i.guild;
  const ack = (m) => i.reply({ content: m, flags: 1 << 6 }).catch(() => {});
  const say = (m) => i.channel?.send(m).catch((e) => console.error("[say]", e?.message));

  if (sub === "status") {
    const s = sessions.get(guild.id);
    ack(s ? `🔴 Recording in **${s.channel.name}** — ${s.utterances.length} utterance(s).` : "⚪ Not recording.");
    return;
  }

  if (sub === "start") {
    if (sessions.get(guild.id)) { ack("Already recording. Use `/session stop` first."); return; }
    const ch = i.member?.voice?.channel;
    if (!ch) { ack("Join a voice channel first, then run `/session start`."); return; }
    ack(`🔴 Connecting to **${ch.name}**… recording will run until you \`/session stop\`.`);
    try {
      const dir = await startRecording(guild, ch);
      // TEST: make NO Discord call while the connection is live — the probe never
      // did, and it held. If this stops the drop, a post-connect API call is it.
      console.log("Recording to", dir, "— holding (no post-connect Discord call).");
    } catch (e) {
      console.error(e);
      console.error("Failed to start:", e.message);
    }
    return;
  }

  if (sub === "stop") {
    if (!sessions.get(guild.id)) { ack("Not currently recording."); return; }
    ack("⏹️ Stopping…");
    try { await stopRecording(guild, say); }
    catch (e) { console.error(e); say(`⚠️ Failed to stop cleanly: ${e.message}`); }
    return;
  }
});

// --- Connect + record: verbatim from the probe, held open until /session stop ---
async function startRecording(guild, channel) {
  const startTime = Date.now();
  const stamp = new Date(startTime).toISOString().replace(/[:.]/g, "-").slice(0, 19);
  const dir = path.resolve(config.recordingsDir, `session-${stamp}`);

  const conn = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: true,
  });
  conn.on("stateChange", (o, n) => console.log(`[voice] ${o.status} -> ${n.status}`));
  conn.on("error", (e) => console.error("[voice error]", e.message));

  await entersState(conn, VoiceConnectionStatus.Ready, 30_000);

  await mkdir(dir, { recursive: true });
  const session = { channel, startTime, dir, conn, utterances: [], capturing: new Set(), openStreams: 0 };
  sessions.set(guild.id, session);

  conn.receiver.speaking.on("start", (userId) => {
    try { capture(session, userId); } catch (e) { console.error("[rec] capture threw:", e.message); }
  });
  return dir;
}

function capture(session, userId) {
  if (session.capturing.has(userId)) return;
  session.capturing.add(userId);

  const member = session.channel.members.get(userId);
  const username = (member?.displayName || member?.user?.username || userId)
    .replace(/[^a-z0-9 _-]/gi, "").trim() || userId;
  const startOffsetMs = Date.now() - session.startTime;
  const file = `${username}-${userId}-${startOffsetMs}.wav`;
  const filePath = path.join(session.dir, file);

  const opusStream = session.conn.receiver.subscribe(userId, {
    end: { behavior: EndBehaviorType.AfterSilence, duration: 800 },
  });
  const decoder = new prism.opus.Decoder({
    rate: config.audio.sampleRate,
    channels: config.audio.channels,
    frameSize: 960,
  });
  const chunks = [];
  let finished = false;
  session.openStreams++;

  const finish = async (err) => {
    if (finished) return;
    finished = true;
    session.capturing.delete(userId);
    session.openStreams--;
    if (err) { console.error(`[rec] ${username} utterance error:`, err.message); return; }
    const pcm = Buffer.concat(chunks);
    if (!pcm.length) return;
    try {
      await writeFile(filePath, wavBuffer(pcm, config.audio.sampleRate, config.audio.channels));
      session.utterances.push({ userId, username, file, startOffsetMs });
    } catch (e) {
      console.error(`[rec] ${username} write error:`, e.message);
    }
  };

  decoder.on("data", (c) => chunks.push(c));
  decoder.on("error", (e) => finish(e));
  decoder.on("end", () => finish());
  opusStream.on("error", (e) => finish(e));
  opusStream.pipe(decoder);
}

async function stopRecording(guild, say) {
  const session = sessions.get(guild.id);
  if (!session) return;
  sessions.delete(guild.id);
  try { session.conn.destroy(); } catch {}
  for (let k = 0; k < 20 && session.openStreams > 0; k++) await new Promise((r) => setTimeout(r, 100));

  const byUser = new Map();
  for (const u of session.utterances) {
    if (!byUser.has(u.userId)) byUser.set(u.userId, { userId: u.userId, username: u.username, utterances: 0 });
    byUser.get(u.userId).utterances++;
  }
  const durationMs = Date.now() - session.startTime;
  const manifest = {
    guildId: guild.id,
    channel: session.channel.name,
    startTime: new Date(session.startTime).toISOString(),
    durationMs,
    format: "wav/pcm",
    audio: config.audio,
    speakers: [...byUser.values()],
    utterances: session.utterances.sort((a, b) => a.startOffsetMs - b.startOffsetMs),
  };
  await writeFile(path.join(session.dir, "manifest.json"), JSON.stringify(manifest, null, 2));
  console.log("Saved session to", session.dir);

  const mins = Math.round(durationMs / 60000);
  const lines = manifest.speakers.map((s) => `• ${s.username}: ${s.utterances} utterance(s)`).join("\n") || "• (no speech captured)";
  if (config.autoTranscribe && config.deepgramKey) {
    say(`⏹️ **Recording stopped** (~${mins}m).\n${lines}\n\n⏳ Transcribing…`);
    try {
      const r = await transcribeSession(session.dir);
      say(`📝 **Transcribed** — ${r.lineCount} lines${config.keepAudio ? "" : " (audio deleted)"}.`);
      console.log("Transcribed:", r.transcriptPath);
    } catch (e) {
      console.error("auto-transcribe failed:", e.message);
      say(`⚠️ Auto-transcription failed: ${e.message}. Run \`npm run transcribe\` manually.`);
    }
  } else {
    say(`⏹️ **Recording stopped** (~${mins}m).\n${lines}\nSaved. Run \`npm run transcribe\`.`);
  }
}

client.login(token);
