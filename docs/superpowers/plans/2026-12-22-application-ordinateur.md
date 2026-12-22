# Application pour ordinateur et multijoueur « En local » : plan (chantier 4)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** une application Electron (Mac `.app`, Windows `.exe`) qui embarque la page du jeu telle quelle, lit le jeu directement dans le dossier Caesar III de l'ordinateur, et ajoute au menu « Multijoueur » le choix « En ligne » / « En local » (relais local chez l'hôte, partie trouvée toute seule sur le réseau, code court en secours).

**Architecture :** le processus principal d'Electron (Node) sert la page `build-web/augustus.html` sous l'origine `brutus://jeu`, donne à la page les fichiers du dossier Caesar III et garde ses sauvegardes sur le disque. Le relais local fait tourner **le vrai code du Worker** (`serveur-multi/src/index.js`, copié au build avec une seule ligne réécrite) sur une imitation minimale du runtime Cloudflare (Durable Object, `WebSocketPair`, stockage, KV en fichiers) branchée sur `http` + `ws` : il suit donc `protocole.js` et les règles du relais sans rien dupliquer, et passe la suite `serveur-multi/test/relais.test.mjs`. La découverte passe par une annonce UDP (multidiffusion + diffusion) ; le code de secours encode l'adresse de l'hôte.

**Tech Stack :** Electron 45.8.2, electron-builder 26.18.0, ws 8.23.4, playwright-core 1.66.1 (essais de bout en bout), `node --test`. C (moteur) pour le menu, JavaScript ES5 pour la page.

**Spec :** `docs/superpowers/specs/2026-12-21-multijoueur-fiabilite-design.md`, section « Chantier 4 » (sur la branche `reseau-tolerant`, commit b9c3498 ; recopiée dans cette branche à la tâche 1).

## Global Constraints

- Ne jamais commiter, empaqueter ni transmettre un fichier du jeu (`.sg2 .555 .smk .eng .emp .map .wav`, vidéos…) ; `jeu-original/` est un lien symbolique non suivi. Vérifié sur chaque paquet construit.
- L'application ne transmet jamais les fichiers du jeu à un autre ordinateur : le relais local ne sert que le protocole, et le protocole `brutus://` n'est pas joignable depuis le réseau.
- Menu toujours nommé « Multijoueur » ; les deux choix s'appellent exactement « En ligne » et « En local ». Jamais « Jouer à deux » ni « Sans internet ».
- Textes courts, en français, sans jargon ; « Partie de <pseudo>, sur ce réseau ».
- Ne pas changer `VERSION_PROTOCOLE` ; ne pas toucher `web/lockstep.js` (le chantier 2 le réécrit) : la page change de relais en recréant le client.
- Sur le site (`brutus.ivwi.fr`), rien ne change : tout le code propre à l'application ne s'active que si `window.brutusApp` existe.
- Pas de push, pas de fusion, pas de `wrangler deploy` (règle 6) ; commits sur la branche du worktree seulement.
- Paquets npm du registre officiel (Electron télécharge son binaire officiel depuis les versions GitHub d'electron/electron, comme prévu par son paquet npm).
- Aucune donnée personnelle vers un service extérieur : la vérification de mise à jour n'envoie qu'un User-Agent générique.
- `web/application.js` est inséré dans la page par CMake : pas de dollar suivi d'accolade, pas de marqueur entre arobases, pas de fermeture de balise script.

## Review Focus

1. **Box qui bloque la multidiffusion et la diffusion** : la partie n'apparaît pas toute seule ; le code court de l'hôte doit suffire à la rejoindre (tâche 3 : test `trouver` par code sans annonce).
2. **Hôte avec plusieurs interfaces (Wi-Fi + câble, VPN)** : les annonces partent sur chaque interface et l'adresse retenue pour rejoindre est l'adresse source de l'annonce reçue (tâche 3 : test d'annonce à plusieurs adresses).
3. **Dossier montré qui n'est pas le bon** (dossier parent, dossier sans `C3.sg2`, dossier personnel entier) : la racine est trouvée à 3 niveaux au plus, sinon un message clair, sans parcourir tout le disque (tâche 4).
4. **Fichiers du dossier du jeu réécrits ou captures d'écran de 25 Mo** : une sauvegarde écrite par le moteur va dans le dossier de l'application, jamais dans le dossier Caesar III ; les captures `.png` ne sont jamais relues au lancement (tâches 4 et 6).
5. **Relance de l'application pendant une partie « En local »** : la page recharge son relais (`sessionStorage`) et l'hôte relance son relais sur le même port, pour que les invités reviennent avec leur jeton (tâche 6 : test de reprise).

