# Chantier 1 : Versus sans divergence — plan d'exécution

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Pour la cause du bug (tâche 2), suivre aussi superpowers:systematic-debugging.

**But :** une partie Versus en réseau ne diverge plus, l'alerte est lisible et chaque vraie partie qui tourne mal laisse un rapport sur Cloudflare.

**Architecture :** on prouve d'abord la piste par un garde-fou générique dans le moteur. En mode test, l'empreinte de la partie est calculée avant et après le travail de l'interface d'une image : si elle change hors simulation, c'est une écriture fautive, et le détail par morceau dit laquelle. Ce garde-fou est branché sur le test réseau en mémoire (`--versus --interface`), où chaque client fait agir l'interface scriptée existante (`rejouage_interface.c`) sur sa propre ville vue. Ensuite on corrige la cause, on réécrit l'alerte, et on ajoute un rapport de partie (`POST /rapport` du relais → Cloudflare KV).

**Tech :** moteur C → wasm (Emscripten), `web/lockstep.js` (JS sans DOM), `web/shell.html.in`, relais Cloudflare Worker (`serveur-multi/`), tests Node (`node --test`, `outils/test-reseau-memoire.mjs`).

**Spec :** `docs/superpowers/specs/2026-12-21-multijoueur-fiabilite-design.md` (chantier 1).

## Contraintes globales

- Branche `versus-divergences`, créée depuis `audit-multijoueur` (qui porte la spec et ce plan).
- Pas de `push`, pas de fusion, pas de `wrangler deploy`, pas de `wrangler kv namespace create` sans l'accord du fondateur (règle 6 de PLAN.md).
- Textes visibles : en français, courts, sans jargon, jamais « ouvrez la console ».
- Commentaires du code en français, préfixés « Brutus III : » comme le reste du projet.
- Rien ne doit changer en solo ni en Coop, à part les messages.
- Le relais garde `VERSION_PROTOCOLE = 1` dans ce chantier. La route `/rapport` est HTTP, pas WebSocket : elle ne change pas le protocole.
- Critère final : `bash outils/test-reseau-memoire.sh 225000 --versus --interface` donne zéro divergence réelle et zéro écriture hors simulation.

## Points de vigilance (non couverts par les tests de base)

