// Relais local de l'application (chantier 4) : le vrai code du Worker (serveur-multi/src/index.js, copié par
// outils/construire.mjs) sur l'imitation du runtime Cloudflare. La suite complète du relais tourne aussi dessus :
//   cd serveur-multi && npm run test:application
// Les tests « port : » ouvrent un port sur 127.0.0.1 (hors bac à sable).
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import net from "node:net";
import os from "node:os";
import path from "node:path";

import { ClientRelais, TYPE, DEST_TOUS } from "../../serveur-multi/client/client.mjs";
import { creerKvFichiers } from "../src/relais/runtime-cloudflare.js";
import { demarrerRelaisLocal } from "../src/relais/relais-local.js";

const temporaire = () => fs.mkdtempSync(path.join(os.tmpdir(), "brutus-relais-"));

describe("KV en fichiers (rapports de partie gardés chez l'hôte)", () => {
  test("put puis list par préfixe, limite, get", async () => {
    const kv = creerKvFichiers(temporaire());
    await kv.put("r:ABCDEF:2026-12-22T10:00:00.000Z:01", "{\"a\":1}", { expirationTtl: 60 });
    await kv.put("r:ABCDEF:2026-12-22T10:00:01.000Z:02", "{\"a\":2}");
    await kv.put("r:GHJKMN:2026-12-22T10:00:02.000Z:03", "{\"a\":3}");
    const liste = await kv.list({ prefix: "r:ABCDEF:", limit: 5 });
    assert.deepEqual(liste.keys.map((k) => k.name).sort(), ["r:ABCDEF:2026-12-22T10:00:00.000Z:01", "r:ABCDEF:2026-12-22T10:00:01.000Z:02"]);
    assert.equal((await kv.list({ prefix: "r:", limit: 1 })).keys.length, 1);
    assert.equal(await kv.get("r:GHJKMN:2026-12-22T10:00:02.000Z:03"), "{\"a\":3}");
    assert.equal(await kv.get("r:inconnu"), null);
  });

  test("une clé ne sort jamais du dossier", async () => {
    const dossier = temporaire();
    const kv = creerKvFichiers(dossier);
    await kv.put("../../evasion", "x");
    assert.deepEqual(fs.readdirSync(path.dirname(dossier)).filter((f) => f === "evasion"), []);
    assert.equal(await kv.get("../../evasion"), "x");
  });
});

describe("port : relais local", () => {
  let relais;
  const ouverts = [];
  after(async () => {
    for (const c of ouverts) { try { c.ws.close(); } catch { /* fermé */ } }
    await relais?.arreter();
  });

  test("port : salon à deux, TOUR relayé à tous avec l'émetteur écrit, ping → pong, santé", async () => {
    relais = await demarrerRelaisLocal({ hote: "127.0.0.1", ports: [0], dossierRapports: temporaire() });
    assert.match(relais.base, /^ws:\/\/127\.0\.0\.1:\d+$/);
    const hote = ClientRelais.creer(relais.base, { pseudo: "Willi" });
    ouverts.push(hote);
    const b = await hote.bienvenue();
    assert.equal(b.joueur, 0);
    const invite = ClientRelais.rejoindre(relais.base, b.code, { origine: "brutus://jeu" });
    ouverts.push(invite);
    assert.equal((await invite.bienvenue()).joueur, 1);
    assert.equal((await hote.attendreType("joueur-arrive")).joueur, 1);
    invite.envoyer(TYPE.TOUR, 7, new Uint8Array([1, 2]), DEST_TOUS);
    for (const c of [hote, invite]) {
      const m = await c.attendreType("binaire");
      assert.equal(m.type, TYPE.TOUR);
      assert.equal(m.joueur, 1);
      assert.equal(m.tick, 7);
    }
    invite.ws.send("ping");
    assert.equal((await invite.attendreType("pong")).type, "pong");
    assert.equal((await fetch(new URL("/sante", relais.http))).status, 200);
  });

  test("port : /local/partie : 404, puis la partie annoncée par l'hôte", async () => {
    assert.equal((await fetch(new URL("/local/partie", relais.http))).status, 404);
    relais.definirPartie({ code: "ABCDEF", pseudo: "Willi" });
    const r = await fetch(new URL("/local/partie", relais.http));
    assert.equal(r.status, 200);
    assert.deepEqual(await r.json(), { code: "ABCDEF", pseudo: "Willi" });
    relais.definirPartie(null);
    assert.equal((await fetch(new URL("/local/partie", relais.http))).status, 404);
  });

  test("port : rapport de partie rangé dans le dossier de l'hôte", async () => {
    const dossier = temporaire();
    const autre = await demarrerRelaisLocal({ hote: "127.0.0.1", ports: [0], dossierRapports: dossier });
    try {
      // Chantier 3 : le salon du rapport doit exister (ici, sur le relais local de l'hôte).
      const hote = ClientRelais.creer(autre.base, { pseudo: "Willi", joueurs: 2 });
      ouverts.push(hote);
      const { code } = await hote.bienvenue();
      const r = await fetch(new URL("/rapport", autre.http), {
        method: "POST", headers: { "content-type": "text/plain", Origin: "brutus://jeu" },
        body: JSON.stringify({ code, version: "t", motif: "signalement", lignes: ["x"] }),
      });
      assert.equal(r.status, 204);
      assert.equal(fs.readdirSync(dossier).filter((f) => f.endsWith(".json")).length, 1);
    } finally {
      await autre.arreter();
    }
  });

  test("port : premier port libre de la liste", async () => {
    const a = await demarrerRelaisLocal({ hote: "127.0.0.1", ports: [0], dossierRapports: temporaire() });
    const b = await demarrerRelaisLocal({ hote: "127.0.0.1", ports: [a.port, 0], dossierRapports: temporaire() });
    try {
      assert.notEqual(b.port, a.port);
    } finally {
      await a.arreter();
      await b.arreter();
    }
  });

  test("port : une poignée de main WebSocket ratée ne laisse pas de joueur fantôme", async () => {
    const r = await demarrerRelaisLocal({ hote: "127.0.0.1", ports: [0], dossierRapports: temporaire() });
    try {
      const hote = ClientRelais.creer(r.base, { pseudo: "Willi", joueurs: 2 });
      ouverts.push(hote);
      const { code } = await hote.bienvenue();
      const reponse = await new Promise((resoudre) => {
        const s = net.connect(r.port, "127.0.0.1", () => {
          s.write(`GET /rejoindre/${code}?version=2 HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
            "Origin: brutus://jeu\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: x\r\n\r\n");
        });
        let lu = "";
        s.on("data", (d) => { lu += d; });
        s.on("close", () => resoudre(lu));
        s.on("error", () => resoudre(lu));
        setTimeout(() => s.destroy(), 1500);
      });
      assert.match(reponse, /^HTTP\/1\.1 400/);
      await new Promise((x) => setTimeout(x, 200));
      const invite = ClientRelais.rejoindre(r.base, code, { origine: "brutus://jeu" });
      ouverts.push(invite);
      assert.equal((await invite.bienvenue()).joueur, 1, "la place est restée libre");
    } finally {
      await r.arreter();
    }
  });
});