---

## Organisation des fichiers

```
application/                         (nouveau)
  package.json                        Electron, scripts construire / demarrer / test / emballer
  outils/construire.mjs               copie le Worker (réécrit) + vars, copie la page
  outils/verifier-paquet.mjs          aucun fichier du jeu dans dist/ (ni dans l'asar)
  outils/essai-bout-en-bout.mjs       essai réel : solo, puis « En local » entre deux instances
  ressources/icone.svg, icone.png     icône (1024 px)
  src/principal.js                    Electron : fenêtre, protocole brutus://, IPC, menus
  src/preload.cjs                     window.brutusApp (contextBridge)
  src/relais/runtime-cloudflare.js    imitation du runtime : DurableObject, WebSocketPair, Response 101, KV fichiers
  src/relais/relais-local.js          serveur http + ws qui fait tourner le Worker copié
  src/reseau/code-local.js            code court ⇄ adresse de l'hôte
  src/reseau/decouverte.js            annonce et écoute UDP
  src/dossier-jeu.js                  racine du jeu, liste des fichiers, chemins sûrs
  src/donnees.js                      fichiers écrits par le moteur (sauvegardes…) sur le disque
  src/mise-a-jour.js                  dernière version publiée (versions GitHub « application-v… »)
  src/rapports-differes.js            rapports gardés chez l'hôte, envoyés plus tard
  test/*.test.js                      node --test
  genere/                             (ignoré) Worker copié, page copiée
web/application.js                    (nouveau) logique de la page propre à l'application, sans DOM
web/test/test-application.js          (nouveau) tests de web/application.js
web/test/test-page-application.js     (nouveau) la vraie page en mode application
web/shell.html.in                     points d'accroche (window.brutusApp)
moteur/CMakeLists.txt                 insère web/application.js comme lockstep.js
moteur/src/multijoueur/menu.c/.h      choix « En ligne » / « En local », parties trouvées
serveur-multi/src/protocole.js        origineAcceptee : brutus://jeu
serveur-multi/client/serveur-local.mjs  BRUTUS_RELAIS=application → relais local de l'application
docs/mode-emploi-en-local.md          (nouveau) mode d'emploi d'une page
```

---

### Task 1 : origine de l'application acceptée par le relais

**Files :** Modify `serveur-multi/src/protocole.js` (origineAcceptee), `serveur-multi/test/protocole.test.mjs`, `serveur-multi/test/relais.test.mjs` (test « origine »), `docs/protocole.md` (ligne Origine) ; recopier la spec du chantier 4 depuis `reseau-tolerant` (`git show b9c3498:docs/…`) dans `docs/superpowers/specs/`.

**Interfaces :** Produces : `ORIGINE_APPLICATION = "brutus://jeu"` exportée de `protocole.js` ; `origineAcceptee("brutus://jeu") === true`.

- [ ] Test : `origineAcceptee("brutus://jeu")` vrai ; `"brutus://jeu.exemple"`, `"brutus://autre"`, `"https://jeu"` faux. Dans `relais.test.mjs` : `poignee("/creer?version=1", "brutus://jeu") === 101`.
- [ ] `npm run test:sans-port` échoue ; ajouter `ORIGINE_APPLICATION` et la comparaison exacte ; vert ; `npm test` (hors bac à sable) vert.
- [ ] Docs : origine de l'application dans `docs/protocole.md` ; commit.

### Task 2 : relais local = le Worker sur une imitation du runtime

**Files :** Create `application/package.json`, `application/outils/construire.mjs`, `application/src/relais/runtime-cloudflare.js`, `application/src/relais/relais-local.js`, `application/test/relais-local.test.js`, `application/.gitignore` (genere/, dist/, node_modules/). Modify `serveur-multi/client/serveur-local.mjs`, `serveur-multi/package.json` (script `test:application`).

