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
import { createWriteStream } from "node:fs";
import { pipeline } from "node:stream";
import "dotenv/config";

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

  // --- THE RECORDING LAYER (same as recorder.js): raw Opus -> Ogg per utterance ---
  const capturing = new Set();
  conn.receiver.speaking.on("start", (userId) => {
    if (capturing.has(userId)) return;
    capturing.add(userId);
    console.log(`[rec] ${userId} started speaking — capturing`);
    const opusStream = conn.receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 800 } });
    const ogg = new prism.opus.OggLogicalBitstream({
      opusHead: new prism.opus.OpusHead({ channelCount: 2, sampleRate: 48000 }),
      pageSizeControl: { maxPackets: 10 },
    });
    const out = createWriteStream(`./voicetest-${userId}-${Date.now()}.ogg`);
    pipeline(opusStream, ogg, out, (err) => {
      capturing.delete(userId);
      console.log(err ? `[rec] utterance error: ${err.message}` : `[rec] utterance written`);
    });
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
