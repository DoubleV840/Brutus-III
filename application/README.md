# Brutus III pour ordinateur (Electron)

L'application pour Mac et Windows (chantier 4). Elle ouvre **la même page que le site** (`build-web/augustus.html`,
copiée dans `genere/page/`), à l'adresse `brutus://jeu/`, et lui donne ce qu'une page ne peut pas avoir :

- le **dossier Caesar III de l'ordinateur**, lu directement (`brutus://jeu/jeu/…`), choisi une fois et retenu dans
  `reglages.json` ; rien n'est copié ni envoyé ;
- un dossier à elle pour ce que le moteur écrit (sauvegardes, réglages, cartes) : `donnees/` ;
- le multijoueur **« En local »** : le relais de l'hôte tourne dans son application, les autres trouvent la partie
  toute seule sur le réseau, ou avec le code court.

Sur le site, rien ne change : la page ne fait tout cela que si elle trouve `window.brutusApp` (posé par
`src/preload.cjs`). Mode d'emploi pour les joueurs : `docs/mode-emploi-en-local.md`.

## Fichiers

| Fichier | Rôle |
| --- | --- |
| `src/principal.js` | processus principal : fenêtre, protocole `brutus://jeu`, dossier du jeu, IPC, menu Mac, avis de version |
| `src/preload.cjs` | `window.brutusApp` pour la page (rien d'autre de l'ordinateur) |
| `src/dossier-jeu.js` | trouver `C3.sg2` dans le dossier montré (3 niveaux, 8 dans un `.app`), lister, chemins sûrs |
| `src/donnees.js` | sauvegardes écrites d'un coup (fichier caché puis renommage) |
| `src/relais/` | **le code du relais Cloudflare** (`serveur-multi/src`, copié dans `genere/`) sur une imitation du runtime |
| `src/reseau/decouverte.js` | annonces UDP de l'hôte (multidiffusion + diffusion), écoute des autres |
| `src/reseau/code-local.js` | code court de 6 caractères = adresse de l'hôte + port |
| `src/mise-a-jour.js` | avis de nouvelle version (releases GitHub `application-vX.Y.Z`) |
| `src/rapports-differes.js` | rapports des parties « En local », envoyés au relais en ligne quand internet revient |
| `web/application.js` (à la racine du dépôt) | la partie de la page propre à l'application, insérée par CMake |

## Construire, tester, lancer

```bash
bash outils/build-web.sh                     # à la racine : la page (après chaque changement du moteur ou de web/)
cd application
npm ci && node node_modules/electron/install.js   # une fois (npm 11 ne lance pas le script d'installation d'Electron)
npm test                                     # relais local, code court, découverte (ouvre des ports UDP), dossier, données
npm run test:sans-port                       # la même chose sans ouvrir de port
npm run demarrer                             # lance l'application (genere/ refait à chaque fois)
node outils/essai-bout-en-bout.mjs           # deux instances, partie « En local » trouvée puis par code (ouvre des ports)
cd ../serveur-multi && npm run test:application  # la suite de tests du relais, jouée contre le relais local
```

`--profil=<nom>` lance l'application avec un dossier de données à part (deux instances sur le même ordinateur).
`BRUTUS_JOURNAL=1` écrit dans la sortie ce que fait « En local » (annonces, recherche, parties trouvées).

## Emballer

```bash
npm run emballer:mac    # dist/Brutus-III-<version>-mac-arm64.zip (signature ad hoc, pas de notarisation)
npm run emballer:win    # dist/Brutus-III-<version>-win-x64.exe (installateur NSIS, non signé) ; marche depuis un Mac
```

Les deux finissent par `outils/verifier-paquet.mjs` : refus si `dist/`, un `app.asar` ou un `.zip` contient un
fichier de Caesar III, ou si un `app.asar` contient autre chose que du code et la page ; puis le garde-fou de
publication du site sur la page embarquée. **Ne jamais publier un paquet sans ce contrôle vert.**

Essayer le paquet Mac construit :
`BRUTUS_EXECUTABLE="dist/mac-arm64/Brutus III.app/Contents/MacOS/Brutus III" node outils/essai-bout-en-bout.mjs`.

## Publier une version (fondateur)

1. Monter `version` dans `package.json`, emballer les deux paquets.
2. Sur GitHub, créer une **release** nommée par l'étiquette `application-vX.Y.Z` (exemple : `application-v0.2.0`),
   y joindre le `.zip` et le `.exe`. Les applications déjà installées affichent alors le bandeau « Nouvelle
   version » avec un lien vers cette page.
3. Le relais en ligne doit accepter l'origine `brutus://jeu` (déjà dans `serveur-multi/src/protocole.js`) : le
   redéployer une fois (`cd serveur-multi && npx wrangler deploy`) pour que « En ligne » marche depuis l'application.

## Limites connues

- Pas de signature payante : avertissements au premier lancement (voir le mode d'emploi).
- Mac Apple Silicon seulement (`arm64`) ; ajouter `x64` dans `build.mac.target` pour les Mac Intel.
- Si l'application de l'hôte est fermée, la partie « En local » s'arrête (son relais part avec elle).
- La vérification de version entre joueurs (chantier 3) n'est pas faite ici ; l'endroit prévu pour l'afficher est
  le texte d'erreur de la fenêtre Multijoueur, avec « mets l'application à jour » quand `appli` existe.
