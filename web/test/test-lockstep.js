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
