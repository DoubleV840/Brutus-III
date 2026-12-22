// Brutus III (chantier 2, 12/2026) : réseau simulé pour le client web/lockstep.js, sans moteur ni port.
//
// Plusieurs VRAIS clients lockstep, chacun avec un faux moteur, reliés par un mini-relais qui reprend les règles
// de serveur-multi/src/index.js dont le client a besoin (bienvenue, arrivées, départs, retours, routage par
// destinataire, octet 1 écrit par le relais, écho des TOUR/VITESSE/EMPREINTE, ping → pong). Le temps est
// virtuel : avancer(ms) le fait passer milliseconde par milliseconde, livre les messages arrivés et pompe
// chaque client. Chaque trajet (client → relais, relais → client) a sa latence et sa gigue, et garde l'ordre
// de sa connexion (comme TCP : un message en retard retient les suivants).
//
// Options du chantier 2 :
// - `dupliquer: { latenceMs, gigueMs }` : chaque TOUR, VITESSE, EMPREINTE et PING relayé arrive AUSSI par un second
//   chemin, sans ordre garanti (préfigure la connexion directe) ;
// - `echoMs` : délai ajouté à l'écho, par le relais, des messages de l'émetteur lui-même.
//
// Latences : `latenceMs` est l'ALLER-RETOUR d'un joueur vers le relais (spec : « 150 ms » veut dire 150 ms
// pour chaque joueur) ; chaque trajet en prend la moitié. `gigueMs` est l'écart (± gigueMs sur l'aller-retour).
//
// Le faux moteur garde un état = FNV-1a de chaque tick joué et de chaque commande appliquée (tick, joueur,
// valeur) : deux clients qui n'appliquent pas les mêmes commandes au même tick divergent. Ses sauvegardes
// contiennent cet état : la resynchronisation suit le vrai chemin du client.
'use strict';
const path = require('path');
const LS = require(path.join(__dirname, '..', 'lockstep.js'));

const TYPE = LS.TYPE;
const TYPES_POUR_TOUS = new Set([TYPE.TOUR, TYPE.VITESSE, TYPE.EMPREINTE]);
const TYPES_CONNUS = new Set(Object.values(TYPE));
const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const DUPLIQUES = new Set([TYPE.TOUR, TYPE.VITESSE, TYPE.EMPREINTE, TYPE.PING]);

function aleatoire(graine) {
  let a = graine >>> 0;
  const f = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  // Loi normale (Box-Muller) tronquée à ± 2 écarts-types.
  f.normale = (moyenne, ecart) => {
    if (!ecart) return moyenne;
    const u = Math.max(f(), 1e-9);
    const z = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * f());
    return moyenne + Math.max(-2, Math.min(2, z)) * ecart;
  };
  return f;
}

function fnv(h, v) {
  h = (h ^ (v & 0xff)) >>> 0; h = Math.imul(h, 16777619) >>> 0;
  h = (h ^ ((v >>> 8) & 0xff)) >>> 0; h = Math.imul(h, 16777619) >>> 0;
  h = (h ^ ((v >>> 16) & 0xff)) >>> 0; h = Math.imul(h, 16777619) >>> 0;
  h = (h ^ ((v >>> 24) & 0xff)) >>> 0; h = Math.imul(h, 16777619) >>> 0;
  return h;
}

// ------------------------------------------------------------------ faux moteur

