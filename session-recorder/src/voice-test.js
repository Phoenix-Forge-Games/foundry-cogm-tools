// Minimal @discordjs/voice connectivity probe. No recording, no transcription —
// just: can a bot reach VoiceConnectionStatus.Ready on this host/Node version?
// Run:  node src/voice-test.js    then in Discord: join a voice channel, /voicetest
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
  VoiceConnectionStatus,
  generateDependencyReport,
} from "@discordjs/voice";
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
  const cmd = new SlashCommandBuilder().setName("voicetest").setDescription("Bare voice-connect probe").toJSON();
  const rest = new REST({ version: "10" }).setToken(token);
  for (const [, g] of client.guilds.cache)
    await rest.put(Routes.applicationGuildCommands(client.user.id, g.id), { body: [cmd] });
  console.log("Ready. Join a voice channel, then run /voicetest.");
});

client.on("interactionCreate", async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== "voicetest") return;
  const ch = i.member?.voice?.channel;
  if (!ch) { i.reply({ content: "Join a voice channel first.", flags: 1 << 6 }).catch(() => {}); return; }
  i.reply({ content: `Probing voice in **${ch.name}**… watch the console.`, flags: 1 << 6 }).catch(() => {});

  const conn = joinVoiceChannel({
    channelId: ch.id,
    guildId: ch.guild.id,
    adapterCreator: ch.guild.voiceAdapterCreator,
    selfDeaf: false,
    selfMute: true,
  });
  conn.on("stateChange", (o, n) => console.log(`[voice] ${o.status} -> ${n.status}`));
  conn.on("error", (e) => console.error("[voice error]", e.message));

  try {
    await entersState(conn, VoiceConnectionStatus.Ready, 30_000);
    console.log("\n✅✅✅ VOICE READY — @discordjs/voice works on this host. ✅✅✅\n");
  } catch (e) {
    console.error(`\n❌❌❌ FAILED: ${e.message} (last state: ${conn.state.status}) ❌❌❌\n`);
  }
  setTimeout(() => { try { conn.destroy(); } catch {} }, 4000);
});

client.login(token);
