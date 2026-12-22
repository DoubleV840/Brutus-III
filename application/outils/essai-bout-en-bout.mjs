// Brutus III pour ordinateur : essai de bout en bout d'une partie « En local » entre deux instances de
// l'application sur cet ordinateur (profils « essai-hote » et « essai-invite », même dossier Caesar III).
//
//   cd application && node outils/construire.mjs && node outils/essai-bout-en-bout.mjs [dossier-du-jeu]
//   BRUTUS_EXECUTABLE="dist/mac-arm64/Brutus III.app/Contents/MacOS/Brutus III" node outils/essai-bout-en-bout.mjs
//
// L'hôte ouvre le menu Multijoueur, choisit « En local » et crée une partie Coop ; l'invité choisit « En local »,
// voit « Partie de <pseudo>, sur ce réseau » et clique dessus ; les deux se disent prêts et la partie avance
// chez les deux. Puis l'invité revient et rejoint une seconde partie avec le code court seul.
// Tout passe par les vrais clics dans le jeu ; les captures sont rangées dans genere/essai/.
// Ouvre des ports (relais local, découverte) : à lancer hors bac à sable.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(APP, "package.json"));
const { _electron } = require("playwright-core");
const PRINCIPAL = process.argv[1] === fileURLToPath(import.meta.url);
const JEU = path.resolve((PRINCIPAL && process.argv[2]) || process.env.BRUTUS_JEU || path.join(APP, "..", "jeu-original", "app", "jeu1"));
const CAPTURES = path.join(APP, "genere", "essai");
fs.mkdirSync(CAPTURES, { recursive: true });

const attendre = (ms) => new Promise((r) => setTimeout(r, ms));
let echecs = 0;
function verifier(condition, libelle) {
  console.log((condition ? "OK     " : "ÉCHEC  ") + libelle);
  if (!condition) echecs++;
}

const dossierProfil = (nom) =>
  path.join(os.homedir(), process.platform === "darwin" ? "Library/Application Support" : "AppData/Roaming", "Brutus III", "profils", nom);

function preparerProfil(nom) {
  const dossier = dossierProfil(nom);
  fs.rmSync(dossier, { recursive: true, force: true });
  fs.mkdirSync(path.join(dossier, "donnees"), { recursive: true });
  fs.writeFileSync(path.join(dossier, "reglages.json"), JSON.stringify({ dossierJeu: JEU }));
  // Pas de question sur le dossier des sauvegardes ni de vidéo d'introduction au premier lancement.
  fs.writeFileSync(path.join(dossier, "donnees", "augustus.ini"), "has_set_user_directories=1\nui_show_intro_video=0\n");
  return dossier;
}

async function lancer(nom) {
  preparerProfil(nom);
  // BRUTUS_EXECUTABLE : essayer l'application emballée (ex. « dist/mac-arm64/Brutus III.app/Contents/MacOS/Brutus III »).
  const emballee = process.env.BRUTUS_EXECUTABLE;
  const app = await _electron.launch({
    executablePath: emballee ? path.resolve(emballee) : require("electron"),
    args: emballee ? ["--profil=" + nom] : [APP, "--profil=" + nom], cwd: APP, env: { ...process.env },
  });
  app.process().stdout.on("data", (d) => { if (process.env.BRUTUS_JOURNAL) process.stdout.write(`[${nom}] ` + d); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 800 }).catch(() => {});
  page.on("pageerror", (e) => console.log(`[${nom}] erreur de la page :`, e.message));
  const capture = (etape) => page.screenshot({ path: path.join(CAPTURES, `${nom}-${etape}.png`) });
  return { nom, app, page, capture };
}

// Positions des boutons dans une fenêtre de 1280 × 800 (menu principal et fenêtre Multijoueur du jeu).
const ECRAN = {
  demarrer: [640, 600], multijoueur: [640, 334], pseudo: [570, 239], enLocal: [508, 205], carteLibre: [640, 386],
  carte: [376, 463], lancer: [932, 612], partieTrouvee: [640, 456], code: [600, 490], rejoindre: [803, 488], pret: [475, 584],
};

async function cliquer(i, nom, pause = 800) {
  await i.page.mouse.click(...ECRAN[nom]);
  await attendre(pause);
}

const etat = (i) => i.page.evaluate(() => {
  const e = multi.ls ? multi.ls.etat() : {};
  return { phase: e.phase, code: e.code, tick: e.tick, joueurs: (e.salon || []).length };
});