function fauxMoteur(joueurLocal) {
  const m = {
    t: 0,
    h: 2166136261,
    vit: 100,
    pause: false,
    file: [], // [{tick, joueur, valeur}] : commandes reçues, appliquées quand leur tick est joué
    sortante: [], // valeurs produites par le « joueur », pas encore sorties
    fichiers: new Map(),
    dv: 0,
    dp: 0,
    ticksJoues: 0,
    historique: new Map(), // tick (frontière de groupe) → état, pour comparer les clients
  };
  return {
    _m: m,
    activer() { return true; },
    desactiver() {},
    jeuEnCours: () => true,
    villeQuittee: () => false,
    refusMenu: () => 0,
    tick: () => m.t,
    vitesse: () => m.vit,
    enPause: () => m.pause,
    // La vitesse et la pause font partie de l'état (comme dans la vraie sauvegarde) : appliquées à des ticks
    // différents chez deux joueurs, elles les font diverger.
    vitesseAppliquer(pct, pause) {
      if (pct !== m.vit || !!pause !== m.pause) m.h = fnv(fnv(m.h, 0x76697465), pct + (pause ? 100000 : 0));
      m.vit = pct;
      m.pause = !!pause;
    },
    demandeVitesse() { const v = m.dv; m.dv = 0; return v; },
    demandePause() { const v = m.dp; m.dp = 0; return v; },
    sortie() {
      const o = new Uint8Array(4 * m.sortante.length);
      const dv = new DataView(o.buffer);
      m.sortante.forEach((v, i) => dv.setUint32(4 * i, v, true));
      m.sortante = [];
      return o;
    },
    entree(joueur, tick, octets) {
      if (octets.length % 4) return false;
      const dv = new DataView(octets.buffer, octets.byteOffset, octets.byteLength);
      for (let i = 0; i < octets.length; i += 4) m.file.push({ tick, joueur, valeur: dv.getUint32(i, true) });
      return true;
    },
    avancer(n) {
      for (let k = 0; k < n; k++) {
        const restantes = [];
        for (const c of m.file) {
          if (c.tick === m.t) {
            m.h = fnv(fnv(fnv(m.h, c.tick), c.joueur), c.valeur);
          } else if (c.tick > m.t) {
            restantes.push(c);
          }
        }
        m.file = restantes;
        m.t++;
        m.h = fnv(m.h, m.t);
        m.ticksJoues++;
        if (m.t % 5 === 0) m.historique.set(m.t, m.h);
      }
      return n;
    },
    empreinte() {
      const o = new Uint8Array(8);
      const dv = new DataView(o.buffer);
      dv.setUint32(0, m.h, true);
      dv.setUint32(4, fnv(m.h, 0x5a5a5a5a), true);
      return o;
    },
    sauvegarder(chemin) {
      const o = new Uint8Array(8);
      const dv = new DataView(o.buffer);
      dv.setUint32(0, m.t, true);
      dv.setUint32(4, m.h, true);
      m.fichiers.set(chemin, o);
      return true;
    },
    lireFichier(chemin) { return m.fichiers.get(chemin).slice(); },
    ecrireFichier(chemin, octets) { m.fichiers.set(chemin, octets.slice()); },
    charger(chemin) {
      const o = m.fichiers.get(chemin);
      if (!o || o.length < 8) return false;
      const dv = new DataView(o.buffer, o.byteOffset, o.byteLength);
      m.t = dv.getUint32(0, true);
      m.h = dv.getUint32(4, true);
      m.file = [];
      return true;
    },
    // Ce que ferait l'interface du joueur.
    commande(v) { m.sortante.push(v >>> 0); },
    demanderVitesse(delta) { m.dv += delta; },
    demanderPause() { m.dp++; },
    joueurLocal,
  };
}

// ------------------------------------------------------------------ mini-relais

class MiniRelais {
  constructor(reseau) {
    this.r = reseau;
    this.conns = [];
    this.salons = new Map();
    this.bloques = new Map(); // joueur → instant jusqu'auquel une connexion échoue
    this.stats = { binaires: 0, octets: 0, jetes: 0, pings: [0, 0] }; // pings : demandes, réponses relayées
    this.bis = []; // second chemin (option dupliquer) : { cible, due, m }, sans ordre
  }

  delai(c) {
    const a = this.r.alea;
    const lat = this.r.latencePour(c.joueurClient);
    return Math.max(0, a.normale(lat.latenceMs / 2, lat.gigueMs / 2));
  }

