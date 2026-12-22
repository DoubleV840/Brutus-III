// Tests de web/application.js : la partie de la page propre à l'application pour ordinateur (chantier 4).
//   cd web/test && node --test test-application.js
'use strict';
const { describe, test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const BA = require(path.join(__dirname, '..', 'application.js'));

// ---- faux système de fichiers (le sous-ensemble de FS d'Emscripten utilisé)
function fauxFS() {
  const fichiers = new Map();
  const dossiers = new Set(['/']);
  let horloge = 1000;
  const parent = (p) => p.slice(0, p.lastIndexOf('/')) || '/';
  return {
    fichiers,
    mkdir(p) {
      if (dossiers.has(p) || fichiers.has(p)) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      if (!dossiers.has(parent(p))) throw new Error('ENOENT ' + p);
      dossiers.add(p);
    },
    writeFile(p, d) {
      if (!dossiers.has(parent(p))) throw new Error('ENOENT ' + p);
      fichiers.set(p, { d: typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d), m: ++horloge });
    },
    readFile(p) {
      if (!fichiers.has(p)) throw new Error('ENOENT ' + p);
      return fichiers.get(p).d;
    },
    unlink(p) { fichiers.delete(p); },
    readdir(p) {
      const noms = new Set(['.', '..']);
      for (const c of [...fichiers.keys(), ...dossiers]) {
        if (c !== p && parent(c) === p) noms.add(c.slice(p.length + 1));
      }
      return [...noms];
    },
    stat(p) {
      if (dossiers.has(p)) return { mode: 0o40755, mtime: new Date(0) };
      if (fichiers.has(p)) return { mode: 0o100644, mtime: new Date(fichiers.get(p).m) };
      throw new Error('ENOENT ' + p);
    },
    isDir(mode) { return (mode & 0o170000) === 0o40000; },
  };
}

const texte = (fs, p) => new TextDecoder().decode(fs.readFile(p));
const utile = (chemin) => !/\.(exe|txt)$/i.test(chemin) || /c3_model\.txt$/i.test(chemin);

function fauxApp({ dossier = '/Users/x/Caesar3', jeu = {}, donnees = {}, echec = null } = {}) {
  const ecrits = [];
  const supprimes = [];
  const contenus = {};
  for (const [c, t] of Object.entries(jeu)) contenus['brutus://jeu/jeu/' + c] = t;
  for (const [c, t] of Object.entries(donnees)) contenus['brutus://jeu/donnees/' + c] = t;
  const app = {
    jeu: {
      etat: async () => (dossier ? { dossier, fichiers: Object.keys(jeu) } : { dossier: null, fichiers: null }),
      url: (c) => 'brutus://jeu/jeu/' + c,
    },
    donnees: {
      liste: async () => Object.keys(donnees),
      url: (c) => 'brutus://jeu/donnees/' + c,
      ecrire: async (c, octets) => { ecrits.push([c, new TextDecoder().decode(octets)]); },
      supprimer: async (c) => { supprimes.push(c); },
    },
  };
  const fetch = async (url) => {
    if (echec && url.endsWith(echec)) throw new Error('lecture refusée');
    if (!(url in contenus)) return { ok: false, status: 404 };
    return { ok: true, status: 200, arrayBuffer: async () => new TextEncoder().encode(contenus[url]).buffer };
  };
  return { app, fetch, ecrits, supprimes };
}

async function chargerAvec(options) {
  const FS = fauxFS();
  FS.mkdir('/C3');
  const f = fauxApp(options);
  const progres = [];
  const fichiers = BA.creerFichiers({ FS, racine: '/C3', app: f.app, fetch: f.fetch, utile, surProgres: (a, b) => progres.push([a, b]) });
  const r = await fichiers.charger();
  return { FS, f, fichiers, r, progres };
}