1. **Changer de fenêtre au moment même où un groupe se termine** : l'interface agit entre deux ticks d'un même groupe (les ticks se jouent un par un, à l'heure). Le garde-fou doit entourer chaque passage de l'interface, pas seulement la fin d'un groupe. → tâche 1, contrôle à chaque image scriptée.
2. **Ville vue de l'invité = ville 1** : le garde-fou doit tourner chez l'invité, pas seulement chez l'hôte. → tâche 1, test sur les deux clients.
3. **Resynchronisation pendant qu'une fenêtre est ouverte** : le chargement remet la ville active à 0, puis à la ville vue ; une fenêtre ouverte peut garder des pointeurs vers l'ancienne ville. → tâche 3, scénario du test long (le scénario existant force déjà des resynchronisations).
4. **Rapport envoyé en boucle** (divergences répétées) : au plus un envoi automatique par minute et par client, et le relais refuse au-delà de 5 rapports par salon. → tâche 5, test.
5. **Page hors ligne ou relais injoignable au moment du rapport** : l'échec d'envoi ne doit ni bloquer ni casser la partie. → tâche 5, test.

---

### Tâche 1 : garde-fou « écriture hors simulation » et reproduction

**Fichiers :**
- Modifier : `moteur/src/multijoueur/reseau.c`, `moteur/src/multijoueur/reseau.h`
- Modifier : `outils/test-reseau-memoire.mjs`, `outils/test-reseau-memoire.sh` (reconnaître `--interface` dans sa boucle d'options, ligne 41, et le transmettre)
- Test : le test réseau lui-même (`--versus --interface`)

**Interfaces produites :**
- `BRUTUS_RESEAU_EXPORT int brutus_reseau_interface_test(long image)` dans `reseau.c`. Effet :
  1. calcule l'empreinte de la partie avec son détail par morceau, dans `/tmp/brutus-garde-avant.txt` (même calcul que `brutus_reseau_empreinte` : entre `brutus_simulation_debut()` et `brutus_simulation_fin()`) ;
  2. appelle `brutus_interface_test_image(image)` puis `brutus_interface_test_dessiner(image)` (ville vue active, comme dans la page) ;
  3. recalcule l'empreinte dans `/tmp/brutus-garde-apres.txt`.

  Retour : 1 si les deux empreintes sont égales, 0 sinon.
- Côté test : option `--interface`. Elle n'est valable qu'avec `--versus` ou en Coop ; en Coop, elle sert de témoin.
  - À chaque `pomper()` d'un client, `brutus_reseau_interface_test(image++)` est appelé.
  - Sur un retour 0, le test journalise `ÉCRITURE HORS SIMULATION [nom] image N` puis les lignes qui diffèrent entre les deux fichiers de détail, et compte `ecrituresHorsSimulation`.
  - Le rapport ajoute la ligne `Écritures hors simulation : N` ; le critère de réussite exige 0.

- [ ] **Étape 1 :** ajouter la fonction exportée et l'option `--interface` comme décrit.
- [ ] **Étape 2 :** construire et lancer `bash outils/test-reseau-memoire.sh 20000 --versus --interface`.
  Attendu (la piste se confirme) : `Écritures hors simulation` > 0 et/ou des `DIVERGENCE RÉELLE`, avec les morceaux en cause dans le journal.
  Si rien n'apparaît : la piste est fausse. On ne passe pas à la tâche 2 avant d'avoir une reproduction. Pistes suivantes à essayer : les messages par ville (`city/message.c:282`), `game/undo.c`, et `brutus_reseau_empreinte` elle-même, qui appelle `brutus_versus_aller_chez_moi()` par `brutus_simulation_fin()`.
- [ ] **Étape 3 :** même commande sans `--versus` (Coop, témoin). Noter le résultat dans le rapport du chantier.
- [ ] **Étape 4 :** commit « Garde-fou : écriture dans la partie hors simulation (test réseau --interface) ».

### Tâche 2 : corriger chaque cause trouvée

**Fichiers :** ceux que le détail désigne (à découvrir). Test : `outils/test-reseau-memoire.sh 20000 --versus --interface`.

Pour **chaque** morceau signalé par la tâche 1 :

- [ ] **Étape 1 :** trouver l'écriture fautive (fonction de l'interface qui écrit dans l'état sauvegardé ou haché), avec la méthode de superpowers:systematic-debugging.
- [ ] **Étape 2 :** la corriger à la source. Règle :
  - une valeur seulement *affichée* est calculée dans une variable de l'interface, pas dans l'état de la ville ;
  - une valeur qui doit vraiment changer la partie passe par une commande (`docs/commandes.md`).

  Si la seule correction propre est un changement profond, comme faire tourner l'interface sur une copie, s'arrêter et faire un point avec le fondateur avant (spec, « Décisions »).
- [ ] **Étape 3 :** relancer le test court jusqu'à 0 écriture et 0 divergence réelle.
- [ ] **Étape 4 :** un commit par cause, dont le message nomme le morceau et la fenêtre en cause. Ajouter la cause à `docs/determinisme.md`, section « Divergences trouvées ».

### Tâche 3 : validation longue

- [ ] **Étape 1 :** `bash outils/test-reseau-memoire.sh 225000 --versus --interface` → attendu : RÉSULTAT OK, 0 divergence réelle, 0 écriture hors simulation, panne injectée détectée et réparée.
- [ ] **Étape 2 :** non-régression, chaque commande attendue OK :
  - `bash outils/test-reseau-memoire.sh court --joueurs=3 --interface`
  - `bash outils/test-rejouage-wasm.sh`
  - `bash outils/test-versus.sh`
  - `bash outils/test-victoire.sh`
  - `bash outils/test-recap.sh`
  - `cd serveur-multi && npm run test:sans-port`
  - `cd web/test && npm test`
- [ ] **Étape 3 :** commit des résultats dans `docs/determinisme.md` (« Test réseau Versus avec interface, 12/2026 »).

### Tâche 4 : alerte lisible

**Fichiers :** `web/lockstep.js:1385-1388`, `moteur/src/multijoueur/menu.c` (affichage), créer `web/test/test-lockstep.js`, modifier `web/test/package.json`.

**Interfaces :** `etat().alerte` garde son nom. Deux textes :
- **Avertissement court dans la ville** (une ligne, `city_warning_show_custom`) : `Les deux parties se sont désynchronisées plusieurs fois. Rapport envoyé.`
- **Texte complet dans la fenêtre Multijoueur** : `Vos parties se sont désynchronisées {n} fois en {m} minutes et ont été remises d'accord. C'est un défaut du jeu, pas de votre connexion. Un rapport a été envoyé automatiquement.`
- Si l'envoi du rapport a échoué (tâche 5), « Un rapport a été envoyé automatiquement » devient « Le rapport n'a pas pu être envoyé. »

- [ ] **Étape 1 :** créer `web/test/test-lockstep.js` (Node, `node:test`, charge `web/lockstep.js` avec un faux moteur et un faux transport) et l'ajouter au script `test` de `web/test/package.json`. Premier test : après 3 divergences en 10 min, `etat().alerte` contient « désynchronisées » et ne contient pas « console ».
- [ ] **Étape 2 :** le lancer, il échoue.
- [ ] **Étape 3 :** passer à `brutus_menu_etat` le texte court pour l'avertissement dans la ville et le texte complet pour la fenêtre. Vérifier que `TEXTE_MAX` (`menu.c:60`) contient le texte complet en UTF-8.
- [ ] **Étape 4 :** le test passe. Capture native de la fenêtre Multijoueur (`--capture-salon`) pour vérifier qu'aucun texte n'est coupé.
- [ ] **Étape 5 :** passer en revue toutes les chaînes `avis`/`alerte`/`texte` du multijoueur (`web/lockstep.js`, `menu.c`). Chacune doit tenir sur une ligne d'avertissement ou passer par la fenêtre. Puis commit.

### Tâche 5 : rapport de partie sur Cloudflare

**Fichiers :**
- Modifier : `serveur-multi/src/index.js` (route), `serveur-multi/src/protocole.js` (constantes et validation pures), `serveur-multi/wrangler.jsonc` (liaison KV `RAPPORTS`)
- Modifier : `web/lockstep.js` (journal circulaire et envoi), `web/shell.html.in` (bouton « Signaler un problème »)
- Tests : `serveur-multi/test/protocole.test.mjs` (validation pure), `serveur-multi/test/relais.test.mjs` (route, vrai runtime), `web/test/test-lockstep.js` (créé en tâche 4)
- Doc : `docs/protocole.md` (nouvelle section « Rapports de partie »), `README.md` (créer l'espace KV, lire les rapports)

**Interfaces produites :**
- `protocole.js` :
  - `RAPPORT_TAILLE_MAX = 65536`
  - `RAPPORTS_PAR_SALON = 5`
  - `RAPPORT_DUREE_S = 2592000` (30 jours)
  - `export function rapportValide(objet) → { ok: boolean, erreur?: string }` : `code` valide (`codeValide`), `version` (chaîne), `motif` parmi `"divergences"`, `"recuperation-abandonnee"`, `"signalement"`, `lignes` (tableau de chaînes), taille JSON ≤ max.
- Route `POST /rapport` dans `index.js`, avant la vérification WebSocket :
  - corps texte JSON, en-tête `content-type: text/plain` pour éviter la demande préalable CORS ;
  - origine contrôlée par `origineAcceptee` ;
  - réponse avec `Access-Control-Allow-Origin` égal à l'origine acceptée.

  Réponses : 204 si rangé ; 400 si invalide ; 403 si origine refusée ; 413 si trop gros ; 429 si `list({ prefix: "r:" + code + ":" })` trouve déjà 5 rapports ; 503 si la liaison `RAPPORTS` est absente (relais local sans KV).

  Clé : `r:<code>:<horodatage ISO>:<4 octets aléatoires en hexa>`, avec `expirationTtl: RAPPORT_DUREE_S`.
- `lockstep.js` :
  - le client garde les 400 dernières lignes de `journal` (avec l'heure relative), les latences et les détails de divergence ;
  - option `o.envoyerRapport(objet) → Promise<boolean>` (page : `fetch` vers `multiBase()` en http(s) + `/rapport` ; tests : fonction factice) ;
  - envoi automatique sur alerte de divergences et sur récupération abandonnée, au plus un toutes les 60 s ;
  - méthode publique `signaler()` → envoie avec le motif `"signalement"` ;
  - `etat().rapport` vaut `"envoye"`, `"echec"` ou `""`.
- Page : bouton « Signaler un problème » près du code du salon, visible seulement en partie. Après envoi, il affiche « Merci, rapport envoyé » ou « Envoi impossible ».

- [ ] **Étape 1 :** tests purs de `rapportValide` : bon rapport accepté ; code invalide, motif inconnu et JSON > 64 Kio refusés. Les lancer (`npm run test:sans-port`) : ils échouent.
- [ ] **Étape 2 :** implémenter `rapportValide` et les constantes. Les tests passent.
- [ ] **Étape 3 :** tests de la route sur le vrai runtime : 204 puis 6e rapport du même salon → 429 ; origine inconnue → 403 ; corps invalide → 400. Utiliser une liaison KV locale (`kv_namespaces` avec un `id` de développement, wrangler simule KV en local). Hors bac à sable.
- [ ] **Étape 4 :** implémenter la route et la liaison. Les tests passent.
- [ ] **Étape 5 :** tests dans `web/test/test-lockstep.js` : 3 divergences → un seul appel à `envoyerRapport` ; 3 de plus dans la minute → pas de nouvel appel ; `envoyerRapport` qui rejette → `etat().rapport === "echec"` et la partie continue (les ticks avancent).
- [ ] **Étape 6 :** implémenter le journal circulaire, l'envoi et `signaler()`. Brancher le bouton et `fetch` dans la page. Les tests passent, `web/test` compris.
- [ ] **Étape 7 :** documenter `docs/protocole.md` et `README.md`. Pour le README, indiquer les commandes que lancera le fondateur :
  - `npx wrangler kv namespace create RAPPORTS` (puis copier l'`id` dans `wrangler.jsonc`) ;
  - `npx wrangler kv key list --binding RAPPORTS --remote` ;
  - `npx wrangler kv key get <clé> --binding RAPPORTS --remote`.

  Puis commit.

### Tâche 6 : point d'étape

- [ ] **Étape 1 :** mettre à jour `docs/versus.md` (correctifs) et la mémoire du projet.
- [ ] **Étape 2 :** relecture de toute la branche (superpowers:requesting-code-review).
- [ ] **Étape 3 :** faire le point au fondateur : cause trouvée, preuves (sorties des tests), ce qu'il doit faire pour le rapport (créer l'espace KV, redéployer le relais). Lui demander s'il accepte de fusionner, de pousser et de déployer. Ne rien faire de tout ça sans son oui.