  // Transport injecté dans creerLockstep (même interface que transportWebSocket).
  transportPour(joueurClient) {
    const relais = this;
    return {
      ouvrir(url, ecouteur) {
        const c = { joueurClient, ecouteur, joueur: -1, salon: null, actif: false, noir: false, fermeClient: false,
          fermeRelais: false, montant: [], descendant: [], dueMont: 0, dueDesc: 0 };
        relais.conns.push(c);
        relais.monter(c, { kind: 'ouvrir', url });
        return {
          envoyer(m) {
            if (c.fermeClient) return false;
            relais.monter(c, { kind: 'msg', m: typeof m === 'string' ? m : new Uint8Array(m) });
            return true;
          },
          fermer() {
            if (!c.fermeClient) {
              c.fermeClient = true;
              relais.monter(c, { kind: 'fermer' });
            }
          },
          _c: c,
        };
      },
    };
  }

  monter(c, item) {
    item.due = Math.max(c.dueMont, this.r.t + this.delai(c));
    c.dueMont = item.due;
    c.montant.push(item);
  }

  descendre(c, item) {
    item.due = Math.max(c.dueDesc, this.r.t + this.delai(c));
    c.dueDesc = item.due;
    c.descendant.push(item);
  }

  tic() {
    const t = this.r.t;
    for (const c of this.conns) {
      while (c.montant.length && c.montant[0].due <= t) {
        const item = c.montant.shift();
        if (c.noir) { this.stats.jetes++; continue; }
        this.traiter(c, item);
      }
    }
    for (const c of this.conns) {
      while (c.descendant.length && c.descendant[0].due <= t) {
        const item = c.descendant.shift();
        if (c.noir) { this.stats.jetes++; continue; }
        if (item.kind === 'ouvert') c.ecouteur.ouvert();
        else if (item.kind === 'msg') c.ecouteur.message(item.m);
        else if (item.kind === 'ferme') c.ecouteur.ferme(item.code);
        else if (item.kind === 'erreur') c.ecouteur.erreur();
      }
    }
    if (this.bis.length) {
      const restants = [];
      for (const b of this.bis) {
        if (b.due > t) restants.push(b);
        else if (b.cible.actif && !b.cible.fermeRelais && !b.cible.noir) b.cible.ecouteur.message(b.m);
      }
      this.bis = restants;
    }
    if (t % 1000 === 0) {
      this.conns = this.conns.filter((c) => !((c.fermeClient || c.fermeRelais) && !c.montant.length && !c.descendant.length));
    }
  }

  connexionDe(joueur) {
    return this.conns.find((c) => c.actif && !c.fermeRelais && c.joueur === joueur) || null;
  }

  actives(salon) {
    return [...salon.conns].filter((c) => c.actif && !c.fermeRelais);
  }

  etatJoueurs(salon) {
    const connectes = new Set(this.actives(salon).filter((c) => !c.noir).map((c) => c.joueur));
    const etat = [];
    salon.jetons.forEach((jeton, joueur) => {
      if (jeton !== null) etat.push({ joueur, connecte: connectes.has(joueur), pseudo: salon.pseudos[joueur] || '' });
    });
    return etat;
  }

  erreur(c, code) {
    this.descendre(c, { kind: 'ouvert' });
    this.descendre(c, { kind: 'msg', m: JSON.stringify({ type: 'erreur', code, message: code }) });
    this.descendre(c, { kind: 'ferme', code: 4000 });
    c.fermeRelais = true;
  }

  annoncer(salon, message, sauf) {
    const texte = JSON.stringify({ ...message, joueurs: this.etatJoueurs(salon) });
    for (const c of this.actives(salon)) {
      if (c !== sauf) this.descendre(c, { kind: 'msg', m: texte });
    }
  }

  traiter(c, item) {
    if (item.kind === 'ouvrir') this.accepter(c, item.url);
    else if (item.kind === 'fermer') this.depart(c);
    else if (item.kind === 'msg' && c.actif && !c.fermeRelais) {
      if (typeof item.m === 'string') {
        if (item.m === 'ping') this.descendre(c, { kind: 'msg', m: 'pong' });
      } else {
        this.binaire(c, item.m);
      }
    }
  }

