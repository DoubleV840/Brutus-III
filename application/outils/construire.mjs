// Brutus III pour ordinateur : prépare application/genere/ (ignoré par git).
//
//   node outils/construire.mjs              Worker du relais + page du jeu
//   node outils/construire.mjs --sans-page  Worker seulement (tests)
//
// 1. Le relais local fait tourner LE MÊME code que le relais Cloudflare : serveur-multi/src/*.js est copié tel quel,
//    sauf UNE ligne de index.js, l'import de « cloudflare:workers », remplacée par l'imitation du runtime
//    (src/relais/runtime-cloudflare.js). Les noms importés masquent les globales du runtime (Response, WebSocketPair…)
//    dans ce module seulement. Si la ligne change dans serveur-multi, ce script échoue au lieu de deviner.
// 2. vars.json : les variables de serveur-multi/wrangler.jsonc (JOUEURS_MAX, DELAI_FERMETURE_S).
// 3. page/index.html : build-web/augustus.html (outils/build-web.sh), la même page que sur le site.
import fs from "node:fs";
import path from "node:path";

const ICI = path.resolve(import.meta.dirname, "..");
const RACINE = path.resolve(ICI, "..");
const SOURCE = path.join(RACINE, "serveur-multi", "src");
const GENERE = path.join(ICI, "genere");
const SORTIE_WORKER = path.join(GENERE, "serveur-multi");

const IMPORT_CLOUDFLARE = 'import { DurableObject } from "cloudflare:workers";';
const IMPORT_IMITATION = 'import { DurableObject, Response, WebSocket, WebSocketPair, WebSocketRequestResponsePair } ' +
  'from "../../src/relais/runtime-cloudflare.js";';

function echec(message) {
  console.error("ERREUR : " + message);
  process.exit(1);
}

/** Retire les commentaires // et /* *\/ d'un JSONC, sans toucher aux chaînes. */
export function sansCommentaires(texte) {
  let sortie = "";
  let i = 0;
  while (i < texte.length) {
    const c = texte[i];
    if (c === '"') {
      let j = i + 1;
      while (j < texte.length && texte[j] !== '"') j += texte[j] === "\\" ? 2 : 1;
      sortie += texte.slice(i, j + 1);
      i = j + 1;
    } else if (c === "/" && texte[i + 1] === "/") {
      while (i < texte.length && texte[i] !== "\n") i++;
    } else if (c === "/" && texte[i + 1] === "*") {
      const fin = texte.indexOf("*/", i + 2);
      i = fin < 0 ? texte.length : fin + 2;
    } else {
      sortie += c;
      i++;
    }
  }
  return sortie;
}

function construireWorker() {
  fs.rmSync(SORTIE_WORKER, { recursive: true, force: true });
  fs.mkdirSync(SORTIE_WORKER, { recursive: true });
  for (const nom of fs.readdirSync(SOURCE)) {
    if (!nom.endsWith(".js")) continue;
    let texte = fs.readFileSync(path.join(SOURCE, nom), "utf8");
    if (nom === "index.js") {
      const morceaux = texte.split(IMPORT_CLOUDFLARE);
      if (morceaux.length !== 2) {
        echec(`serveur-multi/src/index.js doit contenir exactement une fois la ligne\n  ${IMPORT_CLOUDFLARE}\n` +
          "(le relais local la remplace par l'imitation du runtime). Adapter outils/construire.mjs.");
      }
      texte = morceaux.join(IMPORT_IMITATION);
    }
    if (texte.includes("cloudflare:")) {
      echec(`serveur-multi/src/${nom} importe un autre module de Cloudflare : à ajouter à runtime-cloudflare.js.`);
    }
    fs.writeFileSync(path.join(SORTIE_WORKER, nom), "// Copié par application/outils/construire.mjs : ne pas modifier.\n" + texte);
  }
  const wrangler = JSON.parse(sansCommentaires(fs.readFileSync(path.join(RACINE, "serveur-multi", "wrangler.jsonc"), "utf8")));
  fs.writeFileSync(path.join(SORTIE_WORKER, "vars.json"), JSON.stringify(wrangler.vars || {}, null, 2) + "\n");
}

function copierPage() {
  const page = process.env.BRUTUS_PAGE || path.join(RACINE, "build-web", "augustus.html");
  if (!fs.existsSync(page)) {
    echec(`${page} est absent. Construire d'abord la page : bash outils/build-web.sh`);
  }
  fs.mkdirSync(path.join(GENERE, "page"), { recursive: true });
  fs.copyFileSync(page, path.join(GENERE, "page", "index.html"));
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  construireWorker();
  if (!process.argv.includes("--sans-page")) copierPage();
  console.log("genere/ prêt" + (process.argv.includes("--sans-page") ? " (sans la page)" : ""));
}
