// Brutus III pour ordinateur : le processus principal d'Electron.
//
// Il ouvre la page du jeu (la même que sur le site, genere/page/index.html) à l'adresse brutus://jeu/, lui donne
// les fichiers du dossier Caesar III de l'ordinateur (brutus://jeu/jeu/…) et ceux du dossier de l'application
// (brutus://jeu/donnees/…), et fait pour elle ce qu'une page ne peut pas faire : choisir un dossier, écrire les
// sauvegardes, lancer le relais d'une partie « En local », annoncer et chercher les parties sur le réseau.
// Les fichiers de Caesar III ne quittent jamais l'ordinateur : rien ici ne les envoie nulle part.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, session, shell } from "electron";

import { ecrireDonnee, listerDonnees, supprimerDonnee } from "./donnees.js";
import { cheminSur, listerFichiers, trouverRacine } from "./dossier-jeu.js";
import { derniereVersion } from "./mise-a-jour.js";
import { envoyerRapportsEnAttente } from "./rapports-differes.js";
import { demarrerRelaisLocal } from "./relais/relais-local.js";
import { adresseParDefaut, codePourPort, trouverParCode } from "./reseau/code-local.js";
import { creerAnnonceur, creerEcouteur, identifiantAnnonce, libellePartie } from "./reseau/decouverte.js";

const ICI = path.dirname(fileURLToPath(import.meta.url));
const PAGE = path.join(ICI, "..", "genere", "page", "index.html");
const RELAIS_EN_LIGNE = "https://brutus-relais.brutus-iii-serveur-multi.workers.dev";
const ORIGINE = "brutus://jeu";
const MAC = process.platform === "darwin";
// BRUTUS_JOURNAL=1 : ce que fait « En local » s'écrit dans la sortie (pour chercher une panne).
const journal = process.env.BRUTUS_JOURNAL ? (...m) => console.log("[en local]", ...m) : () => {};

// --profil=<nom> : un dossier de données à part (deux instances sur le même ordinateur, pour les essais).
const profil = (process.argv.find((a) => a.startsWith("--profil=")) || "").slice("--profil=".length).replace(/[^\w-]/g, "");
if (profil) {
  app.setPath("userData", path.join(app.getPath("appData"), "Brutus III", "profils", profil));
} else if (!app.requestSingleInstanceLock()) {
  app.quit();
}

