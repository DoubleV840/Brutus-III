# Chantier 3 : audit du multijoueur, vérification de version, petits correctifs — plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal :** les joueurs savent avant le départ s'ils n'ont pas la même version du jeu et qui doit mettre à jour ; les points reportés du chantier 1 sont corrigés (ou décrits) ; un rapport d'audit complet du multijoueur est écrit et publié.

**Architecture :** la version du jeu voyage dans le message `PRET` du lobby, après l'octet « prêt » (le relais ne lit pas les données : aucun redéploiement nécessaire, un ancien client lit seulement l'octet 0). Le relais protège `/rapport` en demandant au Durable Object du salon s'il existe et combien de rapports il a déjà, plus un quota quotidien global tenu par un Durable Object dédié. Les correctifs du moteur sont petits et testés par le test réseau en mémoire (`outils/test-reseau-memoire.mjs`), comme ceux du chantier 1.

**Tech :** C → wasm (Emscripten), `web/lockstep.js` (JS sans DOM, testé sous Node), `web/shell.html.in`, Cloudflare Worker + Durable Objects + KV (`serveur-multi/`), `node --test`.

**Spec :** `docs/superpowers/specs/2026-12-21-multijoueur-fiabilite-design.md` (chantier 3 et décisions de fin de document).

## Contraintes globales

- Branche `claude/audit-multijoueur-074981` (worktree). Pas de push, pas de fusion, pas de `wrangler deploy`, pas de création KV (règle 6 de PLAN.md).
- Ne pas changer `VERSION_PROTOCOLE` (le chantier 2 la passe à 2). Changements de `web/lockstep.js` petits et regroupés (le chantier 2 réécrit ce fichier en parallèle).
- Jamais de fichier de Caesar III commité : `jeu-original` est un lien symbolique local, exclu par `.git/info/exclude`.
- Menu « Multijoueur » (jamais « Jouer à deux ») ; mode « En local » (jamais « Sans internet »). Textes courts, en français, tutoiement, sans jargon, sans pronom genré pour un joueur nommé.
- Commentaires du code en français, préfixés « Brutus III (chantier 3) : ».
- Rien ne change en solo.
- Tests finaux : `cd web/test && npm test`, `cd serveur-multi && npm test` (port local : hors bac à sable), `outils/test-reseau-memoire.sh 60000 Lugdunum --joueurs=3 --interface`, `outils/test-reseau-memoire.sh 60000 "Brutus - Deux rives" --versus --interface`, `outils/test-versus.sh`.

## Review Focus

1. **Client d'avant ce chantier en face** (PRET d'un seul octet) : il doit être reconnu comme « version plus ancienne », sans planter ni bloquer un client de même version. → Tâche 2, test « PRET sans version ».
2. **Version locale inconnue** (compilation sans git, tests Node sans option `jeu`) : aucune vérification, comportement d'avant. → Tâche 2, test « sans version locale ».
3. **Coop rejointe en cours de partie** (pas de lobby) : le nouveau venu doit apprendre la version de l'hôte avant de charger sa partie, et refuser de la charger si elle diffère. → Tâche 2, test « invité refuse la partie d'un hôte d'une autre version ».
4. **Abus de `/rapport`** : corps énorme sans `content-length`, salon inexistant, rafale de salons différents. → Tâche 1, tests 413 en flux, 404, quota global.
5. **Pseudo long + message long** dans la fenêtre Multijoueur : le texte ne doit jamais passer sous les boutons. → Tâche 3, test de hauteur avec un pseudo de 20 caractères.

---

### Task 1 : protéger `/rapport` sur le relais

**Files :**
- Modify : `serveur-multi/src/index.js` (`recevoirRapport`, `Salon.fetch`)
- Modify : `serveur-multi/src/protocole.js` (constantes)
- Test : `serveur-multi/test/relais.test.mjs`, `serveur-multi/test/protocole.test.mjs`
- Doc : `docs/protocole.md` (« Rapports de partie »)

