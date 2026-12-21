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
