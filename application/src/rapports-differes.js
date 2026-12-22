// Brutus III pour ordinateur : les rapports de partie d'une partie « En local » sont rangés chez l'hôte
// (userData/rapports, un fichier .json par rapport, par le relais local). Au lancement, s'il y a internet,
// l'application les envoie au relais en ligne. Ils restent lisibles dans le dossier ; ceux déjà traités sont notés
// dans le fichier caché .envoyes. Pas d'en-tête Origin : le relais accepte les clients hors navigateur.
import fs from "node:fs";
import path from "node:path";

const DEFINITIFS = new Set([204, 400, 413, 429]); // envoyé, ou refusé pour de bon : on ne réessaie pas

/** Envoie les rapports pas encore traités ; rend le nombre traités cette fois. */
export async function envoyerRapportsEnAttente({ dossier, fetch = globalThis.fetch, url, delaiMs = 15000 }) {
  let noms;
  try {
    noms = fs.readdirSync(dossier).filter((n) => n.endsWith(".json")).sort();
  } catch {
    return 0;
  }
  const fichierIndex = path.join(dossier, ".envoyes");
  let traites = [];
  try {
    traites = JSON.parse(fs.readFileSync(fichierIndex, "utf8"));
  } catch {
    // premier passage
  }
  const deja = new Set(Array.isArray(traites) ? traites : []);
  let n = 0;
  for (const nom of noms) {
    if (deja.has(nom)) continue;
    let statut = 0;
    try {
      const r = await fetch(url, {
        method: "POST", headers: { "content-type": "text/plain" }, body: fs.readFileSync(path.join(dossier, nom), "utf8"),
        signal: AbortSignal.timeout(delaiMs),
      });
      statut = r.status;
    } catch {
      // hors ligne : on réessaiera au prochain lancement
    }
    if (DEFINITIFS.has(statut)) {
      deja.add(nom);
      n++;
    }
  }
  if (n) fs.writeFileSync(fichierIndex, JSON.stringify([...deja]));
  return n;
}
