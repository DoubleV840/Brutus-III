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
  return `arrêts > 100 ms ${(m.arrets || []).join(', ')}, fractions bloquées ${m.fractionBloquee.map((f) => (100 * f).toFixed(1) + ' %').join(', ')}, ticks ${m.ticks.join(', ')}, ` +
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

test('150 ± 50 ms d\'aller-retour vers le relais : fluide', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 50, graine: 2 });
  r.avancer(120000);
  const m = r.mesures();
  console.log('  150 ± 50 ms : ' + resume(m));
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  for (const f of m.fractionBloquee) assert.ok(f < 0.02, resume(m));
});

test('300 ms d\'aller-retour : la partie avance sans « en attente »', () => {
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

// Audit B1 : le relais limite le débit. Coupé pour trop de messages (ou trop de connexions depuis son réseau), le
// client le dit au joueur et attend une minute avant de revenir, au lieu de se faire refuser en boucle.
for (const [code, texte] of [['trop-de-messages', /Trop de messages/], ['trop-de-connexions', /Trop de connexions/]]) {
  test(`limite du relais (${code}) : message clair, retour au bout d'une minute`, () => {
    let t = 0;
    let ecouteur = null;
    let ouvertures = 0;
    const lock = LS.creerLockstep({
      moteur: require('./reseau-simule.js').fauxMoteur(0),
      transport: { ouvrir(url, e) { ouvertures++; ecouteur = e; return { envoyer: () => true, fermer() {} }; } },
      horloge: { maintenant: () => t },
    });
    lock.creer(2, 'Coop', 'Hote');
    ecouteur.ouvert();
    ecouteur.message(JSON.stringify({ type: 'bienvenue', code: 'ABCDEF', joueur: 0, jeton: 'j', joueursMax: 2, joueurs: [] }));
    const message = code === 'trop-de-messages' ? 'Trop de messages envoyés : connexion coupée pendant une minute.'
      : 'Trop de connexions depuis ton réseau : attends une minute.';
    ecouteur.message(JSON.stringify({ type: 'erreur', code, message }));
    ecouteur.ferme(code === 'trop-de-messages' ? 4010 : 4011);
    assert.match(lock.etat().avis, texte);
    const avant = ouvertures;
    for (t = 0; t < 59000; t += 500) lock.pomper();
    assert.equal(ouvertures, avant, 'aucune reconnexion avant une minute');
    assert.equal(lock.reconnecterMaintenant(), false, 'pas même au retour du réseau');
    for (; t < 62000; t += 500) lock.pomper();
    assert.equal(ouvertures, avant + 1, 'une reconnexion après une minute');
  });
}

// ---------------------------------------------------------------- tâche 3 : délai d'entrée adaptatif

const G = 5;
function dMax(pct) {
  return Math.ceil(600 / (LS.msParTick(pct) * G));
}

test('latence nulle : D reste à 2', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 0, graine: 7 });
  r.avancer(30000);
  assert.deepEqual(r.mesures().D, [2, 2]);
});

test('D redescend lentement quand le réseau s\'améliore', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 300, gigueMs: 0, graine: 8 });
  r.avancer(30000);
  const haut = r.mesures().D[0];
  assert.ok(haut >= 4, 'D devrait monter à 300 ms : ' + haut);
  r.regler({ latenceMs: 20 });
  let precedent = haut;
  for (let i = 0; i < 12; i++) {
    r.avancer(5000);
    const d = r.mesures().D[0];
    assert.ok(precedent - d <= 1, `D descend trop vite : ${precedent} → ${d} en 5 s`);
    precedent = d;
  }
  assert.equal(r.mesures().D[0], 2);
  assert.equal(r.mesures().divergences, 0);
});