**Interfaces :**
- `construire.mjs [--sans-page]` : copie `serveur-multi/src/*.js` dans `application/genere/serveur-multi/`, remplace **exactement une fois** `import { DurableObject } from "cloudflare:workers";` par `import { DurableObject, Response, WebSocket, WebSocketPair, WebSocketRequestResponsePair } from "../../src/relais/runtime-cloudflare.js";` (échec clair sinon), écrit `vars.json` à partir de `serveur-multi/wrangler.jsonc` (commentaires retirés), copie `build-web/augustus.html` en `genere/page/index.html` (sauf `--sans-page`).
- `runtime-cloudflare.js` exporte `DurableObject`, `Response` (sous-classe acceptant le statut 101 et `webSocket`), `WebSocketPair`, `WebSocketRequestResponsePair`, `WebSocket` (`{CONNECTING:0, OPEN:1, CLOSING:2, CLOSED:3}`), `creerEspaceSalons(Classe, env)` (`idFromName`, `get(id).fetch(req)`, une file d'événements par salon, alarmes par minuterie), `creerKvFichiers(dossier)` (`put`, `list({prefix, limit})`, `get`), `extremiteServeur(client)`.
- `relais-local.js` exporte `demarrerRelaisLocal({ hote = "0.0.0.0", ports = [47800…47807] | [0], vars = {}, dossierRapports })` → `{ base, http, port, arreter(), definirPartie(objet|null) }` ; route en plus `GET /local/partie` (JSON de `definirPartie`, 404 sinon).
- `serveur-local.mjs` : si `process.env.BRUTUS_RELAIS === "application"`, `demarrerRelais(vars)` délègue à `demarrerRelaisLocal({ hote: "127.0.0.1", ports: [0], vars, dossierRapports: <dossier temporaire> })` ; sinon inchangé.

- [ ] Test (`relais-local.test.js`, port ouvert : hors bac à sable) : un salon à deux par `ClientRelais` (`serveur-multi/client/client.mjs`) : bienvenue, joueur-arrive, TOUR relayé à tous avec l'émetteur écrit ; `ping` → `pong` ; `/sante` → 200 ; `/local/partie` 404 puis JSON après `definirPartie` ; `creerKvFichiers` : `put` puis `list` par préfixe.
- [ ] Vérifier l'échec, implémenter, vérifier le succès.
- [ ] `cd serveur-multi && BRUTUS_RELAIS=application node --test test/relais.test.mjs` : toute la suite du relais verte sur le relais local (hors bac à sable). `npm test` (wrangler) reste vert.
- [ ] Commit.

### Task 3 : code court et découverte sur le réseau

**Files :** Create `application/src/reseau/code-local.js`, `application/src/reseau/decouverte.js`, `application/test/code-local.test.js`, `application/test/decouverte.test.js`.

**Interfaces :**
- `encoderCodeLocal(ip, indicePort)` → code de 6 caractères (alphabet `ALPHABET_CODE` de `protocole.js`) ou `null` hors adresses privées. `N = classe·2^27 + indicePort·2^24 + bits`, classes : 0 = `10.a.b.c` (24 bits), 1 = `172.16-31.b.c` (20 bits), 2 = `192.168.b.c` (16 bits), 3 = `169.254.b.c` (16 bits) ; `indicePort` de 0 à 7 (port `47800 + indicePort`) ; N écrit en base 31, 6 chiffres, poids fort d'abord.
- `decoderCodeLocal(code)` → `{ ip, port }` ou `null` (casse ignorée, espaces retirés).
- `adressesLocales(interfaces = os.networkInterfaces())` → adresses IPv4 non internes, privées d'abord (192.168, 172.16/12, 10/8, puis 169.254), puis les autres ; `adresseDuCode(interfaces)` → la première qui a un code.
- `PORT_DECOUVERTE = 47809`, `GROUPE = "239.255.47.80"`. `paquetAnnonce(partie)` / `lireAnnonce(octets, adresseSource)` : JSON `{ brutus: 1, id, pseudo, code, codeLocal, port, info, joueurs, places, protocole }`, 1 Ko au plus ; `lireAnnonce` rend `null` pour tout paquet invalide et ajoute `adresse`.
- `creerAnnonceur({ port, groupe, intervalleMs = 1000 })` → `{ annoncer(partie|null), arreter() }` : envoie au groupe et à la diffusion de chaque interface (`255.255.255.255` et adresse de diffusion calculée).
- `creerEcouteur({ port, groupe, expirationMs = 3500, surChangement })` → `{ parties(), arreter() }` (`reuseAddr`, adhésion au groupe sur chaque interface) ; les parties complètes (`joueurs >= places`) sont écartées ; une partie disparaît après `expirationMs` sans annonce.
- `libellePartie(partie)` → `"Partie de " + (pseudo || "Joueur 1") + ", sur ce réseau"`.

- [ ] Tests (bac à sable) : aller-retour du code pour 10.1.2.3, 172.20.10.2, 172.31.255.254, 192.168.1.23, 169.254.7.9 avec chaque indice de port ; `null` pour 8.8.8.8 et 100.64.0.1 ; décodage de codes faux (longueur, lettre hors alphabet, N trop grand) ; ordre de `adressesLocales` ; `lireAnnonce` refuse JSON invalide, champ manquant, paquet trop gros.
- [ ] Tests réseau (hors bac à sable) : annonceur et écouteur sur un port de test : la partie apparaît avec `adresse`, disparaît après l'arrêt ; partie complète écartée ; deux écouteurs sur le même port reçoivent tous les deux.
- [ ] Échec, implémentation, succès ; commit.

### Task 4 : dossier du jeu, données, mise à jour, rapports différés (processus principal)

**Files :** Create `application/src/dossier-jeu.js`, `application/src/donnees.js`, `application/src/mise-a-jour.js`, `application/src/rapports-differes.js` et leurs tests.

**Interfaces :**
- `trouverRacine(dossier, profondeurMax = 3)` → chemin du dossier qui contient `c3.sg2` (casse ignorée, le moins profond, largeur d'abord, dossiers cachés et `node_modules` ignorés) ou `null`.
- `listerFichiers(racine)` → chemins relatifs avec `/`, sans les fichiers cachés ni les `.png` (captures d'écran).
- `cheminSur(racine, relatif)` → chemin absolu sous `racine` ou `null` (`..`, absolu, octet nul).
- `donnees.js` : `listerDonnees(dossier)` (sans `.png`), `ecrireDonnee(dossier, relatif, octets)` (dossiers créés, écriture dans un fichier temporaire puis renommage), `supprimerDonnee(dossier, relatif)` ; tous passent par `cheminSur`.
- `comparerVersions(a, b)` → -1/0/1 ; `derniereVersion({ fetch, versionActuelle, depot = "DoubleV840/Brutus-III" })` → `{ version, url }` si une version `application-vX.Y.Z` (ni brouillon ni préversion) est plus récente, sinon `null` ; toute erreur → `null`. En-tête `User-Agent: Brutus-III-application`, rien d'autre.
- `envoyerRapportsEnAttente({ dossier, fetch, url })` → nombre envoyés ; 204/400/413/429 marquent le rapport comme traité (`envoyes.json`), une erreur réseau ou 5xx le garde. Pas d'en-tête Origin (le relais accepte les clients hors navigateur).

- [ ] Tests : racine trouvée dans `app/jeu1` en montrant `app` ; `C3.SG2` en majuscules ; rien au-delà de 3 niveaux ; `null` sans `c3.sg2` ; `cheminSur` refuse `../x`, `/etc/passwd`, `a/../../x` ; écrire/lister/supprimer des données ; `.png` jamais listé ; `comparerVersions("0.10.0","0.9.1") === 1` ; `derniereVersion` avec un faux `fetch` (versions mélangées, brouillon, autre préfixe, erreur 403, exception) ; rapports : 204 traité, erreur gardée, 429 traité, deuxième passage n'envoie rien.
- [ ] Échec, implémentation, succès ; commit.

### Task 5 : menu « Multijoueur » : « En ligne » / « En local »

**Files :** Modify `moteur/src/multijoueur/menu.h`, `moteur/src/multijoueur/menu.c`.

**Interfaces (poussé par la page / lu par la page) :**
- `brutus_menu_local_disponible(int oui)` : affiche le sélecteur (application seulement).
- `brutus_menu_reseau_definir(int local)` : choix au démarrage (retenu par la page).
- `brutus_menu_parties_vider(void)`, `brutus_menu_partie(int indice, const char *libelle)` : 3 parties au plus.
- Actions : `BRUTUS_MENU_RESEAU` (paramètre 0 en ligne, 1 en local), `BRUTUS_MENU_REJOINDRE_PARTIE` (paramètre : indice). `BRUTUS_MENU_REJOINDRE` garde le code tapé (la page sait s'il est local).
- Accueil : sélecteur « En ligne » | « En local » dans la barre du titre, à gauche (80 × 24 chacun). En local, la partie « Rejoindre » montre les parties trouvées (boutons de 240 px, ellipse) ou « Recherche des parties sur ce réseau... », puis le champ Code ; aide : « Sinon, entre le code de 6 caractères affiché chez l'hôte. » ; bas : « Chacun a besoin de ses propres fichiers du jeu. En local : tous sur le même réseau (box, partage de connexion, câble). »

- [ ] `bash outils/build-web.sh` compile ; `cmake --build build-natif` (si présent) compile.
- [ ] Vérifié à l'écran à la tâche 8 (capture). Commit.

### Task 6 : la page en mode application

**Files :** Create `web/application.js`, `web/test/test-application.js`, `web/test/test-page-application.js`. Modify `web/shell.html.in`, `moteur/CMakeLists.txt` (`BRUTUS_APPLICATION_JS` comme `BRUTUS_LOCKSTEP_JS`), `web/test/package.json` (script test).

**Interfaces :** `window.BrutusApplication` (et `module.exports`) :
- `creerFichiers({ FS, racine, app, fetch, surProgres })` → `{ charger(): Promise<{ ok, message? }>, persister(): Promise, estFichierDuJeu(chemin) }`. `charger` : `app.jeu.etat()` → liste ; garde les fichiers utiles (`utile(chemin)`, mêmes règles que la page : extensions ignorées, `.txt` sauf `c3_model.txt`, `.png` ignorés) ; les lit par `fetch(app.jeu.url(chemin))` et les écrit dans `racine` ; puis les données (`app.donnees.liste()` / `url`) par-dessus ; retient `mtime` de chaque fichier. `persister` : tout fichier de `racine` qui n'est pas un fichier du jeu intact (même `mtime`) et a changé depuis le dernier envoi part par `app.donnees.ecrire` ; ce qui a disparu par `app.donnees.supprimer`.
- `creerLocal({ app, appelerC, stockage })` → `{ choisir(local), parties(), actionCreer() → Promise<{ base, codeLocal }|{ erreur }>, actionRejoindreCode(code) → Promise<{ base, code, codeLocal }|{ erreur }>, actionRejoindrePartie(indice) → idem, suivre(etat) }` : `suivre` annonce la partie de l'hôte (`app.local.annoncer({ code, pseudo, info, joueurs, places })`) tant que la session est active, l'arrête sinon, et rend le code à afficher (code local) ; la base du relais est gardée dans `stockage` (`sessionStorage`, clé `brutus-reseau`) pour la reprise après rechargement.
- `shell.html.in` : `var appli = window.brutusApp || null` ; si `appli` : `/C3` en MEMFS (pas d'IDBFS), `charger()` puis `startGame()` ; `Module.syncFS` → `persister()` ; textes d'accueil propres à l'application (« Montrer mon dossier Caesar III », pas de « Tout effacer ») ; `multiDemarrer(base)` / `multiRedemarrer(base)` qui recrée le client quand la base change ; actions 10 et 11 ; bandeau de mise à jour (`#miseAJour`, fermable, lien ouvert par `appli.ouvrirLien`). Rien de cela ne s'exécute sans `window.brutusApp`.

- [ ] Tests (`test-application.js`) : charger avec un faux FS et un faux `fetch` (fichiers utiles seulement, données par-dessus, message si aucun dossier) ; `persister` envoie une sauvegarde neuve, un fichier du jeu réécrit, rien deux fois, supprime ce qui a disparu, jamais un fichier du jeu intact ; `creerLocal` : `actionCreer` appelle `heberger` puis garde la base ; `suivre` annonce puis arrête ; `actionRejoindreCode` : erreur « Aucune partie avec ce code sur ce réseau. » ; reprise : base relue depuis le stockage.
- [ ] Tests (`test-page-application.js`, page construite) : avec un faux `brutusApp`, pas d'IndexedDB ouverte, fichiers chargés dans `/C3`, `callMain` appelé, une sauvegarde écrite part par `donnees.ecrire` ; sans dossier : écran de choix ; `test-page.js` (site) reste vert.
- [ ] Échec, implémentation, succès ; `bash outils/build-web.sh` ; commit.

### Task 7 : l'application Electron

**Files :** Create `application/src/principal.js`, `application/src/preload.cjs`, `application/ressources/icone.svg`, `application/ressources/icone.png`, configuration `build` de `application/package.json`.

**Interfaces :** `window.brutusApp` (preload) :
`{ version, plateforme, jeu: { etat(), choisir(), url(chemin) }, donnees: { liste(), url(chemin), ecrire(chemin, octets), supprimer(chemin) }, local: { heberger(), annoncer(partie|null), chercher(oui), surParties(cb), trouver(code) }, surMiseAJour(cb), ouvrirLien(url) }`.
- Protocole `brutus://jeu/` (standard, secure, supportFetchAPI, stream) : `/` → `genere/page/index.html` ; `/jeu/<chemin>` → dossier du jeu (`cheminSur`) ; `/donnees/<chemin>` → `userData/donnees`. Rien d'autre.
- Fenêtre : `contextIsolation`, `sandbox`, pas de `nodeIntegration`, `allowRunningInsecureContent` (ws:// et http:// vers l'hôte sur le réseau) ; liens externes https ouverts dans le navigateur ; navigation bloquée.
- `--profil=<nom>` : dossier de données séparé (essais à deux instances) ; sinon une seule instance.
- Réglages `userData/reglages.json` `{ dossierJeu }` ; rapports `userData/rapports/` ; données `userData/donnees/`.
- Menu Mac : Brutus III (À propos, Quitter), Fichier (« Changer de dossier Caesar III… », « Ouvrir le dossier des sauvegardes », « Ouvrir le dossier des rapports »), Présentation (Plein écran). Windows : pas de barre de menu (la touche Alt sert au jeu).
- Au lancement : `derniereVersion` → `mise-a-jour` vers la page ; `envoyerRapportsEnAttente` vers le relais en ligne.
- Emballage : Mac `zip` arm64, signature ad hoc, `NSLocalNetworkUsageDescription` ; Windows `nsis` x64 en un clic, raccourci sur le bureau.

- [ ] Essai réel (hors bac à sable) : `npm run demarrer` avec `jeu-original/app/jeu1` montré : le menu principal du jeu s'affiche (capture lue), sans IndexedDB du jeu.
- [ ] Commit.

### Task 8 : essai de bout en bout « En local » entre deux instances

**Files :** Create `application/outils/essai-bout-en-bout.mjs` (playwright-core `_electron`).

- [ ] Deux instances (`--profil=hote`, `--profil=invite`), même dossier du jeu. Hôte : Multijoueur → « En local » → Coop → carte libre → partie créée. Invité : Multijoueur → « En local » → « Partie de <pseudo>, sur ce réseau » visible (capture) → clic → arrivée dans le salon → les deux « Prêt » → partie qui avance chez les deux (ticks lus par `brutus_menu_versus_etat` ou l'état du client). Puis rejoindre par le code court seul.
- [ ] Captures relues ; commit du script.

### Task 9 : emballage et contrôle des paquets

**Files :** Create `application/outils/verifier-paquet.mjs`.

- [ ] `npm run emballer:mac` → `dist/Brutus III-<v>-arm64-mac.zip` ; `npm run emballer:win` → `dist/Brutus III Setup <v>.exe` (sinon, dire pourquoi).
- [ ] `verifier-paquet.mjs` : parcourt `dist/` et le contenu des `app.asar` (`@electron/asar`), échoue sur toute extension du jeu ou tout chemin contenant `jeu-original` ; vert. Le `.app` construit se lance.
- [ ] Commit.

### Task 10 : mode d'emploi et documents

**Files :** Create `docs/mode-emploi-en-local.md`. Modify `README.md`, `docs/protocole.md` (relais local, découverte, code local), `application/README.md` (construire, tester, emballer).

- [ ] Une page : installer (Mac : zip, Applications, « développeur non identifié » : clic droit → Ouvrir, et sur macOS 15 et plus Réglages → Confidentialité et sécurité → Ouvrir quand même ; autoriser « réseau local » ; Windows : SmartScreen → Informations complémentaires → Exécuter quand même, pare-feu → Autoriser) ; montrer son dossier Caesar III ; « En local » ; cliquer sur la partie de l'hôte ; liens réseau dans l'ordre téléphone, box, câble ; code en secours ; aucune commande.
- [ ] Commit.

### Task 11 : vérification finale et relecture

- [ ] `cd web/test && npm test`, `cd serveur-multi && npm test` et `npm run test:application`, `cd application && npm test`, `bash outils/build-web.sh`, règle 1 (`git ls-files | grep -iE …`), `verifier-paquet`.
- [ ] Relecture de toute la branche par un relecteur neuf (modèle le plus capable) ; corrections ; compte rendu.