  accepter(c, url) {
    const u = new URL(url);
    if (u.searchParams.get('version') !== String(LS.VERSION_PROTOCOLE)) return this.erreur(c, 'version');
    if (this.r.t < (this.bloques.get(c.joueurClient) || 0)) {
      this.descendre(c, { kind: 'erreur' }); // réseau injoignable
      c.fermeRelais = true;
      return;
    }
    const pseudo = (u.searchParams.get('pseudo') || '').slice(0, 20);
    if (u.pathname === '/creer') {
      let code = '';
      for (let i = 0; i < 6; i++) code += ALPHABET[Math.floor(this.r.alea() * ALPHABET.length)];
      const salon = { code, joueursMax: Number(u.searchParams.get('joueurs') || 2), info: u.searchParams.get('info') || '',
        jetons: ['jeton-' + code + '-0'], pseudos: [pseudo], conns: new Set() };
      this.salons.set(code, salon);
      return this.accepterJoueur(c, salon, 0, false);
    }
    const m = u.pathname.match(/^\/rejoindre\/([^/]+)$/);
    const salon = m && this.salons.get(m[1].toUpperCase());
    if (!salon) return this.erreur(c, 'salon-inconnu');
    const jeton = u.searchParams.get('jeton');
    if (jeton) {
      const joueur = salon.jetons.indexOf(jeton);
      if (joueur < 0) return this.erreur(c, 'jeton-invalide');
      for (const ancienne of this.actives(salon)) {
        if (ancienne.joueur === joueur) {
          ancienne.actif = false;
          ancienne.fermeRelais = true;
          this.descendre(ancienne, { kind: 'ferme', code: 4005 });
        }
      }
      return this.accepterJoueur(c, salon, joueur, true);
    }
    const joueur = salon.jetons.length;
    if (joueur >= salon.joueursMax) return this.erreur(c, 'salon-plein');
    salon.jetons.push('jeton-' + salon.code + '-' + joueur);
    salon.pseudos.push(pseudo);
    return this.accepterJoueur(c, salon, joueur, false);
  }

  accepterJoueur(c, salon, joueur, reconnexion) {
    c.joueur = joueur;
    c.salon = salon;
    c.actif = true;
    salon.conns.add(c);
    this.descendre(c, { kind: 'ouvert' });
    this.descendre(c, { kind: 'msg', m: JSON.stringify({ type: 'bienvenue', version: LS.VERSION_PROTOCOLE, code: salon.code,
      joueur, jeton: salon.jetons[joueur], joueursMax: salon.joueursMax, info: salon.info, reconnexion,
      joueurs: this.etatJoueurs(salon) }) });
    this.annoncer(salon, { type: reconnexion ? 'joueur-revenu' : 'joueur-arrive', joueur }, c);
  }

  binaire(c, octets) {
    if (octets.length < 8 || !TYPES_CONNUS.has(octets[0])) return;
    const type = octets[0];
    const dest = octets[2];
    if (TYPES_POUR_TOUS.has(type) && dest !== 255) return;
    if (type === TYPE.CONNEXION && dest >= 254) return; // à un joueur précis seulement
    this.stats.binaires++;
    this.stats.octets += octets.length;
    if (type === TYPE.PING && octets.length > 8 && octets[8] <= 1) this.stats.pings[octets[8]]++;
    octets[1] = c.joueur;
    const o = this.r.options;
    for (const cible of this.actives(c.salon)) {
      if (dest === 255 || (dest === 254 && cible !== c) || dest === cible.joueur) {
        const item = { kind: 'msg', m: new Uint8Array(octets) };
        if (cible === c && o.echoMs) {
          // Écho en retard, sans retenir le reste du flux (hors de la file ordonnée de la connexion).
          this.bis.push({ cible, due: this.r.t + this.delai(cible) + o.echoMs, m: item.m });
        } else {
          this.descendre(cible, item);
        }
        if (o.dupliquer && cible !== c && DUPLIQUES.has(type)) {
          const d = o.dupliquer;
          this.bis.push({ cible, due: this.r.t + Math.max(0, this.r.alea.normale(d.latenceMs, d.gigueMs || 0)), m: new Uint8Array(octets) });
        }
      }
    }
  }

