# Réseau tolérant (chantier 2) : plan d'implémentation

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** une partie multijoueur fluide jusqu'à environ 250 ms d'aller-retour avec de la gigue, sans aucune divergence ; une coupure vite détectée et clairement annoncée ; une connexion directe entre joueurs quand le réseau le permet.

**Architecture :** tout se passe dans le client `web/lockstep.js`. Le relais n'apprend qu'un type de message (signalisation) et passe en version 2. Le flux de jeu de chaque joueur (TOUR, VITESSE, EMPREINTE) est numéroté. Chaque joueur se livre ses propres messages sans attendre l'écho du relais. Il peut donc recevoir le même flux par deux chemins (relais et direct), dans le désordre, sans que l'ordre appliqué change. Le délai d'entrée D devient propre à chaque client et suit la latence mesurée. La cadence ralentit doucement au lieu de s'arrêter net. La sauvegarde de resynchronisation est compressée.

**Tech Stack :** JavaScript ES5 sans dépendance (`web/lockstep.js`, page et Node), WebRTC (canal de données) dans la page, Cloudflare Worker (`serveur-multi/`), tests `node:test`, Chromium sans écran (playwright-core, déjà en cache) pour le test WebRTC réel.

**Spec :** `docs/superpowers/specs/2026-12-21-multijoueur-fiabilite-design.md` (sections « Chantier 2 » et « Connexion directe entre joueurs »).

## Global Constraints

- Déterminisme d'abord : aucune optimisation ne doit pouvoir changer l'ordre ou le contenu des entrées appliquées (anti-but de la spec).
- Solo, Coop (2 à 4), Versus, campagnes et sauvegardes existantes inchangés ; le solo bit à bit identique.
- `VERSION_PROTOCOLE` passe de 1 à 2, côté page (`web/lockstep.js`) et côté relais (`serveur-multi/src/protocole.js`), en un seul changement. La page et le relais se déploient ensemble.
- Refus « version » montré au joueur : « Une nouvelle version du jeu est en ligne : rechargez la page. »
- Menu nommé « Multijoueur », jamais « Jouer à deux ». Textes courts, en français, sans jargon.
- Aucun fichier de Caesar III distribué ; aucune donnée personnelle envoyée à un service extérieur (le serveur STUN ne voit que des adresses IP, comme le relais).
- Pas de push, de fusion, de `wrangler deploy` sans l'accord explicite du fondateur (règle 6 de PLAN.md).
- Tests à garder verts : `cd web/test && npm test`, `cd serveur-multi && npm test`, `outils/test-reseau-memoire.sh` (Coop 3 `--interface`, Versus `--versus --interface`), `outils/test-versus.sh`, `outils/test-victoire.sh`, `outils/test-recap.sh`, `outils/test-rejouage.sh`.
- Valeurs fixées par ce plan (la spec les laisse au constructeur) : D minimal 2 groupes ; D maximal 600 ms de jeu ; fenêtre d'acceptation des TOUR fixe de 97 groupes (2 × 48 + 1) ; PING entre joueurs toutes les 1 s ; marge de gigue = 2 écarts-types des 10 derniers allers-retours, au moins 20 ms ; ping du relais 5 s, connexion morte à 15 s ; cadence souple jusqu'à 20 % plus lente ; serveur STUN `stun:stun.cloudflare.com:3478`.

## Review Focus

1. **Vitesse ou pause changée pendant que les deux chemins livrent dans un ordre différent** : l'ordre appliqué doit rester celui de l'émetteur (numéros du flux), chez tous. Test : tâche 2, « flux livré dans le désordre par deux chemins ».
2. **Resynchronisation (nouvelle époque) pendant que le canal direct livre déjà des messages de la nouvelle époque, avant la sauvegarde arrivée par le relais** : ces messages ne doivent pas être perdus. Test : tâche 6, « nouvelle époque reçue en direct avant la sauvegarde ».
3. **Page rechargée chez un joueur alors que son ancien canal direct existe encore chez l'autre** : l'ancien canal est fermé, un nouveau se négocie, aucun message de l'ancienne page n'est appliqué. Test : tâche 6, « rechargement de page ».
4. **Coop à 3 ou 4 où certaines paires sont directes et d'autres non** : chaque paire choisit son chemin, le flux reste le même pour tous. Test : tâche 6, « Coop à 3, une paire sans direct ».
5. **Onglet masqué (minuteries ralenties) qui fausse la mesure de latence** : D monte au maximum puis doit redescendre quand l'onglet revient. Test : tâche 3, « latence aberrante passagère ».

