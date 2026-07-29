import path from "node:path";
import { existsSync, readFileSync, statSync } from "node:fs";
import { config } from "./config.js";
import { foundry } from "./foundry-client.js";

/**
 * Per-campaign data scoping. Worldstate, transcripts, and the audit log are
 * namespaced by the connected Foundry world's id, so a single server hosting
 * several campaigns keeps their data separate automatically. Falls back to
 * "default" (and legacy single-file paths) when the world id isn't known yet.
 */
export function worldId() {
  return (foundry.world && foundry.world.id) || "default";
}

// --- Worldstate ---
export function worldstateFile() {
  return path.join(config.cogm.worldstateRoot, worldId(), "Worldstate.md");
}
/** Where to READ from: the per-world file if it exists, else a legacy single file. */
export function worldstateReadFile() {
  const perWorld = worldstateFile();
  if (existsSync(perWorld)) return perWorld;
  const legacy = config.cogm.legacyWorldstatePath;
  if (legacy && existsSync(legacy)) return legacy;
  return perWorld;
}

// --- Recordings / transcripts ---
export function recordingsDir() {
  return path.join(config.cogm.recordingsRoot, worldId());
}
/** Dirs to search for sessions: per-world first, then the legacy flat root. */
export function recordingsSearchDirs() {
  const dirs = [recordingsDir()];
  const flat = config.cogm.recordingsRoot;
  if (flat && existsSync(flat)) dirs.push(flat); // legacy flat layout (pre-multi-campaign)
  return [...new Set(dirs)];
}

// --- Audit log ---
export function auditLogFile() {
  return path.join(config.bridge.auditRoot, worldId(), "player-audit.log");
}

// --- Per-world player keys ---
// Player API keys are scoped to a world (Foundry user ids are world-specific), so
// they live alongside that world's worldstate as player_keys.json — a JSON array of
// { key, userId, name, write }. Managed by the GM via the player-key tools.
export function playerKeysFile() {
  return path.join(config.cogm.worldstateRoot, worldId(), "player_keys.json");
}

// Read the connected world's player keys. Cached by file mtime so the auth path
// doesn't re-parse on every request, but still picks up tool edits without a restart.
let _pkCache = { path: null, mtimeMs: -1, keys: [] };
export function readPlayerKeys() {
  const p = playerKeysFile();
  try {
    const { mtimeMs } = statSync(p);
    if (_pkCache.path === p && _pkCache.mtimeMs === mtimeMs) return _pkCache.keys;
    const parsed = JSON.parse(readFileSync(p, "utf8"));
    const keys = Array.isArray(parsed) ? parsed : [];
    _pkCache = { path: p, mtimeMs, keys };
    return keys;
  } catch {
    return []; // missing/invalid → no per-world keys
  }
}
