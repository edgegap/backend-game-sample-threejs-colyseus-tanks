#!/usr/bin/env node
// Headless check against a real Edgegap server, using two Node players:
//   node scripts/e2e.mjs mm <matchmaker URL> <matchmaker token> [profile]   # both queue, get matched, join one server
//   node scripts/e2e.mjs direct <wss://...>                                 # both join a deployment started directly
import { Client } from "@colyseus/sdk";

const [mode, a, b, profile = "casual"] = process.argv.slice(2);
if (!mode || !a) { console.error("Usage: e2e.mjs mm <url> <token> [profile] | e2e.mjs direct <wss://...>"); process.exit(1); }
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findMatch(url, token) {
  const h = { authorization: token, "content-type": "application/json" };
  const t = await (await fetch(`${url.replace(/\/+$/, "")}/tickets`, { method: "POST", headers: h, body: JSON.stringify({ profile, attributes: {} }) })).json();
  for (let i = 0; i < 90; i++) {
    await sleep(2000);
    const s = await (await fetch(`${url.replace(/\/+$/, "")}/tickets/${t.id}`, { headers: h })).json();
    if (s.status === "HOST_ASSIGNED") return `wss://${s.assignment.fqdn}:${s.assignment.ports.gameport.external}`;
    if (s.status === "CANCELLED") throw new Error("ticket cancelled");
  }
  throw new Error("no match within 180 s");
}

async function join(url, name) {
  for (let i = 1; ; i++) {
    try {
      const room = await new Client(url).joinOrCreate("battle");
      room.send("name", name);
      return room;
    } catch (e) {
      if (i >= 10) throw e;
      await sleep(2000); // a server that has just started can answer 502 for a few seconds
    }
  }
}

const t0 = Date.now();
const [u1, u2] = mode === "mm" ? await Promise.all([findMatch(a, b), findMatch(a, b)]) : [a, a];
console.log(`matched in ${Math.round((Date.now() - t0) / 1000)} s, same server: ${u1 === u2}`);
const rooms = [await join(u1, "e2e-1"), await join(u2, "e2e-2")];
rooms.forEach((r) => r.send("move", { x: 1, y: 0 }));
await sleep(3000);
console.log(`players in room: ${rooms[0].state.tanks?.size ?? "?"}, room ${rooms[0].roomId}`);
if (rooms[0].roomId !== rooms[1].roomId) { console.error("FAIL: different rooms"); process.exit(1); }
for (const r of rooms) await r.leave();
console.log("PASS: both players joined the same room and left; the server stops itself shortly after.");
process.exit(0);