---

### Task 1 : Simulateur de réseau et mesure des attentes

**Files :**
- Create : `web/test/reseau-simule.js`
- Create : `web/test/test-reseau-simule.js`
- Modify : `web/test/package.json` (script `test` : ajouter `node --test test-reseau-simule.js`)

**Interfaces :**
- Produces : `creerReseau(options) → { clients, avancer(ms), couper(joueur, ms), silence(joueur, ms), mesures() }`, où `options = { joueurs: 2..4, latenceMs, gigueMs, graine, lockstep: {…options de creerLockstep}, direct: null | { latenceMs, gigueMs, refuse: [[a, b]] } }`. `mesures()` rend `{ ticks: [par joueur], blocageMs: [par joueur], fractionBloquee: [par joueur], divergences, etatsIdentiques, attentesVues, D: [par joueur] }`.
- Le faux moteur garde un état = hachage FNV de (tick, joueur, commande) pour chaque entrée appliquée, et l'expose par `empreinte()` : deux clients qui n'appliquent pas les mêmes entrées au même tick divergent. Ses commandes sont tirées au hasard (graine) à raison d'environ une par seconde et par joueur. `sauvegarder`, `lireFichier`, `ecrireFichier` et `charger` écrivent et relisent cet état (tick, hachage) : la resynchronisation passe par le vrai chemin du client.
- Le mini-relais reprend les règles de `serveur-multi/src/index.js` dont le client a besoin : `bienvenue`, `joueur-arrive`, `joueur-parti`, `joueur-revenu`, routage par destinataire, octet 1 écrit par le relais, écho des TYPES_POUR_TOUS, `ping` → `pong`. Chaque trajet (client → relais, relais → client) a sa latence, sa gigue (loi normale tronquée, graine) et garde l'ordre de sa connexion.
- Horloge virtuelle : `avancer(ms)` fait passer le temps par pas de 1 ms, livre les messages arrivés et appelle `pomper()` de chaque client.

- [ ] **Step 1 : écrire les tests de base**, qui décrivent le comportement voulu :
  - `latence nulle : 2 joueurs, 60 s de jeu à 100 %, aucune divergence, aucun blocage` : `divergences === 0`, `etatsIdentiques`, `fractionBloquee[j] < 0.01`.
  - `150 ± 50 ms par trajet : fluide` : `fractionBloquee[j] < 0.02` pour chaque joueur, 120 s de jeu.
  - `300 ms par trajet : la partie avance sans « en attente »` : `attentesVues === 0`, `ticks[j] > 0.8 × ticks attendus`.
  - `coupure silencieuse de 3 s : détectée, réparée, aucune divergence` : `divergences === 0`, `etatsIdentiques`.
- [ ] **Step 2 : lancer et constater l'état actuel.** Run : `cd web/test && node --test test-reseau-simule.js`. Expected : les tests à 0 ms et la coupure passent ; « 150 ± 50 ms » et « 300 ms » échouent (D fixe à 2 groupes, l'écho de nos propres TOUR passe par le relais). Noter les fractions mesurées dans le registre : c'est la référence du chantier.
- [ ] **Step 3 : commit** — `Chantier 2 : simulateur de réseau pour le client lockstep (latence, gigue, coupures)`.

### Task 2 : Protocole 2, flux de jeu numéroté et livré à soi-même

**Files :**
- Modify : `web/lockstep.js` (`VERSION_PROTOCOLE`, `envoyerBin`, `traiterBinaire`, `surTour`, `surVitesse`, `surEmpreinte`, `demarrerPartie`, `surErreur`)
- Modify : `serveur-multi/src/protocole.js` (`VERSION_PROTOCOLE = 2`, `MESSAGES.version`)
- Modify : `serveur-multi/test/*.mjs` (version 2 dans les adresses)
- Modify : `outils/test-reseau-memoire.mjs` (relais en mémoire : version 2)
- Test : `web/test/test-reseau-simule.js`

