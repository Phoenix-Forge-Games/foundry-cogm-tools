import {
  joinVoiceChannel,
  getVoiceConnection,
  EndBehaviorType,
  entersState,
  VoiceConnectionStatus,
  VoiceConnectionDisconnectReason,
} from "@discordjs/voice";
import prism from "prism-media";
import { createWriteStream, openSync, closeSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { config } from "./config.js";
import { writeWavHeader, patchWavSizes } from "./wav.js";

// REVERTED to the known-good 48 kHz stereo WAV recorder (matches the version
// that recorded successfully). No resampling / MP3 on the hot path.
const { sampleRate, channels, bytesPerSample } = config.audio; // 48000, 2, 2
const BYTES_PER_MS = (sampleRate * channels * bytesPerSample) / 1000;

export class SessionRecorder {
  constructor(guild, voiceChannel) {
    this.guild = guild;
    this.channel = voiceChannel;
    this.startTime = null;
    this.dir = null;
    this.tracks = new Map();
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
    await mkdir(this.dir, { recursive: true });

    this.connection = joinVoiceChannel({
      channelId: this.channel.id,
      guildId: this.guild.id,
      adapterCreator: this.guild.voiceAdapterCreator,
      selfDeaf: false, // must NOT be deafened to receive audio
      selfMute: true,
    });

    // --- Diagnostics: surface exactly which handshake stage fails. ---
    // Signalling -> Connecting -> Ready. Stuck at Connecting == UDP/IP-discovery
    // (firewall / NAT / stale VPN adapter). A WebSocket close code (4017 DAVE,
    // 4006 session invalid, etc.) means it died at the gateway stage.
    this.connection.on("stateChange", (o, n) => {
      console.log(`[voice] state: ${o.status} -> ${n.status}`);
    });
    this.connection.on("error", (err) => console.error("[voice connection error]", err.message));
    // On a laggy link the connection will drop mid-session. Try to recover
    // (Discord may hand us a new session) before giving up, so long sessions
    // self-heal instead of dying on a transient blip.
    this.connection.on(VoiceConnectionStatus.Disconnected, async (_o, n) => {
      const code = n.reason === VoiceConnectionDisconnectReason.WebSocketClose ? ` (ws code ${n.closeCode})` : "";
      console.warn(`[voice] disconnected${code} — attempting recovery…`);
      try {
        await Promise.race([
          entersState(this.connection, VoiceConnectionStatus.Signalling, 5_000),
          entersState(this.connection, VoiceConnectionStatus.Connecting, 5_000),
        ]);
        // Reconnecting — let @discordjs/voice re-establish the session.
      } catch {
        if (this.active) console.warn("[voice] could not recover — destroying connection.");
        try { this.connection.destroy(); } catch {}
      }
    });

    try {
      await entersState(this.connection, VoiceConnectionStatus.Ready, 30_000);
    } catch (err) {
      const lastState = this.connection?.state?.status ?? "unknown";
      try { this.connection.destroy(); } catch {}
      throw new Error(
        `Voice connection never became Ready (stuck at "${lastState}"; ${err.message}). ` +
        (lastState === VoiceConnectionStatus.Connecting
          ? "Reached Connecting but not Ready => UDP/IP-discovery blocked (host firewall or stale VPN adapter)."
          : lastState === VoiceConnectionStatus.Signalling
          ? "Stuck at Signalling => voice WebSocket/gateway never answered (check the [voice] websocket close code above)."
          : "See the [voice] state/close logs above.")
      );
    }
    this.active = true;
    this.connection.receiver.speaking.on("start", (userId) =>
      this._onUserSpeak(userId, this.connection.receiver)
    );
    return this.dir;
  }

  _trackFor(userId) {
    let t = this.tracks.get(userId);
    if (t) return t;
    const member = this.channel.members.get(userId);
    const username = (member?.displayName || member?.user?.username || userId)
      .replace(/[^a-z0-9 _-]/gi, "").trim() || userId;
    const filePath = path.join(this.dir, `${username}-${userId}.wav`);
    const fd = openSync(filePath, "w");
    writeWavHeader(fd, config.audio, 0);
    closeSync(fd);
    t = {
      userId, username, filePath,
      stream: createWriteStream(filePath, { flags: "r+", start: 44 }),
      writtenBytes: 0,
      speaking: false,
    };
    this.tracks.set(userId, t);
    return t;
  }

  _onUserSpeak(userId, receiver) {
    if (!this.active) return;
    const track = this._trackFor(userId);
    if (track.speaking) return;
    track.speaking = true;

    const targetBytes = Math.floor(this.now() * BYTES_PER_MS);
    let gap = targetBytes - track.writtenBytes;
    if (gap > 0) {
      const CHUNK = 96000;
      let remaining = gap - (gap % (channels * bytesPerSample));
      while (remaining > 0) {
        const n = Math.min(CHUNK, remaining);
        track.stream.write(Buffer.alloc(n));
        track.writtenBytes += n;
        remaining -= n;
      }
    }

    const opus = receiver.subscribe(userId, { end: { behavior: EndBehaviorType.AfterSilence, duration: 800 } });
    const decoder = new prism.opus.Decoder({ rate: sampleRate, channels, frameSize: 960 });
    decoder.on("data", (chunk) => {
      track.stream.write(chunk);
      track.writtenBytes += chunk.length;
    });
    const done = () => { track.speaking = false; };
    opus.on("error", done);
    decoder.on("error", done);
    opus.on("end", done);
    opus.pipe(decoder);
  }

  async stop() {
    this.active = false;
    const conn = getVoiceConnection(this.guild.id);
    if (conn) conn.destroy();

    const summaries = [];
    for (const t of this.tracks.values()) {
      await new Promise((res) => t.stream.end(res));
      patchWavSizes(t.filePath, t.writtenBytes);
      summaries.push({
        userId: t.userId,
        username: t.username,
        file: path.basename(t.filePath),
        durationMs: Math.round(t.writtenBytes / BYTES_PER_MS),
      });
    }

    const manifest = {
      guildId: this.guild.id,
      channel: this.channel.name,
      startTime: new Date(this.startTime).toISOString(),
      durationMs: this.now(),
      audio: config.audio,
      tracks: summaries,
    };
    await writeFile(path.join(this.dir, "manifest.json"), JSON.stringify(manifest, null, 2));
    return { dir: this.dir, manifest };
  }
}