  depart(c) {
    if (!c.actif) return;
    c.actif = false;
    const salon = c.salon;
    if (!this.actives(salon).some((a) => a.joueur === c.joueur)) this.annoncer(salon, { type: 'joueur-parti', joueur: c.joueur }, null);
  }

  // Coupure propre : le relais ferme la connexion ; aucune connexion possible pendant ms.
  couper(joueur, ms) {
    const c = this.connexionDe(joueur);
    this.bloques.set(joueur, this.r.t + ms);
    if (!c) return;
    c.fermeRelais = true;
    this.descendre(c, { kind: 'ferme', code: 1006 });
    this.depart(c);
  }

  // Coupure silencieuse : la connexion devient un trou noir (rien ne passe, aucune fermeture, pour toujours) ;
  // aucune nouvelle connexion possible pendant ms. Le client doit s'en apercevoir lui-même.
  silence(joueur, ms) {
    const c = this.connexionDe(joueur);
    this.bloques.set(joueur, this.r.t + ms);
    if (c) c.noir = true;
  }
}

// ------------------------------------------------------------------ faux canal direct (chantier 2, tâche 6)
//
// Même interface que canalWebRTC() de lockstep.js. Négociation : l'initiateur signale une « offre », l'autre
// répond ; le canal s'ouvre chez les deux après la latence du lien direct (sauf paire refusée). Les messages
// gardent leur ordre (canal fiable et ordonné, comme le canal de données WebRTC).

class LiensDirects {
  constructor(reseau) {
    this.r = reseau;
    this.bouts = new Map(); // id → bout de l'initiateur, en attente de la réponse
    this.file = []; // { due, action }
    this.ouverts = []; // paires de bouts ouverts
    this.stats = { messages: 0, negociations: 0 };
    this.suivant = 1;
  }

  config() { return this.r.options.direct; }

  refuse(a, b) {
    const c = this.config();
    return !c || (c.refuse || []).some(([x, y]) => (x === a && y === b) || (x === b && y === a));
  }

  delai() {
    const c = this.config();
    return Math.max(1, this.r.alea.normale(c.latenceMs || 0, c.gigueMs || 0));
  }

  plus_tard(ms, action) { this.file.push({ due: this.r.t + ms, action }); }

  tic() {
    if (!this.file.length) return;
    const t = this.r.t;
    const prets = this.file.filter((f) => f.due <= t);
    this.file = this.file.filter((f) => f.due > t);
    prets.sort((x, y) => x.due - y.due);
    for (const f of prets) f.action();
  }

  canalPour(local) {
    const liens = this;
    return {
      ouvrir(joueur, initiateur, signaler, ecouteur) {
        const bout = { local, distant: joueur, ecouteur, autre: null, ferme: false, ouvert: false, dueEnvoi: 0 };
        if (initiateur) {
          bout.id = liens.suivant++;
          liens.bouts.set(bout.id, bout);
          liens.stats.negociations++;
          const c = liens.config();
          if (c.offresPerdues > 0) {
            c.offresPerdues--; // signal perdu en route : la négociation reste en suspens
          } else {
            liens.plus_tard(1, () => signaler({ offre: bout.id }));
          }
        }
        bout.signaler = signaler;
        return {
          recevoirSignal(objet) {
            if (bout.ferme) return;
            if (objet.offre !== undefined) {
              const initial = liens.bouts.get(objet.offre);
              if (!initial || initial.ferme || liens.refuse(local, joueur)) return;
              liens.bouts.delete(objet.offre);
              bout.autre = initial;
              initial.autre = bout;
              signaler({ reponse: objet.offre });
            } else if (objet.reponse !== undefined && bout.autre) {
              const d = liens.delai();
              liens.plus_tard(d, () => liens.ouvrir(bout));
            }
          },
          envoyer(octets) {
            if (!bout.ouvert || bout.ferme || !bout.autre) return false;
            const autre = bout.autre;
            const copie = new Uint8Array(octets);
            bout.dueEnvoi = Math.max(bout.dueEnvoi, liens.r.t + liens.delai());
            liens.stats.messages++;
            liens.plus_tard(bout.dueEnvoi - liens.r.t, () => {
              if (!autre.ferme && autre.ouvert) autre.ecouteur.message(copie);
            });
            return true;
          },
          fermer() { liens.fermer(bout, false); },
          _bout: bout,
        };
      },
    };
  }