**Interfaces :**
- Produces : `RAPPORTS_PAR_JOUR = 200`, `NOM_QUOTA_RAPPORTS = "~quota-rapports"` (`protocole.js`) ; actions internes du Durable Object `rapport` (salon : 404 inconnu, 429 plein, 200 accepté et compté) et `quota-rapport` (instance dédiée : 429 au-delà de `RAPPORTS_PAR_JOUR` le même jour UTC, 200 sinon).

Décisions : `/rapport` exige un en-tête `Origin` accepté (un navigateur l'envoie toujours sur un POST d'un autre site ; les tests le mettent) ; le compte par salon passe dans l'état du salon (`salon.rapports`) au lieu de `RAPPORTS.list` (les `list` KV sont limitées à 1 000 par jour sur l'offre gratuite, comme les écritures) ; le corps est lu en flux et coupé au-delà de 65 536 octets ; toute réponse porte `Vary: Origin` ; une panne de KV ou du Durable Object donne 503 avec l'en-tête CORS.

- [ ] **Step 1 : tests qui échouent** (`relais.test.mjs`, bloc « rapport de partie ») :
  - `rapport : salon inconnu refusé (404)` : code valide jamais créé → 404, en-tête `access-control-allow-origin` présent, `vary` contient `Origin`.
  - `rapport : sans origine refusé (403)`.
  - réécrire `rangé (204), 6e du même salon refusé (429)` avec deux salons créés par `salonADeux()`.
  - `rapport : corps envoyé en flux sans content-length, trop gros (413)` : `fetch` avec un `ReadableStream` de 70 000 octets et `duplex: "half"`.
  - `protocole.test.mjs` : `RAPPORTS_PAR_JOUR === 200`, `NOM_QUOTA_RAPPORTS` hors de l'alphabet des codes (`codeValide` faux).
- [ ] **Step 2 : lancer** `cd serveur-multi && npm test` (hors bac à sable) → les nouveaux tests échouent.
- [ ] **Step 3 : implémenter** `lireCorpsBorne(requete, max) -> Promise<string|null>` (null au-delà de `max`), les deux actions du Durable Object, `Vary: Origin`, try/catch autour des appels au Durable Object et de `RAPPORTS.put` (503 avec CORS). Ordre : origine → méthode → liaison KV → corps borné → JSON → `rapportValide` → quota global → quota du salon → `put`.
- [ ] **Step 4 : relancer** `npm test` → tout passe.
- [ ] **Step 5 : doc** `docs/protocole.md` (réponses 403 sans origine, 404 salon inconnu, 429 quota du jour, 503 panne ; compte dans le salon ; quota global) et commit.

### Task 2 : vérification de version entre joueurs

