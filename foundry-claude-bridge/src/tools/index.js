import { worldTools } from "./world.js";
import { actorTools } from "./actors.js";
import { journalTools } from "./journals.js";
import { itemTools } from "./items.js";
import { combatTools } from "./combat.js";
import { sceneTools } from "./scenes.js";
import { settingTools } from "./settings.js";
import { glossaryTools } from "./glossary.js";
import { fileTools } from "./files.js";
import { assetTools } from "./assets.js";
import { npcTools } from "./npc.js";
import { imageTools } from "./images.js";
import { cogmTools } from "./cogm.js";
import { chatTools } from "./chat.js";
import { macroTools } from "./macros.js";
import { playlistTools } from "./playlists.js";
import { rolltableTools } from "./rolltables.js";
import { dnd5eTools } from "./dnd5e.js";
import { playerTools } from "./players.js";
import { userTools } from "./users.js";

export const allTools = [
  ...worldTools,
  ...actorTools,
  ...journalTools,
  ...itemTools,
  ...combatTools,
  ...sceneTools,
  ...settingTools,
  ...glossaryTools,
  ...fileTools,
  ...assetTools,
  ...npcTools,
  ...imageTools,
  ...cogmTools,
  ...chatTools,
  ...macroTools,
  ...playlistTools,
  ...rolltableTools,
  ...dnd5eTools,
  ...playerTools,
  ...userTools,
];
