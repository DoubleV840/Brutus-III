// Brutus III pour ordinateur : garde-fou avant de distribuer un paquet (règle 1 de PLAN.md). Échoue si dist/
// contient un fichier de Caesar III : à plat, dans un app.asar ou dans une archive .zip. Vérifie aussi la page
// embarquée avec le garde-fou de publication du site (outils/verifier-publication.sh).
//
//   node outils/verifier-paquet.mjs [dist]        (lancé par npm run emballer:mac / emballer:win)
//
// L'installateur Windows (.exe NSIS) ne se lit pas ici : son contenu est celui de dist/win-unpacked, vérifié.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listPackage, statFile } from "@electron/asar";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
// Mêmes motifs que .gitignore et outils/verifier-publication.sh (sans .exe ni .dll : Electron en a besoin).
const EXTENSIONS = new Set(["sg2", "555", "smk", "eng", "emp", "map", "wav", "mp3", "sav", "svx", "inf", "bik", "avi", "mpg"]);

// Dans un app.asar : notre code et la page, rien d'autre (une capture d'écran du jeu, par exemple, est refusée).
const ADMIS_ASAR = /\.(js|cjs|mjs|json|html|md)$|(^|[\\/])(LICENSE|LICENCE)[^\\/]*$/i;

function interdit(chemin) {
  const morceaux = chemin.split(/[\\/]+/).filter(Boolean);
  if (morceaux.some((m) => m.toLowerCase() === "jeu-original")) return true;
  const nom = (morceaux[morceaux.length - 1] || "").toLowerCase();
  const point = nom.lastIndexOf(".");
  return point > 0 && EXTENSIONS.has(nom.slice(point + 1));
}

function fichiers(dossier) {
  const liste = [];
  (function parcourir(d) {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const complet = path.join(d, e.name);
      if (e.isDirectory()) parcourir(complet);
      else liste.push(complet);
    }
  })(dossier);
  return liste;
}

function estFichierAsar(archive, dedans) {
  try {
    return !statFile(archive, dedans.replace(/^[\\/]/, ""), false).files;
  } catch {
    return true;
  }
}

/** Liste des problèmes trouvés dans `dist` (vide si tout va bien). */
export async function problemesPaquet(dist) {
  if (!fs.existsSync(dist)) return ["dist/ introuvable : rien à vérifier."];
  const problemes = [];
  for (const f of fichiers(dist)) {
    const relatif = path.relative(dist, f);
    if (interdit(relatif)) problemes.push(`fichier du jeu : ${relatif}`);
    if (f.endsWith(".asar")) {
      for (const dedans of listPackage(f)) {
        if (interdit(dedans)) problemes.push(`fichier du jeu dans ${relatif} : ${dedans}`);
        else if (estFichierAsar(f, dedans) && !ADMIS_ASAR.test(dedans)) problemes.push(`fichier non prévu dans ${relatif} : ${dedans}`);
      }
    } else if (f.endsWith(".zip")) {
      let noms;
      try {
        noms = execFileSync("unzip", ["-Z1", f], { encoding: "utf8", maxBuffer: 64 << 20 }).split("\n");
      } catch {
        problemes.push(`archive illisible (unzip) : ${relatif}`);
        continue;
      }
      for (const n of noms) if (n && interdit(n)) problemes.push(`fichier du jeu dans ${relatif} : ${n}`);
    }
  }
  return problemes;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const dist = path.resolve(process.argv[2] || path.join(APP, "dist"));
  const problemes = await problemesPaquet(dist);
  for (const p of problemes) console.error("ERREUR : " + p);
  let pageOk = true;
  if (process.platform !== "win32") {
    try {
      execFileSync("bash", [path.join(APP, "..", "outils", "verifier-publication.sh"), path.join(APP, "genere", "page")], { stdio: "inherit" });
    } catch {
      pageOk = false;
    }
  }
  if (problemes.length || !pageOk) {
    console.error("Paquet refusé : il ne doit contenir aucun fichier de Caesar III.");
    process.exit(1);
  }
  console.log(`OK : aucun fichier de Caesar III dans ${dist}`);
}
