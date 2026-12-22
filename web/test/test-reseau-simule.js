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

// ---------------------------------------------------------------- tâche 2 : flux numéroté, livré à soi-même

test('flux livré dans le désordre par deux chemins : vitesse et pause au même tick chez tous', () => {
  // Second chemin bien plus rapide que le relais et désordonné : un TOUR peut y arriver avant la VITESSE
  // partie juste avant lui par le relais.
  const r = creerReseau({ joueurs: 2, latenceMs: 200, gigueMs: 150, graine: 11, dupliquer: { latenceMs: 10, gigueMs: 8 } });
  for (let i = 0; i < 12; i++) {
    r.avancer(2500);
    const c = r.clients[i % 2];
    if (i % 3 === 2) c.moteur.demanderPause();
    else c.moteur.demanderVitesse(i % 2 ? -1 : 1);
    r.avancer(1500);
    if (i % 3 === 2) r.clients[(i + 1) % 2].moteur.demanderPause(); // reprise par l'autre joueur
  }
  r.avancer(20000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
});

test('nos propres tours n\'attendent pas l\'écho du relais', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 0, graine: 6, echoMs: 400 });
  r.avancer(30000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  for (const f of m.fractionBloquee) assert.ok(f < 0.01, resume(m));
});

test('refus de version : message clair pour le joueur', () => {
  let ecouteur = null;
  const lock = LS.creerLockstep({
    moteur: require('./reseau-simule.js').fauxMoteur(0),
    transport: { ouvrir(url, e) { ecouteur = e; return { envoyer: () => true, fermer() {} }; } },
    horloge: { maintenant: () => 0 },
  });
  lock.creer(2, 'Coop', 'Hote');
  ecouteur.ouvert();
  ecouteur.message(JSON.stringify({ type: 'erreur', code: 'version', message: 'Version du protocole différente : recharge la page.' }));
  const e = lock.etat();
  assert.match(e.texte, /nouvelle version du jeu est en ligne/);
  assert.match(e.texte, /rechargez la page/);
});