test('latences différentes selon le joueur : aucune divergence, fluide', () => {
  const r = creerReseau({ joueurs: 2, graine: 9, latences: { 0: { latenceMs: 20, gigueMs: 0 }, 1: { latenceMs: 250, gigueMs: 40 } } });
  r.avancer(60000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  for (const f of m.fractionBloquee) assert.ok(f < 0.02, resume(m));
});

test('latence aberrante passagère : D plafonne puis revient', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 60, gigueMs: 10, graine: 10 });
  r.avancer(20000);
  r.regler({ latenceMs: 5000, gigueMs: 0 });
  r.avancer(1000);
  r.regler({ latenceMs: 60, gigueMs: 10 });
  let pire = 0;
  for (let i = 0; i < 20; i++) {
    r.avancer(1000);
    pire = Math.max(pire, ...r.mesures().D);
  }
  assert.ok(pire <= dMax(100), `D au-delà de 600 ms de jeu : ${pire}`);
  r.avancer(60000);
  const m = r.mesures();
  for (const d of m.D) assert.ok(d <= 3, 'D devrait être revenu : ' + resume(m));
  assert.equal(m.divergences, 0, resume(m));
});

test('grande vitesse : D en groupes plus grand à 500 %, toujours sous 600 ms de jeu', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 20, graine: 12 });
  r.avancer(20000);
  const a100 = r.mesures().D[0];
  r.clients[0].moteur.demanderVitesse(3); // 100 → 200 → 300 → 500
  r.avancer(30000);
  assert.equal(r.clients[0].moteur.vitesse(), 500);
  const m = r.mesures();
  for (const d of m.D) {
    assert.ok(d > a100, `à 500 % D (${d}) devrait dépasser celui de 100 % (${a100})`);
    assert.ok(d <= dMax(500), `D (${d}) au-delà de 600 ms de jeu (${dMax(500)} groupes)`);
  }
  assert.equal(m.divergences, 0, resume(m));
});

// ---------------------------------------------------------------- tâche 4 : cadence souple

test('500 %, relais à 600 ms, un joueur figé 3 s : aucun TOUR refusé, la partie repart', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 600, gigueMs: 0, graine: 12 });
  r.avancer(15000);
  r.clients[0].moteur.demanderVitesse(3);
  r.avancer(20000);
  assert.equal(r.clients[0].moteur.vitesse(), 500);
  const lock1 = r.clients[1].lock;
  const pomper = lock1.pomper;
  lock1.pomper = () => {}; // machine lente ou onglet gelé : ses messages arrivent toujours
  r.avancer(3000);
  lock1.pomper = pomper;
  const avant = r.mesures().ticks.slice();
  r.avancer(30000);
  const m = r.mesures();
  assert.deepEqual(r.clients.map((c) => c.lock.stats.toursIgnores), [0, 0], resume(m));
  m.ticks.forEach((t, i) => assert.ok(t - avant[i] > 1000, 'partie arrêtée : ' + resume(m)));
  assert.equal(m.divergences, 0, resume(m));
});

test('retour de 500 % à 100 % : D repasse sous 600 ms de jeu tout de suite', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 20, graine: 12 });
  r.avancer(15000);
  r.clients[0].moteur.demanderVitesse(3);
  r.avancer(30000);
  r.clients[0].moteur.demanderVitesse(-3);
  r.avancer(2000);
  assert.equal(r.clients[0].moteur.vitesse(), 100);
  for (const d of r.mesures().D) {
    assert.ok(d <= dMax(100), `D (${d}) au-delà de 600 ms de jeu (${dMax(100)} groupes) : ` + resume(r.mesures()));
  }
  assert.equal(r.mesures().divergences, 0);
});

test('latence aberrante passagère à 500 % : D revient en moins d\'une minute', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 60, gigueMs: 10, graine: 10 });
  r.avancer(15000);
  r.clients[0].moteur.demanderVitesse(3);
  r.avancer(15000);
  assert.equal(r.clients[0].moteur.vitesse(), 500);
  const normal = Math.max(...r.mesures().D);
  r.regler({ latenceMs: 5000, gigueMs: 0 });
  r.avancer(1000);
  r.regler({ latenceMs: 60, gigueMs: 10 });
  r.avancer(60000);
  const m = r.mesures();
  for (const d of m.D) assert.ok(d <= normal + 1, `D (${d}) devrait être revenu près de ${normal} : ` + resume(m));
  assert.equal(m.divergences, 0, resume(m));
});

