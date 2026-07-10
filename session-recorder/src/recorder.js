import {
  joinVoiceChannel,
  getVoiceConnection,
  EndBehaviorType,
  entersState,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import prism from "prism-media";
import { createWriteStream } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { pipeline } from "node:stream";
import path from "node:path";
import { config } from "./config.js";

// Capture each utterance's raw Opus straight into an Ogg/Opus file — NO live
// decoding, NO synchronous file I/O, NO silence gap-fill. Nothing heavy runs on
// the event loop, so the voice connection's keepalive never starves. Decoding
// happens later at transcription time (Deepgram ingests Ogg/Opus directly).
// This is the official @discordjs/voice recording pattern.

export class SessionRecorder {
  constructor(guild, voiceChannel) {
    this.guild = guild;
    this.channel = voiceChannel;
    this.startTime = null;
    this.dir = null;
    this.utterances = []; // { userId, username, file, startOffsetMs }
    this.capturing = new Set(); // userIds with an in-flight utterance stream
    this.openStreams = 0;
    this.active = false;
    this.connection = null;
  }

  now() {
    return Date.now() - this.startTime;
  }

  async start() {
    this.startTime = Date.now();
    const stamp = new Date(this.startTime).toISOString().replace(/[:.]/g, "-").slice(0, 19);
    this.dir = path.resolve(config.recordingsDir, `session-${stamp}`);

    // Connect exactly like the proven-stable probe: join, log states, wait Ready.
    this.connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false, // must NOT be deafened to receive audio
      selfMute: true,
    });
    this.connection.on("stateChange", (o, n) => console.log(`[voice] ${o.status} -> ${n.status}`));
    this.connection.on("error", (err) => console.error("[voice connection error]", err.message));

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    } catch (err) {
      const lastState = this.connection?.state?.status ?? "unknown";
      try { this.connection.destroy(); } catch {}
      throw new Error(`Voice connection never became Ready (stuck at "${lastState}"; ${err.message}).`);
    }

    await mkdir(this.dir, { recursive: true });
    this.active = true;
    this.connection.receiver.speaking.on("start", (userId) => this._capture(userId));
    return this.dir;
  }

  _nameFor(userId) {
    const member = this.channel.members.get(userId);
    return (member?.displayName || member?.user?.username || userId)
      .replace(/[^a-z0-9 _-]/gi, "").trim() || userId;
  }

  // One Ogg/Opus file per utterance. Fully async; nothing blocks the event loop.
  _capture(userId) {
    if (!this.active) return;
    if (this.capturing.has(userId)) return; // already recording this user's current utterance
    this.capturing.add(userId);

    const username = this._nameFor(userId);
    const startOffsetMs = this.now();
    const file = `${username}-${userId}-${startOffsetMs}.ogg`;
    const filePath = path.join(this.dir, file);

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 800 },
    });
    const ogg = new prism.opus.OggLogicalBitstream({
      opusHead: new prism.opus.OpusHead({ channelCount: 2, sampleRate: config.audio.sampleRate }),
      pageSizeControl: { maxPackets: 10 },
    });
    const out = createWriteStream(filePath);
    this.openStreams++;
    this.utterances.push({ userId, username, file, startOffsetMs });

    pipeline(opusStream, ogg, out, (err) => {
      this.capturing.delete(userId);
      this.openStreams--;
      if (err) console.error(`[rec] ${username} utterance error:`, err.message);
    });
  }

  async stop() {
    this.active = false;
    const conn = getVoiceConnection(this.guild.id);
    if (conn) conn.destroy();
    // Let any in-flight utterance pipelines flush their final pages to disk.
    for (let i = 0; i < 20 && this.openStreams > 0; i++) {
      await new Promise((r) => setTimeout(r, 100));
    }

    const byUser = new Map();
    for (const u of this.utterances) {
      if (!byUser.has(u.userId)) byUser.set(u.userId, { userId: u.userId, username: u.username, utterances: 0 });
      byUser.get(u.userId).utterances++;
    }

    const manifest = {
      guildId: this.guild.id,
      channel: this.channel.name,
      startTime: new Date(this.startTime).toISOString(),
      durationMs: this.now(),
      format: "ogg/opus",
      speakers: [...byUser.values()],
      utterances: this.utterances.sort((a, b) => a.startOffsetMs - b.startOffsetMs),
    };
    await writeFile(path.join(this.dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    return { dir: this.dir, manifest };
  }
}
