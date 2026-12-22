// Dossier Caesar III de l'ordinateur (lu, jamais écrit) et données écrites par le moteur (sauvegardes, réglages),
// rangées dans le dossier de l'application.
import { describe, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { cheminSur, listerFichiers, trouverRacine } from "../src/dossier-jeu.js";
import { ecrireDonnee, listerDonnees, supprimerDonnee } from "../src/donnees.js";

function arbre(fichiers) {
  const racine = fs.mkdtempSync(path.join(os.tmpdir(), "brutus-jeu-"));
  for (const f of fichiers) {
    fs.mkdirSync(path.dirname(path.join(racine, f)), { recursive: true });
    fs.writeFileSync(path.join(racine, f), "x");
  }
  return racine;
}

describe("dossier du jeu", () => {
  test("racine trouvée en montrant le dossier parent", () => {
    const r = arbre(["app/Jeu.ico", "app/jeu1/C3.sg2", "app/jeu1/c3.eng", "app/jeu1/smk/intro.smk"]);
    assert.equal(trouverRacine(path.join(r, "app")), path.join(r, "app", "jeu1"));
    assert.equal(trouverRacine(path.join(r, "app", "jeu1")), path.join(r, "app", "jeu1"));
  });

  test("casse ignorée, le moins profond gagne", () => {
    const r = arbre(["Caesar 3/C3.SG2", "Caesar 3/sauvegarde/vieux/c3.sg2"]);
    assert.equal(trouverRacine(r), path.join(r, "Caesar 3"));
  });

  test("rien au-delà de 3 niveaux, rien dans les dossiers cachés, null sans c3.sg2", () => {
    assert.equal(trouverRacine(arbre(["a/b/c/d/c3.sg2"])), null);
    assert.equal(trouverRacine(arbre(["a/b/c/c3.sg2"])) !== null, true);
    assert.equal(trouverRacine(arbre([".cache/c3.sg2"])), null);
    assert.equal(trouverRacine(arbre(["Readme.txt"])), null);
    assert.equal(trouverRacine(path.join(os.tmpdir(), "brutus-absent-" + Date.now())), null);
  });

  test("liste des fichiers : chemins relatifs avec /, sans fichiers cachés ni captures .png", () => {
    const r = arbre(["C3.sg2", "wavs/Rome.WAV", ".DS_Store", "full city 2026.png", "smk/.cache", "c3.eng"]);
    assert.deepEqual(listerFichiers(r).sort(), ["C3.sg2", "c3.eng", "wavs/Rome.WAV"]);
  });

  test("chemin sûr : jamais hors de la racine", () => {
    const r = arbre(["C3.sg2"]);
    assert.equal(cheminSur(r, "wavs/Rome.wav"), path.join(r, "wavs", "Rome.wav"));
    for (const mauvais of ["../x", "a/../../x", "/etc/passwd", "C:\\Windows\\x", "a\u0000b", "", "..", "a\\..\\..\\x"]) {
      assert.equal(cheminSur(r, mauvais), null, JSON.stringify(mauvais));
    }
  });
});

describe("données écrites par le moteur", () => {
  test("écrire, lister, supprimer ; .png jamais listé", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "brutus-donnees-"));
    ecrireDonnee(d, "Rome.sav", new Uint8Array([1, 2, 3]));
    ecrireDonnee(d, "sous/dossier/augustus.ini", new TextEncoder().encode("a=1"));
    ecrireDonnee(d, "full city.png", new Uint8Array([9]));
    assert.deepEqual(listerDonnees(d).sort(), ["Rome.sav", "sous/dossier/augustus.ini"]);
    assert.deepEqual([...fs.readFileSync(path.join(d, "Rome.sav"))], [1, 2, 3]);
    ecrireDonnee(d, "Rome.sav", new Uint8Array([4]));
    assert.deepEqual([...fs.readFileSync(path.join(d, "Rome.sav"))], [4]);
    supprimerDonnee(d, "Rome.sav");
    assert.deepEqual(listerDonnees(d), ["sous/dossier/augustus.ini"]);
    assert.deepEqual(fs.readdirSync(d).filter((f) => f.includes(".tmp")), [], "pas de fichier temporaire oublié");
  });

  test("chemin hors du dossier refusé", () => {
    const d = fs.mkdtempSync(path.join(os.tmpdir(), "brutus-donnees-"));
    assert.throws(() => ecrireDonnee(d, "../evasion.sav", new Uint8Array([1])), /chemin/);
    assert.throws(() => supprimerDonnee(d, "../../x"), /chemin/);
    assert.deepEqual(listerDonnees(path.join(d, "absent")), []);
  });
});
