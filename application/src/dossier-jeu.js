// Brutus III pour ordinateur : le dossier Caesar III de l'ordinateur, montré une fois par le joueur puis mémorisé.
// L'application le lit seulement (jamais d'écriture dedans) et ne le transmet à personne : la page le reçoit par le
// protocole brutus://jeu/jeu/…, que seule la fenêtre de l'application peut ouvrir.
import fs from "node:fs";
import path from "node:path";

const REPERE = "c3.sg2";
const DOSSIERS_MAX = 3000; // un dossier personnel entier montré par erreur ne fait pas tout parcourir

const ignore = (nom) => nom.startsWith(".") || nom === "node_modules" || nom === "__MACOSX";

function entrees(dossier) {
  try {
    return fs.readdirSync(dossier, { withFileTypes: true });
  } catch {
    return [];
  }
}

function estDossier(dossier, e) {
  if (e.isDirectory()) return true;
  if (!e.isSymbolicLink()) return false;
  try {
    return fs.statSync(path.join(dossier, e.name)).isDirectory();
  } catch {
    return false;
  }
}

/** Le dossier qui contient c3.sg2 (casse ignorée), le moins profond, à `profondeurMax` niveaux au plus ; sinon null. */
export function trouverRacine(dossier, profondeurMax = 3) {
  let niveau = [dossier];
  let vus = 0;
  for (let profondeur = 0; profondeur <= profondeurMax && niveau.length; profondeur++) {
    const suivant = [];
    for (const d of niveau) {
      const liste = entrees(d);
      if (liste.some((e) => !estDossier(d, e) && e.name.toLowerCase() === REPERE)) return d;
      for (const e of liste) {
        if (estDossier(d, e) && !ignore(e.name) && ++vus <= DOSSIERS_MAX) suivant.push(path.join(d, e.name));
      }
    }
    niveau = suivant.sort();
  }
  return null;
}

/** Fichiers sous `racine`, en chemins relatifs avec « / », sans fichiers cachés ni captures d'écran (.png). */
export function listerFichiers(racine, profondeurMax = 8) {
  const sortie = [];
  (function parcourir(dossier, prefixe, profondeur) {
    for (const e of entrees(dossier)) {
      if (ignore(e.name)) continue;
      if (estDossier(dossier, e)) {
        if (profondeur < profondeurMax) parcourir(path.join(dossier, e.name), prefixe + e.name + "/", profondeur + 1);
      } else if (!e.name.toLowerCase().endsWith(".png")) {
        sortie.push(prefixe + e.name);
      }
    }
  })(racine, "", 0);
  return sortie;
}

/** Chemin absolu de `relatif` sous `racine`, ou null s'il en sortirait (.., absolu, lecteur Windows, octet nul). */
export function cheminSur(racine, relatif) {
  if (typeof relatif !== "string" || !relatif || relatif.includes("\0") || /^[a-zA-Z]:/.test(relatif)) return null;
  const morceaux = relatif.replace(/\\/g, "/").split("/");
  if (relatif.startsWith("/") || relatif.startsWith("\\") || morceaux.some((m) => m === "..")) return null;
  const propres = morceaux.filter((m) => m && m !== ".");
  if (!propres.length) return null;
  const absolu = path.resolve(racine, ...propres);
  const rel = path.relative(path.resolve(racine), absolu);
  return rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? absolu : null;
}