  ouvrir(bout) {
    const autre = bout.autre;
    if (!autre || bout.ferme || autre.ferme || bout.ouvert) return;
    bout.ouvert = autre.ouvert = true;
    this.ouverts.push([bout, autre]);
    bout.ecouteur.ouvert();
    autre.ecouteur.ouvert();
  }

  fermer(bout, prevenirLocal) {
    if (bout.ferme) return;
    bout.ferme = true;
    if (prevenirLocal) bout.ecouteur.ferme();
    const autre = bout.autre;
    if (autre && !autre.ferme) {
      autre.ferme = true;
      this.plus_tard(1, () => autre.ecouteur.ferme());
    }
    this.ouverts = this.ouverts.filter(([x, y]) => x !== bout && y !== bout);
  }

  // Coupe le lien direct entre deux joueurs (les deux bouts sont prévenus).
  couper(a, b) {
    for (const [x, y] of this.ouverts.slice()) {
      if ((x.local === a && x.distant === b) || (x.local === b && x.distant === a)) this.fermer(x, true);
    }
  }
}

// ------------------------------------------------------------------ réseau

function creerReseau(options) {
  const o = Object.assign({ joueurs: 2, latenceMs: 0, gigueMs: 0, graine: 1, lockstep: {}, latences: null, direct: null,
    commandesParSeconde: 1, dupliquer: null, echoMs: 0 }, options || {});
  const r = {
    t: 0,
    options: o,
    alea: aleatoire(o.graine),
    latencePour(j) {
      return (o.latences && o.latences[j]) || { latenceMs: o.latenceMs, gigueMs: o.gigueMs };
    },
  };
  const relais = new MiniRelais(r);
  const liens = new LiensDirects(r);
  const clients = [];
  // Ce que voit le joueur : blocageMs = temps passé dans un trou de plus de 2 ticks sans tick joué (personnages figés
// ou qui avancent par à-coups) ; arrets = trous de plus de 100 ms entre deux ticks joués.
const mesure = { jeuMs: [], blocageMs: [], attentesVues: 0, dernierTick: [], ticksVus: [], arrets: [] };

  function nouveauClient(j, stockage) {
    const moteur = fauxMoteur(j);
    const st = stockage || (() => {
      let v = null;
      return { lire: () => v, ecrire: (x) => { v = x; }, effacer: () => { v = null; } };
    })();
    const lock = LS.creerLockstep(Object.assign({
      moteur,
      transport: relais.transportPour(j),
      horloge: { maintenant: () => r.t },
      stockage: st,
      base: 'mem://relais',
      joueurs: o.joueurs,
      canalDirect: o.direct ? liens.canalPour(j) : undefined,
    }, o.lockstep));
    return { j, moteur, lock, stockage: st, aleaCmd: aleatoire(o.graine * 131 + j * 7919 + 1), prochaineCmd: 0 };
  }

  for (let j = 0; j < o.joueurs; j++) {
    clients.push(nouveauClient(j));
    mesure.jeuMs.push(0);
    mesure.blocageMs.push(0);
    mesure.dernierTick.push(0);
    mesure.ticksVus.push(0);
    mesure.arrets.push(0);
  }

  function pas(compter) {
    r.t++;
    relais.tic();
    liens.tic();
    for (const c of clients) {
      const s = c.lock.interne;
      if (compter && s.actif && c.prochaineCmd && r.t >= c.prochaineCmd) {
        c.moteur.commande(Math.floor(c.aleaCmd() * 1e9));
        c.prochaineCmd = r.t + Math.round(1000 / o.commandesParSeconde * (0.5 + c.aleaCmd()));
      } else if (compter && s.actif && !c.prochaineCmd) {
        c.prochaineCmd = r.t + Math.round(1000 * c.aleaCmd());
      }
      c.lock.pomper();
      const joues = c.moteur._m.ticksJoues;
      if (!compter || !s.actif || c.moteur.enPause()) {
        mesure.dernierTick[c.j] = r.t;
      } else {
        mesure.jeuMs[c.j]++;
        if (joues !== mesure.ticksVus[c.j]) {
          if (r.t - mesure.dernierTick[c.j] > 100) mesure.arrets[c.j]++;
          mesure.dernierTick[c.j] = r.t;
        } else if (r.t - mesure.dernierTick[c.j] > 2 * LS.msParTick(c.moteur.vitesse())) {
          mesure.blocageMs[c.j]++;
        }
      }
      mesure.ticksVus[c.j] = joues;
    }
    if (compter && r.t % 100 === 0) {
      for (const c of clients) {
        if (c.lock.etat().phase === 'attente') mesure.attentesVues++;
      }
    }
  }

  function attendre(cond, msMax) {
    for (let i = 0; i < msMax; i++) {
      if (cond()) return true;
      pas(false);
    }
    return cond();
  }

  // Création du salon, arrivées, « Prêt », chargement de la partie chez tous.
  const hote = clients[0].lock;
  hote.creer(o.joueurs, 'Coop', 'Hote');
  if (!attendre(() => !!hote.interne.code, 20000)) throw new Error('salon non créé');
  for (let j = 1; j < o.joueurs; j++) clients[j].lock.rejoindre(hote.interne.code, 'Joueur' + j);
  if (!attendre(() => hote.interne.salon.filter((p) => p.connecte).length === o.joueurs &&
    clients.every((c) => c.lock.interne.connecte), 20000)) throw new Error('joueurs non arrivés');
  for (const c of clients) c.lock.pret(true);
  if (!attendre(() => clients.every((c) => c.lock.interne.actif), 30000)) throw new Error('partie non démarrée');
  const tickDepart = clients.map((c) => c.moteur._m.ticksJoues);

  return {
    clients,
    relais,
    get t() { return r.t; },
    avancer(ms) {
      for (let i = 0; i < ms; i++) pas(true);
    },
    // Change la latence en cours de partie (pic, réseau qui s'améliore…).
    regler(reglage) { Object.assign(o, reglage); },
    couper(joueur, ms) { relais.couper(joueur, ms); },
    couperDirect(a, b) { liens.couper(a, b); },
    liens,
    silence(joueur, ms) { relais.silence(joueur, ms); },
    // Page rechargée : nouveau client (nouveau moteur, état perdu) qui reprend la session gardée.
    recharger(joueur) {
      const ancien = clients[joueur];
      const st = ancien.stockage;
      const c = nouveauClient(joueur, st);
      clients[joueur] = c;
      c.lock.reprendre();
      return c;
    },
    mesures() {
      const ticks = clients.map((c, i) => c.moteur._m.ticksJoues - (tickDepart[i] || 0));
      // États identiques : les 50 dernières frontières de groupe connues de tous ont le même état.
      const communs = [...clients[0].moteur._m.historique.keys()]
        .filter((t) => clients.every((c) => c.moteur._m.historique.has(t)))
        .sort((a, b) => a - b).slice(-50);
      const etatsIdentiques = communs.length > 0 && communs.every((t) =>
        clients.every((c) => c.moteur._m.historique.get(t) === clients[0].moteur._m.historique.get(t)));
      return {
        ticks,
        jeuMs: mesure.jeuMs.slice(),
        blocageMs: mesure.blocageMs.slice(),
        fractionBloquee: mesure.blocageMs.map((b, i) => (mesure.jeuMs[i] ? b / mesure.jeuMs[i] : 1)),
        divergences: clients.reduce((n, c) => n + c.lock.stats.divergences, 0),
        etatsIdentiques,
        frontieresComparees: communs.length,
        attentesVues: mesure.attentesVues,
        arrets: mesure.arrets.slice(),
        D: clients.map((c) => (typeof c.lock.interne.D === 'number' ? c.lock.interne.D : 2)),
        chemins: clients.map((c) => c.lock.etat().chemins || {}),
        resyncs: clients[0].lock.stats.resyncsHote,
      };
    },
  };
}

module.exports = { creerReseau, fauxMoteur, aleatoire };
