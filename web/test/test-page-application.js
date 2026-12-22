// Test sans navigateur de build-web/augustus.html dans l'application pour ordinateur (chantier 4) : la page reçoit
// window.brutusApp (faux ici) et doit lire le jeu dans le dossier de l'ordinateur, sans IndexedDB, puis envoyer
// les sauvegardes au dossier de l'application. Même faux DOM que test-page.js.
//   bash outils/build-web.sh && cd web/test && node test-page-application.js
'use strict';
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const html = fs.readFileSync(process.env.BRUTUS_PAGE || path.join(__dirname, '..', '..', 'build-web', 'augustus.html'), 'utf8');
const scripts = [];
const re = /<script[^>]*>([\s\S]*?)<\/script>/g;
let m;
while ((m = re.exec(html))) scripts.push(m[1]);

let failures = 0;
function check(cond, label) {
  console.log((cond ? 'OK     ' : 'ÉCHEC  ') + label);
  if (!cond) failures++;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function until(fn, label, ms = 20000) {
  const t = Date.now();
  while (Date.now() - t < ms) {
    if (fn()) return true;
    await sleep(20);
  }
  check(false, 'délai dépassé : ' + label);
  return false;
}

function element(id) {
  const listeners = {};
  return {
    id, style: {}, innerHTML: '', value: '', webkitdirectory: true,
    classList: { add() {}, remove() {} },
    addEventListener(t, f) { listeners[t] = f; },
    removeEventListener() {},
    removeAttribute() {}, setAttribute() {},
    click() { if (listeners.click) listeners.click(); }, focus() {}, blur() {},
    getContext() { return null; },
    getBoundingClientRect() { return { left: 0, top: 0, width: 800, height: 600 }; },
    listeners,
  };
}

function fauxApp({ dossier = '/Users/x/Caesar3', jeu = {}, donnees = {} } = {}) {
  const f = { ecrits: [], supprimes: [], choisir: 0, liens: [], miseAJour: null };
  const contenus = {};
  for (const [c, t] of Object.entries(jeu)) contenus['brutus://jeu/jeu/' + encodeURI(c)] = t;
  for (const [c, t] of Object.entries(donnees)) contenus['brutus://jeu/donnees/' + encodeURI(c)] = t;
  f.app = {
    version: '0.1.0',
    plateforme: 'darwin',
    jeu: {
      etat: async () => (dossier ? { dossier, fichiers: Object.keys(jeu) } : { dossier: null, fichiers: null }),
      choisir: async () => { f.choisir++; return { ok: false, message: '' }; },
      url: (c) => 'brutus://jeu/jeu/' + encodeURI(c),
    },
    donnees: {
      liste: async () => Object.keys(donnees),
      url: (c) => 'brutus://jeu/donnees/' + encodeURI(c),
      ecrire: async (c, octets) => { f.ecrits.push([c, Buffer.from(octets).toString()]); },
      supprimer: async (c) => { f.supprimes.push(c); },
    },
    local: { chercher() {}, surParties() {}, heberger: async () => ({}), annoncer() {}, trouver: async () => ({}) },
    surMiseAJour: (cb) => { f.miseAJour = cb; },
    ouvrirLien: (url) => f.liens.push(url),
  };
  f.fetch = async (url) => {
    if (!(url in contenus)) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(contenus[url]).buffer };
  };
  return f;
}