test('cadence souple : au moins deux fois moins d\'arrêts nets', () => {
  const avec = creerReseau({ joueurs: 2, latenceMs: 250, gigueMs: 80, graine: 13 });
  const sans = creerReseau({ joueurs: 2, latenceMs: 250, gigueMs: 80, graine: 13, lockstep: { cadenceSouple: false } });
  avec.avancer(90000);
  sans.avancer(90000);
  const a = avec.mesures(), b = sans.mesures();
  const na = a.arrets.reduce((x, y) => x + y, 0), nb = b.arrets.reduce((x, y) => x + y, 0);
  console.log(`  cadence souple : ${na} arrêts avec, ${nb} sans`);
  assert.ok(nb > 0, 'le cas sans cadence souple devrait avoir des arrêts : ' + resume(b));
  assert.ok(2 * na <= nb, `avec ${na}, sans ${nb} ; ` + resume(a));
  assert.equal(a.divergences, 0, resume(a));
});

test('cadence souple : jamais plus de 20 % plus lente', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 120, gigueMs: 30, graine: 14 });
  r.avancer(60000);
  const m = r.mesures();
  const attendus = m.jeuMs[0] / MS_TICK_100;
  for (const n of m.ticks) assert.ok(n >= 0.8 * attendus, `${n} ticks sur ${Math.round(attendus)} ; ` + resume(m));
});

// ---------------------------------------------------------------- tâche 5 : coupures

test('coupure silencieuse détectée en moins de 16 s', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 40, gigueMs: 10, graine: 15 });
  r.avancer(10000);
  const debut = r.t;
  r.silence(1, 30000);
  let detectee = -1;
  for (let i = 0; i < 40000 && detectee < 0; i += 100) {
    r.avancer(100);
    if (r.clients[1].lock.stats.coupuresSilencieuses > 0) detectee = r.t - debut;
  }
  assert.ok(detectee >= 0 && detectee < 16000, 'détectée après ' + detectee + ' ms');
});

test('reconnexion immédiate quand le réseau revient', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 40, gigueMs: 0, graine: 16 });
  r.avancer(10000);
  r.couper(1, 4000); // essais à +0, +1 s, +3 s (refusés), puis le suivant à +7 s
  r.avancer(4100);
  assert.equal(r.clients[1].lock.interne.connecte, false);
  r.clients[1].lock.reconnecterMaintenant();
  r.avancer(500);
  assert.equal(r.clients[1].lock.interne.connecte, true, 'reconnexion attendue tout de suite');
});

test('message d\'attente : nom, durée, reconnexion', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 40, gigueMs: 0, graine: 17 });
  r.avancer(10000);
  r.couper(1, 60000);
  r.avancer(6000);
  const e = r.clients[0].lock.etat();
  assert.equal(e.phase, 'attente');
  assert.match(e.texte, /En attente de Joueur1 depuis [5-7] s : reconnexion…/);
  assert.ok(e.avisVille && e.avisVille.length <= 50, 'avertissement court attendu : ' + e.avisVille);
  assert.match(e.avisVille, /Joueur1/);
});

test('message d\'attente sans coupure : nom et durée', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 40, gigueMs: 0, graine: 18 });
  r.avancer(10000);
  r.silence(1, 60000); // place encore « connectée » pour le relais : on attend sans savoir pourquoi
  r.avancer(5000);
  const e = r.clients[0].lock.etat();
  assert.equal(e.phase, 'attente');
  assert.match(e.texte, /^En attente de Joueur1 depuis \d+ s$/);
});

// ---------------------------------------------------------------- tâche 6 : connexion directe

test('direct à 20 ms, relais à 150 ms : D reste bas, fluide, chemins directs', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 300, gigueMs: 20, graine: 19, direct: { latenceMs: 10, gigueMs: 2 } });
  r.avancer(60000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  for (const d of m.D) assert.ok(d <= 2, 'D ' + d);
  for (const f of m.fractionBloquee) assert.ok(f < 0.01, resume(m));
  assert.equal(m.chemins[0][1], 'direct');
  assert.equal(m.chemins[1][0], 'direct');
});

