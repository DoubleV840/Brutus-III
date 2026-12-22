#ifndef MULTIJOUEUR_REJOUAGE_INTERFACE_H
#define MULTIJOUEUR_REJOUAGE_INTERFACE_H

/*
 * Brutus III : interface scriptée pendant un rejouage multijoueur (option --interface-test).
 * Voir rejouage_interface.c et outils/test-rejouage.sh (test « conseiller ouvert »).
 */

/** Avant les ticks de l'image `image` : ouvre / ferme des fenêtres, glisse, survole. */
void brutus_interface_test_image(long image);

/** Après les ticks de l'image `image` : dessine parfois la fenêtre ouverte. */
void brutus_interface_test_dessiner(long image);

/** Garde-fou du test réseau : survol de la ville par le fantôme d'un type du menu de construction (un par image). */
void brutus_interface_test_survol(long image);

/** Diagnostic : bâtiment de la dernière fiche ouverte par le script. */
int brutus_interface_test_derniere_fiche(void);

/** Nombre de fenêtres ouvertes et de glissers commencés. */
void brutus_interface_test_bilan(unsigned int *ouvertures, unsigned int *glissers);

#include <stdio.h>

/** --test-batiments : chaque type du menu de construction, survolé, cliqué, glissé. 1 si aucune image lente. */
int brutus_interface_test_batiments(FILE *sortie);

#endif // MULTIJOUEUR_REJOUAGE_INTERFACE_H