function loadPage(f, search = '') {
  const elements = {};
  const errors = [];
  const document = {
    getElementById(id) { return (elements[id] = elements[id] || element(id)); },
    addEventListener() {}, removeEventListener() {},
    querySelector() { return null; },
    createElement(t) { return element(t); },
    currentScript: { src: 'brutus://jeu/index.html' },
    visibilityState: 'visible',
  };
  let idbOuverte = false;
  const ctx = {
    document, navigator: { userAgent: 'node-test' }, location: { href: 'brutus://jeu/index.html', search, hostname: 'jeu' },
    // IndexedDB présente mais interdite : l'application ne doit pas y mettre le jeu.
    indexedDB: { open() { idbOuverte = true; throw new Error('IndexedDB ne doit pas servir dans l\'application'); } },
    console, setTimeout, clearTimeout, setInterval, clearInterval,
    TextDecoder, TextEncoder, WebAssembly, performance, URL, URLSearchParams, Blob, atob, btoa, queueMicrotask,
    fetch: (url, o) => (String(url).startsWith('brutus://') ? f.fetch(String(url), o) : fetch(url, o)),
    requestAnimationFrame: (cb) => setTimeout(cb, 16),
    FileReader: function FileReader() {},
    addEventListener() {}, removeEventListener() {},
    brutusApp: f.app,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.globalThis = ctx;
  vm.createContext(ctx);
  for (const s of scripts) {
    try {
      vm.runInContext(s, ctx);
    } catch (e) {
      errors.push(e);
    }
  }
  const Module = vm.runInContext('Module', ctx);
  Module.calls = [];
  Module.callMain = (args) => Module.calls.push(args);
  ctx.onerror = null;
  return { ctx, Module, elements, errors, FS: () => vm.runInContext('FS', ctx), idb: () => idbOuverte };
}

const shown = (p, id) => p.elements[id] && p.elements[id].style.display === 'block';
const exists = (p, f) => { try { p.FS().stat(f); return true; } catch (e) { return false; } };

(async () => {
  // 1. Dossier mémorisé : le jeu est lu dans le dossier et démarre tout seul, sans IndexedDB.
  const f = fauxApp({
    jeu: { 'C3.sg2': 'sg2', 'c3.eng': 'eng', 'Readme.txt': 'x', 'c3.exe': 'x', 'wavs/Rome Forum.WAV': 'wav' },
    donnees: { 'Rome.sav': 'partie' },
  });
  let p = loadPage(f);
  check(p.errors.length === 0, 'scripts exécutés sans erreur ' + p.errors.map(String).join(' | '));
  await until(() => p.Module.calls.length === 1, 'démarrage du jeu lu dans le dossier');
  check(JSON.stringify(p.Module.calls[0]) === '["/C3"]', 'callMain(["/C3"])');
  check(!p.idb(), 'aucune base IndexedDB ouverte');
  check(exists(p, '/C3/C3.sg2') && exists(p, '/C3/wavs/Rome Forum.WAV'), 'fichiers du jeu dans /C3 (espaces compris)');
  check(!exists(p, '/C3/Readme.txt') && !exists(p, '/C3/c3.exe'), 'fichiers inutiles ignorés');
  check(exists(p, '/C3/Rome.sav'), 'sauvegarde de l\'application relue');

  // 2. Le moteur écrit une sauvegarde : elle part dans le dossier de l'application.
  p.Module.running = true;
  p.FS().writeFile('/C3/Nouvelle.sav', 'neuve');
  p.Module.syncFS();
  await until(() => f.ecrits.some((e) => e[0] === 'Nouvelle.sav'), 'sauvegarde envoyée');
  check(f.ecrits.length === 1 && f.ecrits[0][1] === 'neuve', 'seule la nouvelle sauvegarde est envoyée');
  await until(() => !p.Module.syncingFS, 'fin de l\'enregistrement');

  // 3. Avis de nouvelle version.
  check(typeof f.miseAJour === 'function', 'la page écoute les avis de mise à jour');
  f.miseAJour({ version: '0.2.0', url: 'https://github.com/DoubleV840/Brutus-III/releases/tag/application-v0.2.0' });
  check(shown(p, 'miseAJour') && /0\.2\.0/.test(p.elements.miseAJourTexte.innerHTML), 'bandeau de nouvelle version affiché');
  p.elements.miseAJourLien.listeners.click({ preventDefault() {} });
  check(f.liens.length === 1 && /application-v0\.2\.0/.test(f.liens[0]), 'le lien s\'ouvre dans le navigateur de l\'ordinateur');

  // 4. Aucun dossier mémorisé : écran « Montrer mon dossier Caesar III », qui ouvre le sélecteur de l'application.
  const sans = fauxApp({ dossier: null });
  p = loadPage(sans);
  await until(() => shown(p, 'chooseFolder'), 'écran de choix du dossier');
  check(/dossier Caesar III/.test(p.elements.chooseButton.value), 'bouton « Montrer mon dossier Caesar III »');
  p.elements.chooseButton.listeners.click();
  await until(() => sans.choisir === 1, 'sélecteur de dossier de l\'application ouvert');
  check(p.Module.calls.length === 0, 'le jeu ne démarre pas sans dossier');

  // 5. « Quitter » dans le jeu : retour à l'accueil, sans « Tout effacer » (rien n'est stocké dans un navigateur).
  p = loadPage(fauxApp({ jeu: { 'C3.sg2': 'sg2' } }), '?accueil');
  await until(() => shown(p, 'startOptions'), 'accueil (?accueil)');
  check(p.elements.toutEffacer.style.display === 'none', '« Tout effacer » masqué dans l\'application');

  console.log(failures ? `\n${failures} échec(s)` : '\nTout est vert.');
  process.exit(failures ? 1 : 0);
})();
