import { z } from "zod";
import { writeFile, mkdir } from "node:fs/promises";
import path from "node:path";
import { config } from "../config.js";

/**
 * Image generation via OpenAI (model from OPENAI_IMAGE_MODEL), saved directly into Foundry's
 * Data/Assets so the result is immediately usable as a portrait/token/scene/etc.
 */
export const imageTools = [
  {
    name: "generate_image",
    description:
      "Generate an image with OpenAI's image model and save it into Foundry's Data/Assets/<folder>/. Returns the Foundry-relative path (assets/...) ready to attach to actors, tokens, journals, or scenes. Use background:'transparent' for tokens/item icons; portrait size 1024x1024, map/scene 1536x1024.",
    schema: {
      prompt: z.string().describe("Full image description."),
      filename: z.string().describe("Basename including extension, e.g. 'zoz-rival.png'. Use .png for transparency."),
      folder: z.string().optional().describe("Subfolder under Assets, e.g. 'Non-Player-Characters'. Default 'AI'."),
      size: z.enum(["1024x1024", "1024x1536", "1536x1024", "auto"]).optional().describe("Default 1024x1024."),
      quality: z.enum(["low", "medium", "high", "auto"]).optional().describe("Default medium."),
      background: z.enum(["transparent", "opaque", "auto"]).optional().describe("transparent for tokens/icons. Default opaque."),
    },
    handler: async (args) => {
      const key = config.openaiKey;
      if (!key) return { error: "OPENAI_API_KEY is not set in the bridge .env on this machine." };
      const {
        prompt, filename, folder = "AI",
        size = "1024x1024", quality = "medium", background = "opaque",
      } = args;

      const body = { model: config.openaiImageModel, prompt, n: 1, size, quality, background };
      if (background === "transparent") body.output_format = "png";

      const res = await fetch("https://api.openai.com/v1/images/generations", {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const t = await res.text();
        throw new Error(`OpenAI image API ${res.status} (model ${config.openaiImageModel}): ${t.slice(0, 400)}`);
      }
      const json = await res.json();
      const b64 = json.data?.[0]?.b64_json;
      if (!b64) throw new Error("No image data returned by OpenAI.");
      const buf = Buffer.from(b64, "base64");

      const root = path.resolve(config.foundry.dataPath);
      const assetsDir = path.join(root, "Assets");
      const destDir = path.join(assetsDir, folder);
      const dest = path.join(destDir, filename);
      if (!dest.startsWith(assetsDir + path.sep)) throw new Error("Destination escapes Assets.");
      await mkdir(destDir, { recursive: true });
      await writeFile(dest, buf);

      return { path: `assets/${folder}/${filename}`, bytes: buf.length, size, quality, background };
    },
  },
];