**Interfaces :**
- Produces : les données des TOUR, VITESSE et EMPREINTE commencent par un numéro de flux `u32` petit-boutiste, propre à l'émetteur, remis à 0 à chaque époque. Le reste des données est inchangé.
- Produces : `livrerFlux(m)` dans le client : un message du flux de l'émetteur j n'est appliqué que si son numéro est le suivant attendu pour j dans l'époque courante ; un numéro plus grand attend dans un tampon (64 messages au plus par joueur), un numéro déjà vu est ignoré (`stats.doublons++`).
- Produces : à l'envoi d'un message du flux, le client se le livre aussitôt à lui-même ; l'écho du relais devient un doublon.

- [ ] **Step 1 : tests.**
  - `flux livré dans le désordre par deux chemins` : un client reçoit les messages d'un autre en double, le second exemplaire dans un ordre mélangé (le simulateur gagne une option `dupliquer: { latenceMs, gigueMs }`) ; un changement de vitesse et une pause sont demandés pendant ce temps → `etatsIdentiques`, `divergences === 0`, vitesses appliquées au même tick chez tous.
  - `nos propres tours n'attendent pas l'écho du relais` : latence 0 ms vers les autres mais 400 ms sur l'écho de soi (option `echoMs` du mini-relais) → `fractionBloquee < 0.01`.
  - `refus de version : message clair` : une erreur `version` donne `e.erreur` qui contient « nouvelle version du jeu est en ligne » et « rechargez la page ».
  - Relais : `npm test` du relais passe avec `version=2` et refuse `version=1`.
