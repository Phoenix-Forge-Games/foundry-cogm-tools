import {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  ChannelType,
} from "discord.js";
import { generateDependencyReport } from "@discordjs/voice";
import { config } from "./config.js";
import { SessionRecorder } from "./recorder.js";
import { transcribeSession } from "./transcribe.js";

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildVoiceStates,
    GatewayIntentBits.GuildMembers,
  ],
});

// One active recorder per guild.
const recorders = new Map();

const sessionCommand = new SlashCommandBuilder()
  .setName("session")
  .setDescription("Control the D&D session recorder")
  .addSubcommand((s) =>
    s
      .setName("start")
      .setDescription("Start recording a voice channel")
      .addChannelOption((o) =>
        o
          .setName("channel")
          .setDescription("Voice channel to record (defaults to the one you're in)")
          .addChannelTypes(ChannelType.GuildVoice, ChannelType.GuildStageVoice)
          .setRequired(false)
      )
  )
  .addSubcommand((s) =>
    s.setName("stop").setDescription("Stop recording and finalize the tracks")
  )
  .addSubcommand((s) =>
    s.setName("status").setDescription("Show whether a recording is in progress")
  )
  .toJSON();

async function registerCommands() {
  const rest = new REST({ version: "10" }).setToken(config.discordToken);
  // Register per-guild for instant availability.
  for (const [, guild] of client.guilds.cache) {
    await rest.put(Routes.applicationGuildCommands(client.user.id, guild.id), {
      body: [sessionCommand],
    });
    console.log(`Registered /session in guild: ${guild.name}`);
  }
}

console.log(generateDependencyReport());

client.once("clientReady", async () => {
  console.log(`Logged in as ${client.user.tag}`);
  await registerCommands();
  client.user.setPresence({ activities: [{ name: "for /session start" }], status: "online" });
  console.log("Recorder ready.");
});

client.on("error", (err) => console.error("[client error]", err.message));

// Interaction replies can fail if the 3s ack window is missed; never let that crash us.
async function safe(promise) {
  try {
    return await promise;
  } catch (err) {
    if (err?.code === 10062) console.warn("[interaction] expired before reply (10062)");
    else console.error("[interaction reply error]", err.message);
    return null;
  }
}

// Give the user feedback that DOESN'T depend on the interaction token. On a
// high-latency link the token is often already dead (10062) by the time we
// respond, so if the interaction reply fails we post a plain channel message
// instead — the user always sees the result.
async function respond(interaction, content) {
  try {
    if (interaction.deferred || interaction.replied) return await interaction.editReply(content);
    return await interaction.reply(content);
  } catch (err) {
    const dead = err?.code === 10062 || /not been sent or deferred/i.test(err?.message || "");
    if (!dead) { console.error("[respond] error:", err.message); return null; }
    try { return await interaction.channel?.send(content); }
    catch (e) { console.error("[respond] channel fallback failed:", e.message); return null; }
  }
}

client.on("interactionCreate", async (interaction) => {
  if (!interaction.isChatInputCommand() || interaction.commandName !== "session") return;
  const sub = interaction.options.getSubcommand();
  const guild = interaction.guild;

  // Mirror the working probe's interaction pattern EXACTLY: touch the interaction
  // at most once (a fire-and-forget ack), then send all further updates as plain
  // channel messages. No deferReply, no editReply after the voice connection is
  // live — nothing that re-hits the interaction while recording.
  const ack = (msg) => interaction.reply({ content: msg, flags: 1 << 6 }).catch(() => {});
  const say = (msg) => interaction.channel?.send(msg).catch((e) => console.error("[say]", e?.message));

  if (sub === "status") {
    const rec = recorders.get(guild.id);
    ack(rec?.active
      ? `🔴 Recording in **${rec.channel.name}** — ${rec.utterances.length} utterance(s) so far.`
      : "⚪ Not recording.");
    return;
  }

  if (sub === "start") {
    if (recorders.get(guild.id)?.active) { ack("Already recording. Use `/session stop` first."); return; }
    const voiceChannel =
      interaction.options.getChannel("channel") || interaction.member?.voice?.channel;
    if (!voiceChannel) { ack("Join a voice channel first, then run `/session start`."); return; }
    ack(`🔴 Connecting to **${voiceChannel.name}**…`);
    try {
      const rec = new SessionRecorder(guild, voiceChannel);
      const dir = await rec.start();
      recorders.set(guild.id, rec);
      console.log("Recording to", dir);
      say("🔴 **Recording started.** Use `/session stop` when done.");
    } catch (err) {
      console.error(err);
      say(`⚠️ Failed to start: ${err.message}`);
    }
    return;
  }

  if (sub === "stop") {
    const rec = recorders.get(guild.id);
    if (!rec?.active) { ack("Not currently recording."); return; }
    ack("⏹️ Stopping…");
    try {
      const { dir, manifest } = await rec.stop();
      recorders.delete(guild.id);
      const mins = Math.round(manifest.durationMs / 60000);
      const lines = (manifest.speakers ?? [])
        .map((s) => `• ${s.username}: ${s.utterances} utterance(s)`)
        .join("\n") || "• (no speech captured)";
      console.log("Saved session to", dir);
      if (config.autoTranscribe && config.deepgramKey) {
        say(`⏹️ **Recording stopped** (~${mins}m).\n${lines}\n\n⏳ Transcribing…`);
        try {
          const r = await transcribeSession(dir);
          say(`📝 **Transcribed** — ${r.lineCount} lines${config.keepAudio ? "" : " (audio deleted)"}.`);
          console.log("Transcribed:", r.transcriptPath);
        } catch (e) {
          console.error("auto-transcribe failed:", e.message);
          say(`⚠️ Auto-transcription failed: ${e.message}. Run \`npm run transcribe\` manually.`);
        }
      } else {
        say(`⏹️ **Recording stopped** (~${mins}m).\n${lines}\nSaved. Run \`npm run transcribe\`.`);
      }
    } catch (err) {
      console.error(err);
      say(`⚠️ Failed to stop cleanly: ${err.message}`);
    }
    return;
  }
});

// Safety net: log instead of crashing the whole bot on a stray error.
process.on("unhandledRejection", (err) => console.error("[unhandledRejection]", err));
process.on("uncaughtException", (err) => console.error("[uncaughtException]", err));

client.login(config.discordToken);
