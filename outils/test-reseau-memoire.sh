#!/bin/bash
# Brutus III : test du client réseau SANS PORT (M6b) : deux instances wasm du moteur dans Node,
# reliées par un relais en mémoire qui reprend le protocole (docs/protocole.md), avec coupures
# simulées. Aucune connexion réseau, aucun port.
#
#   bash outils/test-reseau-memoire.sh [ticks] [carte] [--production]
#
# Défauts : 225000 ticks (= 30 minutes de jeu à 200 %, 8 ms par tick), carte Lugdunum.
# Option « court » à la place des ticks : un essai de 6000 ticks (quelques secondes).
# --production : constantes de PRODUCTION de web/lockstep.js (empreinte tous les 50 groupes, ping 20 s,
# coupure silencieuse à 45 s, attente 10 s) et cadence réelle du jeu (BRUTUS_VITESSE, 500 % par défaut),
# au lieu des constantes accélérées. Rapport : build-reseau/rapport-memoire-production.txt.
# Sorties : 0 = OK, 1 = échec, 3 = test sauté (jeu absent).
#
# 1. compile la variante wasm pour Node (build-reseau-wasm/, option CMake BRUTUS_RESEAU_NODE) ;
# 2. crée la sauvegarde de départ avec le moteur natif (build-natif) si besoin ;
# 3. lance outils/test-reseau-memoire.mjs et écrit le rapport dans build-reseau/rapport-memoire.txt.
# Sans les fichiers du jeu (jeu-original/app/jeu1), le test est sauté (code 0).
#
# Avec la variable BRUTUS_RELAIS (ex. ws://127.0.0.1:8787), le même scénario passe par un VRAI relais
# (wrangler dev) et la cadence réelle du jeu : c'est ce que lance outils/test-reseau-30min.sh.
# BRUTUS_VITESSE (500 par défaut) : vitesse du jeu dans ce mode (200 % = 8 ms par tick).
#
# --versus (M12) : l'hôte crée la partie en Versus (comme le menu Multijoueur : combat activé, durée de 70 % des
# ticks), sur « Brutus - Deux rives » par défaut, avec un bot par ville ; vérifie en plus que chacun joue sa ville
# et que la fin de partie et le récap sont les mêmes chez les deux. Rapport : rapport-memoire-versus.txt.
#
# --joueurs=3 ou --joueurs=4 (Coop jusqu'à 4) : l'hôte crée un salon Coop de 3 ou 4 places par le menu, les joueurs
# 3 et 4 arrivent pendant la partie, avec un bot chacun ; le scénario ajoute les coupures du joueur 3 (propre,
# silencieuse, simultanée avec l'invité), une resynchronisation qu'il demande et le rechargement de sa page ;
# chacun doit voir tous les pseudos, la vue et les signaux des autres. Rapport : rapport-memoire-coop3.txt.
set -euo pipefail

RACINE="$(cd "$(dirname "$0")/.." && pwd)"
cd "$RACINE"

PRODUCTION=""
VERSUS=""
INTERFACE=""
RESEAU_DIRECT="" # chantier 2 : --reseau=MOY:GIGUE et --direct, passés tels quels au test
JOUEURS=2
POSITIONNELS=()
for ARG in "$@"; do
  if [[ "$ARG" =~ ^--joueurs=([2-4])$ ]]; then
    JOUEURS="${BASH_REMATCH[1]}"
  elif [ "$ARG" = "--production" ]; then
    PRODUCTION="--constantes-production"
  elif [ "$ARG" = "--versus" ]; then
    VERSUS="--versus"
  elif [ "$ARG" = "--interface" ]; then
    INTERFACE="--interface"
  elif [[ "$ARG" =~ ^--reseau=[0-9]+(:[0-9]+)?$ ]] || [ "$ARG" = "--direct" ]; then
    RESEAU_DIRECT="$RESEAU_DIRECT $ARG"
  else
    POSITIONNELS+=("$ARG")
  fi
done
TICKS="${POSITIONNELS[0]:-225000}"
if [ "$TICKS" = "court" ]; then
  TICKS=6000
fi
CARTE_DEFAUT=Lugdunum
[ -z "$VERSUS" ] || CARTE_DEFAUT="Brutus - Deux rives"
CARTE="${POSITIONNELS[1]:-$CARTE_DEFAUT}"
JEU="$RACINE/jeu-original/app/jeu1"
# Chantier 3 : chemin réel (un worktree relie jeu-original par un lien symbolique, que le montage NODEFS du wasm
# ne suit pas : le moteur ne trouvait pas les fichiers du jeu).
[ -d "$JEU" ] && JEU="$(cd "$JEU" && pwd -P)"
BUILD="$RACINE/build-reseau-wasm"
SORTIE="$RACINE/build-reseau"
export EM_CACHE="$RACINE/.emcache"
RELAIS="${BRUTUS_RELAIS:-}"
VITESSE="${BRUTUS_VITESSE:-500}"
RAPPORT_FICHIER="$SORTIE/rapport-memoire.txt"
EXTRA="$PRODUCTION $VERSUS $INTERFACE"
if [ -n "$RELAIS" ]; then
  RAPPORT_FICHIER="$SORTIE/rapport-relais.txt"
  EXTRA="$EXTRA --relais $RELAIS --vitesse $VITESSE"
fi
if [ -n "$PRODUCTION" ]; then
  RAPPORT_FICHIER="${RAPPORT_FICHIER%.txt}-production.txt"