**Files :**
- Modify : `moteur/CMakeLists.txt` (variable `BRUTUS_VERSION_NUM`), `web/shell.html.in` (option `jeu`), `web/lockstep.js`
- Test : `web/test/test-lockstep.js`, `web/test/test-page.js` (si la page y est vérifiée), `outils/test-reseau-memoire.mjs` (les clients reçoivent la même `jeu` : aucune différence vue)
- Doc : `docs/protocole.md` (PRET), README (section multijoueur, et contrat pour l'application du chantier 4)

**Interfaces :**
- Produces (exportés par `BrutusLockstep` pour les tests et le chantier 4) :
  - option `jeu: { numero: number, revision: string, plateforme: "web" | "app" }` de `creerLockstep` ; `numero` = date du commit en secondes (`git log -1 --format=%ct`), 0 si inconnue ;
  - `encoderVersion(jeu) -> Uint8Array` (JSON `{"n":…,"r":"…","p":"…"}`, 200 octets au plus) ;
  - `lireVersionPret(donnees: Uint8Array) -> {numero, revision, plateforme}` (PRET d'un octet : `{numero: 0, revision: "", plateforme: ""}`, c'est-à-dire une version plus ancienne) ;
  - `comparerVersions(locale, distante) -> null | 0 | -1 | 1 | 2` : null = pas de version locale (pas de vérification), 0 = même révision, -1 locale plus ancienne, 1 locale plus récente, 2 différentes sans ordre (même date) ;
  - `messageVersion(cmp, distante, nom, plateformeLocale) -> string` ;
  - `etat().version` : texte du problème de version (vide si aucun) ; il est aussi mis en tête de `etat().avis`.
- La page de l'application (chantier 4) met `window.BRUTUS_PLATEFORME = "app"` avant le chargement : le message dit alors « mets à jour l'application » au lieu de « recharge ta page ».

Textes (le nom est le pseudo, sinon « Joueur N ») :
- locale plus ancienne, page : « Léa a une version plus récente du jeu : recharge ta page. »
- locale plus ancienne, application : « Léa a une version plus récente du jeu : mets à jour l'application. »
- locale plus récente, l'autre sur la page : « Léa a une version plus ancienne du jeu : il faut recharger sa page. »
- locale plus récente, l'autre dans l'application : « Léa a une version plus ancienne du jeu : il faut mettre à jour son application. »
- sans ordre : « Versions du jeu différentes : rechargez la page tous les deux. »

Règles :
- `PRET` = octet prêt + `encoderVersion(o.jeu)` (rien après l'octet si `o.jeu` absent). Reçu : `s.versions[joueur] = lireVersionPret(donnees)`.
- `PRET` est aussi redit hors lobby à `joueur-arrive` et `joueur-revenu` (le nouveau venu d'une Coop commencée apprend la version de l'hôte avant sa sauvegarde, qui part après dans le même flux).
- Hôte : `verifierDepart` ne lance pas la partie tant qu'un joueur connecté a une version différente.
- Invité : à la sauvegarde de l'hôte, si la version de l'hôte est connue et différente, il ne la charge pas : `s.erreur` = message, plus de reconnexion, connexion fermée (comme `remplace`).
- Rien dans le moteur : le message passe par `avis`, déjà dessiné en rouge dans la fenêtre Multijoueur.

- [ ] **Step 1 : tests qui échouent** (`test-lockstep.js`, avec un faux transport qui garde l'écouteur pour injecter `bienvenue` et des `PRET`) :
  - `version : même révision, la partie démarre quand tous sont prêts`.
  - `version : l'ami a une version plus récente → message « recharge ta page », départ bloqué chez l'hôte`.
  - `version : application plus ancienne en face → « mettre à jour son application »`.
  - `version : PRET sans version (client d'avant) → version plus ancienne`.
  - `version : sans version locale → aucune vérification`.
  - `version : invité refuse la partie d'un hôte d'une autre version` (sauvegarde reçue non chargée, `etat().phase === "erreur"`).
  - `version : message toujours sous 70 caractères avec un pseudo de 20`.
  - `encoderVersion / lireVersionPret : aller-retour`.
- [ ] **Step 2 : lancer** `cd web/test && node --test test-lockstep.js` → échecs attendus.
- [ ] **Step 3 : implémenter** dans `lockstep.js` (bloc « Chantier 3 : version du jeu » regroupé près de `PRET`), puis `BRUTUS_VERSION_NUM` dans `moteur/CMakeLists.txt` et l'option `jeu` dans `web/shell.html.in`.
- [ ] **Step 4 : relancer** les tests, puis `bash outils/build-web.sh` et `cd web/test && npm test` (la page publiée contient un `numero` non nul).
- [ ] **Step 5 : doc et commit.**

### Task 3 : fenêtre Multijoueur, texte qui passe sous les boutons et commentaire mal placé

**Files :**
- Modify : `moteur/src/multijoueur/menu.c` (dessin de `avis` à y = 376 et du texte de l'accueil à y = 360 ; commentaire de la ligne 63), `moteur/src/multijoueur/menu.h`
- Test : `outils/test-reseau-memoire.mjs` (critère)

**Interfaces :**
- Produces : `int brutus_menu_test_bas_texte(const char *utf8, int zone)` (export wasm) : bas du texte dessiné (y + lignes × hauteur de ligne) dans la zone 0 = avis de la fenêtre de partie, 1 = texte de l'accueil ; et `int brutus_menu_test_bas_max(int zone)` : la limite (haut des boutons, `BAS` = 412, moins 2 ; pour l'accueil : 396, haut de la note du bas).

Décision : une fonction `dessiner_texte_borne(texte, x, y, largeur, y_max, couleur)` choisit la police normale si le texte tient, sinon la petite police ; s'il ne tient toujours pas, il est remonté (y = y_max − hauteur) pour ne jamais toucher les boutons.

- [ ] **Step 1 : critère qui échoue** : `textes de la fenêtre Multijoueur au-dessus des boutons` : avec l'alerte complète du client après 3 divergences (obtenue d'un `creerLockstep` à faux moteur), plus l'état du rapport, plus un message de version avec un pseudo de 20 caractères, `brutus_menu_test_bas_texte(t, 0) <= brutus_menu_test_bas_max(0)` ; et pour la zone 1 avec le plus long message d'erreur du relais.
- [ ] **Step 2 : lancer** `bash outils/test-reseau-memoire.sh court` → critère en échec.
- [ ] **Step 3 : implémenter** `dessiner_texte_borne` et les deux fonctions de test ; déplacer le commentaire de `signalement` vers `avis_court`.
- [ ] **Step 4 : relancer** → critère OK.
- [ ] **Step 5 : commit.**

### Task 4 : options de jeu partagées (toutes les `CONFIG_GP_*`)

Cause trouvée : `brutus_entete_cle_partagee` ne partage que les options dont le nom commence par `gameplay_`. Trois options de jeu ont un autre nom (`gp_ch_storage_requests_respect_maintain`, `gp_ch_housing_pre_merge_vacant_lots`, `always_be_able_to_destroy_bridges`) : chaque joueur garde la sienne, et la construction (pont détruisible, lots de maisons fusionnés) ou le ravitaillement des entrepôts diffèrent.

**Files :**
- Modify : `moteur/src/multijoueur/entete.c` (`brutus_entete_cle_partagee`), `moteur/src/multijoueur/reseau.c/.h` (export de test)
- Test : `outils/test-reseau-memoire.mjs`

**Interfaces :**
- Produces : `int brutus_reseau_test_cle_partagee(int cle)` (export wasm) : 1 si la clé fait partie de l'en-tête de partie.

- [ ] **Step 1 : critère qui échoue** `toutes les options de jeu (CONFIG_GP_*) sont celles de la partie` : le test lit l'énumération de `moteur/src/core/config.h` (indices des `CONFIG_*` dans l'ordre), et exige `brutus_reseau_test_cle_partagee(i) === 1` pour chaque `CONFIG_GP_*` et `0` pour `CONFIG_UI_SHOW_GRID`.
- [ ] **Step 2 : lancer** → les trois clés sont signalées.
- [ ] **Step 3 : implémenter** : partagée si le nom commence par `gameplay_` ou `gp_`, ou si la clé vaut `CONFIG_GP_CH_ALWAYS_DESTROY_BRIDGES` ou `CONFIG_UI_AUTO_DELETE_OLD_COMMON_MESSAGES`.
- [ ] **Step 4 : relancer** → OK ; `bash outils/test-rejouage.sh` (l'en-tête change : sauvegardes de test refaites si besoin).
- [ ] **Step 5 : doc** `docs/determinisme.md` (règle : une nouvelle option de jeu doit être couverte) et commit.

### Task 5 : moutons et zèbres qui bloquent la construction en multijoueur

En solo, le fantôme pousse l'animal au repos hors du chantier pendant le survol ; depuis le chantier 1, en multijoueur, il ne bouge plus (sinon divergence) et la case reste bloquée pour toujours.

**Files :**
- Modify : `moteur/src/multijoueur/commande.c` (`executer_construire`), `moteur/src/multijoueur/reseau.c/.h`
- Test : `outils/test-reseau-memoire.mjs` (critère, en fin de test comme les réparations)

**Interfaces :**
- Produces : `int brutus_reseau_test_troupeaux_construction(void)` : `(animaux essayés << 16) | (poussés << 8) | constructions réussies au 2e essai`.

Décision : en multijoueur, la commande `construire` pousse les animaux au repos de l'emprise (`figure_animal_try_nudge_at`, dans la simulation : même résultat chez tous). La pose échoue cette fois-ci comme avant ; l'animal s'écarte et le clic suivant réussit. Le solo ne change pas.

- [ ] **Step 1 : critère qui échoue** `animal au repos sur le chantier : poussé par la commande, 2e essai réussi` (partie rechargée, puits sur la case d'un mouton au repos, quelques ticks, nouvel essai).
- [ ] **Step 2 : lancer** → poussés = 0.
- [ ] **Step 3 : implémenter** (avant `building_construction_start`, pour chaque case de l'emprise `x0..x1`, `y0..y1`, bornée à la taille du bâtiment).
- [ ] **Step 4 : relancer** → OK, zéro divergence.
- [ ] **Step 5 : commit.**

### Task 6 : scénario déterministe pour la route de Rome du test réseau

**Files :**
- Modify : `outils/test-reseau-memoire.mjs` (cas 8)

Décision : avant de murer l'entrée, l'hôte attend que sa ville ait des habitants (jusqu'à 120 s, `renflouer()` à chaque essai) ; le critère n'est plus retiré « non vérifié » que si la population reste nulle après cette attente (et le rapport le dit).

- [ ] **Step 1** : lancer `bash outils/test-reseau-memoire.sh court` et noter le résultat du cas.
- [ ] **Step 2** : implémenter l'attente.
- [ ] **Step 3** : relancer Coop à 3 et Versus courts → critère vérifié, population > 0.
- [ ] **Step 4** : commit.

### Task 7 : audit et rapport

**Files :**
- Create : `docs/audit-2026-12.md`
- Modify : `docs/determinisme.md` (« Limites connues »), README si besoin

Contenu : relecture de tout le parcours (accueil, création, salon, lobby « Prêt », menu Multijoueur Coop/Versus/Campagne, partie, avis, chat, vue des autres, fin de partie, récap, retour, rechargement, plein écran, mobile), du relais (sécurité, limites, coûts sur l'offre gratuite) et du moteur (état hors sauvegarde, débordements). Problèmes classés bloquant / gênant / mineur, chacun avec preuve (fichier:ligne ou essai) et correctif proposé ; ce qui a été corrigé dans ce chantier est marqué. Puis les améliorations ergonomiques proposées, chacune avec intérêt et taille. Orientation de la vue pendant réparations et démolitions : analysée, pas de correctif (raisons dans le rapport).

- [ ] **Step 1** : relecture du code par parcours, essais (page locale en navigateur si possible).
- [ ] **Step 2** : rédaction.
- [ ] **Step 3** : commit.

### Task 8 : vérification complète, relecture neuve, publication

- [ ] **Step 1** : les cinq commandes de test des contraintes globales, plus `bash outils/verifier-publication.sh build-pages` et la règle 1 de PLAN.md.
- [ ] **Step 2** : relecture de toute la branche par un relecteur neuf (modèle le plus capable) ; corriger ce qui est confirmé.
- [ ] **Step 3** : publier le rapport en page privée (artefact) et donner le lien.
- [ ] **Step 4** : note de passation dans le dossier partagé, compte rendu final.
