# Multijoueur fiable, tolérant et clair : conception (21/12/2026)

## Pourquoi

Première vraie partie du fondateur avec un ami, à distance. Le fondateur était l'hôte sur un bon Wi-Fi. L'ami avait un Wi-Fi moyen mais correct : il suffit pour jouer à Valorant.

- **Coop** : jouable, quelques soucis.
- **Versus** : injouable. L'alerte « Les deux parties divergent à répétition… ouvrez la console du navigateur… » s'affichait sans arrêt, et elle était coupée à l'écran.

Ce que veut le fondateur :

1. Un audit complet du fonctionnement de Brutus III.
2. Un multijoueur qui marche au mieux sans forcément avoir la meilleure connexion.
3. Une ergonomie du multijoueur idéale à utiliser et à comprendre. Il n'a pas de plainte précise : à la fin de l'audit, il attend des propositions d'améliorations « sympas ».

Il a validé l'ordre des chantiers et l'approche réseau, et laisse le reste à mon jugement (« fais au mieux »).

Le 22/12/2026, après le chantier 1, il ajoute :

4. Une **connexion directe** entre les joueurs quand c'est possible, en particulier sur le même Wi-Fi (chantier 2).
5. Un **multijoueur « En local »**, sans internet, avec une mise en place simple : rien à taper, une méthode à suivre, et pas de lien compliqué à partager (chantier 4).
6. Ne plus avoir à **réimporter le jeu**, et jouer **depuis son ordinateur plutôt que depuis un navigateur** : une application pour ordinateur (chantier 4).

## Buts, non-buts, anti-buts

**Buts**
- Une partie Versus à deux, à distance, de 30 minutes ou plus, sans aucune divergence.
- Un jeu fluide (sans à-coups visibles) jusqu'à environ 250 ms d'aller-retour et un peu de gigue. Au-delà, il doit rester jouable, avec un clic simplement plus lent à s'appliquer.
- Une coupure réseau détectée et réparée vite, avec des messages clairs.
- Après une partie qui s'est mal passée, un rapport récupérable sans que le joueur ait à ouvrir la console.
- Un rapport d'audit écrit : problèmes classés par gravité, puis améliorations ergonomiques proposées. Le fondateur choisit ensuite ce qu'on fait.

**Non-buts**
- Retour en arrière (« rollback ») ou prédiction : écartés, trop gros et peu utiles pour un jeu de gestion.
- Versus à 3 ou 4 joueurs, nouvelles cartes.
- Version native en C du multijoueur : l'application pour ordinateur (chantier 4) reprend la page telle quelle.
- Jouer sans aucun lien entre les ordinateurs (ni réseau ni câble) : impossible entre Mac et Windows ; la technique d'AirDrop (Mac seulement) est écartée.
- Les améliorations ergonomiques elles-mêmes : seulement proposées dans le rapport, sauf les messages cassés ou incompréhensibles, réparés au chantier 1 ou 2.

**Anti-buts** (échec même si « ça marche »)
- Un correctif qui masque les divergences, par exemple en relevant le seuil de l'alerte ou en resynchronisant plus vite, sans trouver leur cause.
- Une optimisation réseau qui crée de nouvelles divergences : le déterminisme passe avant la fluidité.
- Casser le solo, la Coop ou les sauvegardes existantes.
- Pousser ou fusionner sans l'accord du fondateur (règle 6 de PLAN.md).

## Contraintes

- Architecture existante : lockstep par groupes de 5 ticks (`web/lockstep.js`) ; relais Cloudflare sans logique de jeu (`serveur-multi/`) ; moteur C en wasm (`moteur/src/multijoueur/`).
- Le relais en ligne se déploie à la main (`npx wrangler deploy`, compte du fondateur). Toute modification du serveur doit rester compatible avec les clients en cours de partie, ou bien changer `version` proprement (refus 4000).
- Offre gratuite de Cloudflare : surveiller le nombre de messages et de réveils des Durable Objects.
- Tests existants à garder verts : `npm test` du relais, `outils/test-reseau-memoire.sh` (Coop 2/3/4, `--versus`), test de la page (CI), rejouages.
- Le bac à sable des agents n'ouvre pas de port : les tests avec le vrai relais tournent hors bac à sable.

