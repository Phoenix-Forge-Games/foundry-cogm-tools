import {
  joinVoiceChannel,
  getVoiceConnection,
  EndBehaviorType,
  entersState,
  VoiceConnectionStatus,
} from "@discordjs/voice";
import prism from "prism-media";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";

// prism-media 1.3.5 has no Ogg *muxer* (no OggLogicalBitstream/OpusHead), so we
// decode each utterance's Opus to PCM (prism.opus.Decoder — which DOES exist)
// and write a self-contained WAV per utterance. Buffered then written in one go:
// no synchronous file I/O, no silence gap-fill loop. Everything that touches the
// receiver is wrapped so a throw can never propagate into @discordjs/voice's UDP
// message handler (which corrupts the connection).

function wavBuffer(pcm, { sampleRate, channels, bytesPerSample }) {
  const blockAlign = channels * bytesPerSample;
  const h = Buffer.alloc(44);
  h.write("RIFF", 0);
  h.writeUInt32LE(36 + pcm.length, 4);
  h.write("WAVE", 8);
  h.write("fmt ", 12);
  h.writeUInt32LE(16, 16);
  h.writeUInt16LE(1, 20); // PCM
  h.writeUInt16LE(channels, 22);
  h.writeUInt32LE(sampleRate, 24);
  h.writeUInt32LE(sampleRate * blockAlign, 28);
  h.writeUInt16LE(blockAlign, 32);
  h.writeUInt16LE(bytesPerSample * 8, 34);
  h.write("data", 36);
  h.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([h, pcm]);
}

export class SessionRecorder {
  constructor(guild, voiceChannel) {
    this.guild = guild;
    this.channel = voiceChannel;
    this.startTime = null;
    this.dir = null;
    this.utterances = []; // { userId, username, file, startOffsetMs }
    this.capturing = new Set();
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

    await this._connect();

    await mkdir(this.dir, { recursive: true });
    this.active = true;
    // Guard the listener: a throw here would otherwise unwind through the UDP
    // message handler and break the voice connection.
    this.connection.receiver.speaking.on("start", (userId) => {
      try { this._capture(userId); } catch (e) { console.error("[rec] capture threw:", e.message); }
    });
    return this.dir;
  }

  // Connect with clean retry: give each attempt a short window, then fully tear
  // down and build a fresh connection (new socket) rather than reusing one that
  // wedged in a signalling<->connecting churn.
  async _connect() {
    const MAX = 6, PER_MS = 8_000;
    for (let attempt = 1; attempt <= MAX; attempt++) {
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
        await entersState(this.connection, VoiceConnectionStatus.Ready, PER_MS);
        console.log(`[voice] Ready (attempt ${attempt}/${MAX})`);
        return;
      } catch {
        const st = this.connection?.state?.status ?? "unknown";
        console.warn(`[voice] attempt ${attempt}/${MAX} failed (stuck at "${st}") — full teardown, fresh socket…`);
        try { this.connection.removeAllListeners(); } catch {}
        try { this.connection.destroy(); } catch {}
        this.connection = null;
        if (attempt < MAX) await new Promise((r) => setTimeout(r, 1500));
      }
    }
    throw new Error(`Voice connection never became Ready after ${MAX} attempts (see [voice] logs).`);
  }

  _nameFor(userId) {
    const member = this.channel.members.get(userId);
    return (member?.displayName || member?.user?.username || userId)
      .replace(/[^a-z0-9 _-]/gi, "").trim() || userId;
  }

  // Decode one utterance to PCM and write a WAV. Fully guarded.
  _capture(userId) {
    if (!this.active || this.capturing.has(userId)) return;
    this.capturing.add(userId);

    const username = this._nameFor(userId);
    const startOffsetMs = this.now();
    const file = `${username}-${userId}-${startOffsetMs}.wav`;
    const filePath = path.join(this.dir, file);

    const opusStream = this.connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 800 },
    });
    const decoder = new prism.opus.Decoder({
      rate: config.audio.sampleRate,
      channels: config.audio.channels,
      frameSize: 960,
    });
    const chunks = [];
    let finished = false;
    this.openStreams++;

    const finish = async (err) => {
      if (finished) return;
      finished = true;
      this.capturing.delete(userId);
      this.openStreams--;
      if (err) console.error(`[rec] ${username} utterance error:`, err.message);
      const pcm = Buffer.concat(chunks);
      if (!pcm.length) return;
      try {
        await writeFile(filePath, wavBuffer(pcm, config.audio));
        this.utterances.push({ userId, username, file, startOffsetMs });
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

  async stop() {
    this.active = false;
    const conn = getVoiceConnection(this.guild.id);
    if (conn) conn.destroy();
    // Let in-flight utterance decodes flush to disk.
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
      format: "wav/pcm",
      audio: config.audio,
      speakers: [...byUser.values()],
      utterances: this.utterances.sort((a, b) => a.startOffsetMs - b.startOffsetMs),
    };
    await writeFile(path.join(this.dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    return { dir: this.dir, manifest };
  }
}