describe('fichiers du jeu lus dans le dossier Caesar III', () => {
  test('charger : fichiers utiles du dossier, puis les données de l\'application par-dessus', async () => {
    const { FS, r, progres } = await chargerAvec({
      jeu: { 'C3.sg2': 'sg2', 'c3.eng': 'eng', 'Readme.txt': 'x', 'c3.exe': 'x', 'wavs/Rome.WAV': 'wav', 'c3_model.txt': 'm' },
      donnees: { 'Rome.sav': 'partie', 'c3.eng': 'eng réécrit' },
    });
    assert.deepEqual(r, { ok: true });
    assert.equal(texte(FS, '/C3/C3.sg2'), 'sg2');
    assert.equal(texte(FS, '/C3/wavs/Rome.WAV'), 'wav');
    assert.equal(texte(FS, '/C3/c3_model.txt'), 'm');
    assert.ok(!FS.fichiers.has('/C3/Readme.txt') && !FS.fichiers.has('/C3/c3.exe'), 'fichiers inutiles ignorés');
    assert.equal(texte(FS, '/C3/Rome.sav'), 'partie');
    assert.equal(texte(FS, '/C3/c3.eng'), 'eng réécrit', 'la donnée gagne sur le fichier du jeu');
    assert.deepEqual(progres[progres.length - 1], [6, 6]);
  });

  test('charger : aucun dossier mémorisé → écran de choix ; dossier sans C3.sg2 → message', async () => {
    assert.deepEqual((await chargerAvec({ dossier: null })).r, { ok: false, message: '' });
    const sans = await chargerAvec({ jeu: { 'c3.eng': 'eng' } });
    assert.equal(sans.r.ok, false);
    assert.match(sans.r.message, /C3\.sg2 est introuvable/);
  });

  test('charger : fichier illisible → message clair', async () => {
    const { r } = await chargerAvec({ jeu: { 'C3.sg2': 'sg2', 'wavs/a.wav': 'w' }, echec: 'wavs/a.wav' });
    assert.equal(r.ok, false);
    assert.match(r.message, /wavs\/a\.wav/);
  });

  test('persister : nouveau fichier et fichier du jeu réécrit envoyés une fois, fichier intact jamais, disparu supprimé', async () => {
    const { FS, f, fichiers } = await chargerAvec({ jeu: { 'C3.sg2': 'sg2', 'Caesar3.ini': 'a' }, donnees: { 'vieux.sav': 'v' } });
    await fichiers.persister();
    assert.deepEqual(f.ecrits, [], 'rien à envoyer juste après le chargement');
    FS.writeFile('/C3/Rome.sav', 'partie 1');
    FS.writeFile('/C3/Caesar3.ini', 'b');
    FS.mkdir('/C3/sous');
    FS.writeFile('/C3/sous/x.svx', 'y');
    FS.unlink('/C3/vieux.sav');
    await fichiers.persister();
    assert.deepEqual(f.ecrits.sort(), [['Caesar3.ini', 'b'], ['Rome.sav', 'partie 1'], ['sous/x.svx', 'y']]);
    assert.deepEqual(f.supprimes, ['vieux.sav']);
    await fichiers.persister();
    assert.equal(f.ecrits.length, 3, 'rien renvoyé');
    assert.deepEqual(f.supprimes, ['vieux.sav'], 'rien resupprimé');
    FS.writeFile('/C3/Rome.sav', 'partie 2');
    await fichiers.persister();
    assert.deepEqual(f.ecrits[3], ['Rome.sav', 'partie 2']);
  });

  test('persister : deux appels rapprochés, la seconde écriture n\'est pas perdue', async () => {
    const { FS, f, fichiers } = await chargerAvec({ jeu: { 'C3.sg2': 'sg2' } });
    FS.writeFile('/C3/a.sav', '1');
    const p1 = fichiers.persister();
    FS.writeFile('/C3/b.sav', '2');
    const p2 = fichiers.persister();
    await Promise.all([p1, p2]);
    assert.deepEqual(f.ecrits.map((e) => e[0]).sort(), ['a.sav', 'b.sav']);
  });
});

// ---- multijoueur « En local »
function stockage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k), m };
}

function fauxLocal() {
  const appels = [];
  let surParties = null;
  const local = {
    chercher: (oui) => appels.push(['chercher', oui]),
    surParties: (cb) => { surParties = cb; },
    heberger: async () => { appels.push(['heberger']); return { base: 'ws://127.0.0.1:47800', codeLocal: 'GHJKMN' }; },
    annoncer: (p) => appels.push(['annoncer', p]),
    trouver: async (code) => (code === 'GHJKMN' ? { base: 'ws://192.168.1.23:47800', code: 'ABCDEF', codeLocal: 'GHJKMN' }
      : { erreur: 'Aucune partie avec ce code sur ce réseau.' }),
  };
  return { local, appels, pousser: (l) => surParties(l) };
}

function creerLocal(f, session = stockage(), durable = stockage()) {
  const c = [];
  const l = BA.creerLocal({ app: { local: f.local }, appelerC: (...a) => c.push(a), session, durable });
  return { l, c, session, durable };
}

const etatHote = (phase) => ({ phase, code: 'ABCDEF', info: 'Coop à 2, carte Lugdunum', hote: true,
  salon: [{ joueur: 0, connecte: true, pseudo: 'Willi' }] });

