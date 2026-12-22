// Brutus III pour ordinateur : les rapports de partie d'une partie « En local » sont rangés chez l'hôte
// (userData/rapports, un fichier .json par rapport, par le relais local). Au lancement, s'il y a internet,
// l'application les envoie au relais en ligne. Ils restent lisibles dans le dossier ; ceux déjà traités sont notés
// dans le fichier caché .envoyes. Le relais en ligne exige l'origine et ne connaît pas le salon local : chaque
// rapport part avec l'origine de l'application et marqué `enLocal: true` (quota du jour à part, sans salon).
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
      let corps = fs.readFileSync(path.join(dossier, nom), "utf8");
      try {
        corps = JSON.stringify({ ...JSON.parse(corps), enLocal: true });
      } catch {
        // illisible : le relais le refusera (400), il sera noté comme traité
      }
      const r = await fetch(url, {
        method: "POST", headers: { "content-type": "text/plain", Origin: "brutus://jeu" }, body: corps,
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
