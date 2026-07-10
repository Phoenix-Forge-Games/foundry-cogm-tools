import { config } from "./config.js";

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const threshold = LEVELS[config.runtime.logLevel] ?? 2;

function emit(level, ...args) {
  if (LEVELS[level] > threshold) return;
  const ts = new Date().toISOString();
  // MCP stdio transport is not in use (we use HTTP), but keep logs on stderr
  // to be safe and to keep stdout clean.
  console.error(`[${ts}] [${level}]`, ...args);
}

export const log = {
  error: (...a) => emit("error", ...a),
  warn: (...a) => emit("warn", ...a),
  info: (...a) => emit("info", ...a),
  debug: (...a) => emit("debug", ...a),
};
