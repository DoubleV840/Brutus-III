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

## Buts, non-buts, anti-buts

**Buts**
- Une partie Versus à deux, à distance, de 30 minutes ou plus, sans aucune divergence.
- Un jeu fluide (sans à-coups visibles) jusqu'à environ 250 ms d'aller-retour et un peu de gigue. Au-delà, il doit rester jouable, avec un clic simplement plus lent à s'appliquer.
- Une coupure réseau détectée et réparée vite, avec des messages clairs.
- Après une partie qui s'est mal passée, un rapport récupérable sans que le joueur ait à ouvrir la console.
- Un rapport d'audit écrit : problèmes classés par gravité, puis améliorations ergonomiques proposées. Le fondateur choisit ensuite ce qu'on fait.

**Non-buts**
- Retour en arrière (« rollback ») ou prédiction : écartés, trop gros et peu utiles pour un jeu de gestion.
- Versus à 3 ou 4 joueurs, nouvelles cartes, version native.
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

**Mesure et validation**
- Le relais en mémoire des tests reçoit un simulateur de réseau : latence (par exemple 50, 150, 300 ms), gigue, coupures courtes.
- Critères : zéro divergence ; à 150 ms ± 50 ms, aucune attente visible (proportion de ticks bloqués sous un seuil à fixer) ; à 300 ms, partie qui avance sans « en attente » hors coupure.
- Un test avec le vrai relais en ligne termine le chantier.

## Chantier 3 : audit complet et ergonomie

- **Relecture de tout le parcours** : page d'accueil, création et arrivée dans le salon, lobby « Prêt », menu Multijoueur (Coop/Versus/Campagne), partie, messages et avis, chat, vue des autres, fin de partie, récap, retour dans la partie, rechargement de page, plein écran, mobile si pertinent. Plus le relais (sécurité, limites, coûts, débit) et le moteur (état hors sauvegarde, débordements).
- **Méthode** : lecture du code, essais dans un vrai navigateur (Playwright, deux onglets sur le relais local puis en ligne), relecture des documents existants (« Limites connues », « Laissé aux missions suivantes »).
- **Livrable** : `docs/audit-2026-12.md`, publié aussi en page privée (artefact) pour être lu facilement.
  - Problèmes classés par gravité (bloquant, gênant, mineur), avec preuve et correctif proposé.
  - Améliorations ergonomiques proposées, chacune avec son intérêt et sa taille.
- Les correctifs bloquants trouvés dans les chantiers 1 et 2 sont faits ; le reste attend le choix du fondateur.

## Organisation

- Une branche par chantier, partant de `main` : `versus-divergences`, `reseau-tolerant`, puis `audit-multijoueur` pour le rapport (cette branche porte aussi ce document).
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

## Laissé au constructeur

- Les valeurs exactes : bornes de D, marge de gigue, fréquence du `ping`, seuil de cadence souple, taille du journal.
- Comment rendre le test « humain » (interface scriptée existante ou nouvelles actions de rejouage).
- La forme du garde-fou contre les écritures hors simulation.
- La présentation exacte des nouveaux messages, en restant court, en français et sans jargon.
