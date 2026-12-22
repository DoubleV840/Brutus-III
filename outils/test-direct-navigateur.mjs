// Brutus III, chantier 2 : la connexion directe (WebRTC) s'ouvre-t-elle VRAIMENT entre deux navigateurs ?
//
// Démarre le relais en local (workerd, rien chez Cloudflare), sert une page minimale en http://127.0.0.1 avec
// web/lockstep.js et le faux moteur des tests, ouvre deux onglets de Chromium sans écran : l'un crée un salon,
// l'autre le rejoint, puis ils jouent 30 s à 100 % en s'envoyant des commandes au hasard.
// RÉSULTAT : OK si les deux voient le chemin « direct », que les états sont identiques et que 200 groupes au
// moins ont été joués. Aucun serveur STUN : sur une même machine, les adresses locales suffisent.
//
// Sorties : 0 = OK, 1 = échec, 2 = playwright-core ou Chromium introuvable (rien n'est installé tout seul).
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const racine = path.resolve(import.meta.dirname, "..");
const require = createRequire(import.meta.url);
const DUREE_MS = Number(process.env.BRUTUS_DUREE_MS || 30000);

// --------------------------------------------------------------- playwright-core (cache npx, pas d'installation)
function trouverPlaywright() {
  const npx = path.join(os.homedir(), ".npm", "_npx");
  const candidats = [];
  try {
    for (const d of fs.readdirSync(npx)) candidats.push(path.join(npx, d, "node_modules", "playwright-core"));
  } catch { /* pas de cache npx */ }
  for (const c of candidats) {
    if (fs.existsSync(path.join(c, "package.json"))) return c;
  }
  return null;
}

const dossierPw = trouverPlaywright();
if (!dossierPw) {
  console.log("playwright-core introuvable dans ~/.npm/_npx : lancer une fois « npx playwright-core --version ».");
  process.exit(2);
}
const { chromium } = require(dossierPw);

// --------------------------------------------------------------- page de test
const source = fs.readFileSync(path.join(racine, "web", "test", "reseau-simule.js"), "utf8");
const fnv = source.match(/^function fnv\(h, v\) \{[\s\S]*?^\}$/m)[0];
const { fauxMoteur } = require(path.join(racine, "web", "test", "reseau-simule.js"));
const page = `<!DOCTYPE html><meta charset="utf-8"><title>Brutus III : essai direct</title>
<script src="/lockstep.js"></script>
<script>
${fnv}
var fauxMoteur = ${fauxMoteur.toString()};
window.essai = {
  demarrer: function (base, role, code) {
    var moteur = fauxMoteur(role === "hote" ? 0 : 1);
    var valeur = null;
    var lock = BrutusLockstep.creerLockstep({
      moteur: moteur,
      transport: BrutusLockstep.transportWebSocket(),
      stockage: { lire: function () { return valeur; }, ecrire: function (x) { valeur = x; }, effacer: function () { valeur = null; } },
      base: base,
      joueurs: 2,
      pomperSurMessage: true,
      canalDirect: BrutusLockstep.canalWebRTC({ iceServers: [] }),
      journal: function (m) { console.log("[lockstep] " + m); },
    });
    window.lock = lock;
    window.moteur = moteur;
    if (role === "hote") lock.creer(2, "Coop", "Hote");
    else lock.rejoindre(code, "Invite");
    setInterval(function () {
      if (lock.etat().actif && Math.random() < 0.05) moteur.commande(Math.floor(Math.random() * 1e9));
      lock.pomper();
    }, 10);
  },
  etat: function () {
    var e = window.lock.etat();
    var h = {};
    window.moteur._m.historique.forEach(function (v, k) { h[k] = v; });
    return { code: window.lock.interne.code, connecte: window.lock.interne.connecte, actif: e.actif, phase: e.phase,
      chemins: e.chemins, ticks: window.moteur._m.ticksJoues, historique: h, divergences: window.lock.stats.divergences || 0 };
  },
};
</script>`;