## Approches considérées (chantier 2, réseau)

| | Approche | Ce qu'elle coûte | Décision |
|---|---|---|---|
| A | **Délai d'entrée adaptatif + réserve contre la gigue** : chaque client règle son avance d'après la latence mesurée | Un clic s'applique un peu plus tard sur une mauvaise connexion | **Retenue** |
| B | Rollback : jouer sans attendre et rejouer en cas d'ordre tardif | Sauvegarder et rejouer la ville plusieurs fois par seconde : énorme, risqué | Écartée |
| C | Délai fixe, réparer seulement les coupures | Les à-coups restent dès que l'aller-retour dépasse 160 ms | Prise en complément de A (ses réparations) |

Choix validé par le fondateur : **A + les réparations de C**.

## Chantier 1 : Versus sans divergence (bloquant)

**Piste principale** (à confirmer, pas encore prouvée).

- En Versus, hors simulation, la ville active est la ville vue (`brutus_versus_sortir_simulation` → `brutus_ville_activer(etat.vue)`). C'est la ville 0 chez l'hôte et la ville 1 chez l'invité.
- Tout code d'interface qui écrit dans l'état de la ville entre deux ticks écrit donc dans une ville différente chez chacun. Ça vaut pour les fenêtres de conseillers, les fiches de bâtiments, les calques, les aperçus de construction, `building_menu_update`, les avertissements, etc.
- Les bots du test `--versus` ne passent que par des commandes, jamais par ces fenêtres : le test ne peut pas le voir.

**Méthode** : débogage systématique, la cause d'abord.

1. Reproduire. Étendre le test réseau en mémoire (`--versus`) pour que chaque joueur fasse aussi ce que fait un humain entre les ticks : ouvrir les conseillers, les fiches de bâtiments, les calques, la vue de l'autre ville si elle existe, des aperçus de construction. On s'appuie sur l'interface scriptée du rejouage, déjà utilisée par les tests.
2. Lire le détail par morceau de l'empreinte (`brutus-empreinte-detail.txt`) pour trouver le champ qui diverge, puis remonter à l'écriture fautive.
3. Corriger à la source. Soit l'interface ne doit plus écrire dans l'état de la simulation, soit elle doit l'écrire de la même façon chez tous. Ajouter un garde-fou en mode test : une écriture dans l'état de simulation hors simulation, en multijoueur, est signalée.
4. Chercher aussi les autres causes possibles propres au Versus : combat, victoire, récap, messages par ville, demandes de César, ville commune pendant la simulation. Le test doit tourner longtemps (≥ 225 000 ticks) à 0 divergence.

**Messages**
- L'alerte de divergence est réécrite pour un joueur : courte, en entier à l'écran, sans « ouvrez la console ». Elle dit ce qui se passe et que le rapport est envoyé tout seul (voir rapport de partie).
- Vérifier aussi la largeur de tous les messages du multijoueur dans la page et dans le jeu : aucun texte coupé.

**Rapport de partie** (pour comprendre les vraies parties ; envoi sur Cloudflare validé par le fondateur le 21/12/2026)
- Le client garde en mémoire un journal circulaire : les dernières lignes de `journal`, les latences, les divergences avec leur détail par morceau, la version du jeu.
- Il l'envoie au relais dans ces cas : une divergence, une alerte, une récupération abandonnée, ou un bouton « Signaler un problème » ajouté sur la page.
- Le relais le range dans un espace de stockage Cloudflare KV (nouveau `kv_namespaces`), avec une expiration à 30 jours, une taille plafonnée (64 Ko) et au plus quelques rapports par salon.
- Je les lis avec `npx wrangler kv`. Aucune donnée personnelle hors pseudos et code de salon.
- Déploiement du relais par le fondateur (ou par moi, avec son accord).

## Chantier 2 : tolérance aux connexions moyennes