protocol.registerSchemesAsPrivileged([
  { scheme: "brutus", privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);
// La page (brutus://, contexte sûr) parle en ws:// et http:// au relais de l'hôte, sur le réseau local.
app.commandLine.appendSwitch("disable-features", "LocalNetworkAccessChecks,BlockInsecurePrivateNetworkRequests,PrivateNetworkAccessRespectPreflightResults");

const dossiers = () => {
  const base = app.getPath("userData");
  return {
    reglages: path.join(base, "reglages.json"),
    donnees: path.join(base, "donnees"),
    rapports: path.join(base, "rapports"),
  };
};

function lireReglages() {
  try {
    const r = JSON.parse(fs.readFileSync(dossiers().reglages, "utf8"));
    return r && typeof r === "object" ? r : {};
  } catch {
    return {};
  }
}

function ecrireReglages(r) {
  fs.mkdirSync(path.dirname(dossiers().reglages), { recursive: true });
  fs.writeFileSync(dossiers().reglages, JSON.stringify(r, null, 2));
}

/** Le dossier Caesar III retenu (celui qui contient C3.sg2), ou null s'il a disparu. */
function racineJeu() {
  const d = lireReglages().dossierJeu;
  return typeof d === "string" && d && trouverRacine(d, 0) ? d : null;
}

let fenetre = null;

async function choisirDossier() {
  const r = await dialog.showOpenDialog(fenetre, {
    title: "Montrer le dossier Caesar III",
    message: "Choisis le dossier où Caesar III est installé (celui qui contient C3.sg2).",
    buttonLabel: "Choisir ce dossier",
    properties: ["openDirectory", "treatPackageAsDirectory"],
  });
  if (r.canceled || !r.filePaths.length) return { ok: false, message: "" };
  const choisi = r.filePaths[0];
  // Un jeu emballé pour Mac (un .app) range les fichiers loin dedans : on cherche plus profond.
  const racine = trouverRacine(choisi, /\.app$/i.test(choisi) ? 8 : 3);
  if (!racine) {
    return { ok: false, message: "C3.sg2 est introuvable dans ce dossier. Montre le dossier d'installation de Caesar III." };
  }
  ecrireReglages({ ...lireReglages(), dossierJeu: racine });
  return { ok: true };
}

// --- brutus://jeu/ : la page, les fichiers du jeu, les données de l'application. Rien d'autre. ---
function introuvable() {
  return new Response("Introuvable.\n", { status: 404, headers: { "content-type": "text/plain; charset=utf-8" } });
}

async function servir(requete) {
  const url = new URL(requete.url);
  if (url.host !== "jeu" || (requete.method !== "GET" && requete.method !== "HEAD")) return introuvable();
  let chemin;
  try {
    chemin = decodeURIComponent(url.pathname);
  } catch {
    return introuvable();
  }
  if (chemin === "/" || chemin === "/index.html") {
    return net.fetch(pathToFileURL(PAGE).href);
  }
  let absolu = null;
  if (chemin.startsWith("/jeu/")) {
    const racine = racineJeu();
    absolu = racine && cheminSur(racine, chemin.slice("/jeu/".length));
  } else if (chemin.startsWith("/donnees/")) {
    absolu = cheminSur(dossiers().donnees, chemin.slice("/donnees/".length));
  }
  if (!absolu || !fs.existsSync(absolu) || !fs.statSync(absolu).isFile()) return introuvable();
  return net.fetch(pathToFileURL(absolu).href);
}

// --- « En local » ---
const local = { relais: null, demarrage: null, codeLocal: null, annonceur: null, ecouteur: null, id: identifiantAnnonce() };

// Le relais reste lancé tant que l'application est ouverte ; le code court est refait à chaque partie créée, avec
// le réseau du moment (l'ordinateur a pu changer de réseau entre deux parties).
async function heberger() {
  if (!local.demarrage) {
    local.demarrage = demarrerRelaisLocal({ vars: {}, dossierRapports: dossiers().rapports }).then((relais) => {
      local.relais = relais;
    });
    local.demarrage.catch(() => {
      local.demarrage = null;
    });
  }
  try {
    await local.demarrage;
    local.codeLocal = codePourPort(local.relais.port, { parDefaut: await adresseParDefaut() });
    journal("relais", local.relais.base, "code", local.codeLocal);
    return { base: local.relais.base, codeLocal: local.codeLocal };
  } catch (e) {
    console.error("[relais local]", e);
    return { erreur: "Le relais de cette partie n'a pas pu démarrer." };
  }
}

const VERSION_PROTOCOLE = await import(pathToFileURL(path.join(ICI, "..", "genere", "serveur-multi", "protocole.js")).href)
  .then((m) => m.VERSION_PROTOCOLE);

function annoncer(p) {
  journal("annonce", local.relais ? "" : "(pas de relais)", JSON.stringify(p));
  if (!local.relais) return;
  const valide = p && typeof p === "object" && typeof p.code === "string";
  local.relais.definirPartie(valide ? { code: p.code, pseudo: String(p.pseudo || ""), codeLocal: local.codeLocal } : null);
  if (!local.annonceur) local.annonceur = creerAnnonceur();
  local.annonceur.annoncer(valide ? {
    id: local.id, pseudo: String(p.pseudo || ""), code: p.code, codeLocal: local.codeLocal, port: local.relais.port,
    info: String(p.info || ""), joueurs: Number(p.joueurs) || 1, places: Number(p.places) || 2, protocole: VERSION_PROTOCOLE,
  } : null);
}

function chercher(oui) {
  journal("recherche", oui, local.ecouteur ? "(déjà)" : "");
  if (!oui) {
    local.ecouteur?.arreter();
    local.ecouteur = null;
    return;
  }
  if (local.ecouteur) return;
  local.ecouteur = creerEcouteur({
    surChangement(parties) {
      const liste = parties.filter((p) => p.id !== local.id).map((p) => ({
        libelle: libellePartie(p), base: `ws://${p.adresse}:${p.port}`, code: p.code, codeLocal: p.codeLocal,
      }));
      journal("parties", JSON.stringify(liste));
      fenetre?.webContents.send("local:parties", liste);
    },
  });
}

function toutArreter() {
  local.annonceur?.arreter();
  local.ecouteur?.arreter();
  local.relais?.arreter();
  local.annonceur = local.ecouteur = local.relais = null;
}

// --- Ce que la page demande (preload.cjs) ---
function brancherIpc() {
  // (new URL("brutus://jeu/").origin vaut "null" dans Node : on compare le début de l'adresse.)
  const depuisLaPage = (ev) => !!ev.senderFrame && ev.senderFrame.url.startsWith(ORIGINE + "/");
  const gerer = (canal, f) => ipcMain.handle(canal, (ev, ...args) => {
    if (!depuisLaPage(ev)) throw new Error("refusé");
    return f(...args);
  });
  ipcMain.on("app:info", (ev) => {
    ev.returnValue = { version: app.getVersion(), plateforme: process.platform };
  });
  gerer("jeu:etat", () => {
    const racine = racineJeu();
    return racine ? { dossier: racine, fichiers: listerFichiers(racine) } : { dossier: null, fichiers: null };
  });
  gerer("jeu:choisir", () => choisirDossier());
  gerer("donnees:liste", () => listerDonnees(dossiers().donnees));
  gerer("donnees:ecrire", (chemin, octets) => ecrireDonnee(dossiers().donnees, chemin, Buffer.from(octets)));
  gerer("donnees:supprimer", (chemin) => supprimerDonnee(dossiers().donnees, chemin));
  gerer("local:heberger", () => heberger());
  gerer("local:annoncer", (p) => annoncer(p));
  gerer("local:chercher", (oui) => chercher(!!oui));
  gerer("local:trouver", (code) => trouverParCode(String(code || "")));
  gerer("lien:ouvrir", (url) => {
    if (typeof url === "string" && url.startsWith("https://")) shell.openExternal(url);
  });
}

function menu() {
  if (!MAC) {
    Menu.setApplicationMenu(null); // Windows : pas de barre de menu (la touche Alt sert au jeu)
    return;
  }
  const ouvrir = (d) => {
    fs.mkdirSync(d, { recursive: true });
    shell.openPath(d);
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { role: "appMenu", label: "Brutus III" },
    {
      label: "Fichier",
      submenu: [
        {
          label: "Changer de dossier Caesar III…",
          click: async () => {
            if ((await choisirDossier()).ok) fenetre?.reload();
          },
        },
        { type: "separator" },
        { label: "Ouvrir le dossier des sauvegardes", click: () => ouvrir(dossiers().donnees) },
        { label: "Ouvrir le dossier des rapports", click: () => ouvrir(dossiers().rapports) },
      ],
    },
    { role: "editMenu", label: "Édition" },
    { label: "Présentation", submenu: [{ role: "togglefullscreen", label: "Plein écran" }] },
    { role: "windowMenu", label: "Fenêtre" },
  ]));
}

