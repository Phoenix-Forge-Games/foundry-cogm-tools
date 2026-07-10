import { openSync, writeSync, closeSync } from "node:fs";

/**
 * 44-byte canonical PCM WAV header. We write it with placeholder sizes up front,
 * stream raw PCM after it, then patch the two size fields at close time.
 */
export function writeWavHeader(fd, { sampleRate, channels, bytesPerSample }, dataBytes = 0) {
  const blockAlign = channels * bytesPerSample;
  const byteRate = sampleRate * blockAlign;
  const buf = Buffer.alloc(44);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + dataBytes, 4); // ChunkSize
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16); // Subchunk1Size (PCM)
  buf.writeUInt16LE(1, 20); // AudioFormat = PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(byteRate, 28);
  buf.writeUInt16LE(blockAlign, 32);
  buf.writeUInt16LE(bytesPerSample * 8, 34); // BitsPerSample
  buf.write("data", 36);
  buf.writeUInt32LE(dataBytes, 40); // Subchunk2Size
  writeSync(fd, buf, 0, 44, 0);
}

/** Patch RIFF ChunkSize (offset 4) and data Subchunk2Size (offset 40). */
export function patchWavSizes(path, dataBytes) {
  const fd = openSync(path, "r+");
  try {
    const chunkSize = Buffer.alloc(4);
    chunkSize.writeUInt32LE(36 + dataBytes, 0);
    writeSync(fd, chunkSize, 0, 4, 4);

    const dataSize = Buffer.alloc(4);
    dataSize.writeUInt32LE(dataBytes, 0);
    writeSync(fd, dataSize, 0, 4, 40);
  } finally {
    closeSync(fd);
  }
}