**Délai d'entrée adaptatif**
- Aujourd'hui, `delai` (D) est fixe à 2 groupes.
- Chaque client choisit sa propre avance, sans accord avec les autres : un groupe ne se joue que quand tous les `TOUR` sont arrivés, donc le déterminisme ne dépend pas de D.
- Avance visée : D = ceil((latence vers le relais + marge de gigue) / durée d'un groupe à la vitesse commune), bornée entre 2 et un maximum (environ 8 groupes à 100 %, à régler).
- Mesure : la latence vers le relais vient du `ping`/`pong` du relais, rendu plus fréquent, ou des échos de nos propres `TOUR` (dest 0xFF). Le PING entre joueurs (`latenceMs`, M7) existe déjà et peut servir.
- Pour augmenter D, on envoie tout de suite les `TOUR` vides intermédiaires. Pour le baisser, on attend simplement, sans renvoyer de `TOUR` déjà parti. Les changements sont lissés (hausse rapide, baisse lente) pour éviter les oscillations.
- La règle « `TOUR` reçu avec k ≥ prochain + 2D + 1 ignoré » passe sur la borne maximale de D, la même chez tous, sinon un client à grand D verrait ses tours jetés.

**Cadence souple au lieu d'arrêts nets**
- Quand la réserve de groupes complets baisse, le client joue les ticks un peu plus lentement, au plus environ 20 %, au lieu de se figer d'un coup. Il rattrape doucement quand la réserve remonte.
- C'est du local et de l'affichage : la simulation reste identique.

**Coupures**
- `ping` plus fréquent, par exemple 5 s, et connexion jugée morte plus tôt, vers 12 à 15 s au lieu de 45 s. Valeurs à régler en surveillant le coût sur le Durable Object (le `pong` est servi sans réveiller le salon).
- « En attente de … » affiché plus tôt et plus clairement : nom du joueur, depuis combien de temps, ce qui se passe (« reconnexion… »).
- Reconnexion immédiate quand le navigateur revient en ligne (événement `online`) ou que l'onglet redevient visible.

**Resynchronisation plus légère**
- La sauvegarde est compressée (gzip par `CompressionStream`, disponible dans les navigateurs et dans Node) avant l'envoi en morceaux, et le préfixe BR3S passe en version 2.
- Mesurer le gain sur des sauvegardes Versus réelles. Si le gain est faible, documenter et ne pas compliquer.

**Connexion directe entre joueurs (ajout du 22/12/2026)**
- Les joueurs se connectent directement de navigateur à navigateur (WebRTC, canal de données) quand le réseau le permet. Sur le même Wi-Fi, c'est presque toujours le cas, et les échanges passent par la box, sans Cloudflare.
- Le relais sert à se présenter : il transmet l'offre, la réponse et les candidats de connexion entre joueurs du même salon. C'est une évolution du relais, donc un redéploiement par le fondateur.
- Le lockstep ne change pas de nature : mêmes messages, même ordre, mêmes contrôles. Seul le transport change. Si le canal direct n'existe pas, tombe ou s'il est plus lent, les messages repassent par le relais sans couper la partie, ni désynchroniser.
- Le salon reste sur le relais (présence, code, arrivée et départ des joueurs, lobby) : la connexion directe ne remplace que le flux de la partie.
- Pour internet, un serveur STUN public sert à découvrir l'adresse vue de l'extérieur. Pas de serveur TURN : si la connexion directe échoue, le relais existant joue ce rôle.
- La page indique discrètement le chemin utilisé (« direct » ou « par le relais ») dans la fenêtre Multijoueur et dans le rapport de partie.

**Mesure et validation**
- Le relais en mémoire des tests reçoit un simulateur de réseau : latence (par exemple 50, 150, 300 ms), gigue, coupures courtes.
- Critères : zéro divergence ; à 150 ms ± 50 ms, aucune attente visible (proportion de ticks bloqués sous un seuil à fixer) ; à 300 ms, partie qui avance sans « en attente » hors coupure.
- Un test avec le vrai relais en ligne termine le chantier.

## Chantier 3 : audit complet et ergonomie

- **Vérification de version** entre les joueurs, avant le lancement de la partie : si les versions diffèrent, un message clair dit qui doit mettre à jour (« ton ami a une version plus récente : rechargez la page » ; dans l'application : « mettez l'application à jour »). Indispensable avant le chantier 4, où l'application et le site peuvent ne pas être à la même version.
- **Points reportés du chantier 1** : protection du relais contre les abus (`/rapport` : origine, salon, quota, erreurs du stockage, taille du corps), `Vary: Origin`, texte de la fenêtre Multijoueur qui peut passer sous les boutons, commentaire mal placé dans `menu.c`, moutons et zèbres qui bloquent la construction en multijoueur, scénario déterministe pour la route de Rome, options de jeu (`CONFIG_GP_*`) lues pendant la construction, orientation de la vue lue lors des réparations et démolitions.

- **Relecture de tout le parcours** : page d'accueil, création et arrivée dans le salon, lobby « Prêt », menu Multijoueur (Coop/Versus/Campagne), partie, messages et avis, chat, vue des autres, fin de partie, récap, retour dans la partie, rechargement de page, plein écran, mobile si pertinent. Plus le relais (sécurité, limites, coûts, débit) et le moteur (état hors sauvegarde, débordements).
- **Méthode** : lecture du code, essais dans un vrai navigateur (Playwright, deux onglets sur le relais local puis en ligne), relecture des documents existants (« Limites connues », « Laissé aux missions suivantes »).
- **Livrable** : `docs/audit-2026-12.md`, publié aussi en page privée (artefact) pour être lu facilement.
  - Problèmes classés par gravité (bloquant, gênant, mineur), avec preuve et correctif proposé.
  - Améliorations ergonomiques proposées, chacune avec son intérêt et sa taille.
- Les correctifs bloquants trouvés dans les chantiers 1 et 2 sont faits ; le reste attend le choix du fondateur.

## Chantier 4 : Brutus III pour ordinateur et multijoueur « En local » (ajout du 22/12/2026)

**L'application**
- Une application pour Mac (`.app`) et Windows (`.exe`), ouverte d'un double-clic, avec son icône, sans navigateur visible. Elle embarque la page du jeu telle quelle (Electron), donc solo, Coop, Versus et campagnes fonctionnent comme sur le site.
- Le jeu est lu **directement dans le dossier Caesar III** de l'ordinateur, montré une seule fois au premier lancement puis mémorisé. Plus d'import ni de fichiers stockés dans un navigateur.
- Elle joue « En ligne » sur le même relais que le site, avec des joueurs du site ou de l'application, à version égale (chantier 3). Le relais en ligne accepte donc aussi l'origine de l'application (redéploiement par le fondateur).
- Elle prévient quand une nouvelle version est publiée et dit où la télécharger.
- Pas de signature payante : au premier lancement, le Mac affiche « développeur non identifié » (clic droit puis Ouvrir) et Windows un avertissement SmartScreen. Le mode d'emploi le montre.

**Le mode « En local »**
- Dans le menu « Multijoueur », deux choix : **« En ligne »** (site et application) et **« En local »** (application seulement). Le nom « En local » a été choisi par le fondateur : plus clair que « Sans internet », car un Wi-Fi, même mauvais, entre en compte.
- L'application de l'hôte fait tourner le relais elle-même, sur le réseau de la maison. Ce relais local se comporte comme celui de Cloudflare et passe les mêmes tests.
- **Rien à partager** : les applications des autres joueurs trouvent la partie toute seules (annonce sur le réseau local) et affichent « Partie de <pseudo>, sur ce réseau ». Un code court sert de secours si la détection est bloquée par la box.
- Liens possibles, du plus simple au plus débrouillard : le Wi-Fi de la box (même sans internet), le partage de connexion d'un téléphone, un câble réseau entre les deux ordinateurs.
- **Chaque joueur utilise son propre exemplaire de Caesar III** : l'application de l'hôte ne transmet jamais les fichiers du jeu aux autres (règle 1 de PLAN.md).
- Les rapports de partie, sans internet, sont rangés dans un dossier de l'hôte et envoyés plus tard si possible.

**Le mode d'emploi**
- Une page : installer l'application, montrer son dossier Caesar III, choisir « En local », cliquer sur la partie de l'hôte. Les liens réseau y sont présentés en commençant par le partage de connexion du téléphone. Aucune commande à taper.

**Approches considérées (chantier 4)**

| | Approche | Ce qu'elle coûte | Décision |
|---|---|---|---|
| A | **Application Electron** : la page, Node (relais local, lecture du dossier, annonce sur le réseau) dans une seule application | Environ 120 Mo, avertissement au premier lancement | **Retenue** |
| B | Petit programme chez l'hôte qui sert la page en `http://192.168.…` | Réimport du jeu dans chaque navigateur, adresse qui change, page sans cadenas, programme à lancer à côté | Écartée |
| C | Version native en C (SDL) | Tout le multijoueur en JS à récrire en C | Écartée |

## Organisation

- Une branche par chantier, partant de `main` : `versus-divergences` (fusionné le 22/12/2026), `reseau-tolerant`, `audit-multijoueur` pour le rapport, puis `application-ordinateur`.
- Point d'étape au fondateur à la fin de chaque chantier ; fusion sur `main` et `push` seulement avec son accord.
- Le relais n'est redéployé qu'avec son accord.

## Décisions prises après relecture (mes choix, à vérifier par le fondateur)

- **Partie ratée** : aucune trace fournie (console, détail d’empreinte). Le chantier 1 commence par reproduire le bug avec un test.

- **Ordre** : les chantiers se suivent. `reseau-tolerant` part de `versus-divergences`, pas de `main`, pour que le critère « zéro divergence » du chantier 2 ne soit pas faussé par le bug du chantier 1.
- **Profondeur du correctif Versus** : on corrige à la source, même si c'est un changement profond du moteur (par exemple ne plus laisser l'interface écrire dans la ville active hors simulation), tant que les tests le couvrent. Si le correctif dépasse quelques jours, on fait un point avec le fondateur avant.
- **Latences visées** : ce sont les allers-retours **d'un joueur vers le relais**. Le chemin joueur → joueur en compte deux. Le simulateur de réseau des tests règle chaque lien séparément ; « 150 ms » veut dire 150 ms pour chaque joueur.
- **Grandes vitesses** : la borne de D s'exprime en millisecondes de jeu (environ 600 ms), pas en groupes. À 500 %, D monte donc en groupes. La vitesse n'est pas plafonnée. La fenêtre d'acceptation des `TOUR` suit cette même borne, la même chez tous.
- **Compatibilité** : la compression (BR3S v2) et la nouvelle fenêtre des `TOUR` font passer `VERSION_PROTOCOLE` de 1 à 2. Page et relais se déploient ensemble. Les parties en cours à ce moment sont coupées une fois, avec le message « version » déjà prévu, à rendre clair : « Une nouvelle version du jeu est en ligne : rechargez la page ».
- **Blocages trouvés pendant l'audit** (chantier 3) : petits correctifs faits tout de suite (sécurité du relais, plantages) ; les gros sont seulement décrits dans le rapport.
- **Ordre après le chantier 1** (22/12/2026) : `reseau-tolerant` part de `main`, puisque `versus-divergences` y est fusionné. Le chantier 4 vient après le chantier 3, parce qu'il a besoin de la vérification de version.
- **Connexion directe dans le chantier 2** plutôt qu'à part : elle touche le même transport que le délai adaptatif, et ses tests utilisent le même simulateur de réseau.

## Laissé au constructeur

- Les valeurs exactes : bornes de D, marge de gigue, fréquence du `ping`, seuil de cadence souple, taille du journal.
- Comment rendre le test « humain » (interface scriptée existante ou nouvelles actions de rejouage).
- La forme du garde-fou contre les écritures hors simulation.
- La présentation exacte des nouveaux messages, en restant court, en français et sans jargon.
- Le serveur STUN public utilisé pour la connexion directe.
- La technique d'annonce sur le réseau local (mDNS ou diffusion UDP) et l'emballage de l'application.
