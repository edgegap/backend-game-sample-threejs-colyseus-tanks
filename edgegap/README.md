# Hosting the Tanks server on Edgegap

This fork runs the [Colyseus](https://colyseus.io/) tanks server on [Edgegap](https://edgegap.com/). Each match gets its own server, started near its players, and the server stops itself when the match is over. It supports two ways for players to reach a server:

- **Direct**: you start a deployment (with a script, the dashboard or your own backend) and pass its URL to the clients. Every client has a `server` setting for this.
- **Edgegap Matchmaker** (optional): players click Play, the matchmaker groups them and starts a server, and every matched client gets its address. The code is in the Three.js, Unity and Godot clients, for web and desktop builds.

```
Direct:      you / your backend --deploy--> Edgegap --wss://<id>.pr.edgegap.net:<port>--> clients
Matchmaker:  clients --tickets--> Edgegap Matchmaker --deploy--> Edgegap --assignment--> clients --wss--> server
```

Nothing in the gameplay changed. Locally, the server still behaves like upstream (`npm run dev`, playground, monitor).

## What changed in the server

| File | Change |
|---|---|
| [`server/src/edgegap.ts`](../server/src/edgegap.ts) | Deployment lifecycle. Only runs when `ARBITRIUM_REQUEST_ID` is set, which Edgegap does for every deployment. |
| [`server/src/rooms/BattleRoom.ts`](../server/src/rooms/BattleRoom.ts) | Counts players for the lifecycle. Optional match end after `MATCH_ROUNDS` won rounds. |
| [`server/src/index.ts`](../server/src/index.ts) | Playground and monitor are off on Edgegap. |
| [`server/Dockerfile`](../server/Dockerfile) | `linux/amd64` image, Node as PID 1, port 2567. |
| [`server/scripts/edgegap-deploy.mjs`](../server/scripts/edgegap-deploy.mjs) | Starts one deployment near you and prints the URL to give clients. |

On Edgegap the server stops its own deployment, which stops billing, when:

- nobody joined within `FIRST_JOIN_TIMEOUT_S` (default 120 s);
- everyone left and nobody came back within `EMPTY_TIMEOUT_S` (default 30 s);
- `MATCH_ROUNDS` is above 0 and that many rounds have been won. The winner shows for 5 s, then players are disconnected. The default, 0, keeps the endless arena.

The version's max duration is the backstop.

## Set up with the API

One script does the whole Edgegap side from the command line, with no dashboard step. It needs Node 20+, Docker and your API token (dashboard: User Settings → Tokens; the value starts with `token `).

```bash
export EDGEGAP_API_TOKEN="token <your API token>"
docker build --platform linux/amd64 -t realtime-tanks:local server
node scripts/edgegap-setup.mjs --image realtime-tanks:local
```

PowerShell: `$env:EDGEGAP_API_TOKEN = "token <your API token>"`, then the same two commands.

[`scripts/edgegap-setup.mjs`](../scripts/edgegap-setup.mjs) is idempotent and does, in order:

1. Creates your project's container registry (`POST /v3/container-registry`).
2. Issues a short-lived registry credential, runs `docker login --password-stdin`, pushes the image as `realtime-tanks:<UTC YYYYMMDD-HHMM>`, and deletes the credential.
3. Creates the application `realtime-tanks` and a version named after the tag: 0.25 vCPU, 512 MB, port `2567`, protocol **WS**, name `gameport`, **TLS Upgrade on** (`/v1/app`, `/v1/app/{app}/version`).
4. Creates the matchmaker from [`matchmaker-config.json`](matchmaker-config.json) (free tier, service 3.3.3), starts it, and prints its URL and token from `/access`. They are printed only, never written to a file.

Options: `--only registry` (skip the matchmaker, for direct mode only), `--name` / `--app` / `--tag`, `--origins https://you.github.io` (extra CORS origins), `--delete` (stop and delete the matchmaker). Free-tier matchmakers run for 3 hours; run the script again to start it again.

The same steps with `curl` (`H="Authorization: $EDGEGAP_API_TOKEN"`):

```bash
# registry (no body) and a short-lived credential: username + secret (+ id for the delete)
curl -s -X POST -H "$H" https://api.edgegap.com/v3/container-registry
curl -s -X POST -H "$H" -H 'Content-Type: application/json' -d '{"label":"tanks"}' \
  https://api.edgegap.com/v3/container-registry/short-lived-credentials
echo "<secret>" | docker login registry.edgegap.com --username "<username>" --password-stdin
docker tag realtime-tanks:local registry.edgegap.com/<project>/realtime-tanks:<tag> && docker push registry.edgegap.com/<project>/realtime-tanks:<tag>
curl -s -X DELETE -H "$H" https://api.edgegap.com/v3/container-registry/short-lived-credentials/<id>

# app and version
curl -s -X POST -H "$H" -H 'Content-Type: application/json' -d '{"name":"realtime-tanks","is_active":true,"image":"<base64 icon>"}' https://api.edgegap.com/v1/app
curl -s -X POST -H "$H" -H 'Content-Type: application/json' https://api.edgegap.com/v1/app/realtime-tanks/version -d '{
  "name":"<tag>","is_active":true,"docker_repository":"registry.edgegap.com","registry_profile":"Edgegap",
  "docker_image":"<project>/realtime-tanks","docker_tag":"<tag>","req_cpu":256,"req_memory":512,"req_video":0,"max_duration":60,
  "ports":[{"port":2567,"protocol":"WS","to_check":true,"tls_upgrade":true,"name":"gameport"}]}'

# matchmaker: create from the committed config (remove its top-level "version"), start, read URL + token
curl -s -X POST -H "$H" -H 'Content-Type: application/json' https://api.edgegap.com/v3/managed-services/matchmaking/instances \
  -d '{"name":"realtime-tanks","tier":"free","location":null,"service_version":"3.3.3","config":{...matchmaker-config.json...}}'
curl -s -X POST -H "$H" https://api.edgegap.com/v3/managed-services/matchmaking/instances/<id>/start
curl -s -H "$H" https://api.edgegap.com/v3/managed-services/matchmaking/instances/<id>/access   # {"url": ..., "token": ...}
```

The dashboard works too: the Container Registry page has the registry login, and **Matchmaker → Create Matchmaker** takes `matchmaker-config.json`.

Test the image locally first. `ARBITRIUM_REQUEST_ID` makes it act as on Edgegap; with no delete URL set, self-stop logs that and exits:

```bash
docker run --rm -p 2567:2567 -e ARBITRIUM_REQUEST_ID=local -e EMPTY_TIMEOUT_S=10 realtime-tanks:local
```

**TLS Upgrade** is what lets the clients, browser builds included, use `wss://<id>.pr.edgegap.net:<port>`. Edgegap terminates TLS and forwards plain HTTP and WebSocket to port 2567. The Colyseus matchmaking HTTP request and the room WebSocket both go through that one port. Optional env vars on the version: `MATCH_ROUNDS`, `EMPTY_TIMEOUT_S`, `FIRST_JOIN_TIMEOUT_S`.

## 3a. Direct mode

Start a server near you. The API token stays on your machine:

```bash
cd server
EDGEGAP_API_TOKEN="token <your API token>" npm run edgegap:deploy -- realtime-tanks <version tag>
```

It prints `wss://<request_id>.pr.edgegap.net:<port>` and how to pass it to each client:

| Client | How to set the server |
|---|---|
| Three.js, PlayCanvas | `?server=wss://...` in the page URL |
| Construct 3 | `?server=wss://...` in the page URL |
| Godot | `--server=wss://...` (after `--` in the editor's main run args); web export: `?server=wss://...` |
| Unity | `--server=wss://...` on the command line; WebGL: `?server=wss://...`; or the `serverUrl` field |
| Defold | HTML5: `?server=wss://...`; native: `--config=tanks.server_url=wss://...` or `[tanks] server_url` in `game.project` |
| GameMaker | `--server=wss://...` on the command line; HTML5: `?server=wss://...` |
| Haxe | JS: `?server=wss://...`; HashLink: `--server=wss://...` |
| MonoGame | `--server=wss://...` or the `TANKS_SERVER_URL` environment variable |

In a real game, your backend calls the same Deploy API (`POST /v2/deployments`) when a lobby is ready and sends the URL to its players. The API token never goes into a client or the server image.

## 3b. Edgegap Matchmaker

1. The setup script above already created and started the matchmaker from [`matchmaker-config.json`](matchmaker-config.json). It has one profile, `casual`: 2 to 8 players per match. Because `min_team_size` (2) is lower than `max_team_size` (8), it also makes partial matches with whoever is waiting (at least 2), with no expansion stage. Tickets expire after 30 s; keep that period short instead of adding expansions, which cost the matchmaker a lot of performance and are not needed for partial matches.
2. The script printed the matchmaker's **URL** and **token**. The token is meant to ship in game clients: it can only create and read matchmaking tickets. It is not your Edgegap API token. To read them again: `GET /v3/managed-services/matchmaking/instances/<id>/access`.
3. Browser builds call the matchmaker from the page, so each origin that serves the game must be listed in `allowed_cors_origins`. The config allows `http://localhost:5173` (Vite), `:8060` (Godot web) and `:8080`. Add your real domains before going live.
4. Start the clients with the matchmaker settings:

| Client | Settings |
|---|---|
| Three.js | `http://localhost:5173/?mm=<API URL>&mmToken=<Auth Token>`, or `VITE_MM_URL` / `VITE_MM_TOKEN` in `.env.local`. The profile is `casual`; use `&mmProfile=<name>` (or `VITE_MM_PROFILE`) if your matchmaker config names it differently |
| Unity | `--mm=<API URL> --mm-token=<Auth Token>`, WebGL `?mm=...&mmToken=...`, or the *Edgegap Matchmaker* fields on `GameManager` |
| Godot | `-- --mm=<API URL> --mm-token=<Auth Token>`, web export `?mm=...&mmToken=...` |

Every client sends a ticket, shows "Searching for players...", and connects when its ticket reaches `HOST_ASSIGNED`. A server that has just started can answer 502 for a few seconds, so the clients retry the join for up to 20 s. Matchmaking needs at least 2 players, so open two clients. They can be different engines. A `server` setting always wins over the matchmaker.

The matchmaker code is small and has no dependencies, so it ports easily to the other clients: [`Matchmaker.ts`](../web-threejs/src/Matchmaker.ts), [`EdgegapMatchmaker.cs`](../unity/Assets/Scripts/EdgegapMatchmaker.cs), [`edgegap_matchmaker.gd`](../godot/scripts/edgegap_matchmaker.gd).

**Playing alone:** with the matchmaker, a single player is never matched. The `casual` profile needs at least 2 players (`min_team_size`), so a lone ticket stays in "Searching for players..." until `ticket_expiration_period` (30 s) cancels it, and the client then stops with "Ticket expired before a match was found". To play alone, use direct mode: start a deployment and pass its URL to one client. The server does not wait for a second player.

**Known limitation:** the server does not check that a connecting player holds a matchmaker ticket for this match, so anyone who learns the server address can join. Deployments stop themselves when no one joins or everyone leaves, which limits cost. Before production, validate each player against the match's tickets (`MM_TICKET_IDS` / the matchmaker API) or an auth token.

## What was tested

Run end to end on Edgegap on 2026-10-20 with Colyseus 0.17, Godot 4.5.2 (Colyseus Godot SDK 0.17.12) and Unity 6000.3, on 2026-11-27 with the Three.js client, and on 2026-12-17 with the API setup script (matchmaker 3.3.3) and headless Node players (`web-threejs/scripts/e2e.mjs`):

- Direct: Node Colyseus clients and the Godot desktop client joined a deployment over `wss://`; the server stopped itself after everyone left.
- Matchmaker: Three.js in the browser + Godot desktop were matched onto one server, then Three.js + a Unity Windows build, then Three.js + a Node client, then two Node players created through the setup script; the server received both ticket IDs and stopped itself once empty.

## Going further

- **Validate joiners.** Matchmaker deployments get `MM_TICKET_IDS` (JSON array). Have clients pass their ticket ID in the join options and check it in `onAuth`, so only matched players can join.
- **Latency-based placement for desktop.** Add a `latencies` rule and ping beacons from desktop clients. Leave it out for browser profiles, since browsers cannot ping.
- **Before launch.** Set `inspect` to `false`, list your real origins, and raise the max duration to fit your matches.

Edgegap docs: [deployments](https://docs.edgegap.com/learn/orchestration/deployments), [matchmaking](https://docs.edgegap.com/learn/matchmaking).
