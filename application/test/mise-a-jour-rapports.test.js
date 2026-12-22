// Avis de nouvelle version (versions « application-vX.Y.Z » publiées sur GitHub) et rapports de partie gardés chez
// l'hôte, envoyés plus tard au relais en ligne.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { comparerVersions, derniereVersion } from "../src/mise-a-jour.js";
import { envoyerRapportsEnAttente } from "../src/rapports-differes.js";
import { creerKvFichiers } from "../src/relais/runtime-cloudflare.js";

const reponse = (statut, corps) => ({ ok: statut >= 200 && statut < 300, status: statut, json: async () => corps });

describe("mise à jour", () => {
  test("comparer des versions", () => {
    assert.equal(comparerVersions("0.10.0", "0.9.1"), 1);
    assert.equal(comparerVersions("1.0.0", "1.0.0"), 0);
    assert.equal(comparerVersions("1.2.3", "1.3.0"), -1);
  });

  test("la plus récente version de l'application, ni brouillon ni préversion", async () => {
    let demande = null;
    const faux = async (url, options) => {
      demande = { url, options };
      return reponse(200, [
        { tag_name: "application-v0.3.0", draft: true, prerelease: false, html_url: "https://x/brouillon" },
        { tag_name: "application-v0.4.0", draft: false, prerelease: true, html_url: "https://x/pre" },
        { tag_name: "v9.0.0", draft: false, prerelease: false, html_url: "https://x/site" },
        { tag_name: "application-v0.2.0", draft: false, prerelease: false, html_url: "https://github.com/DoubleV840/Brutus-III/releases/tag/application-v0.2.0" },
        { tag_name: "application-v0.1.5", draft: false, prerelease: false, html_url: "https://x/ancienne" },
      ]);
    };
    assert.deepEqual(await derniereVersion({ fetch: faux, versionActuelle: "0.1.0" }),
      { version: "0.2.0", url: "https://github.com/DoubleV840/Brutus-III/releases/tag/application-v0.2.0" });
    assert.equal(demande.url, "https://api.github.com/repos/DoubleV840/Brutus-III/releases?per_page=30");
    assert.deepEqual(Object.keys(demande.options.headers).sort(), ["Accept", "User-Agent"]);
    assert.equal(demande.options.headers["User-Agent"], "Brutus-III-application");
  });

  test("déjà à jour, erreur ou réponse bizarre : rien", async () => {
    const liste = [{ tag_name: "application-v0.1.0", draft: false, prerelease: false, html_url: "https://x" }];
    assert.equal(await derniereVersion({ fetch: async () => reponse(200, liste), versionActuelle: "0.1.0" }), null);
    assert.equal(await derniereVersion({ fetch: async () => reponse(403, {}), versionActuelle: "0.1.0" }), null);
    assert.equal(await derniereVersion({ fetch: async () => { throw new Error("hors ligne"); }, versionActuelle: "0.1.0" }), null);
    assert.equal(await derniereVersion({ fetch: async () => reponse(200, { message: "x" }), versionActuelle: "0.1.0" }), null);
    assert.equal(await derniereVersion({ fetch: async () => reponse(200, [{ tag_name: "application-v0.9.0", html_url: "javascript:x" }]), versionActuelle: "0.1.0" }), null);
  });
});

describe("rapports différés", () => {
  async function dossierAvecRapports(n) {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "brutus-rapports-"));
    const kv = creerKvFichiers(d);
    for (let i = 0; i < n; i++) await kv.put(`r:ABCDEF:2026-12-22T10:00:0${i}.000Z:0${i}`, JSON.stringify({ i }));
    return d;
  }

  test("envoyés au relais en ligne, sans origine ; traités une seule fois", async () => {
    const d = await dossierAvecRapports(2);
    const envois = [];
    const faux = async (url, options) => {
      envois.push({ url, options });
      return { status: 204 };
    };
    assert.equal(await envoyerRapportsEnAttente({ dossier: d, fetch: faux, url: "https://relais.exemple/rapport" }), 2);
    assert.equal(envois.length, 2);
    assert.equal(envois[0].url, "https://relais.exemple/rapport");
    assert.equal(envois[0].options.method, "POST");
    // Le relais en ligne exige l'origine et ne connaît pas le salon local : rapport marqué « En local ».
    assert.equal(envois[0].options.headers.Origin, "brutus://jeu");
    assert.deepEqual(JSON.parse(envois[0].options.body), { i: 0, enLocal: true });
    assert.equal(await envoyerRapportsEnAttente({ dossier: d, fetch: faux, url: "https://relais.exemple/rapport" }), 0);
    assert.equal(envois.length, 2, "rien de renvoyé");
    assert.equal(fs.readdirSync(d).filter((f) => f.endsWith(".json")).length, 2, "les rapports restent lisibles chez l'hôte");
  });

  test("hors ligne ou erreur du relais : gardés ; refus définitif (429, 400) : traités", async () => {
    const d = await dossierAvecRapports(3);
    const statuts = [503, 429];
    let appels = 0;
    const faux = async () => {
      appels++;
      if (appels === 3) throw new Error("hors ligne");
      return { status: statuts[appels - 1] };
    };
    assert.equal(await envoyerRapportsEnAttente({ dossier: d, fetch: faux, url: "https://r/rapport" }), 1);
    const encore = [];
    await envoyerRapportsEnAttente({ dossier: d, fetch: async (u, o) => { encore.push(JSON.parse(o.body).i); return { status: 204 }; }, url: "https://r/rapport" });
    assert.deepEqual(encore.sort(), [0, 2]);
  });

  test("dossier absent : rien", async () => {
    assert.equal(await envoyerRapportsEnAttente({ dossier: path.join(os.tmpdir(), "absent-" + Date.now()), fetch: async () => ({ status: 204 }), url: "https://r" }), 0);
  });
});
