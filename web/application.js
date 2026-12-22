// Brutus III : partie de la page propre à l'application pour ordinateur (chantier 4, application/).
//
// Insérée dans la page par CMake (comme lockstep.js), mais rien ne s'exécute sur le site : la page n'appelle ces
// fonctions que si l'application a posé window.brutusApp (application/src/preload.cjs). Sans DOM, testée sous Node
// (web/test/test-application.js).
//
// Règles de ce fichier (il est inséré dans la page par configure_file) : aucun dollar suivi d'une accolade,
// aucun marqueur entre arobases, aucune fermeture de balise script.
(function (racine) {
  "use strict";

  var LECTURES_EN_PARALLELE = 6;

  // ---------------------------------------------------------------- fichiers du jeu

  // Les fichiers du jeu sont lus dans le dossier Caesar III de l'ordinateur (par brutus://jeu/jeu/…) et écrits dans
  // /C3, en mémoire : rien n'est stocké dans le navigateur. Ce que le moteur écrit ensuite (sauvegardes, réglages,
  // captures) part dans le dossier de l'application (app.donnees), et est relu par-dessus au lancement suivant.
  function creerFichiers(o) {
    var FS = o.FS;
    var dossierRacine = o.racine;
    var app = o.app;
    var recuperer = o.fetch;
    var utile = o.utile || function () { return true; };
    var progres = o.surProgres || function () {};
    var jeu = {}; // chemin → date de modification juste après le chargement
    var envoyes = {}; // chemin → date de modification du dernier envoi (ou du chargement depuis les données)
    var enCours = null;
    var encore = false;

    function dateModif(p) {
      return +FS.stat(p).mtime;
    }

    function creerDossiers(chemin) {
      var morceaux = chemin.split("/");
      morceaux.pop();
      var courant = dossierRacine;
      morceaux.forEach(function (m) {
        courant += "/" + m;
        try {
          FS.mkdir(courant);
        } catch (e) {
          /* existe déjà */
        }
      });
    }

    function lireTous(liste, url, surFichier, depart, total) {
      return new Promise(function (resoudre, rejeter) {
        var prochain = 0;
        var actifs = 0;
        var finis = 0;
        var arret = false;
        function lire(chemin) {
          actifs++;
          Promise.resolve(recuperer(url(chemin))).then(function (r) {
            if (!r || !r.ok) {
              throw new Error("réponse " + (r ? r.status : "vide"));
            }
            return r.arrayBuffer();
          }).then(function (contenu) {
            if (arret) {
              return;
            }
            creerDossiers(chemin);
            var p = dossierRacine + "/" + chemin;
            FS.writeFile(p, new Uint8Array(contenu));
            surFichier(chemin, dateModif(p));
            actifs--;
            finis++;
            progres(depart + finis, total);
            suivant();
          }).catch(function (e) {
            if (!arret) {
              arret = true;
              rejeter(new Error(chemin + " (" + (e && e.message ? e.message : e) + ")"));
            }
          });
        }
        function suivant() {
          if (arret) {
            return;
          }
          if (finis === liste.length) {
            resoudre();
            return;
          }
          while (actifs < LECTURES_EN_PARALLELE && prochain < liste.length) {
            lire(liste[prochain++]);
          }
        }
        suivant();
      });
    }

    function charger() {
      return Promise.resolve(app.jeu.etat()).then(function (e) {
        if (!e || !e.dossier || !e.fichiers) {
          return { ok: false, message: (e && e.message) || "" };
        }
        var liste = e.fichiers.filter(utile);
        if (!liste.some(function (c) { return c.toLowerCase() === "c3.sg2"; })) {
          return { ok: false, message: "C3.sg2 est introuvable dans ce dossier. Montre le dossier d'installation de Caesar III." };
        }
        return Promise.resolve(app.donnees.liste()).then(function (donnees) {
          var total = liste.length + donnees.length;
          return lireTous(liste, app.jeu.url, function (c, m) { jeu[c] = m; }, 0, total).then(function () {
            return lireTous(donnees, app.donnees.url, function (c, m) { envoyes[c] = m; }, liste.length, total);
          }).then(function () {
            return { ok: true };
          });
        });
      }).catch(function (e) {
        return { ok: false, message: "Impossible de lire " + (e && e.message ? e.message : e) + "." };
      });
    }

    function passe() {
      var vus = {};
      var aEnvoyer = [];
      (function parcourir(dossier, prefixe) {
        FS.readdir(dossier).forEach(function (nom) {
          if (nom === "." || nom === "..") {
            return;
          }
          var p = dossier + "/" + nom;
          var st = FS.stat(p);
          if (FS.isDir(st.mode)) {
            parcourir(p, prefixe + nom + "/");
            return;
          }
          var c = prefixe + nom;
          var m = +st.mtime;
          vus[c] = true;
          if (envoyes[c] === m || (!(c in envoyes) && jeu[c] === m)) {
            return; // déjà envoyé tel quel, ou fichier du jeu intact
          }
          aEnvoyer.push({ chemin: c, date: m, p: p });
        });
      })(dossierRacine, "");
      var aSupprimer = Object.keys(envoyes).filter(function (c) { return !vus[c]; });
      var chaine = Promise.resolve();
      aEnvoyer.forEach(function (f) {
        chaine = chaine.then(function () {
          return Promise.resolve(app.donnees.ecrire(f.chemin, FS.readFile(f.p))).then(function () {
            envoyes[f.chemin] = f.date;
          });
        });
      });
      aSupprimer.forEach(function (c) {
        chaine = chaine.then(function () {
          return Promise.resolve(app.donnees.supprimer(c)).then(function () {
            delete envoyes[c];
          });
        });
      });
      return chaine;
    }

    // Appelé par le moteur après chaque fichier écrit. Pendant un envoi, un nouvel appel relance une passe à la fin :
    // une sauvegarde écrite pendant l'envoi précédent n'est pas perdue.
    function persister() {
      if (enCours) {
        encore = true;
        return enCours;
      }
      function boucle() {
        if (encore) {
          encore = false;
          return passe().then(boucle);
        }
      }
      enCours = passe().then(boucle).then(function () {
        enCours = null;
      }, function (e) {
        enCours = null;
        encore = false;
        throw e;
      });
      return enCours;
    }

    return { charger: charger, persister: persister };
  }

  // ---------------------------------------------------------------- multijoueur « En local »

  var PHASES_ACTIVES = ["connexion", "salon", "resync", "jeu", "attente", "deconnecte", "recuperation", "hors-ville"];
  var CLE_SESSION = "brutus-reseau";
  var CLE_CHOIX = "brutus-reseau-choix";
  var PARTIES_MAX = 2;

  // o : { app (window.brutusApp), appelerC(nom, ...arguments), session (sessionStorage), durable (localStorage) }.
  function creerLocal(o) {
    var app = o.app;
    var appelerC = o.appelerC;
    var parties = [];
    var local = false;
    var session = null; // { base, codeLocal, hote, places, vu }
    var derniereAnnonce = "null";

    function lire(stockage, cle) {
      try {
        return stockage ? stockage.getItem(cle) : null;
      } catch (e) {
        return null;
      }
    }

    function ecrire(stockage, cle, valeur) {
      try {
        if (!stockage) {
          return;
        }
        if (valeur === null) {
          stockage.removeItem(cle);
        } else {
          stockage.setItem(cle, valeur);
        }
      } catch (e) {
        /* stockage refusé : la reprise après rechargement sera impossible */
      }
    }

    function garder(s) {
      session = s;
      ecrire(o.session, CLE_SESSION, s ? JSON.stringify(s) : null);
    }

    if (app.local.surParties) {
      app.local.surParties(function (liste) {
        parties = (liste || []).slice(0, PARTIES_MAX);
        appelerC("brutus_menu_parties_vider");
        parties.forEach(function (p, i) {
          appelerC("brutus_menu_partie", i, p.libelle);
        });
      });
    }

    function choisir(oui) {
      local = !!oui;
      ecrire(o.durable, CLE_CHOIX, local ? "1" : "0");
      app.local.chercher(local);
    }

    function choixRetenu() {
      return lire(o.durable, CLE_CHOIX) === "1";
    }

    function actionCreer(places) {
      return Promise.resolve(app.local.heberger()).then(function (r) {
        if (!r || r.erreur) {
          return { erreur: (r && r.erreur) || "Le relais de cette partie n'a pas pu démarrer." };
        }
        garder({ base: r.base, codeLocal: r.codeLocal || null, hote: true, places: places || 2, vu: false });
        return { base: r.base, codeLocal: r.codeLocal || null };
      });
    }

    function rejointe(r) {
      if (!r || r.erreur) {
        return { erreur: (r && r.erreur) || "Aucune partie avec ce code sur ce réseau." };
      }
      garder({ base: r.base, codeLocal: r.codeLocal || null, hote: false, places: 0, vu: false });
      return { base: r.base, code: r.code, codeLocal: r.codeLocal || null };
    }

    function actionRejoindreCode(code) {
      return Promise.resolve(app.local.trouver(code)).then(rejointe);
    }

    function actionRejoindrePartie(indice) {
      var p = parties[indice];
      if (!p) {
        return Promise.resolve({ erreur: "Cette partie n'est plus sur le réseau." });
      }
      return Promise.resolve(rejointe({ base: p.base, code: p.code, codeLocal: p.codeLocal }));
    }

    function annoncer(p) {
      var cle = JSON.stringify(p);
      if (cle !== derniereAnnonce) {
        derniereAnnonce = cle;
        app.local.annoncer(p);
      }
    }

    // État du client réseau → annonce de l'hôte, fin de session ; rend le code à afficher (le code court en local).
    function suivre(e) {
      if (!session) {
        return e.code;
      }
      var active = PHASES_ACTIVES.indexOf(e.phase) >= 0;
      if (active && !session.vu) {
        session.vu = true;
        garder(session);
      }
      if (e.phase === "erreur" || (e.phase === "inactif" && session.vu)) {
        annoncer(null);
        garder(null);
        return e.code;
      }
      if (session.hote) {
        var hote = null;
        for (var i = 0; i < (e.salon || []).length; i++) {
          if (e.salon[i].joueur === 0) {
            hote = e.salon[i];
          }
        }
        annoncer(active && e.code && e.hote ? {
          code: e.code, pseudo: (hote && hote.pseudo) || "", info: e.info || "", joueurs: (e.salon || []).length,
          places: session.places,
        } : null);
      }
      return active && session.codeLocal ? session.codeLocal : e.code;
    }

    // Après un rechargement de la page : le relais de la partie en cours (celui de l'hôte, toujours lancé par
    // l'application), ou null.
    function reprise() {
      var t = lire(o.session, CLE_SESSION);
      var s = null;
      try {
        s = t ? JSON.parse(t) : null;
      } catch (e) {
        s = null;
      }
      if (!s || typeof s.base !== "string") {
        return null;
      }
      s.vu = true;
      session = s;
      return { base: s.base, hote: !!s.hote };
    }

    // Ce que la fenêtre du jeu affiche : en local, le code court partout (titre et ligne d'état) au lieu du code
    // du salon. L'état du client n'est pas modifié.
    function vue(e) {
      var v = {};
      for (var cle in e) {
        v[cle] = e[cle];
      }
      v.code = suivre(e);
      if (e.code && v.code && v.code !== e.code && typeof e.texte === "string") {
        v.texte = e.texte.split(e.code).join(v.code);
      }
      return v;
    }

    return {
      choisir: choisir,
      choixRetenu: choixRetenu,
      estLocal: function () { return local; },
      actionCreer: actionCreer,
      actionRejoindreCode: actionRejoindreCode,
      actionRejoindrePartie: actionRejoindrePartie,
      suivre: suivre,
      vue: vue,
      reprise: reprise,
    };
  }

  var API = { creerFichiers: creerFichiers, creerLocal: creerLocal };
  racine.BrutusApplication = API;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = API;
  }
})(typeof globalThis !== "undefined" ? globalThis : this);