describe('multijoueur « En local »', () => {
  test('le choix « En local » est retenu et lance la recherche', () => {
    const f = fauxLocal();
    const { l, durable } = creerLocal(f);
    assert.equal(l.estLocal(), false);
    l.choisir(true);
    assert.deepEqual(f.appels, [['chercher', true]]);
    assert.equal(creerLocal(fauxLocal(), stockage(), durable).l.choixRetenu(), true);
    l.choisir(false);
    assert.deepEqual(f.appels[1], ['chercher', false]);
  });

  test('parties trouvées poussées dans la fenêtre du jeu (2 au plus)', () => {
    const f = fauxLocal();
    const { c } = creerLocal(f);
    const p = (pseudo) => ({ id: pseudo, pseudo, libelle: 'Partie de ' + pseudo + ', sur ce réseau', base: 'ws://x:1', code: 'ABCDEF' });
    f.pousser([p('Willi'), p('Ami'), p('Trois')]);
    assert.deepEqual(c, [['brutus_menu_parties_vider'], ['brutus_menu_partie', 0, 'Partie de Willi, sur ce réseau'],
      ['brutus_menu_partie', 1, 'Partie de Ami, sur ce réseau']]);
  });

  test('hôte : relais lancé, partie annoncée pendant la session, puis arrêtée ; code court affiché', async () => {
    const f = fauxLocal();
    const { l, session } = creerLocal(f);
    assert.deepEqual(await l.actionCreer(2), { base: 'ws://127.0.0.1:47800', codeLocal: 'GHJKMN' });
    assert.equal(l.suivre({ phase: 'inactif', code: null, salon: [] }), null, 'avant la connexion : rien d\'oublié');
    assert.equal(l.suivre(etatHote('salon')), 'GHJKMN');
    l.suivre(etatHote('salon'));
    const annonces = f.appels.filter((a) => a[0] === 'annoncer');
    assert.deepEqual(annonces, [['annoncer', { code: 'ABCDEF', pseudo: 'Willi', info: 'Coop à 2, carte Lugdunum', joueurs: 1, places: 2 }]]);
    assert.ok(session.getItem('brutus-reseau'));
    assert.equal(l.suivre({ phase: 'inactif', code: null, salon: [] }), null);
    assert.deepEqual(f.appels[f.appels.length - 1], ['annoncer', null]);
    assert.equal(session.getItem('brutus-reseau'), null, 'session oubliée');
  });

  test('invité : rejoindre par une partie trouvée ou par le code ; erreurs claires', async () => {
    const f = fauxLocal();
    const { l } = creerLocal(f);
    f.pousser([{ id: 'a', pseudo: 'Willi', libelle: 'Partie de Willi, sur ce réseau', base: 'ws://192.168.1.23:47800', code: 'ABCDEF', codeLocal: 'GHJKMN' }]);
    assert.deepEqual(await l.actionRejoindrePartie(0), { base: 'ws://192.168.1.23:47800', code: 'ABCDEF', codeLocal: 'GHJKMN' });
    assert.deepEqual(await l.actionRejoindrePartie(4), { erreur: 'Cette partie n\'est plus sur le réseau.' });
    assert.deepEqual(await l.actionRejoindreCode('ghjkmn'.toUpperCase()), { base: 'ws://192.168.1.23:47800', code: 'ABCDEF', codeLocal: 'GHJKMN' });
    assert.deepEqual(await l.actionRejoindreCode('ZZZZZZ'), { erreur: 'Aucune partie avec ce code sur ce réseau.' });
    assert.equal(l.suivre({ phase: 'salon', code: 'ABCDEF', hote: false, salon: [] }), 'GHJKMN', 'l\'invité voit aussi le code court');
    assert.equal(f.appels.filter((a) => a[0] === 'annoncer').length, 0, 'un invité n\'annonce rien');
  });

  test('en local, la fenêtre ne montre que le code court (titre et ligne d\'état)', async () => {
    const f = fauxLocal();
    const { l } = creerLocal(f);
    await l.actionCreer(2);
    const e = { ...etatHote('salon'), texte: 'En attente d\'un autre joueur. Code de la partie : ABCDEF' };
    const v = l.vue(e);
    assert.equal(v.code, 'GHJKMN');
    assert.equal(v.texte, 'En attente d\'un autre joueur. Code de la partie : GHJKMN');
    assert.equal(v.phase, 'salon');
    assert.equal(e.texte.indexOf('GHJKMN'), -1, 'état du client inchangé');
    assert.deepEqual(creerLocal(fauxLocal()).l.vue({ phase: 'salon', code: 'ABCDEF', texte: 'Code : ABCDEF', salon: [] }).texte,
      'Code : ABCDEF', 'en ligne : rien ne change');
  });

  test('reprise après rechargement de la page : même relais', async () => {
    const f = fauxLocal();
    const { l, session } = creerLocal(f);
    await l.actionCreer(2);
    l.suivre(etatHote('jeu'));
    const reprise = creerLocal(fauxLocal(), session).l.reprise();
    assert.deepEqual(reprise, { base: 'ws://127.0.0.1:47800', hote: true });
    assert.equal(creerLocal(fauxLocal()).l.reprise(), null);
  });
});
