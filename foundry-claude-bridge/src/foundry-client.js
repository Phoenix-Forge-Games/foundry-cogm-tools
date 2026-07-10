import puppeteer from "puppeteer";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { log } from "./log.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PROFILE_DIR = path.resolve(__dirname, "..", ".foundry-profile");

/**
 * Manages a single persistent, headless Foundry client session and exposes a
 * channel to run code against the live `game` object in the page context.
 */
export class FoundryClient {
  constructor() {
    this.browser = null;
    this.page = null;
    this.ready = false;
    this._connecting = null;
  }

  async connect() {
    // De-dupe concurrent connect attempts.
    if (this._connecting) return this._connecting;
    this._connecting = this._doConnect().finally(() => (this._connecting = null));
    return this._connecting;
  }

  async _doConnect() {
    log.info("Launching headless Chromium…");
    this.browser = await puppeteer.launch({
      headless: config.runtime.headful ? false : true,
      userDataDir: PROFILE_DIR,
      args: [
        "--no-sandbox",
        "--disable-setuid-sandbox",
        "--disable-dev-shm-usage",
        // Treat audio as unlocked so headless PlaylistSound updates don't throw.
        "--autoplay-policy=no-user-gesture-required",
      ],
    });

    this.browser.on("disconnected", () => {
      log.warn("Browser disconnected.");
      this.ready = false;
      this.browser = null;
      this.page = null;
    });

    this.page = (await this.browser.pages())[0] || (await this.browser.newPage());
    this.page.on("console", (msg) => log.debug("[page]", msg.text()));
    this.page.on("pageerror", (err) => log.debug("[page error]", err.message));

    await this._navigateAndLogin();
    await this._waitForGameReady();
    await this._verifyWorld();

    // Fire a trusted gesture so Foundry unlocks audio (needed for PlaylistSound
    // edits). Headless Chrome never does this on its own; a real Puppeteer click
    // on the canvas is harmless and satisfies the gesture requirement.
    try {
      await this.page.mouse.click(400, 300);
      await this.page.evaluate(async () => { try { await game.audio?.unlock?.(); } catch {} });
      log.info("Audio unlock gesture sent.");
    } catch (err) {
      log.warn("Audio unlock gesture failed:", err.message);
    }

    this.ready = true;
    log.info("Foundry client is ready and in the world.");
  }

  async _navigateAndLogin() {
    const { url, user, password } = config.foundry;
    log.info(`Navigating to ${url} …`);
    await this.page.goto(url, { waitUntil: "networkidle2", timeout: 60000 });

    // If we're already in an active game (persistent profile session), bail early.
    if (await this._isInGame()) {
      log.info("Existing session detected; already in game.");
      return;
    }

    // Foundry redirects to /join when a world is active. Wait for the join form.
    log.info("Attempting to join as user:", user);
    try {
      await this.page.waitForSelector('select[name="userid"], input[name="userid"]', {
        timeout: 20000,
      });
    } catch {
      // Might be on the setup/access screen instead of /join.
      throw new Error(
        "Did not reach the Join screen. Is a world launched? " +
          "If the server sits on the Setup screen with an access password, that flow needs handling."
      );
    }

    // Select the user (dropdown in v13) or type into a name field.
    await this.page.evaluate((username) => {
      const sel = document.querySelector('select[name="userid"]');
      if (sel) {
        const opt = Array.from(sel.options).find(
          (o) => o.textContent.trim() === username
        );
        if (!opt) throw new Error(`User "${username}" not found in join list.`);
        sel.value = opt.value;
        sel.dispatchEvent(new Event("change", { bubbles: true }));
      } else {
        const input = document.querySelector('input[name="userid"]');
        if (input) {
          input.value = username;
          input.dispatchEvent(new Event("input", { bubbles: true }));
        }
      }
    }, user);

    const pwField = await this.page.$('input[name="password"]');
    if (pwField && password) {
      await pwField.type(password, { delay: 10 });
    }

    // Submit the join form.
    await this.page.evaluate(() => {
      const btn =
        document.querySelector('button[name="join"]') ||
        document.querySelector('form#join-game button[type="submit"]') ||
        document.querySelector('button[type="submit"]');
      if (!btn) throw new Error("Join button not found.");
      btn.click();
    });
  }

  async _isInGame() {
    try {
      return await this.page.evaluate(() => {
        return typeof window.game !== "undefined" && !!window.game?.ready;
      });
    } catch {
      return false;
    }
  }

  async _waitForGameReady() {
    log.info("Waiting for game to become ready…");
    await this.page.waitForFunction(
      () => typeof window.game !== "undefined" && window.game.ready === true,
      { timeout: 90000, polling: 500 }
    );
  }

  async _verifyWorld() {
    const { worldTitle } = config.foundry;
    const info = await this.page.evaluate(() => ({
      world: game.world?.title ?? game.world?.id,
      system: game.system?.id,
      systemVersion: game.system?.version,
      user: game.user?.name,
      isGM: game.user?.isGM,
    }));
    log.info("Connected world:", info);
    if (!info.isGM) {
      log.warn(`Bot user "${info.user}" is NOT a Gamemaster — writes may be blocked.`);
    }
    if (worldTitle && info.world && info.world !== worldTitle) {
      log.warn(`Expected world "${worldTitle}" but got "${info.world}".`);
    }
  }

  async ensureReady() {
    if (this.ready && this.browser && (await this._isInGame())) return;
    log.warn("Client not ready — reconnecting…");
    this.ready = false;
    try {
      if (this.browser) await this.browser.close();
    } catch {}
    this.browser = null;
    this.page = null;
    await this.connect();
  }

  /**
   * Run an async function body (as a string) in the page context with `game`
   * available. `args` is passed as the first argument and must be JSON-safe.
   * The return value must be JSON-serializable.
   */
  async run(fnBody, args = {}) {
    await this.ensureReady();
    try {
      return await this.page.evaluate(
        async (body, a) => {
          const fn = new Function("args", `return (async () => { ${body} })();`);
          return await fn(a);
        },
        fnBody,
        args
      );
    } catch (err) {
      throw new Error(`Foundry call failed: ${err.message}`);
    }
  }

  async close() {
    if (this.browser) await this.browser.close();
    this.browser = null;
    this.page = null;
    this.ready = false;
  }
}

export const foundry = new FoundryClient();
