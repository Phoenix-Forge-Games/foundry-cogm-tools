import {
  Client,
  GatewayIntentBits,
  SlashCommandBuilder,
  REST,
  Routes,
  ChannelType,
} from "discord.js";
import { joinVoiceChannel, getVoiceConnection, generateDependencyReport } from "@discordjs/voice";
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

  // Clean up any leftover/ghost voice connections from a previous run.
  for (const [, guild] of client.guilds.cache) {
    try {
      const me = guild.members.me;
      if (me?.voice?.channel) {
        // Leave via the voice gateway (no Move Members permission required).
        const existing = getVoiceConnection(guild.id);
        if (existing) {
          existing.destroy();
        } else {
          const conn = joinVoiceChannel({
            channelId: me.voice.channel.id,
            guildId: guild.id,
            adapterCreator: guild.voiceAdapterCreator,
          });
          conn.destroy();
        }
        console.log(`Cleaned up leftover voice connection in ${guild.name}`);
      }
    } catch (err) {
      console.warn("Voice cleanup failed:", err.message);
    }
  }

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

  if (sub === "status") {
    const rec = recorders.get(guild.id);
    return respond(interaction, rec?.active
      ? `🔴 Recording in **${rec.channel.name}** — ${rec.tracks.size} track(s) so far.`
      : "⚪ Not recording.");
  }

  if (sub === "start") {
    // Ack immediately — voice setup can take seconds; never miss the 3s window.
    // Fire-and-forget (not awaited) so a slow ack round-trip doesn't hold up the
    // work; respond() falls back to a channel message if the token is dead.
    safe(interaction.deferReply());
    if (recorders.get(guild.id)?.active) {
      return respond(interaction, "Already recording. Use `/session stop` first.");
    }
    const voiceChannel =
      interaction.options.getChannel("channel") || interaction.member?.voice?.channel;
    if (!voiceChannel) {
      return respond(interaction, "Pick a `channel`, or join a voice channel first, then run `/session start`.");
    }
    try {
      const rec = new SessionRecorder(guild, voiceChannel);
      const dir = await rec.start();
      recorders.set(guild.id, rec);
      console.log("Recording to", dir);
      await respond(interaction,
        `🔴 **Recording started** in **${voiceChannel.name}**.\nEveryone here is being recorded to separate tracks. Use \`/session stop\` when done.`
      );
    } catch (err) {
      console.error(err);
      await respond(interaction, `Failed to start: ${err.message}`);
    }
    return;
  }

  if (sub === "stop") {
    safe(interaction.deferReply());
    const rec = recorders.get(guild.id);
    if (!rec?.active) {
      return respond(interaction, "Not currently recording.");
    }
    try {
      const { dir, manifest } = await rec.stop();
      recorders.delete(guild.id);
      const mins = Math.round(manifest.durationMs / 60000);
      const lines = manifest.tracks
        .map((t) => `• ${t.username}: ${Math.round(t.durationMs / 60000)}m`)
        .join("\n");
      console.log("Saved session to", dir);
      if (config.autoTranscribe && config.deepgramKey) {
        await respond(interaction,
          `⏹️ **Recording stopped** (~${mins}m).\nTracks:\n${lines}\n\n⏳ Transcribing…`
        );
        try {
          const r = await transcribeSession(dir);
          await respond(interaction,
            `⏹️ **Recording stopped** (~${mins}m) and **transcribed** — ${r.lineCount} lines.\nTracks:\n${lines}\n\n📝 Transcript saved${config.keepAudio ? "" : " (audio deleted)"}.`
          );
          console.log("Transcribed:", r.transcriptPath);
        } catch (e) {
          console.error("auto-transcribe failed:", e.message);
          await respond(interaction,
            `⏹️ **Recording stopped** (~${mins}m).\nTracks:\n${lines}\n\n⚠️ Auto-transcription failed: ${e.message}\nRun \`npm run transcribe\` manually.`
          );
        }
      } else {
        await respond(interaction,
          `⏹️ **Recording stopped** (~${mins}m).\nTracks:\n${lines}\n\nSaved. Run \`npm run transcribe\`.`
        );
      }
    } catch (err) {
      console.error(err);
      await respond(interaction, `Failed to stop cleanly: ${err.message}`);
    }
    return;
  }
});

// Safety net: log instead of crashing the whole bot on a stray error.
process.on("unhandledRejection", (err) => console.error("[unhandledRejection]", err));
process.on("uncaughtException", (err) => console.error("[uncaughtException]", err));

client.login(config.discordToken);
