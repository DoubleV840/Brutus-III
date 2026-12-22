// Brutus III : règles statiques du relais, sans runtime ni port.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

import * as client from "../client/client.mjs";
import * as protocole from "../src/protocole.js";

describe("protocole (sans port)", () => {
  test("src/index.js n'exporte que default et Salon (sinon workerd refuse le Worker)", async () => {
    const source = await readFile(new URL("../src/index.js", import.meta.url), "utf8");
    const exports = source.split("\n").filter((l) => /^\s*export\b/.test(l)).map((l) => l.trim());
    assert.equal(exports.length, 2, exports.join(" | "));
    assert.ok(exports.some((l) => l.startsWith("export default {")));
    assert.ok(exports.some((l) => l.startsWith("export class Salon ")));
  });

  test("client de référence et serveur ont les mêmes constantes", () => {
    assert.equal(client.VERSION_PROTOCOLE, protocole.VERSION_PROTOCOLE);
    assert.deepEqual(client.TYPE, protocole.TYPE);
    assert.equal(client.DEST_TOUS, protocole.DEST_TOUS);
    assert.equal(client.DEST_AUTRES, protocole.DEST_AUTRES);
    assert.equal(client.TAILLE_ENTETE, protocole.TAILLE_ENTETE);
    assert.equal(client.TAILLE_MAX_MESSAGE, protocole.TAILLE_MAX_MESSAGE);
  });

  test("client : un message binaire reste « binaire » et garde son type numérique", async () => {
    // Bogue corrigé : { type: "binaire", ...decoder() } → le type numérique écrasait "binaire".
    const c = Object.create(client.ClientRelais.prototype);
    c.file = [];
    c.attentes = [];
    c.pousser({ type: "joueur-arrive", joueur: 1 });
    c.pousser({ ...client.decoder(client.encoder(client.TYPE.TOUR, 7)), binaire: true });
    const m = await c.attendreType("binaire", 50);
    assert.equal(m.type, client.TYPE.TOUR);
    assert.equal(m.tick, 7);
    assert.equal((await c.attendreType("joueur-arrive", 50)).joueur, 1);
  });

  test("origines", () => {
    for (const o of [null, "https://brutus.ivwi.fr", "http://localhost", "http://localhost:8000", "https://127.0.0.1:5173",
      "brutus://jeu"]) {
      assert.ok(protocole.origineAcceptee(o), String(o));
    }
    for (const o of ["https://exemple.com", "https://brutus.ivwi.fr.exemple.com", "http://localhost.exemple.com",
      "http://brutus.ivwi.fr", "https://brutus.ivwi.fr:8443", "null",
      "brutus://jeu.exemple", "brutus://autre", "https://jeu", "brutus://jeu:8000"]) {
      assert.ok(!protocole.origineAcceptee(o), o);
    }
  });

  test("origine de l'application pour ordinateur (chantier 4)", () => {
    assert.equal(protocole.ORIGINE_APPLICATION, "brutus://jeu");
  });

  test("codes de salon", () => {
    assert.ok(protocole.codeValide("K7QXM3"));
    for (const c of ["", "ABC", "ABCDEFG", "AB0DEF", "ABODEF", "AB1DEF", "ABIDEF", "ABLDEF", "abcdef"]) {
      assert.ok(!protocole.codeValide(c), c);
    }
  });
  // Chantier 1 (12/2026) : rapports de partie (POST /rapport, rangés dans KV).
  test("rapport de partie : un bon rapport est accepté", () => {
    const r = { code: "K7MPQ2", version: "abc123", motif: "divergences", lignes: ["0.0 s divergence au tick 250"] };
    assert.deepEqual(protocole.rapportValide(r), { ok: true });
    assert.equal(protocole.RAPPORT_TAILLE_MAX, 65536);
    assert.equal(protocole.RAPPORTS_PAR_SALON, 5);
    assert.equal(protocole.RAPPORT_DUREE_S, 2592000);
    // Chantier 3 : quota global du jour, tenu par un salon spécial dont le nom n'est jamais un code de salon
    assert.equal(protocole.RAPPORTS_PAR_JOUR, 200);
    assert.equal(protocole.RAPPORTS_LOCAUX_PAR_JOUR, 50); // rapports différés des parties « En local »
    assert.notEqual(protocole.NOM_QUOTA_RAPPORTS_LOCAUX, protocole.NOM_QUOTA_RAPPORTS);
    assert.equal(protocole.codeValide(protocole.NOM_QUOTA_RAPPORTS_LOCAUX), false);
    assert.equal(typeof protocole.NOM_QUOTA_RAPPORTS, "string");
    assert.equal(protocole.codeValide(protocole.NOM_QUOTA_RAPPORTS), false);
    for (const motif of ["recuperation-abandonnee", "signalement"]) {
      assert.equal(protocole.rapportValide({ ...r, motif }).ok, true, motif);
    }
  });

  test("rapport de partie : code, motif, lignes ou taille invalides refusés", () => {
    const r = { code: "K7MPQ2", version: "abc123", motif: "divergences", lignes: [] };
    for (const [nom, mauvais] of [
      ["code invalide", { ...r, code: "K7MPQ" }],
      ["code absent", { ...r, code: undefined }],
      ["motif inconnu", { ...r, motif: "autre" }],
      ["version absente", { ...r, version: 3 }],
      ["lignes pas un tableau", { ...r, lignes: "x" }],
      ["ligne pas une chaîne", { ...r, lignes: [1] }],
      ["trop gros", { ...r, lignes: ["x".repeat(protocole.RAPPORT_TAILLE_MAX)] }],
      ["pas un objet", null],
    ]) {
      const v = protocole.rapportValide(mauvais);
      assert.equal(v.ok, false, nom);
      assert.equal(typeof v.erreur, "string", nom);
    }
  });
});
