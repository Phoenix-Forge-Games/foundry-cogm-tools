import { z } from "zod";
import { foundry } from "../foundry-client.js";
import { requireConfirm } from "../confirm.js";

/**
 * Foundry user management (GM-only; not in access.js PLAYER_RULES). Create / rename /
 * re-role / delete users in the CURRENT world. Useful for giving the same player the
 * same NAME across worlds, which lets the per-world player-key tools link one bridge
 * key across campaigns (see tools/players.js). No passwords are handled here — set
 * those in Foundry's own user management if a player needs one.
 */

const roleArg = z
  .union([z.string(), z.number()])
  .optional()
  .describe("Role: player | trusted | assistant | gamemaster (or 0-4). Default player for new users.");

export const userTools = [
  {
    name: "create_user",
    description:
      "Create a Foundry user in the CURRENT world (GM-only). Provide a name and optional role (player|trusted|assistant|gamemaster; default player). No password is set. Handy for matching a player's name across worlds so they can reuse one bridge key. Refuses a duplicate name in this world.",
    schema: { name: z.string(), role: roleArg },
    handler: (args) =>
      foundry.run(
        `
        const { name, role } = args;
        if (!name || !name.trim()) return { error: "name required." };
        const nm = name.trim();
        if (game.users.find(u => u.name.toLowerCase() === nm.toLowerCase()))
          return { error: "A user named '" + nm + "' already exists in this world." };
        const R = CONST.USER_ROLES; // NONE 0, PLAYER 1, TRUSTED 2, ASSISTANT 3, GAMEMASTER 4
        const toRole = (v) => {
          if (v === null || v === undefined) return R.PLAYER;
          if (typeof v === "number") return v;
          const k = String(v).trim().toUpperCase();
          return k in R ? R[k] : null;
        };
        const r = toRole(role);
        if (r === null) return { error: "Bad role: " + role };
        const u = await User.create({ name: nm, role: r });
        return { id: u.id, name: u.name, role: u.role };
        `,
        args
      ),
  },

  {
    name: "update_user",
    description:
      "Update a Foundry user in the CURRENT world (GM-only): rename (newName) and/or change role. Target by userId or name. Refuses a rename that collides with another user.",
    schema: {
      userId: z.string().optional(),
      name: z.string().optional().describe("Current name if userId unknown."),
      newName: z.string().optional().describe("New name (for a rename)."),
      role: roleArg,
    },
    handler: (args) =>
      foundry.run(
        `
        const { userId, name, newName, role } = args;
        let u = userId ? game.users.get(userId) : null;
        if (!u && name) {
          const m = game.users.filter(x => x.name.toLowerCase() === String(name).toLowerCase());
          if (m.length > 1) return { error: "Multiple users named '" + name + "'; use userId." };
          u = m[0];
        }
        if (!u) return { error: "User not found." };
        const R = CONST.USER_ROLES;
        const upd = {};
        if (newName && newName.trim()) {
          const nn = newName.trim();
          if (game.users.find(x => x.id !== u.id && x.name.toLowerCase() === nn.toLowerCase()))
            return { error: "Another user is already named '" + nn + "'." };
          upd.name = nn;
        }
        if (role !== null && role !== undefined) {
          const k = String(role).trim().toUpperCase();
          const r = typeof role === "number" ? role : (k in R ? R[k] : null);
          if (r === null) return { error: "Bad role: " + role };
          upd.role = r;
        }
        if (!Object.keys(upd).length) return { error: "Nothing to update (provide newName and/or role)." };
        await u.update(upd);
        return { id: u.id, name: u.name, role: u.role };
        `,
        args
      ),
  },

  {
    name: "delete_user",
    description:
      "Delete a Foundry user from the CURRENT world (GM-only). DESTRUCTIVE — two-step: first call previews + returns a `confirm` token, second call with the token deletes. Refuses the bridge's own bot user. Does not touch player_keys.json (remove the key separately with remove_player_keys). Target by userId or name.",
    schema: {
      userId: z.string().optional(),
      name: z.string().optional(),
      confirm: z.string().optional().describe("Confirmation token from the preview call."),
    },
    handler: async (args) => {
      const found = await foundry.run(
        `
        const { userId, name } = args;
        let u = userId ? game.users.get(userId) : null;
        if (!u && name) {
          const m = game.users.filter(x => x.name.toLowerCase() === String(name).toLowerCase());
          if (m.length > 1) return { error: "Multiple users named '" + name + "'; use userId." };
          u = m[0];
        }
        if (!u) return { error: "User not found." };
        if (u.id === game.user?.id) return { error: "Refusing to delete the bridge's own bot user." };
        return { id: u.id, name: u.name, role: u.role, isGM: u.isGM };
        `,
        args
      );
      if (found?.error) return found;
      const gate = requireConfirm(args, "user:" + found.id, found);
      if (gate) return gate;
      return await foundry.run(
        `
        const u = game.users.get(args.id);
        if (!u) return { error: "User no longer exists (id " + args.id + ")." };
        const info = { id: u.id, name: u.name, role: u.role };
        await u.delete();
        return { deleted: info };
        `,
        { id: found.id }
      );
    },
  },
];
