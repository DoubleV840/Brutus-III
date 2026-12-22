// Brutus III (M6b) : client réseau lockstep (docs/protocole.md, « Ce qui est fait côté client »).
//
// Script classique, sans accès au DOM : il est inséré tel quel dans la page (web/shell.html.in, par
// moteur/CMakeLists.txt) et chargé sous Node par les tests (outils/test-reseau-memoire.mjs).
// Contraintes : la page passe par configure_file, donc aucun dollar suivi d'accolade, aucune
// accolade triple, aucun marqueur entre arobases, ni fermeture de balise script dans ce fichier.
//
// Tout ce qui touche au monde extérieur est injecté : horloge, transport (WebSocket), stockage
// (sessionStorage), moteur (wasm). Le client ne décide que du lockstep :
//  - un TOUR par groupe de 5 ticks (voir docs/protocole.md pour la raison), délai d'entrée de 2 groupes ;
//  - un groupe n'est joué que quand les TOUR de tous les joueurs attendus sont arrivés ;
//  - vitesse et pause partagées (message VITESSE avec tick d'effet) ;
//  - sauvegarde envoyée par l'hôte à l'arrivée ou au retour d'un joueur, rechargée par tous ;
//  - empreinte tous les 250 ticks, resynchronisation de tous si elles diffèrent ;
//  - reconnexion par jeton, ping et détection des coupures silencieuses ;
//  - Coop (M7), hors lockstep : chat, latence entre joueurs (PING), vue et curseur des autres
//    (PRESENCE), signaux sur la carte (SIGNAL). Rien de cela n'entre dans la simulation.
(function (racine) {
  "use strict";

  var VERSION_PROTOCOLE = 2; // chantier 2 : flux de jeu numéroté (TOUR, VITESSE, EMPREINTE)
  // PRET (lobby) : u8 1 prêt / 0 pas prêt, envoyé à tous, hors lockstep.
  var TYPE = { TOUR: 1, VITESSE: 2, EMPREINTE: 3, SAUVEGARDE_DEMANDE: 4, SAUVEGARDE: 5, CHAT: 16, PING: 17, PRESENCE: 18, SIGNAL: 19, PRET: 20, CONNEXION: 21 };
  var DEST_TOUS = 255;
  var DEST_AUTRES = 254;
  var ENTETE = 8;
  var TAILLE_MAX_MESSAGE = 65536;
  var ENTETE_MORCEAU = 12;
  var MORCEAU = 60000;
  var SAUVEGARDE_MAX = 8 * 1024 * 1024;
  var JOUEURS_MAX = 4;
  // Chantier 2 (12/2026) : les TOUR, VITESSE et EMPREINTE d'un joueur forment son « flux », numéroté (u32 en tête
  // des données, remis à 0 à chaque époque). Il peut arriver en double ou dans le désordre (relais et connexion
  // directe) : chacun l'applique dans l'ordre de l'émetteur, une seule fois.
  var FLUX_TAMPON_MAX = 64;
  var ATTENTE_LIMITE_MS = 60000; // audit B1 : coupé par la limite de débit du relais, on revient au bout d'une minute
  var MESSAGE_VERSION = "Une nouvelle version du jeu est en ligne : rechargez la page.";
  // Chantier 2 : délai d'entrée adaptatif. Chaque client règle son avance (s.D, en groupes) sur la latence mesurée
  // vers les autres joueurs ; o.delai reste le nombre de groupes vides au début d'une époque, le même chez tous.
  var DELAI_MAX_MS = 600; // avance maximale, en millisecondes de jeu
  var MARGE_MIN_MS = 20;
  var ALLERS_RETOURS_GARDES = 10;
  // D baisse toutes les 5 s d'au plus un groupe ou 80 ms de jeu (le plus grand des deux) ; il monte tout de suite
  // et redescend aussitôt sous 600 ms de jeu quand la vitesse baisse.
  var BAISSE_DELAI_MS = 5000;
  var BAISSE_DELAI_PAS_MS = 80;
  // Chantier 2 : connexion directe entre joueurs (WebRTC). Le relais reste le chemin de référence : ces messages-là
  // partent AUSSI par chaque canal direct ouvert, et le premier arrivé sert (flux numéroté, PING dédoublonné).
  var TYPES_DIRECTS = {};
  TYPES_DIRECTS[1] = TYPES_DIRECTS[2] = TYPES_DIRECTS[3] = TYPES_DIRECTS[17] = TYPES_DIRECTS[18] = true;
  var RENEGOCIATION_MS = 10000; // au plus une négociation par paire toutes les 10 s
  var RENEGOCIATION_MAX_MS = 300000; // puis 20 s, 40 s… jusqu'à 5 min tant que le direct ne s'ouvre pas
  var STUN = "stun:stun.cloudflare.com:3478";
  // Préfixe de la SAUVEGARDE (ajouté par ce client devant les octets de la sauvegarde du moteur) :
  // « BR3S », version, drapeaux, époque, nombre de joueurs attendus, leurs numéros, vitesse (u16), pause (u8),
  // puis, si la sauvegarde est compressée (drapeau bit 0), sa taille d'origine (u32) avant les octets deflate.
  var MAGIE = [0x42, 0x52, 0x33, 0x53];
  var VERSION_PREFIXE = 2;
  var COMPRESSEE = 1;
  var SAUVEGARDE_MAX = 8 * 1024 * 1024; // une sauvegarde décompressée de plus de 8 Mo est refusée
  var VITESSES = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100, 200, 300, 500];
  var MS_PAR_TICK = [702, 502, 352, 242, 162, 112, 82, 57, 37, 22, 16];
  var MS_PAR_TICK_RAPIDE = [702, 16, 8, 5, 3, 2];

  // Chantier 1 (12/2026) : rapport de partie (POST /rapport du relais, voir docs/protocole.md).
  var RAPPORT_LIGNES = 400;
  var RAPPORT_OCTETS = 60000; // le relais refuse au-delà de 65536

  var DEFAUTS = {
    groupe: 5, // ticks par TOUR
    delai: 2, // groupes de délai d'entrée (80 à 160 ms de jeu à vitesse normale)
    empreinteGroupes: 50, // une empreinte tous les 250 ticks
    pingMs: 5000, // chantier 2 : ping du relais toutes les 5 s (servi sans réveiller le salon)…
    morteMs: 15000, // … connexion jugée morte après 15 s sans aucun message (au lieu de 45 s)
    attenteMs: 3000, // « En attente de … » affiché après 3 s sans progrès (au lieu de 10 s)
    essaisMs: [1000, 2000, 4000, 8000],
    rattrapageGroupes: 40,
    maxGroupesParPompe: 200,
    demandeSauvegardeMs: 5000,
    reessaiResyncMs: 1000,
    divergencesMax: 3, // divergences réparées par resynchronisation tolérées dans la fenêtre ci-dessous
    fenetreDivergencesMs: 600000,
    recuperationMs: 60000, // hôte qui attend sa partie auprès d'un invité : au-delà, il abandonne
    pomperSurMessage: false, // page : traiter aussi à chaque message reçu (les minuteries d'un onglet masqué sont ralenties)
    libre: false, // tests : pas de cadencement, les groupes se jouent dès qu'ils sont complets
    cadenceSouple: true, // chantier 2 : ticks jusqu'à 20 % plus lents quand la réserve de groupes complets baisse
    chemin: "/tmp/brutus-reseau.svx",
    joueurs: 2,
    // M7 (Coop)
    presenceMs: 150, // au plus une présence par 150 ms quand elle change
    presenceMaxMs: 2000, // et au moins une toutes les 2 s
    latenceMs: 1000, // mesure de latence entre joueurs (chantier 2 : sert au délai d'entrée adaptatif)
    chatMax: 50, // lignes de chat gardées
    chatOctets: 400, // longueur maximale d'un message
  };

  // ---------------------------------------------------------------- messages binaires

  function encoder(type, tick, donnees, dest, epoque) {
    var d = donnees || new Uint8Array(0);
    var m = new Uint8Array(ENTETE + d.length);
    m[0] = type;
    m[1] = 0; // écrit par le relais
    m[2] = dest === undefined ? DEST_TOUS : dest;
    m[3] = epoque || 0;
    new DataView(m.buffer).setUint32(4, tick >>> 0, true);
    m.set(d, ENTETE);
    return m;
  }

  function decoder(octets) {
    var m = octets;
    var v = new DataView(m.buffer, m.byteOffset, m.byteLength);
    return { type: m[0], joueur: m[1], dest: m[2], epoque: m[3], tick: v.getUint32(4, true), donnees: m.subarray(ENTETE) };
  }

  function nouvelIdentifiant() {
    var v = new Uint32Array(1);
    do {
      if (racine.crypto && racine.crypto.getRandomValues) {
        racine.crypto.getRandomValues(v);
      } else {
        v[0] = Math.floor(Math.random() * 4294967296);
      }
    } while (v[0] === 0);
    return v[0];
  }

  function morceauxSauvegarde(charge, tick, epoque, dest) {
    if (charge.length > SAUVEGARDE_MAX) {
      throw new Error("sauvegarde trop grosse");
    }
    var id = nouvelIdentifiant();
    var messages = [];
    for (var pos = 0; pos === 0 || pos < charge.length; pos += MORCEAU) {
      var part = charge.subarray(pos, pos + MORCEAU);
      var d = new Uint8Array(ENTETE_MORCEAU + part.length);
      var v = new DataView(d.buffer);
      v.setUint32(0, id, true);
      v.setUint32(4, charge.length, true);
      v.setUint32(8, pos, true);
      d.set(part, ENTETE_MORCEAU);
      messages.push(encoder(TYPE.SAUVEGARDE, tick, d, dest, epoque));
    }
    return messages;
  }

  // Recolle les morceaux d'une sauvegarde (mêmes règles que Reception dans serveur-multi/client/client.mjs).
  function Reception() {
    this.erreur = null;
    this.raz();
  }
  Reception.prototype.raz = function () {
    this.id = null;
    this.tampon = null;
    this.total = 0;
    this.recus = 0;
  };
  Reception.prototype.rejeter = function (raison) {
    this.raz();
    this.erreur = raison;
    return null;
  };
  Reception.prototype.ajouter = function (donnees) {
    this.erreur = null;
    if (donnees.length < ENTETE_MORCEAU) {
      return this.rejeter("morceau trop court");
    }
    var v = new DataView(donnees.buffer, donnees.byteOffset, donnees.byteLength);
    var id = v.getUint32(0, true);
    var total = v.getUint32(4, true);
    var pos = v.getUint32(8, true);
    var part = donnees.subarray(ENTETE_MORCEAU);
    if (pos === 0) {
      if (id === 0) {
        return this.rejeter("identifiant nul");
      }
      if (total > SAUVEGARDE_MAX) {
        return this.rejeter("sauvegarde trop grosse");
      }
      this.raz();
      this.id = id;
      this.total = total;
      this.tampon = new Uint8Array(total);
    } else if (id !== this.id) {
      this.erreur = "début du transfert manquant";
      return null;
    } else if (total !== this.total || pos !== this.recus) {
      return this.rejeter("morceau hors séquence (doublon ou trou)");
    }
    if (part.length === 0 && total !== 0) {
      return this.rejeter("morceau vide");
    }
    if (pos + part.length > total) {
      return this.rejeter("morceau hors bornes");
    }
    this.tampon.set(part, pos);
    this.recus += part.length;
    if (this.recus < total) {
      return null;
    }
    var complete = this.tampon;
    this.raz();
    return complete;
  };

  // Chantier 1 (12/2026) : l'octet de pause porte aussi, en bit 1, la marque « resynchronisation pour divergence »
  // (l'invité, qui ne compare pas les empreintes, sait ainsi qu'il a divergé). Un client plus ancien lit « === 1 » :
  // pause + divergence (3) y vaut « pas de pause » (versions mêlées seulement).
  // Chantier 2 : fflate (web/fflate.js) : variable globale dans la page, module sous Node.
  function bibliothequeFflate() {
    if (racine.fflate) {
      return racine.fflate;
    }
    if (typeof require === "function") {
      try {
        return require("./fflate.js");
      } catch (e) {
        return null;
      }
    }
    return null;
  }

  // Chantier 2 : la sauvegarde est compressée (deflate, niveau 6) quand on y gagne plus de 10 % : environ moitié
  // moins de données à envoyer à chaque resynchronisation.
  function fabriquerCharge(epoque, attendus, vitesse, pause, sauvegarde, divergence) {
    var n = attendus.length;
    var ff = bibliothequeFflate();
    var donnees = sauvegarde;
    var drapeaux = 0;
    if (ff && sauvegarde.length > 0) {
      var comprimee = ff.deflateSync(sauvegarde, { level: 6 });
      if (comprimee.length + 4 < sauvegarde.length * 0.9) {
        donnees = comprimee;
        drapeaux |= COMPRESSEE;
      }
    }
    var entete = 4 + 1 + 1 + 1 + 1 + n + 2 + 1 + (drapeaux & COMPRESSEE ? 4 : 0);
    var charge = new Uint8Array(entete + donnees.length);
    var p = 0;
    for (var i = 0; i < 4; i++) {
      charge[p++] = MAGIE[i];
    }
    charge[p++] = VERSION_PREFIXE;
    charge[p++] = drapeaux;
    charge[p++] = epoque;
    charge[p++] = n;
    for (var j = 0; j < n; j++) {
      charge[p++] = attendus[j];
    }
    charge[p++] = vitesse & 255;
    charge[p++] = (vitesse >> 8) & 255;
    charge[p++] = (pause ? 1 : 0) | (divergence ? 2 : 0);
    if (drapeaux & COMPRESSEE) {
      var l = sauvegarde.length;
      charge[p++] = l & 255;
      charge[p++] = (l >>> 8) & 255;
      charge[p++] = (l >>> 16) & 255;
      charge[p++] = (l >>> 24) & 255;
    }
    charge.set(donnees, p);
    return charge;
  }

  function lireCharge(charge) {
    if (charge.length < 12) {
      return null;
    }
    for (var i = 0; i < 4; i++) {
      if (charge[i] !== MAGIE[i]) {
        return null;
      }
    }
    if (charge[4] !== VERSION_PREFIXE) {
      return null;
    }
    var drapeaux = charge[5];
    var epoque = charge[6];
    var n = charge[7];
    var compressee = (drapeaux & COMPRESSEE) !== 0;
    if (n < 1 || n > JOUEURS_MAX || 8 + n + 3 + (compressee ? 4 : 0) > charge.length) {
      return null;
    }
    var attendus = [];
    for (var j = 0; j < n; j++) {
      if (charge[8 + j] >= JOUEURS_MAX) {
        return null;
      }
      attendus.push(charge[8 + j]);
    }
    var p = 8 + n;
    var info = {
      epoque: epoque,
      attendus: attendus,
      vitesse: charge[p] | (charge[p + 1] << 8),
      pause: (charge[p + 2] & 1) === 1,
      divergence: (charge[p + 2] & 2) !== 0,
      sauvegarde: charge.subarray(p + 3),
    };
    if (compressee) {
      var q = p + 3;
      var taille = (charge[q] | (charge[q + 1] << 8) | (charge[q + 2] << 16) | (charge[q + 3] << 24)) >>> 0;
      var ff = bibliothequeFflate();
      if (!ff || taille > SAUVEGARDE_MAX) {
        return null;
      }
      try {
        // Un octet de plus que la taille annoncée : une décompression qui la dépasse se voit et est refusée.
        var sortie = ff.inflateSync(charge.subarray(q + 4), { out: new Uint8Array(taille + 1) });
        if (sortie.length !== taille) {
          return null;
        }
        info.sauvegarde = sortie;
      } catch (e) {
        return null;
      }
    }
    return info;
  }

  function hex(octets) {
    var s = "";
    for (var i = 0; i < octets.length; i++) {
      s += (octets[i] < 16 ? "0" : "") + octets[i].toString(16);
    }
    return s;
  }

  function msParTick(pct) {
    if (pct < 10) {
      return 702;
    }
    if (pct <= 100) {
      return MS_PAR_TICK[Math.floor(pct / 10)];
    }
    return MS_PAR_TICK_RAPIDE[Math.floor(Math.min(pct, 500) / 100)];
  }

  function pasVitesse(pct, delta) {
    var i = 0;
    while (i < VITESSES.length - 1 && VITESSES[i] < pct) {
      i++;
    }
    i += delta;
    if (i < 0) {
      i = 0;
    }
    if (i > VITESSES.length - 1) {
      i = VITESSES.length - 1;
    }
    return VITESSES[i];
  }

  function nomJoueur(j) {
    return "Joueur " + (j + 1);
  }

  // ---------------------------------------------------------------- Chantier 3 : version du jeu
  // La version de chaque joueur voyage dans le message PRET du lobby, après l'octet « prêt » : JSON
  // {"n": date du commit en secondes, "r": révision, "p": "web" ou "app"}. Le relais ne lit pas les données ; un
  // client d'avant ce chantier n'envoie et ne lit que l'octet 0. Même révision = même jeu ; sinon la date dit
  // qui est en retard. La page de l'application pour ordinateur (chantier 4) donne plateforme "app".

  function encoderVersion(jeu) {
    var texte = JSON.stringify({ n: Number(jeu.numero) || 0, r: String(jeu.revision || "").slice(0, 80),
      p: jeu.plateforme === "app" ? "app" : "web" });
    return new TextEncoder().encode(texte);
  }

  // Version annoncée dans un PRET ; PRET d'un seul octet (client d'avant) : version inconnue, donc plus ancienne.
  function lireVersionPret(donnees) {
    var ancienne = { numero: 0, revision: "", plateforme: "" };
    if (!donnees || donnees.length <= 1) {
      return ancienne;
    }
    try {
      var v = JSON.parse(new TextDecoder().decode(donnees.subarray(1)));
      return { numero: Number(v.n) || 0, revision: String(v.r || ""), plateforme: v.p === "app" ? "app" : "web" };
    } catch (e) {
      return ancienne;
    }
  }

  // null : pas de version locale (aucune vérification) ; 0 même révision ; -1 la locale est plus ancienne ;
  // 1 la locale est plus récente ; 2 révisions différentes du même jour (ordre inconnu).
  function comparerVersions(locale, distante) {
    if (!locale || !locale.numero || !locale.revision || !distante) {
      return null;
    }
    if (distante.revision === locale.revision) {
      return 0;
    }
    if (!distante.numero || distante.numero < locale.numero) {
      return 1;
    }
    return distante.numero > locale.numero ? -1 : 2;
  }

  function messageVersion(cmp, distante, nom, plateformeLocale) {
    if (cmp === -1) {
      return nom + " a une version plus récente : " + (plateformeLocale === "app" ? "mets à jour l'application." : "recharge ta page.");
    }
    if (cmp === 1) {
      return nom + " a une version plus ancienne : il faut " +
        (distante && distante.plateforme === "app" ? "mettre à jour son application." : "recharger sa page.");
    }
    if (cmp === 2) {
      return "Versions du jeu différentes : rechargez la page tous les deux.";
    }
    return "";
  }

  // ---------------------------------------------------------------- adaptateurs

  // Transport WebSocket du navigateur (et de Node 22+). L'écouteur reçoit ouvert(), message(texte ou
  // Uint8Array), ferme(code), erreur().
  function transportWebSocket() {
    return {
      ouvrir: function (url, ecouteur) {
        var ws = new racine.WebSocket(url);
        ws.binaryType = "arraybuffer";
        ws.onopen = function () {
          ecouteur.ouvert();
        };
        ws.onmessage = function (e) {
          ecouteur.message(typeof e.data === "string" ? e.data : new Uint8Array(e.data));
        };
        ws.onclose = function (e) {
          ecouteur.ferme(e.code);
        };
        ws.onerror = function () {
          ecouteur.erreur();
        };
        return {
          envoyer: function (m) {
            if (ws.readyState !== 1) {
              return false;
            }
            ws.send(m);
            return true;
          },
          fermer: function () {
            ws.onopen = ws.onmessage = ws.onclose = ws.onerror = null;
            try {
              ws.close(1000, "fin");
            } catch (e) {
              /* déjà fermée */
            }
          },
        };
      },
    };
  }

  // Chantier 2 : canal direct entre deux navigateurs (WebRTC, canal de données fiable et ordonné). La négociation
  // (offre, réponse, candidats) passe par signaler(objet), que le client envoie à l'autre joueur par le relais
  // (message CONNEXION) ; recevoirSignal(objet) reçoit les siens. Un serveur STUN public sert à connaître son
  // adresse vue d'internet ; sur le même Wi-Fi, les adresses locales suffisent. Pas de serveur TURN : si le direct
  // échoue, le relais fait le travail comme avant.
  function canalWebRTC(options) {
    var serveurs = (options && options.iceServers) || [{ urls: STUN }];
    return {
      ouvrir: function (joueur, initiateur, signaler, ecouteur) {
        var pc = new racine.RTCPeerConnection({ iceServers: serveurs });
        var dc = null;
        var fini = false;
        var candidats = [];
        var distante = false;
        function finir() {
          if (!fini) {
            fini = true;
            ecouteur.ferme();
          }
        }
        function brancher(c) {
          dc = c;
          c.binaryType = "arraybuffer";
          c.onopen = function () {
            if (!fini) {
              ecouteur.ouvert();
            }
          };
          c.onmessage = function (e) {
            if (!fini && typeof e.data !== "string") {
              ecouteur.message(new Uint8Array(e.data));
            }
          };
          c.onclose = finir;
          c.onerror = finir;
        }
        function description() {
          var d = pc.localDescription;
          signaler({ d: { type: d.type, sdp: d.sdp } });
        }
        function ajouterCandidats() {
          while (candidats.length) {
            pc.addIceCandidate(candidats.shift()).catch(function () {});
          }
        }
        pc.onicecandidate = function (e) {
          if (e.candidate) {
            signaler({ c: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate });
          }
        };
        pc.onconnectionstatechange = function () {
          if (pc.connectionState === "failed" || pc.connectionState === "closed") {
            finir();
          }
        };
        if (initiateur) {
          brancher(pc.createDataChannel("brutus", { ordered: true }));
          pc.createOffer()
            .then(function (offre) { return pc.setLocalDescription(offre); })
            .then(description)
            .catch(finir);
        } else {
          pc.ondatachannel = function (e) {
            brancher(e.channel);
          };
        }
        return {
          recevoirSignal: function (objet) {
            if (fini || !objet) {
              return;
            }
            if (objet.d) {
              pc.setRemoteDescription(objet.d)
                .then(function () {
                  distante = true;
                  ajouterCandidats();
                  if (objet.d.type === "offer") {
                    return pc.createAnswer()
                      .then(function (reponse) { return pc.setLocalDescription(reponse); })
                      .then(description);
                  }
                })
                .catch(finir);
            } else if (objet.c) {
              candidats.push(objet.c);
              if (distante) {
                ajouterCandidats();
              }
            }
          },
          envoyer: function (octets) {
            // Tampon plein (lien saturé) : on n'insiste pas, le relais porte aussi le message.
            if (fini || !dc || dc.readyState !== "open" || dc.bufferedAmount > 1048576) {
              return false;
            }
            try {
              dc.send(octets);
              return true;
            } catch (e) {
              return false;
            }
          },
          fermer: function () {
            fini = true;
            try {
              if (dc) {
                dc.close();
              }
              pc.close();
            } catch (e) {
              /* déjà fermé */
            }
          },
        };
      },
    };
  }

  // Moteur wasm (Module d'Emscripten). L'échange passe par le tampon statique du moteur
  // (brutus_reseau_tampon) ; HEAPU8 est relu à chaque accès (la mémoire peut avoir grandi).
  function moteurEmscripten(M) {
    var pointeur = null;
    function appel(nom, types, args) {
      return M.ccall(nom, "number", types, args);
    }
    function tampon() {
      if (pointeur === null) {
        pointeur = appel("brutus_reseau_tampon", [], []);
      }
      return pointeur;
    }
    function ecrireChaine(texte) {
      var oct = new TextEncoder().encode(texte);
      M.HEAPU8.set(oct, tampon());
      M.HEAPU8[tampon() + oct.length] = 0;
    }
    function hexa32(v) {
      var o = new Uint8Array(4);
      new DataView(o.buffer).setUint32(0, v >>> 0, true);
      return o;
    }
    return {
      activer: function (j) {
        return appel("brutus_reseau_activer", ["number"], [j]) === 1;
      },
      desactiver: function () {
        appel("brutus_reseau_desactiver", [], []);
      },
      sortie: function () {
        var n = appel("brutus_reseau_sortie", [], []);
        return n > 0 ? M.HEAPU8.slice(tampon(), tampon() + n) : new Uint8Array(0);
      },
      entree: function (joueur, tick, octets) {
        if (octets.length > TAILLE_MAX_MESSAGE) {
          return false;
        }
        M.HEAPU8.set(octets, tampon());
        return appel("brutus_reseau_entree", ["number", "number", "number"], [joueur, tick >>> 0, octets.length]) === 1;
      },
      avancer: function (n) {
        return appel("brutus_reseau_avancer", ["number"], [n]);
      },
      tick: function () {
        return appel("brutus_reseau_tick", [], []) >>> 0;
      },
      // 8 octets, petit-boutiste : empreinte FNV-1a 64 bits de l'état de la partie.
      empreinte: function () {
        var bas = appel("brutus_reseau_empreinte", [], []) >>> 0;
        var haut = appel("brutus_reseau_empreinte_haute", [], []) >>> 0;
        var o = new Uint8Array(8);
        o.set(hexa32(bas), 0);
        o.set(hexa32(haut), 4);
        return o;
      },
      sauvegarder: function (chemin) {
        ecrireChaine(chemin);
        return appel("brutus_reseau_sauvegarder", ["number"], [tampon()]) === 1;
      },
      charger: function (chemin) {
        ecrireChaine(chemin);
        return appel("brutus_reseau_charger", ["number"], [tampon()]) === 1;
      },
      lireFichier: function (chemin) {
        return M.FS.readFile(chemin);
      },
      ecrireFichier: function (chemin, octets) {
        M.FS.writeFile(chemin, octets);
      },
      jeuEnCours: function () {
        return appel("brutus_reseau_jeu_en_cours", [], []) === 1;
      },
      // Détail par morceau de la dernière empreinte (texte), pour diagnostiquer une divergence.
      detailEmpreinte: function () {
        try {
          var f = M.FS.readFile("/tmp/brutus-empreinte-detail.txt");
          var t = "";
          for (var i = 0; i < f.length; i++) {
            t += String.fromCharCode(f[i]);
          }
          return t;
        } catch (e) {
          return "";
        }
      },
      // Brutus III (M6b) : vrai si le joueur a quitté la ville (menu principal, choix de mission).
      villeQuittee: function () {
        return appel("brutus_reseau_ville_est_quittee", [], []) === 1;
      },
      // Nombre de menus refusés (Charger, Recommencer, Quitter) depuis le dernier appel.
      refusMenu: function () {
        return appel("brutus_reseau_refus_menu", [], []);
      },
      demandeVitesse: function () {
        return appel("brutus_reseau_demande_vitesse", [], []);
      },
      demandePause: function () {
        return appel("brutus_reseau_demande_pause", [], []);
      },
      vitesseAppliquer: function (pct, pause) {
        appel("brutus_reseau_vitesse_appliquer", ["number", "number"], [pct, pause ? 1 : 0]);
      },
      vitesse: function () {
        return appel("brutus_reseau_vitesse", [], []);
      },
      enPause: function () {
        return appel("brutus_reseau_en_pause", [], []) === 1;
      },
      // Coop (M7) : données d'écran seulement (multijoueur/coop.h).
      coopPresence: function () {
        var n = appel("brutus_coop_ma_presence", [], []);
        return n > 0 ? M.HEAPU8.slice(tampon(), tampon() + n) : null;
      },
      coopPresenceAutre: function (joueur, octets) {
        M.HEAPU8.set(octets.subarray(0, Math.min(octets.length, 64)), tampon());
        appel("brutus_coop_presence", ["number", "number"], [joueur, Math.min(octets.length, 64)]);
      },
      coopOublier: function (joueur) {
        appel("brutus_coop_oublier", ["number"], [joueur]);
      },
      coopCurseur: function () {
        return appel("brutus_coop_curseur", [], []);
      },
      coopSignal: function (joueur, case_) {
        return appel("brutus_coop_signal", ["number", "number"], [joueur, case_]) === 1;
      },
      coopAller: function (case_) {
        appel("brutus_coop_aller", ["number"], [case_]);
      },
      coopConflits: function () {
        return appel("brutus_coop_conflits", [], []);
      },
    };
  }

  // Stockage de session (sessionStorage) : une seule clé JSON.
  function stockageSession(cle) {
    return {
      lire: function () {
        try {
          var t = racine.sessionStorage.getItem(cle);
          return t ? JSON.parse(t) : null;
        } catch (e) {
          return null;
        }
      },
      ecrire: function (valeur) {
        try {
          racine.sessionStorage.setItem(cle, JSON.stringify(valeur));
        } catch (e) {
          /* stockage refusé : la reconnexion après rechargement sera impossible */
        }
      },
      effacer: function () {
        try {
          racine.sessionStorage.removeItem(cle);
        } catch (e) {
          /* rien */
        }
      },
    };
  }

  // ---------------------------------------------------------------- le client

  function creerLockstep(options) {
    var o = {};
    var k;
    for (k in DEFAUTS) {
      o[k] = DEFAUTS[k];
    }
    for (k in options) {
      if (options[k] !== undefined) {
        o[k] = options[k];
      }
    }
    var moteur = o.moteur;
    var transport = o.transport;
    var horloge = o.horloge || { maintenant: function () { return Date.now(); } };
    var stockage = o.stockage || { lire: function () { return null; }, ecrire: function () {}, effacer: function () {} };
    var journalPage = o.journal || function () {};
    // Chantier 1 (12/2026) : les 400 dernières lignes du journal (avec l'heure) vont au rapport de partie.
    var lignesJournal = [];
    var debutJournal = horloge.maintenant();
    function journal(m) {
      lignesJournal.push(((horloge.maintenant() - debutJournal) / 1000).toFixed(1) + " s " + String(m).slice(0, 2000));
      if (lignesJournal.length > RAPPORT_LIGNES) {
        lignesJournal.shift();
      }
      journalPage(m);
    }
    var G = o.groupe;
    var D = o.delai;
    // TOUR acceptés jusqu'à prochain + 2 × (D maximal à la vitesse la plus rapide) groupes : l'émetteur peut avoir
    // notre avance de retard sur nous plus la sienne d'avance (121 groupes pour des groupes de 5 ticks).
    var fenetreTours = 2 * Math.max(D, Math.ceil(DELAI_MAX_MS / (MS_PAR_TICK_RAPIDE[5] * G))) + 1;

    var stats = {
      groupes: 0,
      empreintesEnvoyees: 0,
      empreintesComparees: 0,
      divergences: 0,
      resyncsHote: 0,
      chargements: 0,
      reconnexions: 0,
      coupuresSilencieuses: 0,
      fermetures: 0,
      toursIgnores: 0,
      doublons: 0, // messages du flux déjà appliqués (écho du relais, second chemin)
      fluxHorsOrdre: 0, // messages du flux arrivés avant leur tour, gardés en attente
      fluxPerdus: 0, // tampon d'attente plein : message jeté
      sauvegardesRejetees: 0,
      menusRefuses: 0,
      vitessesCorrigees: 0,
      envoisRates: 0,
      recuperationsAbandonnees: 0,
      presencesEnvoyees: 0,
      presencesRecues: 0,
      chatsRecus: 0,
      signauxRecus: 0,
      conflits: 0,
    };

    var s = {
      base: o.base || "",
      session: false, // code et jeton connus : on peut revenir à sa place
      code: null,
      jeton: null,
      joueur: -1,
      joueursMax: o.joueurs,
      salon: [], // dernier état des places : [{joueur, connecte}]
      // Lobby : de la création (ou de l'arrivée) jusqu'au premier chargement de la partie. La partie ne démarre
      // que quand tous les joueurs connectés (2 au moins) ont cliqué « Prêt » ; l'hôte la lance alors pour tous.
      lobby: false,
      pret: false, // le joueur local est prêt
      prets: {}, // joueur → prêt (annoncé par chacun, message PRET)
      versions: {}, // chantier 3 : joueur → version du jeu annoncée dans son PRET
      conn: null,
      gen: 0,
      connecte: false, // bienvenue reçue sur la connexion courante
      dernierRecu: 0,
      dernierPing: 0,
      essai: 0,
      prochainEssai: 0,
      arret: false,
      erreur: null,
      rechargee: false, // page rechargée : l'état du jeu en mémoire est perdu
      actif: false, // lockstep en cours (partie à plusieurs chargée)
      epoque: 0,
      attendus: [],
      T0: 0,
      prochain: 0, // prochain groupe à démarrer
      restants: 0, // ticks du groupe démarré pas encore joués (0 : à une frontière de groupe)
      envoye: 0,
      tours: {},
      vitesses: [],
      projete: { pct: 100, pause: false },
      echeance: 0,
      dernierProgres: 0,
      empreintes: {},
      monEmpreinte: {},
      receptions: {},
      resyncEnAttente: null,
      prochainResync: 0,
      attendSauvegardeInvite: false,
      // Copie de la partie prise quand ce joueur a quitté la ville (menu principal…) : sert à la renvoyer
      // si personne d'autre n'est resté en ville. { epoque, attendus, vitesse, pause, tick, octets }
      copieQuittee: null,
      retourDemande: false, // hôte hors de la ville : un « Revenir » (le sien ou celui d'un invité) autorise la copie
      derniereDemande: 0,
      resyncJusqua: 0,
      derniereNotif: "",
      vitesseCommune: null, // vitesse et pause partagées effectivement appliquées
      rangVitesse: 0, // compteur croissant : ordre d'envoi des VITESSE d'un même joueur
      fluxEnvoye: 0, // numéro du prochain message de notre flux (chantier 2)
      fluxAttendu: {}, // joueur -> numéro du prochain message de son flux à appliquer
      fluxTampon: {}, // joueur -> { numéro: message } arrivés trop tôt
      divergencesRecentes: [], // dates des divergences réparées (fenêtre glissante)
      alerte: "", // divergences à répétition : la partie continue, mais le joueur est prévenu
      alerteCourte: "", // la même, pour l'avertissement dans la ville
      alerteNombre: 0,
      rapport: "", // rapport de partie : "", "envoye" ou "echec"
      rapportsEnvoyes: {}, // motifs déjà rapportés automatiquement dans cette partie (un rapport par motif)
      details: {}, // tick -> détail par morceau de notre empreinte (diagnostic)
      detailDivergence: "", // dernier détail journalisé lors d'une divergence (tests)
      debutRecuperation: 0,
      rechargeEssayee: false, // une sauvegarde refusée par le moteur est redemandée une fois
      avis: "",
      avisJusqua: 0,
      // Coop (M7)
      chat: [], // [{id, joueur, texte, signal}] (signal : case de la carte, ou -1)
      chatId: 0,
      latences: {}, // joueur -> ms (aller-retour)
      pingsEnCours: {}, // identifiant de PING -> vrai tant que sa première réponse n'est pas arrivée
      directs: {}, // joueur -> { canal, ouvert, n, gen } : canal direct (chantier 2)
      essaisDirect: {}, // joueur -> { t: date de la dernière négociation lancée, echecs: négociations sans succès }
      pingsRepondus: {}, // joueur -> numéro de la dernière demande de PING à laquelle on a répondu
      genDirect: 0,
      allersRetours: {}, // joueur -> derniers allers-retours mesurés (ms), 10 au plus (chantier 2)
      D: o.delai, // avance propre au client, en groupes (chantier 2)
      derniereBaisseD: 0,
      pingId: 0,
      dernierPingJoueurs: 0,
      dernierePresence: 0,
      presenceEnvoyee: "",
      signalesNonLus: 0,
      info: "", // M12 : mode, carte et options de la partie (donnés par l'hôte, transmis par le relais)
      pseudo: "", // M12 : pseudo du joueur local
    };

    function villeQuittee() {
      return !!(moteur.villeQuittee && moteur.villeQuittee());
    }

    // Ville quittée puis une ville de nouveau à l'écran : le joueur en a chargé une autre (mission suivante après
    // une victoire, partie chargée depuis le menu principal). Revenir dans la partie passe par le rechargement,
    // qui efface « ville quittée » : ce cas n'est donc qu'une nouvelle ville.
    function nouvelleVille() {
      return villeQuittee() && moteur.jeuEnCours();
    }

    // ------------------------------------------------------------ état visible par la page

    function placeConnectee(j) {
      for (var i = 0; i < s.salon.length; i++) {
        if (s.salon[i].joueur === j) {
          return s.salon[i].connecte;
        }
      }
      return false;
    }

    function manquants() {
      // Joueurs attendus dont le TOUR du groupe en cours n'est pas arrivé.
      var m = [];
      if (!s.actif || s.prochain < D) {
        return m;
      }
      for (var i = 0; i < s.attendus.length; i++) {
        var j = s.attendus[i];
        if (!s.tours[s.prochain + ":" + j]) {
          m.push(j);
        }
      }
      return m;
    }

    function attente(t) {
      if (!s.actif || moteur.enPause()) {
        return [];
      }
      var manque = manquants();
      var noms = [];
      var bloque = t - s.dernierProgres > o.attenteMs;
      for (var i = 0; i < manque.length; i++) {
        var j = manque[i];
        if (j !== s.joueur && (!placeConnectee(j) || bloque)) {
          noms.push(j);
        }
      }
      return noms;
    }

    // Pseudo du joueur (M12), sinon « Joueur N ».
    function nomAffiche(j) {
      for (var i = 0; i < s.salon.length; i++) {
        if (s.salon[i].joueur === j && s.salon[i].pseudo) {
          return s.salon[i].pseudo;
        }
      }
      return nomJoueur(j);
    }

    function etat() {
      var t = horloge.maintenant();
      var version = problemeVersion();
      var att = attente(t);
      var texte = "";
      var attenteCourte = "";
      var phase;
      if (s.erreur) {
        phase = "erreur";
        texte = s.erreur;
      } else if (!s.session && !s.conn) {
        phase = "inactif";
      } else if (!s.session) {
        phase = "connexion";
        texte = "Connexion au relais…";
      } else if (!s.connecte) {
        phase = "deconnecte";
        texte = "Connexion perdue : reconnexion…";
      } else if (t < s.resyncJusqua) {
        phase = "resync";
        texte = "resynchronisation…";
      } else if (s.attendSauvegardeInvite) {
        phase = "recuperation";
        texte = "Récupération de la partie auprès d'un autre joueur…";
      } else if (!s.actif) {
        phase = "salon";
        var connectes = 0, prets = 0;
        for (var k = 0; k < s.salon.length; k++) {
          if (s.salon[k].connecte) {
            connectes++;
            prets += s.prets[s.salon[k].joueur] ? 1 : 0;
          }
        }
        if (s.lobby && connectes >= 2) {
          texte = "Salon : " + prets + " prêt" + (prets > 1 ? "s" : "") + " sur " + connectes + ". Départ quand tous sont prêts.";
        } else {
          texte = s.joueur === 0 ? "En attente d'un autre joueur. Code de la partie : " + s.code : "Connecté. En attente de la partie de l'hôte…";
        }
      } else if (villeQuittee()) {
        phase = "hors-ville";
        if (s.joueur === 0 && nouvelleVille()) {
          texte = "Nouvelle partie : envoi de cette ville aux autres joueurs…";
        } else if (s.joueur !== 0) {
          texte = "Vous avez quitté la ville : la partie est en pause pour " + (s.joueursMax > 2 ? "tous les joueurs" : "vous deux") + ". Quand l'hôte lance la mission suivante, vous la recevrez automatiquement. Vous pouvez aussi revenir dans la partie ou la quitter.";
        } else {
          texte = "Vous avez quitté la ville : la partie multijoueur est en pause pour " + (s.joueursMax > 2 ? "tous les joueurs" : "vous deux") + ". Lancez la mission suivante (elle sera envoyée à tous), revenez dans la partie ou quittez-la.";
        }
      } else if (att.length) {
        phase = "attente";
        var n = [];
        var coupe = false;
        for (var i = 0; i < att.length; i++) {
          n.push(nomAffiche(att[i]));
          coupe = coupe || !placeConnectee(att[i]);
        }
        var depuis = Math.max(0, Math.round((t - s.dernierProgres) / 1000));
        texte = "En attente de " + n.join(", ") + " depuis " + depuis + " s" + (coupe ? " : reconnexion…" : "");
        attenteCourte = ("En attente de " + n.join(", ")).slice(0, 42) + " (" + depuis + " s)";
      } else {
        phase = "jeu";
      }
      return {
        phase: phase,
        texte: texte,
        code: s.code,
        joueur: s.joueur,
        hote: s.joueur === 0,
        salon: s.salon,
        attente: att,
        actif: s.actif,
        connecte: s.connecte,
        pause: s.actif ? moteur.enPause() : false,
        tick: s.actif ? moteur.tick() : 0,
        epoque: s.epoque,
        alerte: s.alerte,
        alerteCourte: s.alerteCourte,
        rapport: s.rapport,
        // Chantier 3 : un problème de version passe avant l'avis du moment
        version: version,
        avis: version ? version + (t < s.avisJusqua && s.avis ? " " + s.avis : "") : (t < s.avisJusqua ? s.avis : ""),
        avisCourt: t < s.avisJusqua ? s.avisCourt : "",
        // Avertissement dans la ville : l'avis du moment (ordre refusé…) avant l'alerte, qui reste dans la fenêtre
        avisVille: (t < s.avisJusqua && s.avisCourt) || s.alerteCourte || attenteCourte,
        chat: s.chat.slice(),
        latences: s.latences,
        delai: s.D,
        chemins: chemins(),
        delaiMs: Math.round(s.D * G * msParTick(s.actif ? moteur.vitesse() : 100)),
        info: s.info,
        lobby: s.lobby && !s.actif,
        pret: s.pret,
        prets: s.prets,
      };
    }

    function notifier() {
      if (!o.surChangement) {
        return;
      }
      var e = etat();
      var cle = JSON.stringify([e.phase, e.texte, e.code, e.joueur, e.salon, e.pause, e.alerte, e.alerteCourte, e.rapport, e.avis, s.chatId, e.latences, e.info, e.lobby, e.pret, e.prets, e.chemins, e.version]);
      if (cle !== s.derniereNotif) {
        s.derniereNotif = cle;
        o.surChangement(e);
      }
    }

    // ------------------------------------------------------------ connexion

    function envoyerTexte(texte) {
      return s.conn ? s.conn.envoyer(texte) : false;
    }

    function diffuserPret() {
      var pret = new Uint8Array([s.pret ? 1 : 0]);
      if (o.jeu) {
        // Chantier 3 : la version du jeu suit l'octet « prêt »
        var v = encoderVersion(o.jeu);
        var d = new Uint8Array(1 + v.length);
        d[0] = pret[0];
        d.set(v, 1);
        pret = d;
      }
      envoyerBin(TYPE.PRET, 0, pret, DEST_TOUS);
    }

    // Chantier 3 : texte du premier problème de version avec un joueur connecté ("" si aucun).
    function nomSalon(j) {
      for (var i = 0; i < s.salon.length; i++) {
        if (s.salon[i].joueur === j && s.salon[i].pseudo) {
          return s.salon[i].pseudo;
        }
      }
      return nomJoueur(j);
    }

    function problemeVersion() {
      for (var i = 0; i < s.salon.length; i++) {
        var p = s.salon[i];
        var v = s.versions[p.joueur];
        if (p.joueur === s.joueur || !p.connecte || !v) {
          continue;
        }
        var cmp = comparerVersions(o.jeu, v);
        if (cmp !== null && cmp !== 0) {
          return messageVersion(cmp, v, nomSalon(p.joueur), o.jeu.plateforme);
        }
      }
      return "";
    }

    // Lobby : « Prêt » (ou plus prêt) du joueur local.
    function pret(oui) {
      if (!s.lobby) {
        return false;
      }
      s.pret = !!oui;
      s.prets[s.joueur] = s.pret;
      diffuserPret();
      notifier();
      return true;
    }

    // Hôte, dans le lobby : quand tous les joueurs connectés (2 au moins) sont prêts, il lance la partie
    // (resynchronisation : tous chargent sa partie au même tick).
    function verifierDepart() {
      if (s.joueur !== 0 || !s.lobby || s.actif || !s.connecte || s.resyncEnAttente !== null) {
        return;
      }
      if (problemeVersion()) {
        return; // chantier 3 : pas de départ tant qu'un joueur n'a pas la même version
      }
      var presents = 0;
      for (var i = 0; i < s.salon.length; i++) {
        if (!s.salon[i].connecte) {
          continue;
        }
        if (!s.prets[s.salon[i].joueur]) {
          return;
        }
        presents++;
      }
      if (presents < 2) {
        return;
      }
      journal("tous les joueurs sont prêts : la partie démarre");
      s.lobby = false;
      enregistrerSession();
      demanderResync("tous prêts");
    }

    function envoyerBin(type, tick, donnees, dest) {
      if (!s.conn || !s.connecte) {
        return false;
      }
      var octets = encoder(type, tick, donnees, dest, s.epoque);
      if (!s.conn.envoyer(octets)) {
        return false;
      }
      if (TYPES_DIRECTS[type]) {
        envoyerDirect(octets, dest === undefined ? DEST_TOUS : dest);
      }
      return true;
    }

    // ------------------------------------------------------------ connexion directe (chantier 2)

    function envoyerDirect(octets, dest) {
      for (var j in s.directs) {
        var d = s.directs[j];
        if (d.ouvert && (dest === DEST_TOUS || dest === DEST_AUTRES || dest === Number(j))) {
          d.canal.envoyer(octets);
        }
      }
    }

    function fermerDirect(j) {
      var d = s.directs[j];
      if (!d) {
        return;
      }
      delete s.directs[j];
      try {
        d.canal.fermer();
      } catch (e) {
        /* déjà fermé */
      }
      if (d.ouvert) {
        journal("connexion directe avec " + nomJoueur(Number(j)) + " fermée : passage par le relais");
      }
    }

    function fermerDirects() {
      for (var j in s.directs) {
        fermerDirect(j);
      }
    }

    // Ouvre un canal vers j (initiateur : nous, de plus petit numéro ; sinon à la première offre reçue).
    function ouvrirDirect(j, initiateur, n) {
      fermerDirect(j);
      var gen = ++s.genDirect;
      var d = { canal: null, ouvert: false, n: n, gen: gen, debut: horloge.maintenant() };
      s.directs[j] = d;
      var ecouteur = {
        ouvert: function () {
          if (s.directs[j] !== d) {
            return;
          }
          d.ouvert = true;
          if (s.essaisDirect[j]) {
            s.essaisDirect[j].echecs = 0;
          }
          journal("connexion directe avec " + nomJoueur(j) + " ouverte");
          notifier();
        },
        message: function (octets) {
          if (s.directs[j] !== d || octets.length < ENTETE || !TYPES_DIRECTS[octets[0]]) {
            return;
          }
          var m = new Uint8Array(octets);
          m[1] = j; // l'émetteur est le pair du canal (sur le relais, c'est le relais qui l'écrit)
          traiterBinaire(m);
          if (o.pomperSurMessage) {
            pomper();
          }
        },
        ferme: function () {
          if (s.directs[j] === d) {
            fermerDirect(j);
            notifier();
          }
        },
      };
      var signaler = function (objet) {
        if (s.directs[j] !== d) {
          return;
        }
        var texte = JSON.stringify({ n: n, s: objet });
        envoyerBin(TYPE.CONNEXION, 0, new TextEncoder().encode(texte), j);
      };
      try {
        d.canal = o.canalDirect.ouvrir(j, initiateur, signaler, ecouteur);
      } catch (e) {
        delete s.directs[j];
        journal("connexion directe impossible : " + e);
        return null;
      }
      return d;
    }

    function surConnexion(m) {
      if (!o.canalDirect || m.joueur === s.joueur) {
        return;
      }
      var objet;
      try {
        objet = JSON.parse(new TextDecoder().decode(m.donnees));
      } catch (e) {
        return;
      }
      if (!objet || typeof objet.n !== "number") {
        return;
      }
      var j = m.joueur;
      var d = s.directs[j];
      if (!d || d.n !== objet.n) {
        if (j > s.joueur) {
          return; // c'est nous qui négocions avec les joueurs de plus grand numéro : signal périmé
        }
        d = ouvrirDirect(j, false, objet.n);
        if (!d) {
          return;
        }
      }
      try {
        d.canal.recevoirSignal(objet.s);
      } catch (e) {
        journal("signal de connexion directe refusé : " + e);
      }
    }

    // Initiateur : une négociation par joueur connecté de plus grand numéro qui n'a pas de canal (10 s entre deux).
    function gererDirects(t) {
      if (!o.canalDirect || !s.connecte) {
        return;
      }
      for (var i = 0; i < s.salon.length; i++) {
        var j = s.salon[i].joueur;
        var d = s.directs[j];
        // Négociation restée en suspens (signal perdu, page de l'autre rechargée) : abandonnée, on en relance une.
        if (d && !d.ouvert && t - d.debut >= RENEGOCIATION_MS) {
          fermerDirect(j);
          d = null;
        }
        if (j <= s.joueur || !s.salon[i].connecte || d) {
          continue;
        }
        var essai = s.essaisDirect[j];
        if (essai && t - essai.t < Math.min(RENEGOCIATION_MAX_MS, RENEGOCIATION_MS * Math.pow(2, essai.echecs))) {
          continue;
        }
        // Une négociation lancée alors que la précédente ne s'est pas ouverte compte comme un échec.
        s.essaisDirect[j] = { t: t, echecs: essai ? essai.echecs + 1 : 0 };
        ouvrirDirect(j, true, Math.floor(Math.random() * 4294967296));
      }
    }

    function chemins() {
      var c = {};
      for (var i = 0; i < s.salon.length; i++) {
        var j = s.salon[i].joueur;
        if (j !== s.joueur) {
          c[j] = s.directs[j] && s.directs[j].ouvert ? "direct" : "relais";
        }
      }
      return c;
    }

    // Chantier 2 : envoie un message de notre flux (TOUR, VITESSE, EMPREINTE) à tout le salon, puis se le livre à
    // soi-même sans attendre l'écho du relais (qui deviendra un doublon). Faux si l'envoi est refusé : rien n'est
    // alors livré ni numéroté, l'appelant réessaie plus tard.
    function envoyerFlux(type, tick, donnees) {
      var d = new Uint8Array(4 + donnees.length);
      new DataView(d.buffer).setUint32(0, s.fluxEnvoye >>> 0, true);
      d.set(donnees, 4);
      if (!envoyerBin(type, tick, d, DEST_TOUS)) {
        return false;
      }
      s.fluxEnvoye++;
      livrerFlux({ type: type, joueur: s.joueur, dest: DEST_TOUS, epoque: s.epoque, tick: tick >>> 0, donnees: d });
      return true;
    }

    // Un message du flux d'un joueur : appliqué seulement s'il est le suivant attendu de son flux (époque courante) ;
    // trop tôt, il attend ; déjà vu, il est ignoré. Un message d'une autre époque n'est pas compté comme vu :
    // son exemplaire du relais, qui suit la sauvegarde, sera appliqué le moment venu.
    function livrerFlux(m) {
      if (!s.actif || m.epoque !== s.epoque || m.donnees.length < 4) {
        stats.toursIgnores++;
        return;
      }
      var j = m.joueur;
      var n = new DataView(m.donnees.buffer, m.donnees.byteOffset, 4).getUint32(0, true);
      var attendu = s.fluxAttendu[j] || 0;
      if (n < attendu) {
        stats.doublons++;
        return;
      }
      if (n > attendu) {
        var tampon = s.fluxTampon[j] || (s.fluxTampon[j] = {});
        if (tampon[n]) {
          stats.doublons++;
        } else if (Object.keys(tampon).length >= FLUX_TAMPON_MAX) {
          stats.fluxPerdus++;
        } else {
          stats.fluxHorsOrdre++;
          tampon[n] = m;
        }
        return;
      }
      appliquerFlux(m);
      attendu++;
      var t = s.fluxTampon[j];
      while (t && t[attendu]) {
        var suivant = t[attendu];
        delete t[attendu];
        appliquerFlux(suivant);
        attendu++;
      }
      s.fluxAttendu[j] = attendu;
    }

    function appliquerFlux(m) {
      var sans = { type: m.type, joueur: m.joueur, dest: m.dest, epoque: m.epoque, tick: m.tick, donnees: m.donnees.subarray(4) };
      if (m.type === TYPE.TOUR) {
        surTour(sans);
      } else if (m.type === TYPE.VITESSE) {
        surVitesse(sans);
      } else {
        surEmpreinte(sans);
      }
    }

    // Envoie une suite de messages ; faux si l'un est refusé (les suivants ne partent pas).
    function envoyerTous(msgs) {
      if (!s.conn || !s.connecte) {
        return false;
      }
      for (var i = 0; i < msgs.length; i++) {
        if (!s.conn.envoyer(msgs[i])) {
          return false;
        }
      }
      return true;
    }

    function fermerConnexion() {
      s.gen++; // les événements de l'ancienne connexion seront ignorés
      var c = s.conn;
      s.conn = null;
      s.connecte = false;
      if (c) {
        c.fermer();
      }
    }

    function ouvrir(chemin) {
      fermerConnexion();
      var g = s.gen;
      s.arret = false;
      var url = s.base + chemin;
      journal("connexion : " + chemin.split("?")[0]);
      var t = horloge.maintenant();
      s.dernierRecu = t;
      s.dernierPing = t;
      s.conn = transport.ouvrir(url, {
        ouvert: function () {
          if (g !== s.gen) {
            return;
          }
          s.dernierRecu = horloge.maintenant();
        },
        message: function (m) {
          if (g !== s.gen) {
            return;
          }
          s.dernierRecu = horloge.maintenant();
          if (typeof m === "string") {
            traiterTexte(m);
          } else {
            traiterBinaire(m);
          }
          notifier();
          if (o.pomperSurMessage) {
            pomper(); // onglet masqué : le navigateur ralentit les minuteries, mais livre les messages
          }
        },
        ferme: function (code) {
          if (g !== s.gen) {
            return;
          }
          surFermeture(code);
        },
        erreur: function () {
          if (g !== s.gen) {
            return;
          }
          surFermeture(1006);
        },
      });
    }

    function surFermeture(code) {
      s.gen++; // onerror puis onclose arrivent pour la même coupure : la seconde est ignorée (un seul essai compté)
      stats.fermetures++;
      var etaitConnecte = s.connecte;
      s.conn = null;
      s.connecte = false;
      journal("connexion fermée (" + code + ")");
      if (!s.session) {
        s.erreur = "Connexion au relais impossible.";
        return;
      }
      if (s.arret) {
        return;
      }
      programmerReconnexion(etaitConnecte);
      notifier();
    }

    function programmerReconnexion(immediat) {
      var t = horloge.maintenant();
      if (immediat) {
        s.essai = 0;
      }
      s.prochainEssai = Math.max(t + (immediat ? 0 : o.essaisMs[Math.min(s.essai, o.essaisMs.length - 1)]), s.attenteLimiteJusqua || 0);
      s.essai++;
    }

    function enregistrerSession() {
      stockage.ecrire({ code: s.code, jeton: s.jeton, joueur: s.joueur, pseudo: s.pseudo, lobby: s.lobby });
    }

    // M12 : pseudo du joueur local, envoyé au relais à chaque connexion (il le donne à tous dans « joueurs »).
    function paramPseudo() {
      return s.pseudo ? "&pseudo=" + encodeURIComponent(s.pseudo) : "";
    }

    function reconnecter(compter) {
      if (compter) {
        stats.reconnexions++;
      }
      ouvrir("/rejoindre/" + encodeURIComponent(s.code) + "?version=" + VERSION_PROTOCOLE + "&jeton=" + encodeURIComponent(s.jeton) + paramPseudo());
    }

    // info (M12) : ligne d'information de la partie (mode, carte, options), que le relais donne à tous.
    function entrerLobby() {
      s.lobby = true;
      s.pret = false;
      s.prets = {};
      s.versions = {};
    }

    function creer(joueurs, info, pseudo) {
      entrerLobby();
      nouvelleSession();
      s.rechargee = false;
      s.erreur = null;
      s.info = "";
      s.pseudo = pseudo ? String(pseudo).slice(0, 40) : "";
      ouvrir("/creer?version=" + VERSION_PROTOCOLE + "&joueurs=" + (joueurs || o.joueurs) +
        (info ? "&info=" + encodeURIComponent(String(info).slice(0, 200)) : "") + paramPseudo());
    }

    function rejoindre(code, pseudo) {
      entrerLobby();
      nouvelleSession();
      s.rechargee = false;
      s.erreur = null;
      s.pseudo = pseudo ? String(pseudo).slice(0, 40) : "";
      ouvrir("/rejoindre/" + encodeURIComponent(String(code).trim().toUpperCase()) + "?version=" + VERSION_PROTOCOLE + paramPseudo());
    }

    // Reprend la session gardée dans le stockage (après rechargement de la page).
    function reprendre() {
      var g = stockage.lire();
      if (!g || !g.code || !g.jeton || typeof g.joueur !== "number") {
        return false;
      }
      s.code = g.code;
      s.jeton = g.jeton;
      s.joueur = g.joueur;
      s.pseudo = typeof g.pseudo === "string" ? g.pseudo : "";
      s.lobby = !!g.lobby;
      s.pret = false;
      s.prets = {};
      s.versions = {};
      s.session = true;
      s.rechargee = true;
      s.erreur = null;
      s.essai = 0;
      reconnecter(false); // la reprise après rechargement n'est pas une reconnexion après coupure
      return true;
    }

    function oublier() {
      stockage.effacer();
      s.lobby = false;
      s.pret = false;
      s.prets = {};
      s.versions = {};
      s.session = false;
      s.code = null;
      s.jeton = null;
      s.joueur = -1;
      s.salon = [];
      s.info = "";
    }

    // ------------------------------------------------------------ messages de session (JSON)

    function traiterTexte(texte) {
      if (texte === "pong") {
        return;
      }
      var m;
      try {
        m = JSON.parse(texte);
      } catch (e) {
        journal("message texte illisible");
        return;
      }
      switch (m.type) {
        case "bienvenue":
          surBienvenue(m);
          break;
        case "joueur-arrive":
          s.salon = m.joueurs || s.salon;
          // Le nouveau venu apprend qui est prêt et (chantier 3) la version de chacun, aussi dans une Coop
          // commencée : ce PRET part avant la sauvegarde de l'hôte, dans le même flux.
          diffuserPret();
          if (s.lobby) {
            // la partie attend que tous soient prêts
          } else if (s.joueur === 0) {
            demanderResync("arrivée du joueur " + (m.joueur + 1));
          }
          break;
        case "joueur-revenu":
          // Peut arriver sans joueur-parti avant (connexion remplacée) : même traitement.
          s.salon = m.joueurs || s.salon;
          // Sa page a pu être rechargée : son ancien canal direct ne mène plus nulle part, on en renégocie un.
          if (m.joueur > s.joueur) {
            fermerDirect(m.joueur);
            delete s.essaisDirect[m.joueur];
          }
          diffuserPret();
          if (s.lobby) {
            // la partie attend que tous soient prêts
          } else if (s.joueur === 0) {
            demanderResync("retour du joueur " + (m.joueur + 1));
          }
          break;
        case "joueur-parti":
          s.prets[m.joueur] = false;
          s.salon = m.joueurs || s.salon;
          journal("joueur " + (m.joueur + 1) + " parti");
          oublierJoueur(m.joueur);
          break;
        case "joueur-expulse":
          s.prets[m.joueur] = false;
          delete s.versions[m.joueur]; // la place ira à un autre joueur
          s.salon = m.joueurs || s.salon;
          oublierJoueur(m.joueur);
          if (s.joueur === 0 && !s.lobby) {
            demanderResync("expulsion du joueur " + (m.joueur + 1));
          }
          break;
        case "erreur":
          surErreur(m);
          break;
        default:
          break;
      }
    }

    function surBienvenue(m) {
      s.code = m.code;
      s.joueur = m.joueur;
      s.jeton = m.jeton;
      s.joueursMax = m.joueursMax;
      s.info = typeof m.info === "string" ? m.info : "";
      s.salon = m.joueurs || [];
      s.session = true;
      s.connecte = true;
      s.essai = 0;
      s.erreur = null;
      enregistrerSession();
      journal("bienvenue : joueur " + (m.joueur + 1) + ", salon " + m.code + (m.reconnexion ? " (retour)" : ""));
      // Chantier 3 : « prêt » et version redits à chaque arrivée, aussi en cours de partie : une page rechargée après
      // une mise en ligne a une autre version, et ce PRET part avant toute sauvegarde, dans le même flux.
      diffuserPret();
      if (s.lobby) {
        return; // dans le lobby : rien à récupérer
      }
      if (!m.reconnexion || m.joueur !== 0) {
        return;
      }
      // Retour de l'hôte.
      if (s.actif) {
        // Coupure réseau seule : l'état est en mémoire, mais les tours des autres manquent. Tous rechargent.
        demanderResync("retour de l'hôte");
      } else if (s.rechargee) {
        // Page rechargée : l'état est perdu, un invité le renvoie.
        s.attendSauvegardeInvite = true;
        s.derniereDemande = 0;
        s.debutRecuperation = horloge.maintenant();
      }
    }

    function surErreur(m) {
      var code = m.code;
      journal("erreur du relais : " + code);
      // On agit tout de suite, sans attendre la fermeture (docs/protocole.md, point 7).
      if (code === "remplace" || code === "expulse") {
        s.arret = true;
        s.erreur = m.message || code;
        if (code === "expulse") {
          oublier();
        }
        arreterJeu();
        fermerConnexion();
      } else if (code === "message-trop-gros") {
        fermerConnexion();
        programmerReconnexion(true);
      } else if (code === "trop-de-messages" || code === "trop-de-connexions") {
        // Audit B1 : le relais limite le débit. On le dit, et on ne revient qu'au bout d'une minute (sinon chaque
        // essai serait refusé, et compté).
        var t = horloge.maintenant();
        s.attenteLimiteJusqua = t + ATTENTE_LIMITE_MS;
        s.avis = m.message || code;
        s.avisCourt = code === "trop-de-messages" ? "Trop de messages : pause d'une minute" : "Trop de connexions : pause d'une minute";
        s.avisJusqua = s.attenteLimiteJusqua;
        fermerConnexion();
        if (s.session) {
          s.prochainEssai = s.attenteLimiteJusqua;
        } else {
          s.arret = true;
          s.erreur = m.message || code;
        }
      } else if (code === "salon-inconnu" || code === "jeton-invalide" || code === "salon-plein" || code === "version" || code === "requete-invalide") {
        s.arret = true;
        s.erreur = code === "version" ? MESSAGE_VERSION : m.message || code;
        if (code === "salon-inconnu" || code === "jeton-invalide") {
          oublier();
          arreterJeu();
        }
        fermerConnexion();
      }
      // message-invalide, destinataire-interdit, reserve-a-l-hote : le relais garde la connexion ; on note seulement.
    }

    function arreterJeu() {
      if (s.actif) {
        s.actif = false;
        if (moteur.coopOublier) {
          moteur.coopOublier(-1);
        }
        moteur.desactiver();
      }
      s.restants = 0;
      s.attendSauvegardeInvite = false;
      s.resyncEnAttente = null;
      s.copieQuittee = null;
      s.retourDemande = false;
    }

    // ------------------------------------------------------------ messages de jeu (binaire)

    function traiterBinaire(octets) {
      if (octets.length < ENTETE) {
        return;
      }
      var m = decoder(octets);
      switch (m.type) {
        case TYPE.TOUR:
        case TYPE.VITESSE:
        case TYPE.EMPREINTE:
          livrerFlux(m);
          break;
        case TYPE.SAUVEGARDE_DEMANDE:
          surDemandeSauvegarde(m);
          break;
        case TYPE.SAUVEGARDE:
          surSauvegarde(m);
          break;
        case TYPE.CHAT:
          surChat(m);
          break;
        case TYPE.PING:
          surPing(m);
          break;
        case TYPE.PRESENCE:
          surPresence(m);
          break;
        case TYPE.SIGNAL:
          surSignal(m);
          break;
        case TYPE.CONNEXION:
          surConnexion(m);
          break;
        case TYPE.PRET:
          if (m.donnees.length >= 1) {
            s.prets[m.joueur] = m.donnees[0] === 1;
            s.versions[m.joueur] = lireVersionPret(m.donnees);
          }
          break;
        default:
          break;
      }
    }

    // ------------------------------------------------------------ Coop (M7) : hors lockstep

    function oublierJoueur(j) {
      fermerDirect(j);
      delete s.essaisDirect[j];
      delete s.pingsRepondus[j];
      delete s.latences[j];
      delete s.allersRetours[j];
      if (moteur.coopOublier) {
        moteur.coopOublier(j);
      }
    }

    function ajouterChat(joueur, texte, signal) {
      s.chatId++;
      s.chat.push({ id: s.chatId, joueur: joueur, texte: texte, signal: signal });
      while (s.chat.length > o.chatMax) {
        s.chat.shift();
      }
    }

    // Texte : UTF-8, envoyé à tous (émetteur compris : la ligne s'affiche à l'écho, dans le même
    // ordre chez tous).
    function surChat(m) {
      var texte;
      try {
        texte = new TextDecoder("utf-8", { fatal: true }).decode(m.donnees.subarray(0, o.chatOctets));
      } catch (e) {
        return;
      }
      texte = texte.replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (!texte) {
        return;
      }
      stats.chatsRecus++;
      ajouterChat(m.joueur, texte, -1);
    }

    // PING : u8 sorte (0 demande, 1 réponse), u32 numéro, f64 heure d'envoi (horloge de l'émetteur).
    function surPing(m) {
      var d = m.donnees;
      if (d.length < 13) {
        return;
      }
      if (d[0] === 0) {
        // Arrivée par les deux chemins (relais et direct) : on ne répond qu'à la première copie.
        var numero = new DataView(d.buffer, d.byteOffset, d.byteLength).getUint32(1, true);
        if (s.pingsRepondus[m.joueur] === numero) {
          return;
        }
        s.pingsRepondus[m.joueur] = numero;
        var r = d.slice(0, 13);
        r[0] = 1;
        envoyerBin(TYPE.PING, 0, r, m.joueur);
      } else if (d[0] === 1) {
        var vue = new DataView(d.buffer, d.byteOffset, d.byteLength);
        var id = vue.getUint32(1, true);
        if (!s.pingsEnCours[id]) {
          return; // seconde réponse (relais et connexion directe) : seule la première compte
        }
        delete s.pingsEnCours[id];
        var envoi = vue.getFloat64(5, true);
        var ms = horloge.maintenant() - envoi;
        if (ms >= 0 && ms < 600000) {
          s.latences[m.joueur] = Math.round(ms);
          var l = s.allersRetours[m.joueur] || (s.allersRetours[m.joueur] = []);
          l.push(ms);
          if (l.length > ALLERS_RETOURS_GARDES) {
            l.shift();
          }
        }
      }
    }

    function surPresence(m) {
      if (m.joueur === s.joueur || !moteur.coopPresenceAutre) {
        return;
      }
      stats.presencesRecues++;
      moteur.coopPresenceAutre(m.joueur, m.donnees);
    }

    // SIGNAL : i32 case de la carte (grid offset). Envoyé à tous, émetteur compris.
    function surSignal(m) {
      if (m.donnees.length < 4) {
        return;
      }
      var g = new DataView(m.donnees.buffer, m.donnees.byteOffset, 4).getInt32(0, true);
      if (moteur.coopSignal && !moteur.coopSignal(m.joueur, g)) {
        return;
      }
      stats.signauxRecus++;
      ajouterChat(m.joueur, "a signalé un endroit (touche G).", g);
    }

    function envoyerPresence(t) {
      if (!moteur.coopPresence || t - s.dernierePresence < o.presenceMs) {
        return;
      }
      var p = moteur.coopPresence();
      if (!p) {
        return;
      }
      var cle = Array.prototype.join.call(p, ",");
      if (cle === s.presenceEnvoyee && t - s.dernierePresence < o.presenceMaxMs) {
        return;
      }
      if (envoyerBin(TYPE.PRESENCE, 0, p, DEST_AUTRES)) {
        stats.presencesEnvoyees++;
        s.presenceEnvoyee = cle;
        s.dernierePresence = t;
      }
    }

    function mesurerLatences(t) {
      if (t - s.dernierPingJoueurs < o.latenceMs) {
        return;
      }
      s.dernierPingJoueurs = t;
      for (var i = 0; i < s.salon.length; i++) {
        var j = s.salon[i].joueur;
        if (j === s.joueur || !s.salon[i].connecte) {
          continue;
        }
        var d = new Uint8Array(13);
        var v = new DataView(d.buffer);
        d[0] = 0;
        v.setUint32(1, ++s.pingId >>> 0, true);
        v.setFloat64(5, t, true);
        s.pingsEnCours[s.pingId >>> 0] = true;
        delete s.pingsEnCours[(s.pingId - 20) >>> 0]; // réponses jamais arrivées : oubliées
        envoyerBin(TYPE.PING, 0, d, j);
      }
    }

    // Chantier 2 : avance nécessaire pour que nos TOUR arrivent à temps chez le plus lointain des autres joueurs :
    // un aller simple (moitié de l'aller-retour moyen d'un PING) plus une marge contre la gigue.
    function msGroupeCourant() {
      return msParTick(s.vitesseCommune ? s.vitesseCommune.pct : moteur.vitesse()) * G;
    }

    function delaiMaxCourant() {
      return Math.max(D, Math.ceil(DELAI_MAX_MS / msGroupeCourant()));
    }

    function delaiVoulu() {
      var msGroupe = msGroupeCourant();
      var dMax = delaiMaxCourant();
      var besoin = 0;
      for (var i = 0; i < s.attendus.length; i++) {
        var l = s.allersRetours[s.attendus[i]];
        if (s.attendus[i] === s.joueur || !l || !l.length) {
          continue;
        }
        var somme = 0, carres = 0;
        for (var k = 0; k < l.length; k++) {
          somme += l[k];
          carres += l[k] * l[k];
        }
        var moyenne = somme / l.length;
        var ecart = Math.sqrt(Math.max(0, carres / l.length - moyenne * moyenne));
        besoin = Math.max(besoin, moyenne / 2 + Math.max(MARGE_MIN_MS, msGroupe, 2 * ecart));
      }
      return Math.min(dMax, Math.max(D, Math.ceil(besoin / msGroupe)));
    }

    function ajusterDelai(t) {
      var voulu = delaiVoulu();
      var avant = s.D;
      if (s.D > delaiMaxCourant()) {
        // La vitesse a baissé : moins d'avance ne perd rien (on cesse seulement d'envoyer en avance).
        s.D = Math.max(voulu, delaiMaxCourant());
        s.derniereBaisseD = t;
      } else if (voulu > s.D) {
        s.D = voulu;
        s.derniereBaisseD = t;
      } else if (voulu < s.D && t - s.derniereBaisseD >= BAISSE_DELAI_MS) {
        s.D = Math.max(voulu, s.D - Math.max(1, Math.ceil(BAISSE_DELAI_PAS_MS / msGroupeCourant())));
        s.derniereBaisseD = t;
      } else if (voulu === s.D) {
        s.derniereBaisseD = Math.max(s.derniereBaisseD, t - BAISSE_DELAI_MS);
      }
      if (s.D !== avant) {
        journal("délai d'entrée : " + s.D + " groupes (" + Math.round(s.D * G * msParTick(moteur.vitesse())) + " ms de jeu)");
      }
    }

    function lireConflits(t) {
      if (!moteur.coopConflits) {
        return;
      }
      var n = moteur.coopConflits();
      if (n > 0) {
        stats.conflits += n;
        s.avis = "Un autre joueur a agi au même moment : ton ordre n'a pas abouti.";
        s.avisCourt = "Ordre non abouti : un autre joueur a agi";
        s.avisJusqua = t + 6000;
      }
    }

    // Page : envoie une ligne de chat. Faux si pas connecté ou texte vide.
    function envoyerChat(texte) {
      texte = String(texte || "").replace(/[\u0000-\u001f\u007f]/g, " ").trim();
      if (!texte || !s.session) {
        return false;
      }
      var octets = new TextEncoder().encode(texte);
      if (octets.length > o.chatOctets) {
        // Coupé sans casser un caractère : on retire des caractères jusqu'à tenir.
        while (octets.length > o.chatOctets) {
          texte = texte.slice(0, -1);
          octets = new TextEncoder().encode(texte);
        }
      }
      return envoyerBin(TYPE.CHAT, 0, octets, DEST_TOUS);
    }

    // Page (touche G) : signale la case sous la souris. Faux si la souris n'est pas sur la carte.
    function signaler() {
      if (!s.actif || !moteur.coopCurseur || villeQuittee()) {
        return false;
      }
      var g = moteur.coopCurseur();
      if (g < 0) {
        return false;
      }
      var d = new Uint8Array(4);
      new DataView(d.buffer).setInt32(0, g, true);
      return envoyerBin(TYPE.SIGNAL, 0, d, DEST_TOUS);
    }

    // Page : centre la vue sur la case d'un signal du chat.
    function allerA(g) {
      if (s.actif && moteur.coopAller && g >= 0) {
        moteur.coopAller(g);
      }
    }

    function debutGroupe(k) {
      return (s.T0 + k * G) >>> 0;
    }

    function surTour(m) {
      if (!s.actif || m.epoque !== s.epoque) {
        stats.toursIgnores++;
        return;
      }
      var delta = m.tick - s.T0;
      if (delta < 0 || delta % G !== 0) {
        stats.toursIgnores++;
        return;
      }
      var k = delta / G;
      if (k < D || k < s.prochain || k >= s.prochain + fenetreTours) {
        stats.toursIgnores++;
        return;
      }
      if (s.attendus.indexOf(m.joueur) < 0) {
        stats.toursIgnores++; // joueur hors liste : jamais appliqué, jamais gardé
        return;
      }
      var cle = k + ":" + m.joueur;
      if (!s.tours[cle]) {
        s.tours[cle] = m.donnees.slice();
      }
    }

    function surVitesse(m) {
      if (!s.actif || m.epoque !== s.epoque || m.donnees.length < 3) {
        return;
      }
      var pct = m.donnees[0] | (m.donnees[1] << 8);
      var pause = m.donnees[2] === 1;
      s.vitesses.push({ tick: m.tick, joueur: m.joueur, rang: s.rangVitesse++, pct: pct, pause: pause });
      s.projete = { pct: pct, pause: pause };
    }

    function surEmpreinte(m) {
      if (!s.actif || m.epoque !== s.epoque || m.donnees.length < 8) {
        return;
      }
      var h = hex(m.donnees.subarray(0, 8));
      if (!s.empreintes[m.tick]) {
        s.empreintes[m.tick] = {};
      }
      s.empreintes[m.tick][m.joueur] = h;
      if (o.surEmpreinte) {
        o.surEmpreinte(m.tick, m.joueur, h, s.epoque);
      }
      comparer(m.tick);
    }

    // Texte compact du détail par morceau : « morceau/champ=empreinte » (voir docs/determinisme.md).
    function resumeDetail(texte) {
      var lignes = texte.split("\n");
      var r = [];
      for (var i = 0; i < lignes.length; i++) {
        var p = lignes[i].split(" ");
        // « morceau N champ C taille T empreinte » (M12 : l'empreinte, et non la taille, est la 7e colonne)
        if (p[0] === "morceau" && p.length >= 7) {
          r.push(p[1] + "/" + p[3] + "=" + p[6].slice(0, 8));
        } else if (p[0] && p[0] !== "#" && p.length >= 2) {
          r.push(p[0] + "=" + p[p.length - 1].slice(0, 8));
        }
      }
      return r.join(" ");
    }

    // Une divergence réparée par la resynchronisation n'est pas un succès : la cause est un défaut du
    // moteur. On la compte, on journalise le détail par morceau (le nôtre, celui de l'hôte) et, si elles
    // se répètent, on prévient le joueur à l'écran.
    function majAlerte() {
      if (!s.alerteNombre) {
        return;
      }
      var rapport = s.rapport === "envoye" ? "Un rapport a été envoyé automatiquement." :
        s.rapport === "envoi" ? "Envoi du rapport…" : "Le rapport n'a pas pu être envoyé.";
      s.alerte = "Vos parties se sont désynchronisées " + s.alerteNombre + " fois en " +
        Math.round(o.fenetreDivergencesMs / 60000) + " minutes et ont été remises d'accord. " +
        "C'est un défaut du jeu, pas de votre connexion. " + rapport;
      s.alerteCourte = s.rapport === "envoye" ? "Parties désynchronisées : rapport envoyé" :
        s.rapport === "envoi" ? "Parties désynchronisées : envoi du rapport" : "Parties désynchronisées (rapport non envoyé)";
    }

    // Rapport de partie : journal, latences, statistiques. Retourne une promesse de booléen (envoyé ou non) ;
    // un échec ne change rien à la partie, seulement l'alerte (« Le rapport n'a pas pu être envoyé »).
    function envoyerRapport(motif, automatique) {
      var fini = function (ok) {
        if (automatique) {
          s.rapport = ok ? "envoye" : "echec";
          majAlerte();
          notifier();
        }
        return ok;
      };
      if (!o.envoyerRapport || !s.code) {
        return Promise.resolve(fini(false));
      }
      var objet = {
        code: s.code,
        version: String(o.version || ""),
        motif: motif,
        joueur: s.joueur,
        tick: s.actif ? moteur.tick() : 0,
        latences: s.latences,
        stats: stats,
        detail: s.detailDivergence || "",
        lignes: lignesJournal.slice(),
      };
      var octets = function () {
        return new TextEncoder().encode(JSON.stringify(objet)).length;
      };
      while (objet.lignes.length && octets() > RAPPORT_OCTETS) {
        objet.lignes.splice(0, Math.max(1, Math.ceil(objet.lignes.length / 10)));
      }
      if (automatique) {
        s.rapport = "envoi";
        majAlerte();
      }
      try {
        return Promise.resolve(o.envoyerRapport(objet)).then(function (ok) {
          return fini(!!ok);
        }, function () {
          return fini(false);
        });
      } catch (e) {
        return Promise.resolve(fini(false));
      }
    }

    // Un rapport automatique par motif et par partie : le relais en garde 5 par salon, il en reste pour
    // « Signaler un problème » (et des rapports presque identiques n'apprendraient rien de plus).
    function rapportAutomatique(motif) {
      if (s.rapportsEnvoyes[motif]) {
        return;
      }
      s.rapportsEnvoyes[motif] = true;
      envoyerRapport(motif, true);
    }

    // Nouvelle partie (créer, rejoindre) : l'alerte et les rapports de la précédente sont oubliés.
    function nouvelleSession() {
      s.alerte = "";
      s.alerteCourte = "";
      s.alerteNombre = 0;
      s.rapport = "";
      s.rapportsEnvoyes = {};
      s.divergencesRecentes = [];
      s.detailDivergence = "";
    }

    // Page : bouton « Signaler un problème ».
    function signalerProbleme() {
      journal("problème signalé par le joueur");
      return envoyerRapport("signalement", false);
    }

    function signalerDivergence(tick, joueur, theirs, mienne) {
      var t = horloge.maintenant();
      stats.divergences++;
      journal("divergence au tick " + tick + " : joueur " + (joueur + 1) + " " + theirs + " contre hôte " + mienne);
      var detail = s.details[tick] ? resumeDetail(s.details[tick]) : "";
      s.detailDivergence = detail;
      if (detail) {
        journal("détail hôte au tick " + tick + " (morceau/champ=empreinte) : " + detail);
      }
      compterDivergence(t);
      if (o.surDivergence) {
        o.surDivergence(tick, joueur, theirs, mienne, detail);
      }
    }

    // Divergences rapprochées (hôte : empreinte comparée ; invité : resynchronisation marquée « divergence »).
    function compterDivergence(t) {
      s.divergencesRecentes.push(t);
      var gardees = [];
      for (var i = 0; i < s.divergencesRecentes.length; i++) {
        if (t - s.divergencesRecentes[i] <= o.fenetreDivergencesMs) {
          gardees.push(s.divergencesRecentes[i]);
        }
      }
      s.divergencesRecentes = gardees;
      if (gardees.length >= o.divergencesMax) {
        // Chantier 1 (12/2026) : un texte pour le joueur (complet dans la fenêtre Multijoueur, court dans la
        // ville : la boîte d'avertissement ne montre qu'environ 50 caractères).
        s.alerteNombre = gardees.length;
        majAlerte();
        rapportAutomatique("divergences");
        journal("ALERTE : " + s.alerte);
      }
    }

    // Invité : la sauvegarde reçue est une resynchronisation pour divergence (marque de l'hôte). Notre détail
    // par morceau est gardé pour le rapport (l'hôte n'a que le sien).
    function divergenceRecue() {
      stats.divergences++;
      var dt = Object.keys(s.details).map(Number).sort(function (a, b) { return a - b; });
      s.detailDivergence = dt.length ? "invité, tick " + dt[dt.length - 1] + " : " + resumeDetail(s.details[dt[dt.length - 1]]) : "";
      journal("resynchronisation pour divergence reçue de l'hôte");
      compterDivergence(horloge.maintenant());
    }

    function comparer(tick) {
      // Seul l'hôte compare ; il resynchronise tout le monde si un invité diffère de lui.
      if (s.joueur !== 0 || s.monEmpreinte[tick] === undefined || !s.empreintes[tick]) {
        return;
      }
      var mienne = s.monEmpreinte[tick];
      var autres = s.empreintes[tick];
      for (var j in autres) {
        if (Number(j) === 0 || autres[j] === null) {
          continue;
        }
        stats.empreintesComparees++;
        var h = autres[j];
        autres[j] = null; // comparée une fois
        if (h !== mienne) {
          signalerDivergence(tick, Number(j), h, mienne);
          demanderResync("divergence");
          return;
        }
      }
    }

    function surDemandeSauvegarde(m) {
      if (s.joueur === 0) {
        // Un invité demande la sauvegarde : ignoré si sa demande date d'une autre époque.
        if (s.actif && m.epoque === s.epoque) {
          if (villeQuittee()) {
            s.retourDemande = true; // un invité veut revenir : on repartira de notre copie
          }
          demanderResync("demande du joueur " + (m.joueur + 1));
        }
        return;
      }
      if (m.joueur === 0 && s.actif && villeQuittee() && s.copieQuittee) {
        // Nous aussi avons quitté la ville : on renvoie la copie prise en partant.
        var c = s.copieQuittee;
        if (envoyerTous(morceauxSauvegarde(fabriquerCharge(c.epoque, c.attendus, c.vitesse, c.pause, c.octets), c.tick, c.epoque, 0))) {
          journal("copie de la partie (ville quittée) envoyée à l'hôte (" + c.octets.length + " octets)");
        }
        return;
      }
      if (m.joueur === 0 && s.actif && !villeQuittee()) {
        // L'hôte a rechargé sa page (ou quitté la ville) : on lui envoie notre état (à lui seul).
        finirGroupe();
        if (!moteur.sauvegarder(o.chemin)) {
          return;
        }
        var charge = fabriquerCharge(s.epoque, s.attendus, moteur.vitesse(), moteur.enPause(), moteur.lireFichier(o.chemin));
        var msgs = morceauxSauvegarde(charge, moteur.tick(), s.epoque, 0);
        if (!envoyerTous(msgs)) {
          journal("sauvegarde non envoyée à l'hôte : connexion perdue (il la redemandera)");
          return;
        }
        journal("sauvegarde envoyée à l'hôte (" + charge.length + " octets)");
      }
    }

    function surSauvegarde(m) {
      var r = s.receptions[m.joueur];
      if (!r) {
        r = s.receptions[m.joueur] = new Reception();
      }
      var complete = r.ajouter(m.donnees);
      if (r.erreur && r.erreur !== "début du transfert manquant") {
        stats.sauvegardesRejetees++;
        journal("sauvegarde rejetée : " + r.erreur);
      }
      if (!complete) {
        return;
      }
      var info = lireCharge(complete);
      if (!info) {
        stats.sauvegardesRejetees++;
        journal("sauvegarde illisible (préfixe invalide)");
        return;
      }
      if (s.joueur !== 0 && m.joueur === 0) {
        // Chantier 3 : jamais la partie d'un hôte qui n'a pas la même version (elle divergerait). La session est
        // gardée : la page rechargée revient à la même place.
        var cmpHote = s.versions[0] ? comparerVersions(o.jeu, s.versions[0]) : null;
        if (cmpHote !== null && cmpHote !== 0) {
          journal("partie de l'hôte refusée : version différente (" + s.versions[0].revision + ")");
          s.arret = true;
          s.erreur = messageVersion(cmpHote, s.versions[0], nomSalon(0), o.jeu.plateforme);
          arreterJeu();
          fermerConnexion();
          return;
        }
        appliquerSauvegarde(info, true);
      } else if (s.joueur === 0 && m.joueur !== 0 && s.attendSauvegardeInvite) {
        // Chantier 3 : hôte rechargé avec une autre version que l'invité (mise en ligne entre-temps) : sa partie
        // divergerait ici. Elle n'est pas chargée ; le message de version est affiché (etat().avis).
        var cmpInvite = s.versions[m.joueur] ? comparerVersions(o.jeu, s.versions[m.joueur]) : null;
        if (cmpInvite !== null && cmpInvite !== 0) {
          stats.sauvegardesRejetees++;
          journal("partie du joueur " + (m.joueur + 1) + " refusée : version différente (" + s.versions[m.joueur].revision + ")");
          return;
        }
        // Notre propre état, retrouvé chez un invité : on le charge puis on le renvoie à tous.
        s.attendSauvegardeInvite = false;
        s.rechargee = false;
        s.epoque = info.epoque;
        s.resyncJusqua = horloge.maintenant() + 2000;
        moteur.activer(s.joueur);
        moteur.ecrireFichier(o.chemin, info.sauvegarde);
        if (!moteur.charger(o.chemin)) {
          s.erreur = "Impossible de charger la partie récupérée.";
          moteur.desactiver();
          return;
        }
        stats.chargements++;
        s.actif = false;
        demanderResync("rechargement de l'hôte");
      }
    }

    // ------------------------------------------------------------ chargement et resynchronisation

    function demarrerPartie(info) {
      s.lobby = false;
      s.copieQuittee = null;
      s.retourDemande = false;
      s.epoque = info.epoque;
      s.attendus = info.attendus.slice();
      s.T0 = moteur.tick();
      s.prochain = 0;
      s.restants = 0; // le chargement a vidé la file des commandes du moteur (brutus_partie_chargee)
      s.envoye = D;
      s.tours = {};
      s.vitesses = [];
      s.empreintes = {};
      s.monEmpreinte = {};
      s.details = {};
      s.rangVitesse = 0;
      s.fluxEnvoye = 0;
      s.fluxAttendu = {};
      s.fluxTampon = {};
      // Commandes du moteur de l'époque précédente : abandonnées (elles visaient un état qui n'existe plus).
      moteur.sortie();
      reserve = new Uint8Array(0);
      s.actif = true;
      s.projete = { pct: info.vitesse, pause: info.pause };
      s.vitesseCommune = { pct: info.vitesse, pause: info.pause };
      moteur.vitesseAppliquer(info.vitesse, info.pause);
      var t = horloge.maintenant();
      s.echeance = t;
      s.dernierProgres = t;
      s.resyncJusqua = t + 2000;
    }

    // Charge la sauvegarde reçue (ou la nôtre, pour l'hôte) puis démarre le lockstep de cette époque.
    function appliquerSauvegarde(info, ecrire) {
      if (s.actif && s.joueur !== 0) {
        // Resynchronisation chez un invité : on journalise nos détails pour les comparer à ceux de l'hôte.
        var dt = Object.keys(s.details).map(Number).sort(function (a, b) { return a - b; }).slice(-2);
        for (var d = 0; d < dt.length; d++) {
          journal("détail invité au tick " + dt[d] + " (morceau/champ=empreinte) : " + resumeDetail(s.details[dt[d]]));
        }
        if (info.divergence) {
          divergenceRecue();
        }
      }
      moteur.activer(s.joueur);
      if (ecrire) {
        moteur.ecrireFichier(o.chemin, info.sauvegarde);
      }
      if (!moteur.charger(o.chemin)) {
        stats.sauvegardesRejetees++;
        journal("chargement de la sauvegarde refusé par le moteur");
        arreterJeu();
        if (s.joueur !== 0 && !s.rechargeEssayee && s.connecte) {
          // Invité : l'hôte attend ; on redemande la sauvegarde une seule fois (avec l'époque de l'hôte).
          s.rechargeEssayee = true;
          s.epoque = info.epoque;
          envoyerBin(TYPE.SAUVEGARDE_DEMANDE, 0, new Uint8Array(0), 0);
          journal("sauvegarde redemandée à l'hôte");
        } else {
          s.erreur = "Impossible de charger la partie reçue.";
        }
        return false;
      }
      s.rechargeEssayee = false;
      stats.chargements++;
      demarrerPartie(info);
      journal("partie chargée : époque " + info.epoque + ", tick " + s.T0 + ", attendus " + info.attendus.join(","));
      return true;
    }

    function demanderResync(motif) {
      s.resyncEnAttente = motif;
      s.prochainResync = 0;
    }

    function placesAttribuees() {
      var l = [];
      for (var i = 0; i < s.salon.length; i++) {
        l.push(s.salon[i].joueur);
      }
      l.sort(function (a, b) { return a - b; });
      return l;
    }

    // Hôte : sauvegarde, envoi aux autres, rechargement par l'hôte lui-même. Retourne vrai si fait.
    function resyncHote(motif) {
      if (s.joueur !== 0 || !s.connecte || s.attendSauvegardeInvite) {
        return false;
      }
      // En partie : on ne se fie pas à jeuEnCours (qui exclut la fenêtre d'options, les boîtes de
      // sauvegarde…), seulement à « la ville a-t-elle été quittée ». Avant la partie : la ville doit être affichée.
      // Hôte hors de la ville : la partie repart de la copie prise en partant (un invité qui veut revenir
      // ne doit pas attendre sans fin) ; sans copie, on ne peut rien renvoyer.
      var copie = s.actif && villeQuittee() && s.retourDemande ? s.copieQuittee : null;
      // Hôte revenu dans une ville après l'avoir quittée (mission suivante de la campagne, partie chargée) :
      // c'est cette nouvelle ville qui part chez tous.
      var nouvelle = s.actif && villeQuittee() && nouvelleVille();
      if (nouvelle) {
        copie = null;
        s.restants = 0; // les ticks restants visaient l'ancienne ville : ne pas les jouer sur la nouvelle
      } else if (!copie && (s.actif ? villeQuittee() : !moteur.jeuEnCours())) {
        return false;
      }
      var octets, tick, vitesse, pause;
      if (copie) {
        octets = copie.octets;
        tick = copie.tick;
        vitesse = copie.vitesse;
        pause = copie.pause;
      } else {
        finirGroupe();
        if (!moteur.sauvegarder(o.chemin)) {
          journal("sauvegarde impossible");
          return false;
        }
        octets = moteur.lireFichier(o.chemin);
        tick = moteur.tick();
        vitesse = moteur.vitesse();
        pause = s.actif ? moteur.enPause() : false;
      }
      var epoque = (s.epoque % 255) + 1;
      var attendus = placesAttribuees();
      var charge = fabriquerCharge(epoque, attendus, vitesse, pause, octets, motif === "divergence");
      var msgs = morceauxSauvegarde(charge, tick, epoque, DEST_AUTRES);
      if (!envoyerTous(msgs)) {
        // Socket mort : on ne recharge pas seul (les autres n'ont rien reçu) ; nouvel essai plus tard.
        stats.envoisRates++;
        journal("resynchronisation (" + motif + ") : envoi impossible, nouvel essai");
        return false;
      }
      stats.resyncsHote++;
      journal("resynchronisation (" + motif + ") : époque " + epoque + ", " + charge.length + " octets");
      var info = { epoque: epoque, attendus: attendus, vitesse: vitesse, pause: pause, sauvegarde: octets };
      return appliquerSauvegarde(info, !!copie); // la copie n'est pas forcément dans o.chemin
    }

    // ------------------------------------------------------------ boucle

    // Commandes sorties du moteur mais pas encore parties (envoi refusé) : gardées pour le prochain TOUR.
    var reserve = new Uint8Array(0);

    function envoyerTours() {
      if (!s.connecte) {
        return;
      }
      while (s.envoye < s.prochain + s.D) {
        // Seul le premier TOUR de la boucle porte les commandes : la boîte de sortie est vide ensuite.
        var neuves = moteur.sortie();
        var donnees = neuves;
        if (reserve.length) {
          donnees = new Uint8Array(reserve.length + neuves.length);
          donnees.set(reserve, 0);
          donnees.set(neuves, reserve.length);
        }
        if (!envoyerFlux(TYPE.TOUR, debutGroupe(s.envoye), donnees)) {
          reserve = donnees;
          return;
        }
        reserve = new Uint8Array(0);
        s.envoye++;
      }
    }

    function lireDemandes() {
      if (!s.actif || !s.connecte || villeQuittee()) {
        return;
      }
      var dv = moteur.demandeVitesse();
      var dp = moteur.demandePause();
      if (!dv && !(dp % 2)) {
        return;
      }
      var pct = s.projete.pct;
      var pause = s.projete.pause;
      for (var i = 0; i < Math.abs(dv); i++) {
        pct = pasVitesse(pct, dv > 0 ? 1 : -1);
      }
      if (dp % 2) {
        pause = !pause;
      }
      if (pct === s.projete.pct && pause === s.projete.pause) {
        return;
      }
      // Déjà en pause : le tick d'effet est le départ du groupe en attente, sinon la reprise s'enfermerait.
      var effet = moteur.enPause() ? debutGroupe(s.prochain) : debutGroupe(s.envoye);
      var d = new Uint8Array(3);
      d[0] = pct & 255;
      d[1] = (pct >> 8) & 255;
      d[2] = pause ? 1 : 0;
      if (envoyerFlux(TYPE.VITESSE, effet, d)) {
        s.projete = { pct: pct, pause: pause };
      }
    }

    function groupeComplet(k) {
      if (k < D) {
        return true;
      }
      for (var i = 0; i < s.attendus.length; i++) {
        if (!s.tours[k + ":" + s.attendus[i]]) {
          return false;
        }
      }
      return true;
    }

    // Les changements de vitesse dont le tick d'effet est atteint, dans un ordre qui ne dépend pas de
    // l'ordre d'arrivée (tick, puis joueur, puis ordre d'envoi du même joueur) : deux joueurs qui
    // changent la vitesse en même temps aboutissent au même résultat chez tous.
    function appliquerVitesses(debut) {
      var prets = [];
      var reste = [];
      for (var i = 0; i < s.vitesses.length; i++) {
        (s.vitesses[i].tick <= debut ? prets : reste).push(s.vitesses[i]);
      }
      prets.sort(function (a, b) {
        return a.tick - b.tick || a.joueur - b.joueur || a.rang - b.rang;
      });
      for (var j = 0; j < prets.length; j++) {
        s.vitesseCommune = { pct: prets[j].pct, pause: prets[j].pause };
        moteur.vitesseAppliquer(prets[j].pct, prets[j].pause);
      }
      s.vitesses = reste;
    }

    // La vitesse et la pause communes sont celles des VITESSE appliquées. Si le moteur en a une autre
    // (un réglage local qui aurait échappé aux gardes du moteur), on la corrige et on le dit : le rythme
    // ne doit pas dépendre d'un réglage local.
    function verifierVitesse() {
      var v = s.vitesseCommune;
      if (v && moteur.vitesse() !== v.pct) {
        stats.vitessesCorrigees++;
        journal("vitesse locale " + moteur.vitesse() + " % remise à la vitesse commune " + v.pct + " %");
        moteur.vitesseAppliquer(v.pct, v.pause);
      }
    }

    // Joue le groupe `prochain` s'il est complet. Retourne vrai si les ticks ont avancé.
    // Démarre le groupe s.prochain s'il est complet : vitesse et pause du groupe, puis commandes de
    // tous remises au moteur (chacune porte son tick). Ses G ticks se jouent ensuite un par un, à
    // l'heure (jouerTick) : jouer les 5 d'un coup faisait avancer les personnages par à-coups.
    function demarrerGroupe() {
      var k = s.prochain;
      if (!groupeComplet(k)) {
        return false;
      }
      var debut = debutGroupe(k);
      appliquerVitesses(debut);
      if (moteur.enPause()) {
        return false;
      }
      for (var i = 0; i < s.attendus.length; i++) {
        var cle = k + ":" + s.attendus[i];
        var tour = s.tours[cle];
        if (tour && tour.length) {
          if (!moteur.entree(s.attendus[i], debut, tour)) {
            journal("tour invalide de " + nomJoueur(s.attendus[i]) + " au tick " + debut);
          }
        }
        delete s.tours[cle];
      }
      s.prochain++;
      s.restants = G;
      return true;
    }

    // Un tick du groupe démarré ; l'empreinte part après son dernier tick (frontière de groupe).
    function jouerTick() {
      moteur.avancer(1);
      s.restants--;
      if (s.restants === 0) {
        stats.groupes++;
        if (s.prochain % o.empreinteGroupes === 0) {
          envoyerEmpreinte(debutGroupe(s.prochain));
        }
      }
    }

    // Joue tout de suite la fin du groupe démarré : une sauvegarde part toujours d'une frontière de groupe.
    function finirGroupe() {
      while (s.restants > 0) {
        jouerTick();
      }
    }

    function envoyerEmpreinte(tick) {
      var e = moteur.empreinte();
      s.monEmpreinte[tick] = hex(e);
      if (moteur.detailEmpreinte) {
        s.details[tick] = moteur.detailEmpreinte();
        var ticks = Object.keys(s.details).map(Number).sort(function (a, b) { return a - b; });
        while (ticks.length > 4) {
          delete s.details[ticks.shift()];
        }
      }
      stats.empreintesEnvoyees++;
      envoyerFlux(TYPE.EMPREINTE, tick, e);
      comparer(tick); // l'invité peut avoir été plus rapide : son empreinte attend déjà
      nettoyerEmpreintes(tick);
    }

    function nettoyerEmpreintes(tick) {
      var limite = tick - 20 * o.empreinteGroupes * G;
      var t;
      for (t in s.monEmpreinte) {
        if (Number(t) < limite) {
          delete s.monEmpreinte[t];
        }
      }
      for (t in s.empreintes) {
        if (Number(t) < limite) {
          delete s.empreintes[t];
        }
      }
    }

    // Ville quittée : la ville est encore en mémoire (le menu principal ne la vide pas) ; on la copie tout de
    // suite, avant que le joueur ne charge autre chose. Sans cela, si tous les joueurs quittent la ville,
    // personne ne peut plus renvoyer la partie et « Revenir dans la partie » attend sans fin.
    function garderCopie() {
      if (s.copieQuittee || !moteur.sauvegarder(o.chemin)) {
        return;
      }
      s.copieQuittee = {
        epoque: s.epoque,
        attendus: s.attendus.slice(),
        vitesse: moteur.vitesse(),
        pause: moteur.enPause(),
        tick: moteur.tick(),
        octets: moteur.lireFichier(o.chemin),
      };
      journal("ville quittée : copie de la partie gardée (tick " + s.copieQuittee.tick + ")");
    }

    // Chantier 2 : nombre de groupes complets d'avance, après celui qui se joue (0, 1 ou 2 et plus).
    function reserveGroupes() {
      var n = 0;
      while (n < 2 && groupeComplet(s.prochain + n)) {
        n++;
      }
      return n;
    }

    // Durée d'un tick : celle de la vitesse commune, allongée jusqu'à 20 % quand la réserve baisse. Le joueur qui a
    // pris de l'avance sur les autres recule ainsi doucement au lieu de jouer par à-coups au rythme de leurs TOUR.
    // Rien ne change dans les commandes appliquées : seule l'heure à laquelle les ticks se jouent bouge.
    function dureeTick() {
      var ms = msParTick(moteur.vitesse());
      if (!o.cadenceSouple) {
        return ms;
      }
      return reserveGroupes() === 0 ? ms * 1.2 : ms;
    }

    function jouer(t) {
      if (villeQuittee()) {
        if (s.joueur === 0 && nouvelleVille() && s.resyncEnAttente === null && s.connecte) {
          // Hôte : la mission suivante (ou une autre partie) est à l'écran. Sans cela, elle restait figée :
          // en multijoueur, seuls les tours du lockstep font avancer la ville.
          s.copieQuittee = null;
          s.retourDemande = false;
          demanderResync("nouvelle mission de l'hôte");
        }
        if (nouvelleVille()) {
          s.dernierProgres = t;
          s.echeance = t;
          return; // pas de copie de cette ville-là : la partie commune reste celle d'avant
        }
        garderCopie();
        // Ville quittée (menu principal, fin de mission) : on n'avance plus hors de la ville. L'autre
        // joueur attend (« en attente de Joueur N ») ; le retour passe par revenir().
        s.dernierProgres = t;
        s.echeance = t;
        return;
      }
      verifierVitesse();
      // Cadence au tick près (comme le solo) : un tick dès que son heure est passée.
      var limite = (o.libre ? o.maxGroupesParPompe : 1000) * G;
      var faits = 0;
      while (faits < limite && (o.libre || t >= s.echeance)) {
        if (!s.restants && !demarrerGroupe()) {
          break;
        }
        jouerTick();
        faits++;
        s.dernierProgres = t;
        if (!o.libre) {
          s.echeance += dureeTick();
        }
      }
      if (!o.libre) {
        if (moteur.enPause()) {
          s.echeance = t; // en pause : pas de temps à rattraper à la reprise
        } else {
          // Rattrapage limité : après une longue attente, on ne rejoue pas tout d'un coup.
          var ms = msParTick(moteur.vitesse()) * G;
          if (t - s.echeance > o.rattrapageGroupes * ms) {
            s.echeance = t - o.rattrapageGroupes * ms;
          }
        }
      }
      if (!faits && moteur.enPause()) {
        s.dernierProgres = t; // en pause : rien n'est attendu
      }
    }

    function gererConnexion(t) {
      if (!s.session) {
        return;
      }
      if (!s.conn) {
        if (!s.arret && t >= s.prochainEssai) {
          reconnecter(true);
        }
        return;
      }
      if (t - s.dernierRecu > o.morteMs) {
        // Coupure silencieuse : plus aucun message du relais (pas même pong) depuis trop longtemps.
        stats.coupuresSilencieuses++;
        journal("coupure silencieuse détectée : reconnexion");
        fermerConnexion();
        programmerReconnexion(true);
        return;
      }
      if (t - s.dernierPing >= o.pingMs) {
        s.dernierPing = t;
        envoyerTexte("ping");
      }
    }

    // Hôte qui attend sa partie auprès d'un invité depuis trop longtemps (aucun invité connecté, ou les
    // deux pages rechargées) : on abandonne la partie à deux, avec un message, au lieu de réessayer sans fin.
    function abandonnerRecuperation() {
      stats.recuperationsAbandonnees++;
      journal("récupération de la partie abandonnée après " + Math.round(o.recuperationMs / 1000) + " s");
      rapportAutomatique("recuperation-abandonnee"); // avant oublier() : le code du salon y est encore
      arreterJeu();
      s.arret = true;
      fermerConnexion();
      oublier();
      s.erreur = "La partie n'a pas pu être récupérée : aucun autre joueur n'a pu la renvoyer. La partie multijoueur est abandonnée ; vous pouvez en créer une nouvelle.";
    }

    function gererResync(t) {
      if (s.joueur === 0 && s.attendSauvegardeInvite && t - s.debutRecuperation > o.recuperationMs) {
        abandonnerRecuperation();
        return;
      }
      if (s.joueur === 0 && s.attendSauvegardeInvite && s.connecte && t - s.derniereDemande >= o.demandeSauvegardeMs) {
        // Hôte qui a rechargé sa page : demande à l'invité connecté de plus petit numéro.
        s.derniereDemande = t;
        var cible = -1;
        for (var i = 0; i < s.salon.length; i++) {
          if (s.salon[i].joueur !== 0 && s.salon[i].connecte && (cible < 0 || s.salon[i].joueur < cible)) {
            cible = s.salon[i].joueur;
          }
        }
        if (cible >= 0) {
          envoyerBin(TYPE.SAUVEGARDE_DEMANDE, 0, new Uint8Array(0), cible);
          journal("sauvegarde demandée au joueur " + (cible + 1));
        } else {
          journal("aucun invité connecté pour renvoyer la partie");
        }
      }
      if (s.resyncEnAttente !== null && t >= s.prochainResync) {
        if (s.joueur === 0 && resyncHote(s.resyncEnAttente)) {
          s.resyncEnAttente = null;
        } else if (s.joueur !== 0) {
          s.resyncEnAttente = null;
        } else {
          s.prochainResync = t + o.reessaiResyncMs;
        }
      }
    }

    var enPompe = false;

    function pomper() {
      if (enPompe) {
        return; // un message livré pendant le traitement : le prochain passage s'en chargera
      }
      enPompe = true;
      try {
        var t = horloge.maintenant();
        gererConnexion(t);
        gererDirects(t);
        verifierDepart();
        gererResync(t);
        if (moteur.refusMenu) {
          var refus = moteur.refusMenu();
          if (refus > 0) {
            stats.menusRefuses += refus;
            s.avis = "Charger, Recommencer et Quitter la mission sont désactivés pendant une partie multijoueur.";
            s.avisCourt = "Désactivé pendant une partie multijoueur";
            s.avisJusqua = t + 6000;
          }
        }
        if (s.actif) {
          lireDemandes();
          ajusterDelai(t);
          envoyerTours();
          jouer(t);
          envoyerTours();
          if (s.connecte && !villeQuittee()) {
            envoyerPresence(t);
          }
          lireConflits(t);
        }
        if (s.connecte) {
          mesurerLatences(t);
        }
        notifier();
      } finally {
        enPompe = false;
      }
    }

    // ------------------------------------------------------------ commandes de la page et des tests

    function expulser(j) {
      if (s.joueur === 0) {
        envoyerTexte(JSON.stringify({ type: "expulser", joueur: j }));
      }
    }

    function quitter() {
      s.arret = true;
      fermerDirects();
      arreterJeu();
      fermerConnexion();
      oublier();
      s.erreur = null;
      notifier();
    }

    // Tests : force une resynchronisation (l'hôte la lance ; un invité la demande à l'hôte).
    function forcerResync() {
      if (s.joueur === 0) {
        demanderResync("forcée");
      } else {
        envoyerBin(TYPE.SAUVEGARDE_DEMANDE, 0, new Uint8Array(0), 0);
      }
    }

    // Après avoir quitté la ville (menu principal, fin de mission) : revenir dans la partie à deux.
    // Invité : demande la partie à l'hôte, tous rechargent. Hôte : réclame sa partie à un invité (comme
    // après un rechargement de page), puis la renvoie à tous. Retourne faux si rien à faire.
    function revenir() {
      if (!s.actif || !s.connecte || !villeQuittee()) {
        return false;
      }
      if (s.joueur === 0 && s.copieQuittee) {
        // Personne n'a avancé sans l'hôte : la copie prise en partant est à jour, on repart d'elle.
        s.retourDemande = true;
        demanderResync("retour de l'hôte dans la ville");
      } else if (s.joueur === 0) {
        s.attendSauvegardeInvite = true;
        s.derniereDemande = 0;
        s.debutRecuperation = horloge.maintenant();
      } else {
        envoyerBin(TYPE.SAUVEGARDE_DEMANDE, 0, new Uint8Array(0), 0);
      }
      journal("retour dans la partie demandé");
      return true;
    }

    // Tests : coupe la connexion sans prévenir le serveur (comme un réseau qui tombe) ou normalement.
    // Chantier 2 : le réseau revient (événement « online ») ou l'onglet redevient visible : on retente tout de suite
    // au lieu d'attendre l'essai suivant (jusqu'à 8 s plus tard).
    function reconnecterMaintenant() {
      if (!s.session || s.arret || s.conn || horloge.maintenant() < (s.attenteLimiteJusqua || 0)) {
        return false;
      }
      s.essai = 0;
      s.prochainEssai = horloge.maintenant();
      reconnecter(true);
      return true;
    }

    function couperConnexion() {
      var immediat = true;
      fermerConnexion();
      programmerReconnexion(immediat);
    }

    return {
      creer: creer,
      rejoindre: rejoindre,
      reprendre: reprendre,
      quitter: quitter,
      expulser: expulser,
      pomper: pomper,
      etat: etat,
      stats: stats,
      forcerResync: forcerResync,
      revenir: revenir,
      pret: pret,
      couperConnexion: couperConnexion,
      reconnecterMaintenant: reconnecterMaintenant,
      directs: s.directs,
      envoyerChat: envoyerChat,
      signaler: signaler,
      signalerProbleme: signalerProbleme,
      allerA: allerA,
      // Tests seulement.
      testDivergence: signalerDivergence,
      testJournal: journal,
      testDivergenceRecue: divergenceRecue,
      testRapportAutomatique: rapportAutomatique,
      testNouvelleSession: nouvelleSession,
      interne: s,
      moteur: moteur,
    };
  }

  // Rapport de partie vers le relais (POST texte sur /rapport, 204 = gardé). Abandonné après delaiMs : un envoi
  // bloqué ne laisse pas le bouton « Signaler un problème » sur « Envoi... ». Pas de keepalive : deux rapports
  // de 60 ko dépasseraient le budget du navigateur (64 ko), et la page reste ouverte pendant l'envoi.
  function envoyerRapportHttp(base, rapport, options) {
    var opts = options || {};
    var f = opts.fetch || (typeof fetch !== "undefined" ? fetch : null);
    if (!f) {
      return Promise.resolve(false);
    }
    var abandon = typeof AbortController !== "undefined" ? new AbortController() : null;
    var minuterie = setTimeout(function () {
      if (abandon) {
        abandon.abort();
      }
    }, opts.delaiMs || 15000);
    var url = String(base).replace(/^ws/, "http") + "/rapport";
    return Promise.resolve().then(function () {
      return f(url, { method: "POST", headers: { "content-type": "text/plain" }, body: JSON.stringify(rapport),
        signal: abandon ? abandon.signal : undefined });
    }).then(function (r) {
      clearTimeout(minuterie);
      return r.status === 204;
    }, function () {
      clearTimeout(minuterie);
      return false;
    });
  }

  var API = {
    envoyerRapportHttp: envoyerRapportHttp,
    encoderVersion: encoderVersion,
    lireVersionPret: lireVersionPret,
    comparerVersions: comparerVersions,
    messageVersion: messageVersion,
    creerLockstep: creerLockstep,
    transportWebSocket: transportWebSocket,
    canalWebRTC: canalWebRTC,
    moteurEmscripten: moteurEmscripten,
    stockageSession: stockageSession,
    encoder: encoder,
    decoder: decoder,
    Reception: Reception,
    fabriquerCharge: fabriquerCharge,
    lireCharge: lireCharge,
    TYPE: TYPE,
    DEST_TOUS: DEST_TOUS,
    DEST_AUTRES: DEST_AUTRES,
    msParTick: msParTick,
    VERSION_PROTOCOLE: VERSION_PROTOCOLE,
  };
  racine.BrutusLockstep = API;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = API;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
