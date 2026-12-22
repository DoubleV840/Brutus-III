// Brutus III (chantier 2, 12/2026) : le client lockstep sous latence, gigue et coupures (réseau simulé,
// faux moteurs, temps virtuel). Voir reseau-simule.js.
//
//   cd web/test && node --test test-reseau-simule.js
'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { creerReseau } = require('./reseau-simule.js');
const LS = require(path.join(__dirname, '..', 'lockstep.js'));

const MS_TICK_100 = LS.msParTick(100);

function resume(m) {
  return `fractions bloquées ${m.fractionBloquee.map((f) => (100 * f).toFixed(1) + ' %').join(', ')}, ticks ${m.ticks.join(', ')}, ` +
    `divergences ${m.divergences}, attentes vues ${m.attentesVues}, D ${m.D.join(', ')}`;
}

test('latence nulle : 2 joueurs, 60 s de jeu à 100 %, aucune divergence, aucun blocage', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 0, graine: 1 });
  r.avancer(60000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  for (const f of m.fractionBloquee) assert.ok(f < 0.01, resume(m));
});

test('150 ± 50 ms d\'aller-retour vers le relais : fluide', { todo: 'chantier 2, tâche 3 (délai adaptatif)' }, () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 50, graine: 2 });
  r.avancer(120000);
  const m = r.mesures();
  console.log('  150 ± 50 ms : ' + resume(m));
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  for (const f of m.fractionBloquee) assert.ok(f < 0.02, resume(m));
});

test('300 ms d\'aller-retour : la partie avance sans « en attente »', { todo: 'chantier 2, tâche 3 (délai adaptatif)' }, () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 300, gigueMs: 0, graine: 3 });
  r.avancer(60000);
  const m = r.mesures();
  console.log('  300 ms : ' + resume(m));
  assert.equal(m.divergences, 0, resume(m));
  assert.equal(m.attentesVues, 0, resume(m));
  const attendus = m.jeuMs[0] / MS_TICK_100;
  for (const n of m.ticks) assert.ok(n > 0.8 * attendus, `${n} ticks sur ${Math.round(attendus)} attendus ; ` + resume(m));
});

test('coupure silencieuse de 3 s : détectée, réparée, aucune divergence', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 40, gigueMs: 10, graine: 4 });
  r.avancer(10000);
  r.silence(1, 3000);
  r.avancer(110000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  assert.ok(r.clients[1].lock.stats.coupuresSilencieuses >= 1, 'coupure silencieuse non détectée');
});