fi
if [ -n "$VERSUS" ]; then
  RAPPORT_FICHIER="${RAPPORT_FICHIER%.txt}-versus.txt"
  JOUEURS=2
fi
if [ -n "$INTERFACE" ]; then
  RAPPORT_FICHIER="${RAPPORT_FICHIER%.txt}-interface.txt"
fi
if [ "$JOUEURS" -gt 2 ]; then
  RAPPORT_FICHIER="${RAPPORT_FICHIER%.txt}-coop$JOUEURS.txt"
  EXTRA="$EXTRA --joueurs $JOUEURS"
fi

# Code 3 = test SAUTÉ (jeu absent) : ce n'est ni un succès ni un échec du moteur, mais un script qui
# attend un vrai résultat (outils/test-reseau-30min.sh) ne doit pas le prendre pour un succès.
if [ ! -f "$JEU/c3.eng" ] && [ ! -f "$JEU/C3.eng" ]; then
  echo "Test réseau SAUTÉ : fichiers du jeu absents ($JEU). Code de sortie 3."
  exit 3
fi
mkdir -p "$SORTIE"

echo "== Compilation wasm pour Node (build-reseau-wasm/)"
emcmake cmake -S moteur -B "$BUILD" -DTARGET_PLATFORM=emscripten -DCMAKE_BUILD_TYPE=Release \
  -DBRUTUS_RESEAU_NODE=ON -DCMAKE_EXE_LINKER_FLAGS="" \
  -DBRUTUS_SHELL_IN="$RACINE/web/shell.html.in" > "$BUILD.log" 2>&1 || { tail -20 "$BUILD.log"; exit 1; }
cmake --build "$BUILD" -j 10 >> "$BUILD.log" 2>&1 || { grep -E "error" "$BUILD.log" | head -20; exit 1; }

# Sans affichage ni son pour le moteur natif (sauvegarde de départ, carte texte).
export SDL_VIDEODRIVER=dummy
export SDL_AUDIODRIVER=dummy
NATIF="$RACINE/build-natif/augustus.app/Contents/MacOS/augustus"
if [ ! -x "$NATIF" ]; then
  NATIF="$RACINE/build-natif/augustus"
fi
if [ ! -x "$NATIF" ]; then
  echo "ERREUR : moteur natif introuvable. Compile d'abord : cmake -S moteur -B build-natif -DCMAKE_BUILD_TYPE=Release && cmake --build build-natif -j 10" >&2
  exit 1
fi

DEPART="$SORTIE/depart-$CARTE.svx"
if [ ! -f "$DEPART" ] || [ "$NATIF" -nt "$DEPART" ]; then
  echo "== Sauvegarde de départ ($CARTE)"
  rm -f "$DEPART"
  "$NATIF" --creer-sauvegarde "$CARTE" "$DEPART" "$JEU" > "$SORTIE/creer-$CARTE.log" 2>&1 \
    || { tail -10 "$SORTIE/creer-$CARTE.log"; exit 1; }
fi

echo "== Carte texte et journaux du bot ($TICKS ticks)"
"$NATIF" --info-carte "$DEPART" "$SORTIE/carte-$CARTE.txt" "$JEU" > "$SORTIE/info-$CARTE.log" 2>&1 \
  || { tail -10 "$SORTIE/info-$CARTE.log"; exit 1; }
if [ -n "$VERSUS" ]; then
  # Un bot par ville, chacun près de son entrée (comme outils/test-versus.sh)
  node "$RACINE/outils/bot-rejouage.mjs" "$SORTIE/carte-$CARTE.txt" "$SORTIE/journal-hote.txt" --graine 42 --ticks "$TICKS" --joueur 0
  CENTRE0=$(sed -n 's/.*centre \([0-9]*\) \([0-9]*\).*/\1,\2/p' "$SORTIE/journal-hote.txt")
  node "$RACINE/outils/bot-rejouage.mjs" "$SORTIE/carte-$CARTE.txt" "$SORTIE/journal-invite.txt" --graine 43 --ticks "$TICKS" --joueur 1 --eviter "$CENTRE0"
else
  node "$RACINE/outils/bot-rejouage.mjs" "$SORTIE/carte-$CARTE.txt" "$SORTIE/journal-hote.txt" --graine 42 --ticks "$TICKS"
  node "$RACINE/outils/bot-rejouage.mjs" "$SORTIE/carte-$CARTE.txt" "$SORTIE/journal-invite.txt" --graine 43 --ticks "$TICKS"
fi
JOURNAUX="$SORTIE/journal-hote.txt,$SORTIE/journal-invite.txt"
for ((J = 3; J <= JOUEURS; J++)); do
  # Coop à 3 ou 4 : un bot de plus par joueur (même ville, autre graine)
  node "$RACINE/outils/bot-rejouage.mjs" "$SORTIE/carte-$CARTE.txt" "$SORTIE/journal-joueur$J.txt" --graine $((41 + J)) --ticks "$TICKS"
  JOURNAUX="$JOURNAUX,$SORTIE/journal-joueur$J.txt"
done

echo "== Test : $TICKS ticks, carte $CARTE, $JOUEURS joueurs"
node "$RACINE/outils/test-reseau-memoire.mjs" --ticks "$TICKS" --carte "$CARTE" \
  --depart "$DEPART" --jeu "$JEU" --module "$BUILD/augustus.js" --rapport "$RAPPORT_FICHIER" \
  --journaux "$JOURNAUX" $EXTRA $RESEAU_DIRECT
