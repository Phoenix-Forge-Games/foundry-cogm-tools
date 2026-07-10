// Probe v3: the proven-stable 90s connection + THE RECORDING LAYER bolted on,
// and nothing else. If this holds Ready while you talk, recording is innocent.
// If it drops when audio flows, the receiver/Ogg capture is the culprit.
// Run:  node src/voice-test.js   then: join a voice channel, /voicetest, and TALK.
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
import { writeFile } from "node:fs/promises";
import "dotenv/config";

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

const token = process.env.DISCORD_BOT_TOKEN;
if (!token) { console.error("No DISCORD_BOT_TOKEN in .env"); process.exit(1); }

console.log("Node", process.version);
console.log(generateDependencyReport());

const client = new Client({
  intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates, GatewayIntentBits.GuildMembers],
});

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  const cmd = new SlashCommandBuilder().setName("voicetest").setDescription("Voice + recording probe (90s hold)").toJSON();
  const rest = new REST({ version: "10" }).setToken(token);
  for (const [, g] of client.guilds.cache)
    await rest.put(Routes.applicationGuildCommands(client.user.id, g.id), { body: [cmd] });
  console.log("Ready. Join a voice channel, run /voicetest, and TALK during the hold.");
});

client.on("interactionCreate", async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== "voicetest") return;
  const ch = i.member?.voice?.channel;
  if (!ch) { i.reply({ content: "Join a voice channel first.", flags: 1 << 6 }).catch(() => {}); return; }
  i.reply({ content: `Recording+holding **${ch.name}** for 90s — TALK, and watch the console.`, flags: 1 << 6 }).catch(() => {});

  const conn = joinVoiceChannel({
    channelId: ch.id,
    guildId: ch.guild.id,
    adapterCreator: ch.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: true,
  });

  let droppedFromReady = false;
  conn.on("stateChange", (o, n) => {
    console.log(`[voice] ${o.status} -> ${n.status}`);
    if (o.status === "ready" && n.status !== "ready" && n.status !== "destroyed") droppedFromReady = true;
  });
  conn.on("error", (e) => console.error("[voice error]", e.message));

  try {
    await entersState(conn, VoiceConnectionStatus.Ready, 30_000);
    console.log("\n✅ Ready — HOLDING 90s AND recording. Talk now.\n");
  } catch (e) {
    console.error(`\n❌ Never reached Ready: ${e.message} (last state: ${conn.state.status})\n`);
    setTimeout(() => { try { conn.destroy(); } catch {} process.exit(0); }, 1000);
    return;
  }

  // --- THE RECORDING LAYER (same as recorder.js): decode Opus -> PCM -> WAV ---
  const capturing = new Set();
  conn.receiver.speaking.on("start", (userId) => {
    try {
      if (capturing.has(userId)) return;
      capturing.add(userId);
      console.log(`[rec] ${userId} started speaking — capturing`);
      const opusStream = conn.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 800 } });
      const decoder = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
      const chunks = [];
      let finished = false;
      const finish = async (err) => {
        if (finished) return; finished = true;
        capturing.delete(userId);
        if (err) { console.log(`[rec] utterance error: ${err.message}`); return; }
        const pcm = Buffer.concat(chunks);
        if (!pcm.length) return;
        try { await writeFile(`./voicetest-${userId}-${Date.now()}.wav`, wavBuffer(pcm, 48000, 2)); console.log(`[rec] utterance written (${pcm.length} bytes pcm)`); }
        catch (e) { console.log(`[rec] write error: ${e.message}`); }
      };
      decoder.on("data", (c) => chunks.push(c));
      decoder.on("error", (e) => finish(e));
      decoder.on("end", () => finish());
      opusStream.on("error", (e) => finish(e));
      opusStream.pipe(decoder);
    } catch (e) { console.error("[rec] capture threw:", e.message); }
  });

  const started = Date.now();
  const iv = setInterval(() => {
    console.log(`[hold] ${Math.round((Date.now() - started) / 1000)}s — state: ${conn.state.status}`);
  }, 5000);

  setTimeout(() => {
    clearInterval(iv);
    console.log(droppedFromReady
      ? "\n❌❌❌ DROPPED from Ready while recording — the RECEIVER/recording layer is the culprit. ❌❌❌\n"
      : "\n✅✅✅ Held Ready 90s WHILE recording — recording is innocent; the problem is elsewhere in the recorder. ✅✅✅\n");
    try { conn.destroy(); } catch {}
    process.exit(0);
  }, 90_000);
});

client.login(token);
