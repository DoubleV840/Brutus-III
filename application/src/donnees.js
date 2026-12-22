// Brutus III pour ordinateur : ce que le moteur écrit dans /C3 (sauvegardes, réglages, données de campagne) est
// rangé dans le dossier de l'application (userData/donnees), jamais dans le dossier Caesar III. Les captures
// d'écran (.png, 25 Mo) y sont gardées mais jamais relues au lancement.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { cheminSur, listerFichiers } from "./dossier-jeu.js";

function sur(dossier, relatif) {
  const absolu = cheminSur(dossier, relatif);
  if (!absolu) throw new Error("chemin refusé : " + relatif);
  return absolu;
}

export function listerDonnees(dossier) {
  return listerFichiers(dossier);
}

/** Écrit d'abord un fichier caché à côté, puis le renomme : une sauvegarde n'est jamais à moitié écrite. */
export function ecrireDonnee(dossier, relatif, octets) {
  const absolu = sur(dossier, relatif);
  fs.mkdirSync(path.dirname(absolu), { recursive: true });
  const temporaire = path.join(path.dirname(absolu), "." + path.basename(absolu) + "." + crypto.randomBytes(4).toString("hex") + ".tmp");
  fs.writeFileSync(temporaire, octets);
  fs.renameSync(temporaire, absolu);
}

export function supprimerDonnee(dossier, relatif) {
  fs.rmSync(sur(dossier, relatif), { force: true });
}
