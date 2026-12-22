// Brutus III (chantier 1, 12/2026) : tests du client réseau web/lockstep.js, sans moteur ni relais.
// Un faux moteur et un faux transport suffisent pour ce qui ne dépend pas d'une vraie partie (messages
// montrés au joueur, rapport de partie). Les parties complètes sont testées par outils/test-reseau-memoire.sh.
//
//   cd web/test && npm test
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const LS = require(path.join(__dirname, '..', 'lockstep.js'));

// Largeur utile d'un avertissement dans la ville (graphics/warning.c : boîte de 460 pixels au plus).
const AVERTISSEMENT_MAX = 50;

function fauxMoteur() {
  return {
    tick: () => 0,
    enPause: () => false,
    vitesse: () => 100,
    vitesseAppliquer() {},
    avancer() {},
    empreinte: () => new Uint8Array(8),
    entree: () => true,
    sortie: () => new Uint8Array(0),
  };
}

function client(options) {
  let t = 0;
  const lock = LS.creerLockstep({
    moteur: fauxMoteur(),
    transport: { connecter() { return { envoyer() { return true; }, fermer() {} }; } },
    horloge: { maintenant: () => t },
    ...options,
  });
  return { lock, avancer(ms) { t += ms; } };
}

function diverger(c, n) {
  for (let i = 0; i < n; i++) {
    c.lock.testDivergence(1000 + i * 250, 1, 'aaaa', 'bbbb');
    c.avancer(1000);
  }
}

test('divergences à répétition : alerte complète, claire, sans « console »', () => {
  const c = client();
  diverger(c, 3);
  const e = c.lock.etat();
  assert.match(e.alerte, /désynchronisées 3 fois/);
  assert.match(e.alerte, /pas de votre connexion/);
  assert.doesNotMatch(e.alerte, /console/i);
});

test('divergences à répétition : avertissement court qui tient dans la ville', () => {
  const c = client();
  diverger(c, 3);
  const e = c.lock.etat();
  assert.ok(e.alerteCourte, 'avertissement court attendu');
  assert.ok(e.alerteCourte.length <= AVERTISSEMENT_MAX, `trop long (${e.alerteCourte.length}) : ${e.alerteCourte}`);
});

test('deux divergences seulement : pas d\'alerte', () => {
  const c = client();
  diverger(c, 2);
  assert.equal(c.lock.etat().alerte, '');
  assert.equal(c.lock.etat().alerteCourte, '');
});

// ---------------------------------------------------------------- rapport de partie (chantier 1)

function clientRapport(envoyer) {
  const appels = [];
  const c = client({
    version: 'test-1',
    envoyerRapport: (objet) => { appels.push(objet); return envoyer(objet); },
  });
  c.lock.interne.code = 'K7MPQ2';
  c.lock.interne.joueur = 0;
  return { ...c, appels };
}

const laisser = () => new Promise((r) => setImmediate(r));

test('3 divergences : un seul rapport envoyé, avec le journal', async () => {
  const c = clientRapport(async () => true);
  diverger(c, 3);
  await laisser();
  assert.equal(c.appels.length, 1);
  const r = c.appels[0];
  assert.equal(r.code, 'K7MPQ2');
  assert.equal(r.version, 'test-1');
  assert.equal(r.motif, 'divergences');
  assert.ok(r.lignes.some((l) => /divergence au tick/.test(l)), 'journal attendu dans le rapport');
  assert.equal(c.lock.etat().rapport, 'envoye');
  assert.match(c.lock.etat().alerte, /Un rapport a été envoyé automatiquement/);
});

test('3 divergences de plus dans la minute : pas de nouveau rapport', async () => {
  const c = clientRapport(async () => true);
  diverger(c, 3);
  await laisser();
  diverger(c, 3);
  await laisser();
  assert.equal(c.appels.length, 1);
});