test('canal direct coupé en pleine partie : la partie continue par le relais', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 120, gigueMs: 10, graine: 20, direct: { latenceMs: 10, gigueMs: 2 } });
  r.avancer(20000);
  const avant = r.mesures().resyncs;
  r.couperDirect(0, 1);
  r.avancer(200);
  assert.equal(r.mesures().chemins[0][1], 'relais');
  r.avancer(30000);
  const m = r.mesures();
  assert.equal(m.resyncs, avant, 'aucune resynchronisation attendue');
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
});

test('canal direct jamais ouvert : comme le relais seul', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 30, graine: 21, direct: { latenceMs: 10, refuse: [[0, 1]] } });
  r.avancer(60000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.equal(m.chemins[0][1], 'relais');
  for (const f of m.fractionBloquee) assert.ok(f < 0.02, resume(m));
});

test('Coop à 3, une paire sans direct : mêmes états chez tous', () => {
  const r = creerReseau({ joueurs: 3, latenceMs: 200, gigueMs: 40, graine: 22, direct: { latenceMs: 15, gigueMs: 5, refuse: [[1, 2]] } });
  r.avancer(60000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  assert.equal(m.chemins[0][1], 'direct');
  assert.equal(m.chemins[1][2], 'relais');
});

test('nouvelle époque reçue en direct avant la sauvegarde : rien de perdu', () => {
  const r = creerReseau({ joueurs: 3, latenceMs: 400, gigueMs: 20, graine: 23, direct: { latenceMs: 5, gigueMs: 1 } });
  r.avancer(15000);
  for (let i = 0; i < 3; i++) {
    r.clients[0].lock.forcerResync();
    r.avancer(8000);
  }
  r.avancer(20000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  assert.ok(r.clients.every((c) => c.lock.etat().phase === 'jeu'), r.clients.map((c) => c.lock.etat().phase).join(','));
});

test('rechargement de page : nouveau canal, rien de l\'ancienne page appliqué', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 10, graine: 24, direct: { latenceMs: 10, gigueMs: 2 } });
  r.avancer(15000);
  r.recharger(1);
  r.avancer(30000);
  const m = r.mesures();
  assert.equal(m.divergences, 0, resume(m));
  assert.ok(m.etatsIdentiques, resume(m));
  assert.equal(m.chemins[0][1], 'direct');
  assert.equal(m.chemins[1][0], 'direct');
});

// Moins de messages par le relais (quota Cloudflare) : une demande de PING arrivée par les deux chemins n'a qu'une
// réponse ; une connexion directe impossible est retentée de plus en plus rarement (10 s, 20 s, 40 s… 5 min).
test('PING reçu par les deux chemins : une seule réponse', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 20, graine: 3, direct: { latenceMs: 20, gigueMs: 2 } });
  r.avancer(60000);
  const [demandes, reponses] = r.relais.stats.pings;
  assert.ok(demandes > 50, `${demandes} demandes`);
  assert.ok(reponses <= demandes, `${reponses} réponses relayées pour ${demandes} demandes`);
});

test('connexion directe impossible : retentée de plus en plus rarement', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 100, gigueMs: 10, graine: 4, direct: { latenceMs: 20, refuse: [[0, 1]] } });
  r.avancer(300000);
  const n = r.liens.stats.negociations;
  assert.ok(n <= 8, `${n} négociations en 5 minutes`);
  assert.equal(r.mesures().divergences, 0);
});

test('négociation restée en suspens (signal perdu) : relancée, le direct finit par s\'ouvrir', () => {
  const r = creerReseau({ joueurs: 2, latenceMs: 150, gigueMs: 10, graine: 25, direct: { latenceMs: 10, gigueMs: 2, offresPerdues: 1 } });
  r.avancer(40000);
  const m = r.mesures();
  assert.equal(m.chemins[0][1], 'direct');
  assert.equal(m.chemins[1][0], 'direct');
  assert.equal(m.divergences, 0, resume(m));
});
