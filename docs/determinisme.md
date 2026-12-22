# Déterminisme (phases 2b et M6a)

## Audit

Séparation retenue : **simulation** = ce qui est appelé depuis `game_tick_run()` et les commandes ; **interface / son / visuel** = le reste (dessin, fenêtres, météo affichée, nuages, musique).

| Point | Constat | Correction | Fichier |
|---|---|---|---|
| `random_from_stdlib()` / `random_between_from_stdlib()` / `random_fractional_from_stdlib()` | `srand(time())` + `rand()` : dépend de l'heure et de la libc. Utilisé par la simulation (industrie, grèves, criminels, artistes, invasions, demandes de César, événements de scénario, formules, paris de course, icônes d'empire). | Générateur déterministe : `splitmix64((iv1:iv2) + compteur)`. `iv1/iv2` sont sauvegardés ; le compteur est remis à zéro à chaque tick, avant chaque commande et au chargement. Même code sur toutes les plateformes, `RAND_MAX` fixé à 2^31-1. | `core/random.c` |
| Aléatoire visuel | Nuages, météo (particules, choix de la pluie), fichier test du gestionnaire de fichiers. | Passés sur `random_ui_*` (ancien comportement), qui ne touche pas la simulation. La météo n'influence pas la simulation. | `graphics/clouds.c`, `graphics/weather.c`, `platform/file_manager.c` |
| `rand()` direct | Apparition des plébéiens et des chiens. | `random_from_stdlib()`. | `building/figure.c` |
| `rand()` restant | Musique (`sound/music.c`), une fenêtre (`window/building/utility.c`) | Laissés : son / interface. | — |
| Réserve aléatoire (`pool`) et valeurs dérivées | Non sauvegardées : un programme qui charge une sauvegarde n'avait pas le même état que celui qui l'a écrite (âges des immigrants). | Recalculées depuis `iv1/iv2` au chargement, sans faire avancer le générateur. | `core/random.c` (`random_load_state`) |
| Horloge réelle dans la simulation | Caches valables « pendant la milliseconde courante » : évolution des maisons (`last_update`), maison libre la plus proche pour les migrants, état des combats pour le routage. En jeu accéléré, plusieurs ticks tombent dans la même milliseconde : le résultat dépendait de la vitesse de la machine. | Remplacé par `brutus_repere_simulation()`, qui change au début de chaque tick et avant chaque commande. | `building/house_evolution.c`, `figuretype/migrant.c`, `map/routing.c` |
| Horloge réelle restante | `figuretype/native.c` (délai d'un son), animations, info-bulles, défilement, fenêtres. | Laissée : son / interface. | — |
| Vitesse du jeu | `game_speed_get_elapsed_ticks()` relie le nombre de ticks au temps réel. Il ne donne **aucun tick** si une fenêtre autre que la ville est ouverte (conseiller, info d'un bâtiment…), pendant un glisser ou un défilement de la carte. | **M6a** : en solo, inchangé. En multijoueur, `game_run()` → `brutus_simulation_image()` ne l'appelle plus : les ticks viennent de l'extérieur (`brutus_ticks_externes_ajouter`, le futur lockstep) et sont tous joués (`brutus_avancer_ticks(n)`, 50 au plus par image). Le rejouage passe aussi par `brutus_avancer_ticks`. Test « interface ouverte » (voir plus bas). | `multijoueur/simulation.c`, `game/game.c` |
| Pause déclenchée par la simulation | Route de Rome coupée, ville enclavée : `game_state_pause()`. | Déterministe (les deux joueurs pausent au même tick). Le rejouage l'ignore. En réseau, elle devra devenir une pause partagée (2d). | `building/maintenance.c` (inchangé) |
| Mémoire non initialisée | Les tampons de sauvegarde « dynamiques » sont alloués par `malloc` puis remplis avec des `buffer_skip` (octets sautés non écrits). | Pendant l'écriture d'une sauvegarde ou d'une empreinte, `buffer_init()` remet les tampons neufs à zéro. Bâtiments, figures et tableaux étaient déjà remis à zéro (`memset`). | `core/buffer.c`, `game/file_io.c` |
| Ordre d'itération | Tableaux indexés et listes chaînées par type. Pas de table de hachage ni de tri sur des pointeurs dans la simulation (`qsort` seulement dans l'interface, l'éditeur et les encodages). | Rien à corriger. La file de commandes est triée sur des clés uniques (tick, joueur, numéro d'arrivée). | `multijoueur/commande.c` |
| Flottants | Peu nombreux dans la simulation : `log10` (commerce), `pow` (formules d'événements), `sqrt`, `ceil`, pourcentages en `double`. Pas de `-ffast-math`. | Ajout de `-ffp-contract=off` (pas de fusion FMA en natif). Entre deux navigateurs, le même wasm (libm incluse) donne les mêmes résultats. Entre natif et wasm, `log10` et `pow` viennent de deux libm différentes : un écart d'un ulp reste théoriquement possible (non observé). | `moteur/CMakeLists.txt` |
| Orientation de la vue | La rotation de la carte modifie la simulation (images et routage des murs, reroutage des sentinelles et des chevaux, indigènes), et la pose dépend de l'orientation. | Rotation = commande `rotation-vue`. L'orientation est un paramètre de `construire`, imposée le temps de la pose. Elle reste dans l'empreinte. | `city/view.c`, `multijoueur/commande.c` |
| Pont | La longueur du pont était calculée pendant le dessin du fantôme. | Recalculée à l'exécution de la commande. | `multijoueur/commande.c` |
| Formules et textes de scénario (bug d'Augustus) | La sauvegarde annonçait une formule et un texte de plus qu'elle n'en écrivait (l'emplacement 0, réservé, était compté). Chaque chargement ajoutait une entrée vide : partie rechargée ≠ partie continue, et la sauvegarde grossissait. | Le nombre écrit ne compte plus l'emplacement 0. Les anciennes sauvegardes se chargent comme avant (une entrée vide en trop, une seule fois). | `scenario/event/controller.c` |
| Terre indigène au chargement | Au chargement, la remise à jour des bâtiments efface une partie des marques de terre indigène, puis `map_natives_check_land(0)` les recalculait avec la colère du moment. Si la colère d'un village était passée à 100 depuis le dernier tick 6, la partie rechargée différait de la partie continue (jusqu'au tick 6 suivant). | Les marques sauvegardées sont gardées avant et remises après, au lieu du recalcul. Elles sont toujours recalculées au tick 6 de chaque jour. | `game/file.c`, `map/property.c` |
| Réglages hors sauvegarde | Options de jeu `CONFIG_GP_*`, difficulté, dieux activés, sauvegardes automatiques, suppression des vieux messages : propres à chaque joueur mais elles changent la simulation. | **M6a** : en-tête de partie (`multijoueur/entete.c`) : bloc texte `nom=valeur` écrit après les morceaux de la sauvegarde (marque `BRUTUS3-ENTETE1` ; format et version d'Augustus inchangés, Augustus lit toujours ces sauvegardes). Au chargement, il remplace les réglages locaux **avant** la lecture de l'état ; une option absente prend sa valeur par défaut. Les réglages locaux sont gardés à part, remis pour une partie sans en-tête, et ce sont eux qui vont dans `augustus.ini` / `c3.inf`. En multijoueur, ces réglages sont verrouillés (`config_set`, `setting_*` refusent). L'en-tête compte dans l'empreinte. Le rejouage impose toujours des valeurs par défaut pour une sauvegarde sans en-tête. | `multijoueur/entete.c`, `core/config.c`, `game/settings.c`, `game/file_io.c` |
| Messages (M6a) | `city_message_post` choisissait fenêtre / file / alerte selon l'écran et `CONFIG_UI_MESSAGE_ALERTS`, et marquait lu à l'ouverture ; la liste des messages triait et supprimait directement. | La simulation n'écrit que le message (non lu), en tête d'un tableau toujours trié. Décision d'affichage chez chacun après le tick ou la commande, et au début de chaque image pour les messages publiés ailleurs (`city_message_brutus_afficher`). Lu / supprimé par commandes ; la liste des messages se refait avant chaque dessin. `city_message_set_current` (interface) ne change plus la partie. | `city/message.c`, `window/message_list.c` |
| Aperçus de construction (M6a) | Le glisser écrit dans la carte (terrain, images, routage, marques) et dans le contexte d'annulation ; le fantôme de démolition pose des marques « supprimé ». | Avant toute simulation (tick, commande, empreinte, sauvegarde : `brutus_simulation_debut`), l'aperçu est retiré (terrain, toutes les images, grilles de routage, marques), puis remis après (`brutus_simulation_fin`) ; un seul passage par image, aucun s'il n'y a ni commande ni tick. Annuler un glisser (clic droit) ou le finir remet aussi les images et le routage. L'annulation a deux contextes : celui de l'aperçu (local) et celui de la simulation (copies de secours des grilles et habitants à rendre gardés à part, propriétaire = joueur qui a construit). | `building/construction.c`, `game/undo.c`, `multijoueur/simulation.c` |
| Fenêtres qui recalculent la partie (M6a) | Ouvrir les conseillers (main-d'œuvre, finances, couverture, notes…), dessiner certains conseillers (dieux, culture, cadeaux, logement, religion), la fiche d'un entrepôt (recomptage), les demandes de César (« marchandises prêtes ») et l'aperçu des parcours (figure d'essai dans la grille des figures) modifiaient l'état. | Solo : inchangé. Multijoueur : sautés (valeurs de la simulation affichées). Champs d'affichage écrits par les fiches et jamais lus par la simulation, mis hors empreinte : phrases des figures, texte « pourquoi la maison n'évolue pas ». Fenêtres de fête, cadeau, jeux, don : choix gardé dans la fenêtre. | `window/advisors.c`, `window/advisor/*.c`, `window/building/distribution.c`, `city/request.c`, `figure/roamer_preview.c`, `figure/figure.c`, `building/state.c` |
| État hors sauvegarde qui survit au chargement (M6a) | Un programme qui recharge (l'hôte) gardait des valeurs qu'un programme neuf (l'invité) n'a pas : compteur des mendiants, direction du feu, message d'obstruction, point de départ de la répartition de l'eau (variable statique d'une fonction), compteur du tremblement de terre personnalisé (idem), effets durables des triches. | Remis à zéro dans `brutus_partie_chargee()` (chargement et nouvelle partie) ; les effets des triches sont écrits dans l'en-tête de partie (`brutus_triche_*`). Trouvés avec le test hôte / invité et l'option `--prechargement`. | `building/figure.c`, `building/maintenance.c`, `city/labor.c`, `scenario/earthquake.c`, `game/cheats.c`, `multijoueur/entete.c` |
| Chemins des figures (M6a) | La table des chemins garde parfois des emplacements libres en fin de tableau (chemin non trouvé) que le chargement retire : mêmes chemins, octets sauvegardés différents. | La sauvegarde n'écrit que jusqu'au dernier chemin utilisé (le tableau n'est pas modifié). | `figure/route.c` |

## Empreinte

`brutus_empreinte_partie()` → `game_file_io_brutus_empreinte()` (`game/file_io.c`). L'état est sérialisé exactement comme pour une sauvegarde (`savegame_save_to_state`), sans compression ni fichier. Puis on calcule un **FNV-1a 64 bits** sur chaque morceau, dans l'ordre : taille sur 4 octets, puis contenu.

Exclus (hors simulation) :

- morceaux entiers, hors simulation : caméra (`city_view_camera`), signets (`bookmarks`), copie de secours de l'annulation (`sprite_backup_grid`), sons de la ville (`city_sounds`, jamais écrit), défilement et objet choisi de la carte de l'empire (`empire` : `scroll_x`, `scroll_y`, `selected_object`), réglage du graphique de population (`city_graph_order`) ;
- morceaux entiers, sans effet sur la suite : listes de travail des bâtiments (`building_list_small`, `building_list_large` : remplies juste avant usage et vidées au chargement, `building/list.c`), compteurs statistiques du routage (`routing_counters` : jamais relus, `map/routing.c`) ;
- bits « en construction » et « supprimé / à réparer » de la grille des propriétés (aperçus du joueur) ;
- grille des sprites, sauf sur les tuiles de pont (animations écrites par le dessin) ;
- `fumigation_frame` / `fumigation_direction` des bâtiments (écrits par le dessin).

Exclus aussi depuis M6a : phrases des figures (`phrase_id`, `phrase_sequence_*`) et texte d'évolution des maisons (`evolve_text_id`) : écrits par les fiches ouvertes, jamais lus par la simulation. L'**en-tête de partie** est ajouté au calcul (après les morceaux). L'empreinte, comme la sauvegarde, est calculée sans l'aperçu du joueur local.

Toujours gardés : l'orientation de la vue (dans la simulation ; elle passe par `rotation-vue`) et le choix courant des fêtes / cadeaux / jeux dans `city_data` (seule une commande les écrit désormais).

Diagnostic : `--detail-empreinte <fichier>` (en plus de `--rejouer`) écrit l'empreinte de chaque morceau au début et à la fin (`morceau <n> champ <rang dans savegame_state> taille … empreinte`), plus leur contenu brut dans `<fichier>.debut.bin` et `<fichier>.fin.bin`. C'est ce qui a permis de trouver les deux bugs de chargement ci-dessus.

Coût : une sérialisation complète par empreinte. Pour 301 empreintes sur 150 000 ticks, le rejouage complet prend 5 à 7 s.

## Rejouage sans affichage

```
augustus --rejouer <sauvegarde> <journal|-> --empreintes <sortie> [--ticks N] [--tous-les N]
         [--sauvegarde-finale <fichier>] [--detail-empreinte <fichier>]
         [--multijoueur] [--interface-test] [--ticks-par-image N]
         [--resync-au-tick T1,T2,...] [--reglage nom=valeur]... [--prechargement <sauvegarde> <ticks>]
         <dossier du jeu>
augustus --creer-sauvegarde <nom de carte> <sortie.svx> <dossier du jeu>
augustus --info-carte <sauvegarde> <carte.txt> <dossier du jeu>
```

Les pilotes SDL `dummy` sont imposés par le programme lui-même dans ces modes. Les chemins relatifs sont résolus par rapport au dossier de lancement. Si SDL n'a ni vidéo ni pilote `dummy` (wasm sous Node), le moteur démarre SDL sans vidéo et utilise un rendu logiciel en mémoire. La boucle avance les ticks au plus vite, sans horloge. Avant chaque tick, elle met en file les commandes du journal datées de ce tick ou d'avant.

Options M6a :

- `--multijoueur` : ticks imposés de l'extérieur, image par image (`game_run`), comme le fera le lockstep (2 ticks par image par défaut, `--ticks-par-image`).
- `--interface-test` (implique `--multijoueur`) : interface scriptée (`multijoueur/rejouage_interface.c`) : chaque conseiller, fiches de bâtiments, liste des messages, fenêtres de fête / cadeau / jeux / don, glissers (routes, démolition, aqueducs, murs, maisons, jardins, places, réparation), fantôme de démolition, conseiller ouvert sur un glisser ; quelques dessins complets. Les commandes que l'interface enverrait sont ignorées et comptées (ligne `# interface`). Diagnostic : `BRUTUS_PHASES=13` limite le script à certaines phases.
- `--resync-au-tick` (ticks absolus) : resynchronisation dans le même programme (cas de l'hôte) : sauvegarde `<empreintes>.resync-<tick>.svx` puis `brutus_resynchroniser()`.
- `--reglage nom=valeur` : réglage local (`gameplay_*`, `brutus_difficulte`, `brutus_dieux`, `brutus_sauvegarde_mensuelle`), pour vérifier que l'en-tête d'une sauvegarde l'emporte.
- `--prechargement <sauvegarde> <ticks>` : diagnostic : charge et joue une autre partie avant, pour trouver un état qui survit au chargement.
- Le rejouage ignore toujours les commandes de l'interface (il ne rejoue que le journal).

Sortie : `<tick> <empreinte hex>` tous les N ticks, puis une ligne `# bilan <commande> appliquees A refusees R` par type de commande et une ligne finale `# fin …` (commandes appliquées, refusées, perdues, restantes ; population, trésor, bâtiments). Deux fichiers identiques = même partie. `outils/verifier-fin-rejouage.mjs` vérifie que toutes les commandes du journal ont été appliquées, et compare un rejouage repris d'une sauvegarde à un rejouage continu (`--comparer`).

## Tests et résultats (19/11/2026, Mac du fondateur, Emscripten 7.0.0, Node 26)

```
bash outils/test-rejouage.sh          # natif, 3 cartes (≈ 2 min par carte)
bash outils/test-rejouage-wasm.sh     # wasm sous Node, mêmes cartes, après le test natif
```

Pour chaque carte de `BRUTUS_CARTES` (défaut : Lugdunum, Tarraco, Carthago ; fichiers du jeu, non publiés), bot `outils/bot-rejouage.mjs`, graine 42, **150 000 ticks** (20 min à 200 %, environ 15,6 ans de jeu), une empreinte tous les 500 ticks (301). Tout est dans `build-rejouage/<carte>/` (ignoré par git). Sans les fichiers du jeu (CI), les tests sont sautés.

| Vérification | Lugdunum | Tarraco | Carthago |
|---|---|---|---|
| natif ↔ natif (2 lancements) | identiques | identiques | identiques |
| interface ouverte, multijoueur (≈ 1 500 fenêtres, ≈ 1 150 glissers) ↔ rejouage simple | identiques | identiques | identiques |
| annulation : joueur 0 sur la construction du joueur 1 refusée et sans effet ; joueur 1 accepté | OK | OK | OK |
| invité chargé au tick 50 000 ↔ hôte qui recharge à 50 000 et 100 000 (201 empreintes) | identiques | identiques | identiques |
| invité chargé au tick 100 000 ↔ hôte (101 empreintes) | identiques | identiques | identiques |
| wasm ↔ wasm, interface wasm ↔ wasm, natif ↔ wasm | identiques | identiques | identiques |
| invité wasm chargé sur la sauvegarde de l'hôte natif (tick 50 000) | identiques | identiques | identiques |
| pour information : partie rechargée ↔ partie continue | diffère dès le tick 50 000 | idem | idem |

Durées (natif) : 6 à 8 s par rejouage, 50 à 60 s pour l'interface ouverte (le rendu logiciel des dessins coûte cher). Wasm sous Node : 5 à 8 s, 8 à 16 s avec l'interface.

**Rechargement.** Le test M4 comparait la partie rechargée à la partie continue sur un seul point (tick 75 000). Avec plus de points, ce n'est pas toujours vrai : le chargement d'Augustus refait des calculs que la partie continue ne fait pas au même moment (accès routier des entrepôts, distances…). C'est pour cela qu'à la resynchronisation **tous les joueurs, hôte compris, rechargent** la sauvegarde (`brutus_resynchroniser`). Le test exigé est donc : un hôte qui recharge dans son programme et un invité qui charge la même sauvegarde dans un programme neuf ont la même partie. Ce test a trouvé six états hors sauvegarde (voir l'audit) ; `--prechargement` permet d'en chercher d'autres.

**En-tête de partie.** Une sauvegarde créée avec `--reglage brutus_difficulte=4 --reglage brutus_dieux=0`, rejouée avec des réglages locaux différents, donne les mêmes empreintes qu'avec les réglages par défaut, et d'autres empreintes qu'une sauvegarde sans ces réglages (vérifié à la main, Lugdunum, 3 000 ticks).

Contrôle négatif fait en M4 (non refait ici) : une commande `impots` retirée du journal → empreintes différentes dès l'empreinte suivante.

## Test réseau (M6b, 22/11/2026)

`bash outils/test-reseau-memoire.sh [ticks]` : deux instances wasm du moteur (`--reseau`, variante Node en `MODULARIZE`, option CMake `BRUTUS_RESEAU_NODE`) dans un même processus Node, chacune pilotée par le vrai client `web/lockstep.js`, reliées par un relais en mémoire qui reprend les règles de `serveur-multi/src/index.js` (en-tête de 8 octets, destinataires obligatoires, jetons, remplacement de connexion, `erreur`, ping/pong, latence de 0 à 2 tours de boucle). Chaque client injecte son journal du bot (graines 42 et 43). Rapport : `build-reseau/rapport-memoire.txt`.

Scénario déclenché par la progression : coupure propre de l'invité, coupure silencieuse (le relais jette tout sans fermer), resynchronisation forcée (invité puis hôte), pause partagée, vitesses simultanées, coupure de l'hôte, **panne injectée** (impôts +3 sur l'invité seul : l'empreinte doit diverger, être détectée une fois par l'hôte et réparée par la resynchronisation), rechargement de la page de l'hôte (nouvelle instance du moteur, partie récupérée auprès de l'invité).

Résultat, 225 000 ticks (30 minutes de jeu à 200 %), carte Lugdunum : 4 495 empreintes comparables (une tous les 50 ticks) **identiques**, zéro divergence réelle, comparaison finale directe identique, panne détectée une fois, scénario complet. **Aucune variable statique oubliée ni source de non-déterminisme nouvelle n'est apparue** : aucune modification du moteur n'a été nécessaire pour la synchronisation. Les chargements du test sont ceux de `brutus_resynchroniser` (tout le monde recharge, hôte compris).

**Relancé le 22/11/2026 après les corrections QA** (Mac du fondateur) :

| Passe | Ticks | Durée réelle | Empreintes comparables | Divergences réelles | Comparaison finale |
|---|---|---|---|---|---|
| sans port, accélérée (`test-reseau-memoire.sh`) | 279 495 | 60 s | 5 583 | 0 | identique |
| sans port, constantes de production (`… 20000 Lugdunum --production`) | 20 275 | 280 s | 75 | 0 | identique |
| **vrai relais `wrangler dev`** (`test-reseau-30min.sh`) | 225 260 | 2 239 s | 4 498 | 0 | identique |

Dans les trois passes : panne injectée détectée une fois et réparée dans une nouvelle époque, tous les événements du scénario et tous les cas complémentaires cochés.

Limites : le test n'exerce que les commandes du bot (joueur 0 de chaque client) sur Lugdunum ; une panne volontaire ne prouve pas l'absence d'état caché, seulement que la détection fonctionne. Avec `BRUTUS_RELAIS`, le même scénario passe par un vrai relais (`outils/test-reseau-30min.sh`) : voir `docs/protocole.md` pour son état.

## Test réseau (M7 Coop, 22/11/2026)

Les messages du mode Coop (`CHAT`, `PING`, `PRESENCE`, `SIGNAL`) ne passent jamais par la simulation ; le test vérifie qu'ils ne changent rien à la synchronisation, et ajoute un cas « Coop » aux cas complémentaires : présence et latence reçues par les deux, chat et signal vus par les deux, et deux puits posés sur la même case dans le même tour (l'hôte passe, l'invité est prévenu, l'hôte jamais).

- Sans port (`bash outils/test-reseau-memoire.sh court`) : OK.
- Vrai relais, 30 min (`bash outils/test-reseau-30min.sh`, `wrangler dev` sur 8788) : 225 869 ticks, 4 511 empreintes comparées, **zéro divergence**, empreintes finales identiques ; présence, latence (2 à 6 ms), chat et signal OK. Le cas du conflit avait échoué (0 sur 15 essais) parce que le test injectait les deux ordres « au même passage », ce qui en temps réel ne tombe pas dans le même tour : il vise désormais un tour précis. Refait ensuite avec le vrai relais sur 20 000 ticks : OK, conflit détecté au premier essai.
- Un premier essai de 30 min avait échoué sans bug : le Mac (sur batterie) s'est mis en veille 15 min, et au réveil le relais local avait effacé le salon. Le script se lance maintenant sous `caffeinate -i`.

## Test réseau (Coop jusqu'à 4, 23/11/2026)

`bash outils/test-reseau-memoire.sh [ticks] --joueurs=3` (ou `--joueurs=4`) : l'hôte crée un salon Coop de 3 ou 4 places comme le menu Multijoueur (`brutus_menu_definir_places`, `brutus_menu_creer` : info « Coop à 3, carte Lugdunum »), l'invité rejoint, puis les joueurs 3 et 4 **arrivent pendant la partie** (resynchronisation d'arrivée). Un bot par joueur (graines 42 à 45). Le scénario des deux joueurs est gardé, avec en plus : coupure propre puis silencieuse du joueur 3, resynchronisation qu'il demande, **coupures simultanées** de l'invité et du joueur 3, **rechargement de la page du joueur 3** (moteur neuf, session reprise par son stockage, même numéro). Les cas complémentaires (présence, latence, chat, signal, conflit, route de Rome…) portent sur tous les joueurs. Critères en plus : empreintes finales identiques chez tous, chacun voit tous les joueurs connectés avec leur pseudo (Léa, Marcus, Julia, Quintus), vue de chacun connue de tous (cadre sur la mini-carte, `brutus_coop_test_presence`), « en attente de » vu pendant les coupures du joueur 3. Rapport : `build-reseau/rapport-memoire-coop3.txt`.

| Passe | Ticks | Durée réelle | Empreintes comparables | Divergences réelles | Comparaison finale |
|---|---|---|---|---|---|
| 3 joueurs, court | 87 700 | 68 s | 1 749 | 0 | identique chez les 3 |
| 4 joueurs, court | 62 380 | 71 s | 1 243 | 0 | identique chez les 4 |
| **3 joueurs, 225 000 ticks** | 288 215 | 130 s | 5 756 | 0 | identique chez les 3 |

Dans les trois passes : panne injectée détectée une fois et réparée, tous les événements et tous les critères cochés. Deux corrections du test seulement : un événement ne part plus tant que la panne injectée n'est pas détectée (une resynchronisation la réparait en silence), et l'hôte remet de l'argent (triche 0, commande synchronisée) avant les cas qui construisent, car trois bots ruinent la ville (−178 000 Dn sur une longue partie). Non-régression à 2 joueurs (Coop et Versus) : OK.

**Divergence intermittente, antérieure à cette mission** : une fois sur quatre passes courtes à **deux** joueurs le 23/11, une divergence réelle est apparue 50 ticks après le rechargement de la page de l'hôte, quand l'hôte (moteur neuf) et l'invité chargent la sauvegarde de l'invité (morceau `figure_grid`). Elle est détectée et réparée par la resynchronisation suivante. Ce chemin n'a pas changé dans cette mission (aucun code de simulation touché) ; les trois passes suivantes étaient OK. Piste : un état des personnages hors sauvegarde chez l'invité, comme ceux de l'audit (`--prechargement`). À reprendre.

**Pile du navigateur (corrigé le 23/11)** : Emscripten ne donne que 64 Ko de pile par défaut, alors que plusieurs fonctions d'Augustus mettaient plus de 100 Ko sur la pile (`grid_slice` et `int tmp[GRID_SIZE * GRID_SIZE]` dans `map/grid.c`, aperçu du pont, tremblement de terre : 210 Ko). Dans le navigateur, la pile débordait sur les variables globales du moteur, sans erreur : jeu figé en choisissant un pont (l'aperçu remettait 105 Ko à zéro), et corruptions plus discrètes ailleurs (les fonctions de `grid.c` servent pendant la simulation). Cela peut aussi expliquer des divergences propres au wasm, comme celle ci-dessus (à confirmer). Correction : ces tableaux sont statiques, et la pile wasm passe à 8 Mo avec `STACK_OVERFLOW_CHECK=1` (`moteur/CMakeLists.txt`). Pour repérer de nouveaux cas : compiler avec `-DCMAKE_C_FLAGS=-Wframe-larger-than=16384` (restent `zip_entry_fwrite`, inutilisé, et trois fonctions sous 30 Ko). Test : `--test-batiments` (chaque type du menu de construction survolé, cliqué, glissé en multijoueur ; `BRUTUS_TYPES=82,83` pour les ponts).

## Divergences trouvées à la relecture QA (M6b) : causes corrigées

Deux familles de divergence que la resynchronisation aurait cachées (le client recharge l'état de l'hôte à la première empreinte différente, et le symptôme disparaît). Elles sont corrigées **à la cause**, dans le moteur :

- **Menus « Charger », « Recommencer », « Quitter la mission »** : ils changent la ville d'un seul joueur sans commande (`game_file_load_saved_game`, `game_file_start_scenario_by_name`). En partie à deux ils sont refusés (`brutus_reseau_menu_refuse()` : `window/file_dialog.c`, `window/city.c`, `window/pause_menu.c`, `widget/top_menu.c`, commentés « Brutus III (M6b) »). Les deux seuls chemins restants (menu principal, choix de mission) appellent `brutus_reseau_ville_quittee()` : le client passe en phase `hors-ville` et n'avance plus (voir `docs/protocole.md`). Victoire et fin de mission : en solo, les ticks s'arrêtent dès qu'une fenêtre de fin remplace la ville ; en multijoueur le lockstep les impose, donc `city_victory_check` (`city/victory.c`) n'ouvre une fenêtre de fin (dialogue de victoire, vidéo, intermède, renvoi) que si ce joueur est dans la ville et n'attend pas sa commande « continuer à gouverner ». L'état partagé (`victory_message_shown`, `fired_message_shown`, message de renvoi) change au même tick chez tous ; seules les fenêtres sont locales. Avant, chaque tick rouvrait la vidéo de victoire et le jeu restait figé. On n'utilise pas `jeuEnCours` pour cela : il ne couvre que `WINDOW_CITY` à `WINDOW_TRADE_LEDGER` et figerait les deux joueurs dès l'ouverture de la fenêtre d'options.
- **Vitesse changée en local** : retour à la vitesse par défaut après la première invasion (`city/message.c`) et fenêtre d'options (`window/config.c`). Ignorés en réseau ; de plus le client remet la vitesse locale à la vitesse commune avant chaque groupe (`verifierVitesse`, compteur `vitessesCorrigees`).

**Règle** : en réseau, tout appel direct à `setting_set_game_speed`, `game_file_load_saved_game` ou `game_file_start_scenario_by_name` contourne le client et fait diverger. Toute nouvelle entrée de menu qui en appelle un doit être gardée.

**Détection** : le moteur écrit le détail de la dernière empreinte par morceau dans `/tmp/brutus-empreinte-detail.txt` (`empreinte.c`, lu par `moteur.detailEmpreinte()`). À la première divergence le client le journalise ; à 3 divergences en 10 minutes il affiche une alerte (`etat().alerte`). Le test exige zéro divergence avant la panne injectée, une détection, et une réparation dans une nouvelle époque.

**Cas complémentaires du test** (un critère chacun dans le rapport) : menus refusés, vitesse locale corrigée, invité hors ville, hôte hors ville (récupération de sa partie), chargement refusé chez l'invité (redemande une fois), envoi refusé par le relais (nouvel essai sans recharger seul).

**Non testé** : latence de plusieurs centaines de ms ; route de Rome coupée (pause déclenchée par la simulation) ; deux onglets avec le même jeton ; arrivée d'un joueur pendant une resynchronisation ou au milieu des morceaux de sauvegarde ; onglet masqué dans un vrai navigateur.

**Constantes** : TOUR par groupe de 5 ticks (5 divise 50, un jour de jeu), délai d'entrée D = 2 groupes, empreinte tous les 50 groupes (250 ticks, hôte seul), ping 20 s, mort 45 s, attente 10 s, réessai de sauvegarde 5 s, récupération hôte 60 s. Le test rapide les raccourcit ; `--production` les garde (passe d'au moins 20 minutes réelles).

## Divergences du Versus (chantier 1, 21/12/2026) : cause corrigée

Le fondateur et un ami ont joué en Versus : l'alerte de désynchronisation revenait sans cesse, la partie était injouable (la Coop allait presque bien). Le test réseau ne la voyait pas, car ses bots n'utilisent pas l'interface entre deux ticks comme un joueur.

**Garde-fou** : `outils/test-reseau-memoire.sh … --interface`. Entre deux pompes, chez chaque joueur, l'interface scriptée agit sur sa ville (conseillers, fiches de bâtiments, glisser de routes, démolition, survol de la ville par le fantôme de chaque type de bâtiment…) avec les commandes coupées. L'empreinte avant et après doit être la même (`brutus_reseau_interface_test`) ; sinon le rapport donne le morceau, les octets changés et le bâtiment touché (« ÉCRITURE HORS SIMULATION »). Le test vérifie aussi que l'empreinte ne dépend pas de la mémoire libre (`brutus_reseau_test_empreinte_stable`).

**Cause** : `map_has_road_access_warehouse` et `map_has_road_access_granary` (`map/road_access.c`) gardent l'accès à la route trouvé dans le bâtiment (`road_access_x/y`, relu par les charretiers). La fiche d'un entrepôt ou d'un grenier (`window/building_info.c`) et l'avertissement en posant un grenier les appellent aussi : le joueur qui ouvrait la fiche changeait sa partie seul, dès que l'accès gardé n'était plus celui que la fiche trouvait (route posée ou retirée depuis). En Versus on ouvre beaucoup de fiches de sa propre ville ; en Coop, plus rarement. Trouvé sur les cartes Collines et Marais (entrepôt, octets 60-61 de l'enregistrement).

**Correctif** : en multijoueur, hors simulation, ces fonctions ne font plus que répondre (`peut_garder_acces()`) ; la simulation (ticks, commandes, chargement) les garde comme avant ; le solo ne change pas. Test : `brutus_reseau_test_fiches_stockage` (accès périmé simulé, fiche ouverte, empreinte inchangée), critère « fiches d'entrepôts et de greniers » du test réseau.

**Deux autres causes**, trouvées ensuite par la validation longue (225 000 ticks et cinq cartes) :

- **Fantôme d'un bâtiment sur un mouton ou un zèbre** : `figure_animal_try_nudge_at` (appelé par `widget/city/building_ghost.c`) pousse l'animal au repos vers une case libre, chez le seul joueur qui survole. En multijoueur, hors simulation, l'animal ne bouge plus. Test : `brutus_reseau_test_troupeaux`.
- **Réparation selon le bâtiment choisi dans le menu** : la commande `reparer-confirme` posait le bâtiment réparé en vérifiant le terrain requis (roche, pré, eau, arbres) du type choisi par le joueur local (`building_construction_can_place_on_terrain` lit l'état du menu de construction). Une carrière choisie chez l'un faisait échouer chez lui la réparation d'un chantier de bois. La commande met maintenant l'outil « réparer » en main le temps de la réparation (comme en solo, où on confirme avec cet outil), puis remet l'état d'interface du joueur local. Test : `brutus_reseau_test_reparations` (même partie rechargée, même ruine, quatre types choisis : même empreinte), en fin de test réseau. Trouvé grâce aux états bruts gardés à chaque empreinte (`build-reseau/rapport-…-brut-<joueur>-<tick>.bin`) et aux journaux du bot.

- **Bouton « Réparer le bâtiment » de la fiche d'une ruine** : il appelait `building_repair_at` tout de suite, chez le seul joueur qui cliquait. Il envoie maintenant la commande `reparer-confirme` sur la case de la ruine (en solo, appliquée à l'image suivante). Test : `brutus_reseau_test_bouton_reparer` (clic hors simulation : la partie ne change pas). Trouvé par la relecture de la branche, comme le suivant.
- **Variante d'un bâtiment réparé** : tour, kiosque, colonne, mausolée, barrage et monnaie prennent leur variante dans la rotation locale (`building_rotation_get_rotation_with_limit`). En multijoueur, `reparer-confirme` remet la rotation par défaut le temps de la réparation (le solo garde celle du joueur). Le test des réparations change une ruine en ruine de colonne et essaie aussi une rotation locale non nulle.

- **Tourisme au changement de mois (défaut d'Augustus)** : `activate_monthly_tourism` (`city/finance.c`) comptait les lieux de spectacle dans un compteur statique jamais remis à zéro, ni sauvegardé : il cumulait tous les mois joués depuis le lancement du moteur. Une page rechargée (moteur neuf) décidait donc autrement quels théâtres et tavernes rapportent du tourisme, au premier changement de mois : divergence en Coop après le rechargement d'une page (l'état fautif : `tourism_disabled` et `tourism_income` d'un théâtre). En solo, tous les lieux finissaient désactivés au fil des mois. Le compteur repart de zéro à chaque mois. Test : `brutus_reseau_test_mois`, comparé entre le moteur du test (12 changements de mois) et un moteur neuf, en fin de test réseau. Trouvé grâce aux états bruts, gardés maintenant aussi en Coop.

**Règle** : une fonction de calcul appelée par une fenêtre ne doit rien écrire dans l'état de la partie. Et une commande ne doit rien lire de l'état d'interface du joueur local (type choisi, rotation, glisser en cours) : elle le met de côté (`building_construction_brutus_sauver` / `_restaurer`), comme `construire` et maintenant `reparer-confirme`. En multijoueur, une telle écriture n'est permise que dans `brutus_simulation_en_cours()`.

**Alerte** : le texte complet (« Vos parties se sont désynchronisées N fois en 10 minutes et ont été remises d'accord. C'est un défaut du jeu, pas de votre connexion… ») va dans la fenêtre Multijoueur ; l'avertissement dans la ville est court (≤ 50 caractères, la boîte fait 460 pixels) et n'est jamais coupé. Le journal du client part automatiquement au relais (rapport de partie, voir `docs/protocole.md`).

## Chantier 3 (22/12/2026) : petits correctifs

- **Options de jeu restées locales** : l'en-tête de partie ne partageait que les options dont le nom dans `augustus.ini` commence par `gameplay_`. Trois options de jeu d'Augustus ont un autre nom : `gp_ch_storage_requests_respect_maintain`, `gp_ch_housing_pre_merge_vacant_lots` et `always_be_able_to_destroy_bridges`. Chaque joueur gardait la sienne : destruction des ponts, fusion des lots de maisons et demandes des entrepôts pouvaient différer (divergence si les deux joueurs n'avaient pas les mêmes réglages). Elles sont partagées (`brutus_entete_cle_partagee`). **Règle** : toute option `CONFIG_GP_*` est partagée ; le test réseau lit l'énumération de `core/config.h` et le vérifie (critère « toutes les options de jeu (CONFIG_GP_*) sont celles de la partie »).
- **Moutons et zèbres qui bloquent la construction** : depuis le chantier 1, en multijoueur, le fantôme d'un bâtiment ne pousse plus l'animal au repos (il changeait la partie du seul joueur qui survole). La case restait donc bloquée jusqu'à ce que le troupeau reparte de lui-même. La commande `construire` pousse maintenant les animaux au repos de l'emprise, dans la simulation (même résultat chez tous) : le premier clic échoue comme avant, l'animal s'écarte, le clic suivant réussit. Le solo ne change pas. Test : `brutus_reseau_test_troupeaux_construction` (un mouton de la carte mis au repos sur une case dégagée ; critère « animal au repos sur un chantier »), vérifié sur les cartes Versus (Lugdunum n'a pas de troupeau : « non vérifié »).
- **Orientation de la vue pendant les réparations et démolitions** (point relevé au chantier 1) : analysé, pas de correctif. L'orientation fait partie de la simulation et ne change que par la commande `rotation-vue`, au même tick chez tous : la lire pendant `reparer-confirme` ou `demolir-confirme` est déterministe. Imposer l'orientation de l'envoyeur, comme `construire` le fait pour interpréter ses coordonnées, serait même faux pour une réparation : la carte est déjà dessinée dans l'orientation courante (`map/building_tiles.c`).

## Limites connues

- Navigateur réel : les variantes wasm testées tournent sous Node (même code, mêmes options, mais pas le fichier publié `SINGLE_FILE`). Le test réseau de M6b (deux moteurs wasm, client `web/lockstep.js`, relais en mémoire puis vrai relais en local) n'est pas un test à deux onglets dans un navigateur : voir « Test réseau (M6b) » plus bas.
- Natif ↔ wasm est identique sur les trois cartes, mais pas garanti dans tous les cas (`log10` et `pow` de libm différentes). Non bloquant : les deux joueurs utilisent le wasm.
- **État hors sauvegarde** : six cas trouvés et remis à zéro au chargement. D'autres variables statiques de la simulation peuvent exister ; le test hôte / invité ne les voit que si elles changent la partie sur ces trois cartes. À chaque nouvelle fonction du moteur, vérifier qu'un état qui change la partie est soit sauvegardé, soit remis dans `brutus_partie_chargee()`.
- Partie rechargée ≠ partie continue (voir plus haut) : sans conséquence si tout le monde recharge. Une sauvegarde automatique ne doit donc pas servir de point de resynchronisation sans être rechargée par tous.
- Vitesse et pause sont partagées par le lockstep depuis M6b (messages VITESSE, voir `docs/protocole.md`). En multijoueur, `game_run()` ignore la vitesse et la pause locales. Une pause déclenchée par la simulation elle-même (route de Rome coupée) est essayée par le test réseau (cas 8) : seule la pause partagée compte, la partie continue.
- Multijoueur : quelques valeurs des conseillers (explications des notes, cause de l'absence d'immigration, demandes culturelles, estimation des impôts, stocks des entrepôts) ne sont plus recalculées à l'ouverture : elles ne bougent que quand la simulation les recalcule (certaines jamais). L'annonce « marchandises prêtes » de César n'arrive qu'au contrôle mensuel. L'aperçu des parcours est coupé. À reprendre en M7 (Coop) si gênant.
- Les aperçus sont retirés et remis à chaque passage dans la simulation : en multijoueur, pendant un glisser, l'aperçu est recalculé à chaque image où des ticks passent.
- `brutus_resynchroniser` abandonne le glisser en cours du joueur local.
- Le bot n'exerce que la validation de `depot-ordre`, `monument-*`, `monnaie-conversion`, `production-reserve`, `dock-route`, `barrage-permission`, `caserne-*`, `jeux`, `legions-bataille`, `victoire-continuer` (voir `docs/commandes.md`). Les chemins de l'interface vers ces commandes n'ont pas été testés à la main.
- Solo : le chemin de l'interface (clic → commande → pose, sauvegarde et rechargement) a été testé à la main par le fondateur dans le navigateur et fonctionne. Les tests automatiques, eux, passent par le journal et l'interface scriptée. Les chemins de l'interface propres au multijoueur (fenêtre « Multijoueur ») n'ont pas été essayés dans un navigateur à deux onglets (le test réseau les passe par l'interface scriptée ; voir `docs/audit-2026-12.md`).
- Effets durables des triches : dans l'en-tête de partie (pas dans le format d'Augustus) : une sauvegarde Brutus III les garde, une sauvegarde d'Augustus les remet à zéro.
- Ouvrir la fenêtre d'un dépôt ne remet plus son ordre en état (ressource par défaut, source ou destination invalides) : c'est fait par la commande `depot-ordre` suivante. La simulation ignore déjà un stockage inactif.
- Messages : le numéro de séquence est sauvegardé sur 16 bits ; après 32 767 messages, l'ordre du tableau pourrait différer entre une partie continue et une partie rechargée (sans effet si tout le monde recharge).
