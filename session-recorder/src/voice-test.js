// Minimal @discordjs/voice STABILITY probe. No recording, no transcription —
// join voice, reach Ready, then HOLD for 90s and report whether the connection
// stays up. This distinguishes a transport-level instability (drops regardless
// of our code) from a recorder-code problem (bare connection stays rock solid).
// Run:  node src/voice-test.js   then in Discord: join a voice channel, /voicetest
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
  const cmd = new SlashCommandBuilder().setName("voicetest").setDescription("Voice stability probe (90s hold)").toJSON();
  const rest = new REST({ version: "10" }).setToken(token);
  for (const [, g] of client.guilds.cache)
    await rest.put(Routes.applicationGuildCommands(client.user.id, g.id), { body: [cmd] });
  console.log("Ready. Join a voice channel, then run /voicetest.");
});

client.on("interactionCreate", async (i) => {
  if (!i.isChatInputCommand() || i.commandName !== "voicetest") return;
  const ch = i.member?.voice?.channel;
  if (!ch) { i.reply({ content: "Join a voice channel first.", flags: 1 << 6 }).catch(() => {}); return; }
  i.reply({ content: `Holding voice in **${ch.name}** for 90s — watch the console.`, flags: 1 << 6 }).catch(() => {});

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
    console.log("\n✅ Reached Ready — now HOLDING for 90s to test stability...\n");
  } catch (e) {
    console.error(`\n❌ Never reached Ready: ${e.message} (last state: ${conn.state.status})\n`);
    setTimeout(() => { try { conn.destroy(); } catch {} process.exit(0); }, 1000);
    return;
  }

  const started = Date.now();
  const iv = setInterval(() => {
    console.log(`[hold] ${Math.round((Date.now() - started) / 1000)}s — current state: ${conn.state.status}`);
  }, 5000);

  setTimeout(() => {
    clearInterval(iv);
    if (droppedFromReady) {
      console.log("\n❌❌❌ Connection DROPPED from Ready during the 90s hold. The instability is at the TRANSPORT level (NAT/keepalive/NIC), NOT the recorder code. ❌❌❌\n");
    } else {
      console.log("\n✅✅✅ Held Ready for a full 90s with no drops — the bare connection is STABLE. The problem is in the recorder's post-Ready code. ✅✅✅\n");
    }
    try { conn.destroy(); } catch {}
    process.exit(0);
  }, 90_000);
});

client.login(token);