test('un seul rapport automatique de divergences par partie, même bien plus tard', async () => {
  const c = clientRapport(async () => true);
  diverger(c, 3);
  await laisser();
  c.avancer(20 * 60000);
  diverger(c, 3);
  await laisser();
  assert.equal(c.appels.length, 1);
});

test('récupération abandonnée après un rapport de divergences : rapport envoyé quand même', async () => {
  const c = clientRapport(async () => true);
  diverger(c, 3);
  await laisser();
  c.lock.testRapportAutomatique('recuperation-abandonnee');
  await laisser();
  assert.deepEqual(c.appels.map((a) => a.motif), ['divergences', 'recuperation-abandonnee']);
});

test('alerte pendant l\'envoi : « envoi du rapport », jamais « envoyé » avant la réponse', () => {
  const c = clientRapport(() => new Promise(() => {}));
  diverger(c, 3);
  assert.equal(c.lock.etat().rapport, 'envoi');
  assert.match(c.lock.etat().alerte, /Envoi du rapport/);
  assert.doesNotMatch(c.lock.etat().alerte, /a été envoyé/);
  assert.ok(c.lock.etat().alerteCourte.length <= AVERTISSEMENT_MAX);
});

test('sans moyen d\'envoi : l\'alerte dit que le rapport n\'est pas parti', () => {
  const c = client();
  c.lock.interne.code = 'K7MPQ2';
  diverger(c, 3);
  assert.match(c.lock.etat().alerte, /n'a pas pu être envoyé/);
});

test('signalement du joueur raté : l\'alerte garde le résultat du rapport automatique', async () => {
  let n = 0;
  const c = clientRapport(async () => ++n === 1);
  diverger(c, 3);
  await laisser();
  assert.equal(await c.lock.signalerProbleme(), false);
  assert.equal(c.lock.etat().rapport, 'envoye');
  assert.match(c.lock.etat().alerte, /a été envoyé/);
});

test('invité : resynchronisations pour divergence → alerte et rapport avec son détail', async () => {
  const c = clientRapport(async () => true);
  c.lock.interne.joueur = 1;
  c.lock.interne.details = { 1000: 'morceau 0 champ 1 taille 4 0123456789abcdef\n' };
  for (let i = 0; i < 3; i++) {
    c.lock.testDivergenceRecue();
    c.avancer(1000);
  }
  await laisser();
  assert.match(c.lock.etat().alerte, /désynchronisées 3 fois/);
  assert.equal(c.appels.length, 1);
  assert.equal(c.appels[0].joueur, 1);
  assert.match(c.appels[0].detail, /0\/1=01234567/);
});

test('charge de resynchronisation : la marque « divergence » voyage, la pause reste lisible', () => {
  const sauvegarde = new Uint8Array([1, 2, 3]);
  for (const [pause, divergence] of [[false, false], [true, false], [false, true], [true, true]]) {
    const info = LS.lireCharge(LS.fabriquerCharge(4, [0, 1], 100, pause, sauvegarde, divergence));
    assert.equal(info.pause, pause);
    assert.equal(info.divergence, divergence);
  }
});

// Chantier 2 : sauvegarde compressée dans la charge de resynchronisation.
function sauvegardeCompressible(taille) {
  const o = new Uint8Array(taille);
  let a = 12345;
  for (let i = 0; i < taille; i++) {
    a = (Math.imul(a, 1103515245) + 12345) >>> 0;
    o[i] = (a >>> 24) & 7; // 8 valeurs possibles, longues plages de zéros par endroits
    if (i % 1000 < 400) o[i] = 0;
  }
  return o;
}

test('charge compressée : relue à l\'identique', () => {
  const sauvegarde = sauvegardeCompressible(70000);
  const charge = LS.fabriquerCharge(7, [0, 2], 300, true, sauvegarde, true);
  assert.ok(charge.length < sauvegarde.length * 0.7, 'charge de ' + charge.length + ' octets');
  const info = LS.lireCharge(charge);
  assert.deepEqual(Array.from(info.sauvegarde), Array.from(sauvegarde));
  assert.equal(info.epoque, 7);
  assert.deepEqual(info.attendus, [0, 2]);
  assert.equal(info.vitesse, 300);
  assert.equal(info.pause, true);
  assert.equal(info.divergence, true);
});

test('charge incompressible : envoyée telle quelle', () => {
  const sauvegarde = new Uint8Array(20000);
  for (let i = 0; i < sauvegarde.length; i++) sauvegarde[i] = Math.floor(Math.random() * 256);
  const charge = LS.fabriquerCharge(1, [0, 1], 100, false, sauvegarde, false);
  assert.ok(charge.length <= sauvegarde.length + 16, 'charge de ' + charge.length + ' octets');
  assert.deepEqual(Array.from(LS.lireCharge(charge).sauvegarde), Array.from(sauvegarde));
});

test('charge qui gonfle au-delà de 8 Mo : refusée', () => {
  const charge = LS.fabriquerCharge(1, [0, 1], 100, false, sauvegardeCompressible(70000), false);
  // Longueur annoncée trop grande
  const trop = charge.slice();
  const p = 4 + 1 + 1 + 1 + 1 + 2 + 2 + 1; // magie, version, drapeaux, époque, n, 2 joueurs, vitesse, pause
  new DataView(trop.buffer).setUint32(p, 9 * 1024 * 1024, true);
  assert.equal(LS.lireCharge(trop), null);
  // Longueur annoncée plus petite que ce que donne la décompression : refusée aussi
  const menteuse = charge.slice();
  new DataView(menteuse.buffer).setUint32(p, 1000, true);
  assert.equal(LS.lireCharge(menteuse), null);
  // Données compressées abîmées
  const abimee = charge.slice();
  for (let i = p + 4; i < p + 40; i++) abimee[i] ^= 0xff;
  assert.equal(LS.lireCharge(abimee), null);
});

test('nouvelle partie : l\'alerte et les rapports de la précédente sont oubliés', async () => {
  const c = clientRapport(async () => true);
  diverger(c, 3);
  await laisser();
  c.lock.testNouvelleSession();
  assert.equal(c.lock.etat().alerte, '');
  assert.equal(c.lock.etat().rapport, '');
  c.lock.interne.code = 'K7MPQ3';
  diverger(c, 3);
  await laisser();
  assert.equal(c.appels.length, 2);
});

test('journal du rapport : une ligne de détail longue n\'est pas coupée à 600 caractères', async () => {
  const c = clientRapport(async () => true);
  const long = 'détail hôte au tick 5 : ' + 'x'.repeat(1500);
  c.lock.testJournal(long);
  await c.lock.signalerProbleme();
  assert.ok(c.appels[0].lignes.some((l) => l.endsWith(long)));
});

test('envoi qui échoue : etat().rapport = "echec", alerte qui le dit', async () => {
  const c = clientRapport(async () => { throw new Error('réseau'); });
  diverger(c, 3);
  await laisser();
  await laisser();
  assert.equal(c.lock.etat().rapport, 'echec');
  assert.match(c.lock.etat().alerte, /Le rapport n'a pas pu être envoyé/);
  assert.match(c.lock.etat().alerteCourte, /rapport non envoyé/);
});

test('rapport : jamais plus de 64 Kio, même avec un journal très long', async () => {
  const c = clientRapport(async () => true);
  for (let i = 0; i < 1000; i++) c.lock.testJournal('ligne ' + i + ' ' + 'x'.repeat(500));
  await c.lock.signalerProbleme();
  assert.equal(c.appels.length, 1);
  assert.equal(c.appels[0].motif, 'signalement');
  assert.ok(Buffer.byteLength(JSON.stringify(c.appels[0])) <= 65536);
  assert.ok(c.appels[0].lignes.length <= 400);
  assert.match(c.appels[0].lignes.at(-2), /ligne 999 /, 'les dernières lignes sont gardées');
  assert.match(c.appels[0].lignes.at(-1), /problème signalé par le joueur/);
});

test('signalement sans salon : rien envoyé, faux', async () => {
  const c = clientRapport(async () => true);
  c.lock.interne.code = null;
  assert.equal(await c.lock.signalerProbleme(), false);
  assert.equal(c.appels.length, 0);
});

test('avertissement dans la ville : l\'avis du moment passe avant l\'alerte de divergence', () => {
  const c = clientRapport(() => new Promise(() => {}));
  diverger(c, 3);
  assert.match(c.lock.etat().avisVille, /^Parties désynchronisées/);
  c.lock.interne.avisCourt = 'Ordre non abouti : un autre joueur a agi';
  c.lock.interne.avisJusqua = Infinity;
  assert.equal(c.lock.etat().avisVille, 'Ordre non abouti : un autre joueur a agi');
});

test('envoi HTTP du rapport : abandonné après le délai (le bouton ne reste pas sur « Envoi... »)', async () => {
  let signal = null;
  const faux = (url, init) => { signal = init.signal; return new Promise((_, refuse) => init.signal.addEventListener('abort', () => refuse(new Error('abandon')))); };
  const ok = await LS.envoyerRapportHttp('wss://relais.example', { code: 'K7MPQ2' }, { fetch: faux, delaiMs: 20 });
  assert.equal(ok, false);
  assert.ok(signal && signal.aborted);
});

test('envoi HTTP du rapport : POST texte sur /rapport, réussi sur 204', async () => {
  const appels = [];
  const faux = async (url, init) => { appels.push({ url, init }); return { status: 204 }; };
  assert.equal(await LS.envoyerRapportHttp('wss://relais.example', { code: 'K7MPQ2' }, { fetch: faux }), true);
  assert.equal(appels[0].url, 'https://relais.example/rapport');
  assert.equal(appels[0].init.method, 'POST');
  assert.equal(JSON.parse(appels[0].init.body).code, 'K7MPQ2');
  assert.equal(await LS.envoyerRapportHttp('ws://localhost:8787', {}, { fetch: async () => ({ status: 429 }) }), false);
});

// ------------------------------------------------------------------------------------------------
// Chantier 3 (12/2026) : vérification de version entre joueurs. La version voyage dans le message PRET du lobby,
// après l'octet « prêt » (un client d'avant n'envoie que cet octet).

const V_ANCIENNE = { numero: 1766000000, revision: 'aaaaaaa du 17/12/2026', plateforme: 'web' };
const V_RECENTE = { numero: 1766400000, revision: 'bbbbbbb du 22/12/2026', plateforme: 'web' };

// Client relié à un faux relais : on lui injecte les messages du relais et on lit ce qu'il envoie.
function clientRelie(jeu, options) {
  let t = 0;
  let ecouteur = null;
  const envoyes = [];
  const lock = LS.creerLockstep({
    moteur: { ...fauxMoteur(), jeuEnCours: () => false },
    transport: {
      ouvrir(url, e) {
        ecouteur = e;
        return { envoyer(m) { envoyes.push(m); return true; }, fermer() {} };
      },
    },
    horloge: { maintenant: () => t },
    jeu,
    ...options,
  });
  return {
    lock,
    envoyes,
    recevoir(m) { ecouteur.message(m); },
    avancer(ms) { t += ms; },
  };
}

function joueursSalon(n, pseudos) {
  return Array.from({ length: n }, (_, j) => ({ joueur: j, connecte: true, pseudo: (pseudos && pseudos[j]) || '' }));
}

function bienvenue(c, joueur, pseudos) {
  c.recevoir(JSON.stringify({ type: 'bienvenue', version: 1, code: 'K7MPQ2', joueur, jeton: 'x'.repeat(32), joueursMax: 2,
    info: '', reconnexion: false, joueurs: joueursSalon(2, pseudos) }));
}

function pretDe(joueur, pret, jeu) {
  const donnees = jeu ? new Uint8Array([pret ? 1 : 0, ...LS.encoderVersion(jeu)]) : new Uint8Array([pret ? 1 : 0]);
  const m = LS.encoder(LS.TYPE.PRET, 0, donnees, LS.DEST_TOUS, 0);
  m[1] = joueur; // écrit par le relais
  return m;
}

function demarrages(c) {
  // L'hôte a décidé le départ (resynchronisation « tous prêts » demandée : il quitte le lobby)
  return c.lock.interne.lobby ? 0 : 1;
}

test('encoderVersion / lireVersionPret : aller-retour, PRET d\'un octet = version plus ancienne', () => {
  const lu = LS.lireVersionPret(new Uint8Array([1, ...LS.encoderVersion(V_RECENTE)]));
  assert.deepEqual(lu, V_RECENTE);
  assert.ok(LS.encoderVersion(V_RECENTE).length <= 200);
  assert.deepEqual(LS.lireVersionPret(new Uint8Array([1])), { numero: 0, revision: '', plateforme: '' });
  assert.equal(LS.comparerVersions(V_RECENTE, LS.lireVersionPret(new Uint8Array([1]))), 1);
  assert.equal(LS.comparerVersions(V_ANCIENNE, V_RECENTE), -1);
  assert.equal(LS.comparerVersions(V_RECENTE, { ...V_RECENTE, plateforme: 'app' }), 0);
  assert.equal(LS.comparerVersions(V_RECENTE, { ...V_RECENTE, revision: 'ccccccc du 22/12/2026' }), 2);
  assert.equal(LS.comparerVersions(null, V_RECENTE), null);
  assert.equal(LS.comparerVersions({ numero: 0, revision: '', plateforme: 'web' }, V_RECENTE), null);
});

test('version : même révision, la partie démarre quand tous sont prêts', () => {
  const hote = clientRelie(V_RECENTE);
  hote.lock.creer(2, '', 'Léa');
  bienvenue(hote, 0);
  hote.lock.pret(true);
  hote.recevoir(pretDe(1, true, V_RECENTE));
  hote.lock.pomper();
    assert.equal(hote.lock.etat().version, '');
  assert.ok(demarrages(hote) > 0, 'la partie aurait dû partir');
});

test('version : l\'ami a une version plus récente → « recharge ta page », départ bloqué chez l\'hôte', () => {
  const hote = clientRelie(V_ANCIENNE);
  hote.lock.creer(2, '', 'Léa');
  bienvenue(hote, 0, ['Léa', 'Marcus']);
  hote.lock.pret(true);
  hote.recevoir(pretDe(1, true, V_RECENTE));
  hote.lock.pomper();
    const e = hote.lock.etat();
  assert.equal(e.version, 'Marcus a une version plus récente : recharge ta page.');
  assert.ok(e.avis.startsWith(e.version), 'le message est montré dans la fenêtre Multijoueur');
  assert.equal(demarrages(hote), 0, 'la partie ne doit pas partir');
});

test('version : l\'invité plus récent voit que l\'hôte doit recharger sa page', () => {
  const invite = clientRelie(V_RECENTE);
  invite.lock.rejoindre('K7MPQ2', 'Marcus');
  bienvenue(invite, 1, ['Léa', 'Marcus']);
  invite.recevoir(pretDe(0, true, V_ANCIENNE));
  assert.equal(invite.lock.etat().version, 'Léa a une version plus ancienne : il faut recharger sa page.');
});

test('version : application plus ancienne en face → « mettre à jour son application »', () => {
  const invite = clientRelie(V_RECENTE);
  invite.lock.rejoindre('K7MPQ2', '');
  bienvenue(invite, 1);
  invite.recevoir(pretDe(0, true, { ...V_ANCIENNE, plateforme: 'app' }));
  assert.equal(invite.lock.etat().version, 'Joueur 1 a une version plus ancienne : il faut mettre à jour son application.');
});

test('version : dans l\'application, la version plus récente en face → « mets à jour l\'application »', () => {
  const invite = clientRelie({ ...V_ANCIENNE, plateforme: 'app' });
  invite.lock.rejoindre('K7MPQ2', '');
  bienvenue(invite, 1);
  invite.recevoir(pretDe(0, true, V_RECENTE));
  assert.equal(invite.lock.etat().version, 'Joueur 1 a une version plus récente : mets à jour l\'application.');
});

test('version : PRET sans version (client d\'avant ce chantier) → version plus ancienne, départ bloqué', () => {
  const hote = clientRelie(V_RECENTE);
  hote.lock.creer(2, '', '');
  bienvenue(hote, 0);
  hote.lock.pret(true);
  hote.recevoir(pretDe(1, true, null));
  hote.lock.pomper();
    assert.match(hote.lock.etat().version, /^Joueur 2 a une version plus ancienne/);
  assert.equal(demarrages(hote), 0);
});

test('version : sans version locale → aucune vérification, la partie démarre', () => {
  const hote = clientRelie(undefined);
  hote.lock.creer(2, '', '');
  bienvenue(hote, 0);
  hote.lock.pret(true);
  hote.recevoir(pretDe(1, true, V_RECENTE));
  hote.lock.pomper();
    assert.equal(hote.lock.etat().version, '');
  assert.ok(demarrages(hote) > 0);
  // Et ce client n'ajoute rien après l'octet « prêt »
  const prets = hote.envoyes.filter((m) => typeof m !== 'string' && m[0] === LS.TYPE.PRET);
  assert.ok(prets.length > 0 && prets.every((m) => m.length === 9));
});

test('version : même date, révisions différentes → « rechargez la page tous les deux »', () => {
  const invite = clientRelie(V_RECENTE);
  invite.lock.rejoindre('K7MPQ2', '');
  bienvenue(invite, 1);
  invite.recevoir(pretDe(0, true, { ...V_RECENTE, revision: 'ccccccc du 22/12/2026' }));
  assert.equal(invite.lock.etat().version, 'Versions du jeu différentes : rechargez la page tous les deux.');
});

test('version : PRET redit hors lobby à une arrivée (Coop commencée : le nouveau venu apprend la version)', () => {
  const hote = clientRelie(V_RECENTE);
  hote.lock.creer(2, '', '');
  bienvenue(hote, 0);
  hote.lock.interne.lobby = false; // partie commencée
  const avant = hote.envoyes.length;
  hote.recevoir(JSON.stringify({ type: 'joueur-arrive', joueur: 1, joueurs: joueursSalon(2) }));
  const prets = hote.envoyes.slice(avant).filter((m) => typeof m !== 'string' && m[0] === LS.TYPE.PRET);
  assert.equal(prets.length, 1);
  assert.deepEqual(LS.lireVersionPret(prets[0].subarray(8)), V_RECENTE);
});

test('version : l\'invité refuse la partie d\'un hôte d\'une autre version', () => {
  let charges = 0;
  const invite = clientRelie(V_RECENTE, {
    moteur: { ...fauxMoteur(), activer() {}, desactiver() {}, ecrireFichier() {}, charger() { charges++; return true; } },
    chemin: '/tmp/x.sav',
  });
  invite.lock.rejoindre('K7MPQ2', '');
  bienvenue(invite, 1);
  invite.recevoir(pretDe(0, true, V_ANCIENNE));
  const charge = LS.fabriquerCharge(1, [0, 1], 100, 0, new Uint8Array([1, 2, 3]));
  const morceaux = new Uint8Array(12 + charge.length);
  const v = new DataView(morceaux.buffer);
  v.setUint32(0, 7, true);
  v.setUint32(4, charge.length, true);
  v.setUint32(8, 0, true);
  morceaux.set(charge, 12);
  const m = LS.encoder(LS.TYPE.SAUVEGARDE, 0, morceaux, 1, 1);
  m[1] = 0;
  invite.recevoir(m);
  const e = invite.lock.etat();
  assert.equal(charges, 0, 'la partie ne doit pas être chargée');
  assert.equal(e.phase, 'erreur');
  assert.match(e.texte, /version plus ancienne/);
});

// Relecture finale (I1) : un hôte qui recharge sa page en cours de partie après une mise en ligne a une autre
// version que ses invités. Il doit la redire à son retour, et ne pas charger la partie d'un invité d'une autre version.
function hoteRecharge(jeu, moteur) {
  const c = clientRelie(jeu, {
    moteur: { ...fauxMoteur(), jeuEnCours: () => false, ...moteur },
    chemin: '/tmp/x.sav',
    stockage: { lire: () => ({ code: 'K7MPQ2', jeton: 'x'.repeat(32), joueur: 0, pseudo: '', lobby: false }), ecrire() {}, effacer() {} },
  });
  c.lock.reprendre();
  c.recevoir(JSON.stringify({ type: 'bienvenue', version: 1, code: 'K7MPQ2', joueur: 0, jeton: 'x'.repeat(32), joueursMax: 2,
    info: '', reconnexion: true, joueurs: joueursSalon(2) }));
  return c;
}

function sauvegardeDe(joueur, dest) {
  const charge = LS.fabriquerCharge(1, [0, 1], 100, 0, new Uint8Array([1, 2, 3]));
  const morceaux = new Uint8Array(12 + charge.length);
  const v = new DataView(morceaux.buffer);
  v.setUint32(0, 7, true);
  v.setUint32(4, charge.length, true);
  v.setUint32(8, 0, true);
  morceaux.set(charge, 12);
  const m = LS.encoder(LS.TYPE.SAUVEGARDE, 0, morceaux, dest, 1);
  m[1] = joueur;
  return m;
}

test('version : page rechargée en cours de partie → la version est redite au retour', () => {
  const hote = hoteRecharge(V_RECENTE);
  const prets = hote.envoyes.filter((m) => typeof m !== 'string' && m[0] === LS.TYPE.PRET);
  assert.equal(prets.length, 1, 'un PRET avec la version doit partir au retour');
  assert.deepEqual(LS.lireVersionPret(prets[0].subarray(8)), V_RECENTE);
});

test('version : hôte rechargé avec une autre version → il ne charge pas la partie de l\'invité', () => {
  let charges = 0;
  const hote = hoteRecharge(V_RECENTE, { activer() {}, desactiver() {}, ecrireFichier() {}, charger() { charges++; return true; } });
  assert.equal(hote.lock.interne.attendSauvegardeInvite, true);
  hote.recevoir(pretDe(1, false, V_ANCIENNE));
  hote.recevoir(sauvegardeDe(1, 0));
  assert.equal(charges, 0, 'la partie de l\'invité ne doit pas être chargée');
  assert.match(hote.lock.etat().avis, /version plus ancienne/);
});

test('version : message court (100 caractères au plus, deux lignes) avec un pseudo de 20', () => {
  const pseudo = 'Abcdefghijklmnopqrst';
  for (const [locale, distante] of [[V_ANCIENNE, V_RECENTE], [V_RECENTE, V_ANCIENNE], [{ ...V_ANCIENNE, plateforme: 'app' }, V_RECENTE], [V_RECENTE, { ...V_ANCIENNE, plateforme: 'app' }]]) {
    const cmp = LS.comparerVersions(locale, distante);
    const texte = LS.messageVersion(cmp, distante, pseudo, locale.plateforme);
    assert.ok(texte.length <= 100, texte);
  }
});