const serveur = http.createServer((req, res) => {
  if (req.url === "/lockstep.js") {
    res.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
    res.end(fs.readFileSync(path.join(racine, "web", "lockstep.js")));
  } else {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(page);
  }
});
await new Promise((ok) => serveur.listen(0, "127.0.0.1", ok));
const adresse = `http://127.0.0.1:${serveur.address().port}/`;

// --------------------------------------------------------------- essai
const { demarrerRelais } = await import(path.join(racine, "serveur-multi", "client", "serveur-local.mjs"));
const relais = await demarrerRelais();
const base = String(relais.base).replace(/\/+$/, "");
let navigateur;
let code = 1;
const journalGlobal = [];
const attendre = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function jusqua(page, test, ms, quoi) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    const e = await page.evaluate(() => window.essai.etat());
    if (test(e)) return e;
    await attendre(100);
  }
  throw new Error(quoi + " : rien après " + ms / 1000 + " s");
}
try {
  try {
    navigateur = await chromium.launch({ headless: true });
  } catch (e) {
    console.log("Chromium introuvable pour playwright-core : lancer une fois « npx playwright-core install chromium-headless-shell ».");
    code = 2;
    throw e;
  }
  const journal = journalGlobal;
  const pages = [];
  for (const role of ["hote", "invite"]) {
    const ctx = await navigateur.newContext();
    const p = await ctx.newPage();
    p.on("console", (m) => journal.push(role + " " + m.text()));
    await p.goto(adresse);
    pages.push(p);
  }
  const [hote, invite] = pages;
  await hote.evaluate((b) => window.essai.demarrer(b, "hote"), base);
  const { code: salon } = await jusqua(hote, (e) => !!e.code, 20000, "salon");
  await invite.evaluate(([b, c]) => window.essai.demarrer(b, "invite", c), [base, salon]);
  await jusqua(invite, (e) => e.connecte, 20000, "arrivée de l'invité");
  await hote.evaluate(() => window.lock.pret(true));
  await invite.evaluate(() => window.lock.pret(true));
  await jusqua(hote, (e) => e.actif, 30000, "début de partie");
  await jusqua(invite, (e) => e.actif, 30000, "début de partie (invité)");
  const t0 = Date.now();
  await attendre(DUREE_MS);
  const [eh, ei] = [await hote.evaluate(() => window.essai.etat()), await invite.evaluate(() => window.essai.etat())];
  const communs = Object.keys(eh.historique).filter((k) => k in ei.historique).map(Number).sort((a, b) => a - b).slice(-50);
  const identiques = communs.length > 0 && communs.every((k) => eh.historique[k] === ei.historique[k]);
  const groupes = Math.min(eh.ticks, ei.ticks) / 5;
  const cheminH = eh.chemins && eh.chemins[1];
  const cheminI = ei.chemins && ei.chemins[0];
  console.log(`Après ${Math.round((Date.now() - t0) / 1000)} s : chemins hôte→invité « ${cheminH} », invité→hôte « ${cheminI} » ; ` +
    `groupes joués ${groupes} ; états comparés ${communs.length}, identiques : ${identiques ? "oui" : "NON"} ; ` +
    `divergences ${eh.divergences}.`);
  for (const l of journal.filter((l) => /directe|divergence|erreur/i.test(l))) console.log("  " + l);
  const ok = cheminH === "direct" && cheminI === "direct" && identiques && groupes >= 200 && !eh.divergences;
  console.log(ok ? "RÉSULTAT : OK" : "RÉSULTAT : ÉCHEC");
  code = ok ? 0 : 1;
} catch (e) {
  if (code !== 2) {
    for (const l of journalGlobal.slice(-15)) console.log("  " + l);
    console.log("RÉSULTAT : ÉCHEC (" + (e && e.message) + ")");
    code = 1;
  }
} finally {
  if (navigateur) await navigateur.close().catch(() => {});
  await relais.arreter().catch(() => {});
  serveur.close();
}
process.exit(code);