function ouvrirFenetre() {
  fenetre = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 640,
    minHeight: 480,
    title: "Brutus III",
    backgroundColor: "#000000",
    autoHideMenuBar: !MAC,
    webPreferences: {
      preload: path.join(ICI, "preload.cjs"),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      allowRunningInsecureContent: true,
      backgroundThrottling: false,
    },
  });
  const wc = fenetre.webContents;
  wc.setWindowOpenHandler(({ url }) => {
    if (url.startsWith("https://")) shell.openExternal(url);
    return { action: "deny" };
  });
  wc.on("will-navigate", (ev, url) => {
    if (!url.startsWith(ORIGINE + "/")) {
      ev.preventDefault();
      if (url.startsWith("https://")) shell.openExternal(url);
    }
  });
  wc.once("did-finish-load", () => {
    derniereVersion({ versionActuelle: app.getVersion() }).then((v) => {
      if (v && fenetre) wc.send("mise-a-jour", v);
    });
  });
  fenetre.on("closed", () => {
    fenetre = null;
  });
  fenetre.loadURL(ORIGINE + "/");
}

app.on("second-instance", () => {
  if (fenetre) {
    if (fenetre.isMinimized()) fenetre.restore();
    fenetre.focus();
  }
});

app.whenReady().then(() => {
  // La page n'a besoin que du plein écran et du verrouillage du pointeur.
  const permises = new Set(["fullscreen", "pointerLock", "local-network-access", "local-network", "loopback-network"]);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, rappel) => rappel(permises.has(permission)));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permises.has(permission));
  protocol.handle("brutus", servir);
  brancherIpc();
  menu();
  ouvrirFenetre();
  // Les rapports de parties « En local » gardés faute d'internet partent quand c'est possible.
  envoyerRapportsEnAttente({ dossier: dossiers().rapports, url: RELAIS_EN_LIGNE + "/rapport" }).catch(() => {});
});

app.on("window-all-closed", () => app.quit());
app.on("will-quit", toutArreter);