- [ ] **Step 2 : lancer, voir échouer.** Run : `cd web/test && node --test test-reseau-simule.js`. Expected : les deux premiers échouent (doublons appliqués deux fois ou blocage sur l'écho), le troisième échoue sur le texte.
- [ ] **Step 3 : implémenter** dans `web/lockstep.js` et `serveur-multi/src/protocole.js`. Le relais ne lit toujours que l'en-tête.
- [ ] **Step 4 : lancer.** Run : `cd web/test && npm test && cd ../../serveur-multi && npm test`. Expected : tout vert ; « 150 ± 50 ms » de la tâche 1 peut rester rouge.
- [ ] **Step 5 : test réel court.** Run : `outils/test-reseau-memoire.sh 60000 Lugdunum --joueurs=3 --interface`. Expected : `RÉSULTAT : OK`, 0 écriture hors simulation.
- [ ] **Step 6 : commit** — `Protocole 2 : flux de jeu numéroté, livré à soi-même, doublons et désordre sans effet`.

### Task 3 : Délai d'entrée adaptatif

**Files :**
- Modify : `web/lockstep.js` (`DEFAUTS`, `surTour`, `groupeComplet`, `manquants`, `envoyerTours`, `surPing`, `mesurerLatences`, `etat`)
- Test : `web/test/test-reseau-simule.js`

**Interfaces :**
- Consumes : la livraison à soi-même (tâche 2) : D ne couvre plus que le trajet vers les autres.
- Produces : `o.delai` (2) reste le nombre de groupes vides du début d'une époque, le même chez tous (`groupeComplet` : `k < o.delai`) ; `s.D` est l'avance propre au client.
- Produces : `s.D = borne(ceil((max_j(aller-retour_j) / 2 + marge) / msGroupe), 2, ceil(600 / msGroupe))`, où `msGroupe = msParTick(vitesse commune) × G`, `marge = max(20, 2 × écart-type des 10 derniers allers-retours)`. Hausse immédiate, baisse d'au plus 1 groupe toutes les 5 s.
- Produces : `surTour` accepte `o.delai ≤ k < prochain + 97`.
- Produces : `o.latenceMs` passe de 5000 à 1000 ; chaque PING garde ses 10 derniers allers-retours par joueur (`s.allersRetours[j]`).
- Produces : `etat().delai` (groupes) et `etat().delaiMs`, repris dans le rapport de partie.

- [ ] **Step 1 : tests.**
  - `150 ± 50 ms par trajet : fluide` et `300 ms : sans « en attente »` (tâche 1) deviennent les critères.
  - `latence nulle : D reste à 2`.
  - `D redescend lentement` : latence 300 ms pendant 30 s puis 20 ms ; D décroît d'au plus 1 groupe par 5 s et revient à 2.
  - `deux clients, deux D différents : aucune divergence` : latences 20 ms et 250 ms selon le joueur.
  - `latence aberrante passagère` (onglet masqué) : un aller-retour de 5 s puis des normaux ; D plafonne à 600 ms de jeu puis revient en moins de 60 s.
  - `grande vitesse : D en groupes plus grand à 500 %, toujours sous 600 ms de jeu`.
- [ ] **Step 2 : lancer, voir échouer.** Run : `cd web/test && node --test test-reseau-simule.js`. Expected : échecs sur la fluidité, la redescente et la latence aberrante.
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : lancer.** Run : `cd web/test && npm test`. Expected : tout vert.
- [ ] **Step 5 : test réel.** Run : `outils/test-reseau-memoire.sh 60000 "Brutus - Deux rives" --versus --interface`. Expected : `RÉSULTAT : OK`.
- [ ] **Step 6 : commit** — `Délai d'entrée adaptatif : chaque joueur règle son avance sur la latence mesurée`.

### Task 4 : Cadence souple

**Files :**
- Modify : `web/lockstep.js` (`jouer`, `DEFAUTS.cadenceSouple`)
- Test : `web/test/test-reseau-simule.js`

**Interfaces :**
- Produces : `reserveGroupes()` = nombre de groupes complets à partir de `prochain`. Si elle vaut 0 ou 1, chaque tick dure jusqu'à 20 % de plus (`× (1 + 0.2 × (2 − réserve) / 2)`) ; dès qu'elle remonte, la cadence revient à la normale. Rien ne change dans les entrées appliquées. `o.cadenceSouple: false` coupe le mécanisme (tests).

- [ ] **Step 1 : tests.**
  - `cadence souple : moins d'arrêts nets` : 250 ± 80 ms, même graine, avec et sans `cadenceSouple` ; le nombre d'arrêts de plus de 100 ms est au moins deux fois plus petit avec.
  - `cadence souple : jamais plus de 20 % plus lente` : sur 60 s sans perte, les ticks joués ≥ 0.8 × attendus.
- [ ] **Step 2 : lancer, voir échouer.** Expected : le premier échoue.
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : lancer.** Run : `cd web/test && npm test`. Expected : tout vert.
- [ ] **Step 5 : commit** — `Cadence souple : le jeu ralentit doucement au lieu de s'arrêter net`.

### Task 5 : Coupures détectées plus vite et annoncées clairement

**Files :**
- Modify : `web/lockstep.js` (`DEFAUTS.pingMs` 20000 → 5000, `DEFAUTS.morteMs` 45000 → 15000, `etat`, nouvelle commande `reconnecterMaintenant()`)
- Modify : `web/shell.html.in` (événements `online` et `visibilitychange` → `multi.ls.reconnecterMaintenant()`)
- Modify : `outils/test-reseau-memoire.mjs` (constantes de production)
- Test : `web/test/test-lockstep.js`, `web/test/test-reseau-simule.js`

**Interfaces :**
- Produces : `reconnecterMaintenant()` : sans connexion, tente tout de suite (remet la suite d'essais à zéro) ; connecté, ne fait rien.
- Produces : en attente d'un joueur, `etat().avis` = « En attente de <pseudo ou Joueur N> depuis <n> s : reconnexion… » quand sa place est déconnectée, « En attente de <nom> depuis <n> s » sinon ; `avisVille` en version courte (≤ 50 caractères).

- [ ] **Step 1 : tests.**
  - `coupure silencieuse détectée en moins de 16 s` (simulateur, `silence(1, 30000)`).
  - `reconnexion immédiate quand le réseau revient` : après une coupure, `reconnecterMaintenant()` ouvre une connexion au lieu d'attendre l'essai suivant.
  - `message d'attente : nom, durée, reconnexion` et `message d'attente court : tient dans la ville`.
- [ ] **Step 2 : lancer, voir échouer.**
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : lancer.** Run : `cd web/test && npm test` puis `outils/build-web.sh`. Expected : tout vert, page construite.
- [ ] **Step 5 : commit** — `Coupures : détectées en 15 s, reconnexion immédiate au retour du réseau, message d'attente clair`.

### Task 6 : Connexion directe entre joueurs (WebRTC)

**Files :**
- Modify : `web/lockstep.js` (`TYPE.CONNEXION = 21`, option `o.canalDirect`, `canalWebRTC()` exporté, envoi du flux sur les deux chemins, `etat().chemins`)
- Modify : `serveur-multi/src/protocole.js` (`TYPE.CONNEXION: 0x15`, destinataire obligatoirement un joueur précis), `serveur-multi/src/index.js` si la règle du destinataire l'exige, `serveur-multi/test/relais.test.mjs`
- Modify : `web/shell.html.in` (`canalDirect: BrutusLockstep.canalWebRTC()` ; ligne « Connexion : directe » ou « Connexion : par le relais » dans `brutus_menu_info`)
- Modify : `web/test/reseau-simule.js` (faux canal direct : latence propre, ouverture refusée pour certaines paires, coupure)
- Test : `web/test/test-reseau-simule.js`

**Interfaces :**
- Consumes : flux numéroté et dédoublonné (tâche 2).
- Produces : `o.canalDirect = { ouvrir(joueur, initiateur, signaler(objet), ecouteur) → { recevoirSignal(objet), envoyer(octets) → bool, fermer() } }`, `ecouteur = { ouvert(), message(octets), ferme() }`. Les objets de signalisation voyagent en JSON dans des messages `CONNEXION` adressés à un joueur, par le relais.
- Produces : l'initiateur d'une paire est le joueur de plus petit numéro ; il ouvre la négociation à l'arrivée de l'autre et à chaque nouvelle époque où le canal manque. Un canal fermé se renégocie au plus une fois par 10 s.
- Produces : TOUR, VITESSE, EMPREINTE, PING et PRESENCE partent par le relais comme avant et, en plus, par chaque canal direct ouvert. SAUVEGARDE, SAUVEGARDE_DEMANDE, CHAT, SIGNAL, PRET et la session restent sur le relais seul. Sur un canal direct, l'octet joueur de l'en-tête est réécrit par le récepteur avec le numéro du pair du canal.
- Produces : un message du flux d'une époque plus récente reçu en direct n'est pas compté comme vu : son exemplaire du relais, qui suit la sauvegarde, sera appliqué.
- Produces : `etat().chemins = { <joueur>: "direct" | "relais" }` ; le rapport de partie les reprend.
- Produces : `canalWebRTC()` : `RTCPeerConnection` avec `iceServers: [{ urls: "stun:stun.cloudflare.com:3478" }]`, un canal de données ordonné et fiable `brutus`, `binaryType = "arraybuffer"`.

- [ ] **Step 1 : tests.**
  - `direct à 20 ms, relais à 150 ms : D reste bas, fluide` : `D[j] ≤ 2`, `fractionBloquee < 0.01`, `chemins` = « direct ».
  - `canal direct coupé en pleine partie : la partie continue par le relais` : aucune resynchronisation, `divergences === 0`, `chemins` repasse à « relais ».
  - `canal direct jamais ouvert : comme le relais seul` (paire refusée).
  - `Coop à 3, une paire sans direct` : `etatsIdentiques`.
  - `nouvelle époque reçue en direct avant la sauvegarde` : resynchronisation forcée avec direct à 5 ms et relais à 200 ms → aucune perte, `etatsIdentiques`.
  - `rechargement de page` : un client recréé ; l'ancien canal est fermé, un nouveau s'ouvre, aucun message de l'ancienne page appliqué.
  - Relais : `CONNEXION` à un joueur précis est relayé ; vers `0xFF` refusé (`destinataire-interdit`).
- [ ] **Step 2 : lancer, voir échouer.** Run : `cd web/test && node --test test-reseau-simule.js && cd ../../serveur-multi && npm test`.
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : lancer.** Run : `cd web/test && npm test && cd ../../serveur-multi && npm test && cd .. && outils/build-web.sh`. Expected : tout vert.
- [ ] **Step 5 : commit** — `Connexion directe entre joueurs (WebRTC), le relais en secours`.

### Task 7 : Test WebRTC dans un vrai navigateur

**Files :**
- Create : `outils/test-direct-navigateur.mjs`
- Create : `outils/test-direct-navigateur.sh`

**Interfaces :**
- Consumes : `demarrerRelais()` de `serveur-multi/client/serveur-local.mjs`, `canalWebRTC()` (tâche 6).
- Produces : le script démarre le relais local, ouvre Chromium sans écran (playwright-core trouvé dans le cache npx, comme les essais précédents), charge une page minimale servie en `http://127.0.0.1` qui contient `lockstep.js` et deux clients à faux moteur, l'un crée un salon, l'autre le rejoint, puis ils jouent 30 s à 100 %. Il imprime `RÉSULTAT : OK` si les deux voient `chemins` = « direct », que les empreintes sont identiques et qu'au moins 200 groupes ont été joués.

- [ ] **Step 1 : écrire le script.**
- [ ] **Step 2 : lancer** (hors bac à sable : il ouvre un port). Run : `outils/test-direct-navigateur.sh`. Expected : `RÉSULTAT : OK`. Si playwright-core est introuvable, le script le dit et sort en erreur 2 (pas d'installation automatique).
- [ ] **Step 3 : commit** — `Test de la connexion directe dans Chromium, sur le relais local`.

### Task 8 : Resynchronisation compressée

**Files :**
- Modify : `web/lockstep.js` (`VERSION_PREFIXE` 1 → 2, octet de drapeaux : bit 0 = sauvegarde compressée ; `fabriquerCharge`, `lireCharge`)
- Create : `web/fflate.js` (copie de `fflate` 0.8, licence MIT, seulement `deflateSync` et `inflateSync`, en tête : origine, version, licence)
- Modify : `moteur/CMakeLists.txt` (insérer `web/fflate.js` dans la page avant `lockstep.js`, comme `lockstep.js` l'est déjà)
- Test : `web/test/test-lockstep.js`

**Interfaces :**
- Produces : `fabriquerCharge(…)` compresse la sauvegarde avec `deflateSync` (niveau 6) quand le gain dépasse 10 %, sinon l'envoie telle quelle ; `lireCharge` décompresse si le bit est mis. Une charge de plus de 8 Mo une fois décompressée est refusée.
- Mesure de départ : `build-reseau/depart-Lugdunum.svx` 71 311 octets, 36 523 en gzip (−49 %).

- [ ] **Step 1 : tests.**
  - `charge compressée : relue à l'identique` (sauvegarde de 70 Ko pseudo-aléatoire mais compressible).
  - `charge incompressible : envoyée telle quelle`.
  - `charge qui gonfle au-delà de 8 Mo : refusée`.
- [ ] **Step 2 : lancer, voir échouer.**
- [ ] **Step 3 : implémenter.**
- [ ] **Step 4 : lancer.** Run : `cd web/test && npm test && cd ../.. && outils/build-web.sh && outils/test-reseau-memoire.sh 60000 Lugdunum --joueurs=3 --interface`. Expected : tout vert ; le rapport donne la taille des sauvegardes envoyées, environ moitié moins qu'avant.
- [ ] **Step 5 : commit** — `Resynchronisation compressée : environ moitié moins de données à envoyer`.

### Task 9 : Validation avec les vrais moteurs, documentation

**Files :**
- Modify : `outils/test-reseau-memoire.mjs` (options `--reseau=MOY:GIGUE` pour chaque trajet du relais en mémoire, `--direct` pour des canaux directs en mémoire à 20 ms)
- Modify : `docs/protocole.md` (version 2, flux numéroté, CONNEXION, chemins, compression), `README.md` (déploiement conjoint page + relais), `docs/determinisme.md` si une règle change

- [ ] **Step 1 : ajouter les options et leurs critères** : avec `--reseau`, fraction de ticks bloqués par joueur dans le rapport ; avec `--direct`, critère « chemins directs utilisés ».
- [ ] **Step 2 : validation complète.** Run, dans l'ordre : `cd web/test && npm test` ; `cd serveur-multi && npm test` ; `outils/build-web.sh` ; `outils/test-reseau-memoire.sh 60000 Lugdunum --joueurs=3 --interface` ; `outils/test-reseau-memoire.sh 60000 "Brutus - Deux rives" --versus --interface --reseau=150:50 --direct` ; `outils/test-reseau-memoire.sh 60000 "Brutus - Lac central" --versus --interface --reseau=300:30` ; `outils/test-versus.sh` ; `outils/test-victoire.sh` ; `outils/test-recap.sh` ; `outils/test-rejouage.sh` ; `outils/test-direct-navigateur.sh`. Expected : tout `OK`.
- [ ] **Step 3 : commit** — `Chantier 2 : validation sous latence et gigue, documentation du protocole 2`.
- [ ] **Step 4 : point d'étape au fondateur** : résultats, décisions, et ce qu'il doit faire. La fusion sur `main` publie la page en protocole 2 ; le relais doit être déployé (`cd serveur-multi && npm test && npx wrangler deploy`) juste après, sinon la page refuse de se connecter. Le test avec le vrai relais en ligne termine le chantier, après ce déploiement.
