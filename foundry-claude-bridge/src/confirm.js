// Server-side (bridge process) confirmation gate for DESTRUCTIVE operations.
//
// A delete call with no valid `confirm` token deletes NOTHING — it returns a
// preview (`willDelete`) plus a one-time token bound to that exact target. Only
// a second call echoing that token performs the deletion. This is enforced HERE,
// in the bridge, not in the client — so no Claude session (or any other client)
// can skip the human-approval step. Tokens are single-use and expire in 5 min.

const pending = new Map(); // token -> { key, expires }
const TTL_MS = 5 * 60 * 1000;

function newToken() {
  return "del_" + Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);
}

export const SAFEGUARD_NOTE =
  "SAFEGUARD — NOTHING WAS DELETED. Show 'willDelete' to the user and get their explicit approval, then call again with 'confirm' set to the exact token above. Never auto-confirm on your own.";

/**
 * Gate a destructive op. `key` must uniquely identify the specific target
 * (e.g. "actor:<id>"); `willDelete` is the preview shown to the user.
 * @returns null when a valid token was supplied (token consumed → proceed with
 *   the delete); otherwise a preview object to return to the caller (do NOT delete).
 */
export function requireConfirm(args, key, willDelete) {
  const now = Date.now();
  for (const [t, v] of pending) if (v.expires < now) pending.delete(t); // purge expired
  const supplied = args && args.confirm;
  if (supplied) {
    const v = pending.get(supplied);
    if (v && v.key === key && v.expires >= now) {
      pending.delete(supplied); // single-use
      return null;
    }
  }
  const token = newToken();
  pending.set(token, { key, expires: now + TTL_MS });
  return { requiresConfirmation: true, willDelete, confirm: token, note: SAFEGUARD_NOTE };
}
