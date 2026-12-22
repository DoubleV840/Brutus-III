#!/bin/bash
# Brutus III, chantier 2 : test de la connexion directe (WebRTC) dans deux onglets de Chromium sans écran,
# sur le relais local. Ouvre des ports sur 127.0.0.1 seulement. Durée de jeu : BRUTUS_DUREE_MS (30000 par défaut).
#
#   bash outils/test-direct-navigateur.sh
#
# Sorties : 0 = OK, 1 = échec, 2 = playwright-core ou Chromium introuvable.
set -u
cd "$(dirname "$0")/.."
if [ ! -d serveur-multi/node_modules ]; then
  (cd serveur-multi && npm install --silent) || exit 1
fi
exec node outils/test-direct-navigateur.mjs
