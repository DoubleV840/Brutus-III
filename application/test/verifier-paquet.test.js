// Contrôle des paquets construits (règle 1 de PLAN.md) : aucun fichier de Caesar III dans dist/, ni à plat, ni
// dans les app.asar.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createPackage } from "@electron/asar";

import { problemesPaquet } from "../outils/verifier-paquet.mjs";

function dossier(fichiers) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "brutus-paquet-"));
  for (const [chemin, contenu] of Object.entries(fichiers)) {
    fs.mkdirSync(path.dirname(path.join(d, chemin)), { recursive: true });
    fs.writeFileSync(path.join(d, chemin), contenu);
  }
  return d;
}

test("un paquet propre passe", async () => {
  const dist = dossier({ "mac-arm64/Brutus III.app/Contents/MacOS/Brutus III": "x", "win-unpacked/ffmpeg.dll": "x", "win-unpacked/Brutus III.exe": "x" });
  assert.deepEqual(await problemesPaquet(dist), []);
});

test("un fichier du jeu à plat est trouvé", async () => {
  const dist = dossier({ "win-unpacked/resources/C3.sg2": "x", "mac-arm64/a/Rome.SAV": "x", "x/jeu-original/b.txt": "x" });
  const p = await problemesPaquet(dist);
  assert.equal(p.length, 3, p.join("\n"));
});

test("un fichier du jeu dans un app.asar est trouvé", async () => {
  const source = dossier({ "src/principal.js": "x", "genere/page/index.html": "x", "genere/c3.eng": "x", "wavs/Rome Forum.WAV": "x" });
  const dist = dossier({});
  fs.mkdirSync(path.join(dist, "win-unpacked/resources"), { recursive: true });
  await createPackage(source, path.join(dist, "win-unpacked/resources/app.asar"));
  const p = await problemesPaquet(dist);
  assert.equal(p.length, 2, p.join("\n"));
  assert.ok(p.every((l) => l.includes("app.asar")));
});

test("dans un app.asar, seuls le code et la page sont admis (pas de capture d'écran du jeu)", async () => {
  const source = dossier({ "src/principal.js": "x", "src/preload.cjs": "x", "package.json": "{}", "genere/page/index.html": "x",
    "genere/serveur-multi/vars.json": "{}", "genere/essai/hote-en-jeu.png": "x", "node_modules/ws/LICENSE": "x" });
  const dist = dossier({});
  fs.mkdirSync(path.join(dist, "mac-arm64"), { recursive: true });
  await createPackage(source, path.join(dist, "mac-arm64/app.asar"));
  const p = await problemesPaquet(dist);
  assert.deepEqual(p.length, 1, p.join("\n"));
  assert.match(p[0], /hote-en-jeu\.png/);
});

test("un dist/ absent est une erreur (rien n'a été vérifié)", async () => {
  assert.deepEqual(await problemesPaquet(path.join(os.tmpdir(), "brutus-pas-de-dist-" + Date.now())), ["dist/ introuvable : rien à vérifier."]);
});
