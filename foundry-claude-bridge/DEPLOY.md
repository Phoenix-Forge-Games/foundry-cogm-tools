# Deploying the Foundry↔Claude bridge to the Foundry box (.91)

Running the bridge on `.91` (always-on) means the GM can connect any time without
your gaming PC being on.

## Prerequisites on .91
- **Node 18+** (you have 20/22 — fine).
- `npm install` will **download Chromium** via Puppeteer (~150 MB, one time).

## Copy
Copy the whole `foundry-claude-bridge/` folder to `.91` EXCEPT:
- `node_modules/`      (rebuilt on .91)
- `.foundry-profile/`  (Chromium profile — machine-specific, regenerated)
- `*.log`

`.env` is included. **Key difference on .91:** Foundry is local there, so this
bundle's `.env` sets `FOUNDRY_URL=http://localhost:30000`.

## Install & verify
```powershell
cd <path>\foundry-claude-bridge
npm install
npm run login-check      # confirms the headless client logs into the world
```
Expect: world title, `isGM: true`, actor/journal counts.

## Run
```powershell
npm start
```
Listens on `0.0.0.0:31414` (all interfaces) so the GM can reach it.

## Letting the GM connect
The bridge is plain HTTP and the API key = full GM control, so prefer a private
path over exposing the port publicly:
- **Recommended:** Tailscale on `.91` + GM's machine → GM uses `http://<tailscale-ip>:31414/mcp`.
- **Alternative:** port-forward TCP 31414 on the router → `.91`, GM uses your public IP.

GM's Claude config (either transport):
```
claude mcp add foundry --transport http http://<addr>:31414/mcp --header "Authorization: Bearer <REDACTED-OLD-KEY>"
```
Or Claude Desktop → Settings → Connectors → Add custom connector → that URL + header.

## Note
Once the bridge lives on `.91`, update the dev machine's `.mcp.json` to point at
`http://<.91-addr>:31414/mcp` instead of `127.0.0.1`, and stop the bridge on the
gaming PC so they don't both run.