async function jusqua(f, ms = 20000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (await f()) return true;
    await attendre(250);
  }
  return false;
}

/** Du lancement jusqu'à la fenêtre Multijoueur, en « En local », avec ce pseudo. */
async function ouvrirEnLocal(i, pseudo) {
  await jusqua(() => i.page.evaluate(() => Module.running === true));
  await attendre(6000); // logo
  await cliquer(i, "demarrer", 3000);
  await cliquer(i, "multijoueur", 2000);
  await cliquer(i, "pseudo", 300);
  await i.page.keyboard.type(pseudo, { delay: 40 });
  await i.page.keyboard.press("Enter");
  await cliquer(i, "enLocal", 1500);
}

async function creerPartie(hote) {
  await cliquer(hote, "carteLibre", 2500);
  await cliquer(hote, "carte");
  await cliquer(hote, "lancer", 1000);
  return jusqua(async () => (await etat(hote)).phase === "salon");
}

async function partieQuiAvance(hote, invite) {
  await cliquer(hote, "pret");
  await cliquer(invite, "pret");
  const enJeu = await jusqua(async () => (await etat(hote)).phase === "jeu" && (await etat(invite)).phase === "jeu", 30000);
  verifier(enJeu, "les deux joueurs sont en jeu");
  const avant = [(await etat(hote)).tick, (await etat(invite)).tick];
  await attendre(4000);
  const apres = [(await etat(hote)).tick, (await etat(invite)).tick];
  verifier(apres[0] > avant[0] + 20 && apres[1] > avant[1] + 20, `la partie avance chez les deux (ticks ${avant} → ${apres})`);
}

async function scenarioPartieTrouvee() {
  console.log("— La partie de l'hôte trouvée sur le réseau");
  const hote = await lancer("essai-hote");
  const invite = await lancer("essai-invite");
  try {
    await Promise.all([ouvrirEnLocal(hote, "Aurelia"), ouvrirEnLocal(invite, "Brutus")]);
    await hote.capture("1-en-local");
    verifier(await creerPartie(hote), "l'hôte a créé sa partie sur son relais local");
    const { code } = await etat(hote);
    await attendre(2500); // annonce reçue
    await invite.capture("2-partie-trouvee");
    await cliquer(invite, "partieTrouvee", 1000);
    const dedans = await jusqua(async () => {
      const e = await etat(invite);
      return e.phase === "salon" && e.code === code && e.joueurs === 2;
    });
    verifier(dedans, "l'invité a rejoint en cliquant sur « Partie de Aurelia, sur ce réseau »");
    await invite.capture("3-salon");
    await partieQuiAvance(hote, invite);
    await invite.capture("4-en-jeu");
  } finally {
    await hote.app.close();
    await invite.app.close();
  }
}

async function scenarioCodeCourt() {
  console.log("— Rejoindre avec le code court seul");
  const hote = await lancer("essai-hote");
  const invite = await lancer("essai-invite");
  try {
    await Promise.all([ouvrirEnLocal(hote, "Aurelia"), ouvrirEnLocal(invite, "Brutus")]);
    verifier(await creerPartie(hote), "l'hôte a créé sa partie");
    const { code } = await etat(hote);
    const codeLocal = await hote.page.evaluate(() => JSON.parse(sessionStorage.getItem("brutus-reseau")).codeLocal);
    verifier(/^[A-Z0-9]{6}$/.test(codeLocal || ""), "code court affiché chez l'hôte : " + codeLocal);
    await hote.capture("5-code-court");
    await cliquer(invite, "code", 300);
    await invite.page.keyboard.type(codeLocal.toLowerCase(), { delay: 40 });
    await cliquer(invite, "rejoindre", 1000);
    const dedans = await jusqua(async () => {
      const e = await etat(invite);
      return e.phase === "salon" && e.code === code;
    });
    verifier(dedans, "l'invité a rejoint avec le code court");
    await invite.capture("6-salon-par-code");
    await partieQuiAvance(hote, invite);
  } finally {
    await hote.app.close();
    await invite.app.close();
  }
}

export { attendre, verifier, lancer, CAPTURES };

if (PRINCIPAL) {
  await scenarioPartieTrouvee();
  await scenarioCodeCourt();
  for (const nom of ["essai-hote", "essai-invite"]) fs.rmSync(dossierProfil(nom), { recursive: true, force: true });
  console.log(echecs ? `\n${echecs} échec(s). Captures : ${CAPTURES}` : `\nTout est vert. Captures : ${CAPTURES}`);
  process.exit(echecs ? 1 : 0);
}
