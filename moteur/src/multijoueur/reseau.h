#ifndef MULTIJOUEUR_RESEAU_H
#define MULTIJOUEUR_RESEAU_H

/*
 * Brutus III : pont entre le moteur et le client réseau JavaScript (M6b, web/lockstep.js).
 *
 * Le lockstep (qui attend quels tours, quand avancer) est écrit en JavaScript. Le moteur
 * n'expose que des fonctions simples, appelées par ccall :
 *  - les commandes de l'interface ne vont plus dans la file locale : elles sont déposées dans une
 *    boîte de sortie, que JS vide et envoie en TOUR (elles reviennent par le relais, comme celles
 *    des autres, puis entrent dans la file par brutus_reseau_entree) ;
 *  - JS fait avancer la simulation par groupes de ticks (brutus_reseau_avancer) ;
 *  - vitesse et pause sont partagées : l'interface ne les change plus, elle enregistre une demande ;
 *  - sauvegarde et rechargement (resynchronisation) passent par un fichier.
 *
 * Les données échangées passent par un tampon statique de BRUTUS_RESEAU_TAMPON octets
 * (brutus_reseau_tampon()), sans malloc côté JS. Voir docs/protocole.md.
 */

#include <stdint.h>

#define BRUTUS_RESEAU_TAMPON 65536
/** Fichier où brutus_reseau_empreinte écrit l'empreinte de chaque morceau de la partie (diagnostic). */
#define BRUTUS_RESEAU_DETAIL "/tmp/brutus-empreinte-detail.txt"
/** Détail de l'empreinte avant et après l'interface (garde-fou du test --interface, chantier 1). */
#define BRUTUS_GARDE_AVANT "/tmp/brutus-garde-avant.txt"
#define BRUTUS_GARDE_APRES "/tmp/brutus-garde-apres.txt"

#ifdef __EMSCRIPTEN__
#include <emscripten.h>
#define BRUTUS_RESEAU_EXPORT EMSCRIPTEN_KEEPALIVE
#else
#define BRUTUS_RESEAU_EXPORT
#endif

/** Vrai si le client réseau est actif (les commandes de l'interface partent sur le réseau). */
int brutus_reseau_actif(void);

/** Boîte de sortie : dépose une commande de l'interface (joueur local). Retourne 1 si acceptée. */
int brutus_reseau_deposer(int type, int nb_params, const int32_t *params);

/**
 * Menus qui changeraient la partie sans commande (Charger, Recommencer, Retour au menu principal,
 * chargement rapide) : en réseau ils sont refusés (retourne 1 et compte le refus, que JS affiche).
 * Hors réseau : retourne 0, le menu fonctionne comme avant.
 */
int brutus_reseau_menu_refuse(void);
/** Nombre de refus depuis le dernier appel (JS affiche un message). */
BRUTUS_RESEAU_EXPORT int brutus_reseau_refus_menu(void);
/**
 * Appelé quand le moteur affiche le menu principal ou le choix de mission : en réseau, la ville est
 * quittée (fin de mission, abandon). JS n'avance plus la simulation et le signale à l'autre joueur.
 * Effacé par brutus_reseau_activer et brutus_reseau_charger.
 */
void brutus_reseau_ville_quittee(void);
BRUTUS_RESEAU_EXPORT int brutus_reseau_ville_est_quittee(void);
/** Tests : simule le retour au menu principal. */
BRUTUS_RESEAU_EXPORT void brutus_reseau_test_quitter_ville(void);

/** Interface : demande de vitesse (+1 / -1) ou de pause (bascule), enregistrée pour JS. */
void brutus_reseau_demander_vitesse(int delta);
void brutus_reseau_demander_pause(void);

BRUTUS_RESEAU_EXPORT uint8_t *brutus_reseau_tampon(void);
BRUTUS_RESEAU_EXPORT int brutus_reseau_activer(int joueur);
BRUTUS_RESEAU_EXPORT void brutus_reseau_desactiver(void);
/** Vide la boîte de sortie dans le tampon (u8 type, u8 nb, nb x i32 par commande). Retourne la taille. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_sortie(void);
/** Ajoute les commandes du tampon (`taille` octets) à la file, datées de `tick`. 0 si le tour est invalide. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_entree(int joueur, uint32_t tick, int taille);
/** Avance de `n` ticks, puis réapplique la pause partagée. Retourne le nombre de ticks faits. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_avancer(int n);
BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_tick(void);
/** Calcule l'empreinte ; retourne les 32 bits bas, brutus_reseau_empreinte_haute() les 32 bits hauts. */
BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_empreinte(void);
BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_empreinte_haute(void);

/**
 * Test --interface (chantier 1) : fait agir l'interface scriptée (fenêtres, fiches, glissers) sur la ville vue,
 * entre deux ticks, et compare l'empreinte avant et après. 1 si la partie n'a pas changé, 0 sinon (détails dans
 * BRUTUS_GARDE_AVANT et BRUTUS_GARDE_APRES).
 */
BRUTUS_RESEAU_EXPORT int brutus_reseau_interface_test(int image);

/** Tests : 1 si l'empreinte ne change pas quand la mémoire libre est salie (pas d'octet non initialisé). */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_empreinte_stable(void);

/** Tests : fiches de chaque entrepôt et grenier ouvertes sans changer la partie ; (ouvertes << 16) | fautives. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_fiches_stockage(void);

/** Tests : fantôme de bâtiment sur chaque mouton ou zèbre au repos, sans changer la partie ; (essais << 16) | fautifs. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_troupeaux(void);
// Chantier 3 (tests) : 1 si l'option `cle` (config_key) fait partie de l'en-tête de partie.
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_cle_partagee(int cle);
// Chantier 3 (tests) : animal au repos sur la case d'un chantier : poussé par la commande construire.
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_troupeaux_construction(void);

/** Tests : charge la partie, joue un changement de mois, rend l'empreinte repliée (moteur ancien contre moteur neuf). */
BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_test_mois(const char *chemin);

/** Tests : lieux de spectacle comptés pour le tourisme au dernier changement de mois. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_lieux_tourisme(void);

/** Tests : bouton « Réparer » de la fiche d'une ruine, hors simulation : (ruines << 16) | clics fautifs. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_bouton_reparer(void);

/** Tests (fin de test seulement, recharge la partie) : réparation indépendante du type choisi par le joueur local ;
 * (colonne << 20) | (ruines << 16) | (réussies << 8) | fautives (colonne : rang + 1 de la ruine devenue colonne). */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_reparations(void);

/** Tests : contenu brut de l'état (numéro de morceau, taille, octets) dans `chemin`. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_brut(const char *chemin);
BRUTUS_RESEAU_EXPORT int brutus_reseau_sauvegarder(const char *chemin);
BRUTUS_RESEAU_EXPORT int brutus_reseau_charger(const char *chemin);
/** Vrai si une partie est en cours (fenêtre de la ville ou de ses dialogues). */
BRUTUS_RESEAU_EXPORT int brutus_reseau_jeu_en_cours(void);
BRUTUS_RESEAU_EXPORT int brutus_reseau_demande_vitesse(void);
BRUTUS_RESEAU_EXPORT int brutus_reseau_demande_pause(void);
BRUTUS_RESEAU_EXPORT void brutus_reseau_vitesse_appliquer(int pourcent, int pause);
BRUTUS_RESEAU_EXPORT int brutus_reseau_vitesse(void);
BRUTUS_RESEAU_EXPORT int brutus_reseau_en_pause(void);
BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_commandes_appliquees(void);
BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_commandes_refusees(void);
/** Tests : numéro d'une commande d'après son nom du journal (0 si inconnue). */
BRUTUS_RESEAU_EXPORT int brutus_reseau_type_par_nom(const char *nom);
/** Tests : agit comme l'interface (paramètres dans le tampon, nb x i32). La commande part sur le réseau. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_injecter(int type, int nb_params);
/** Tests : agit comme les touches de vitesse (delta +1 ou -1) et de pause de l'interface. */
BRUTUS_RESEAU_EXPORT void brutus_reseau_test_vitesse(int delta);
BRUTUS_RESEAU_EXPORT void brutus_reseau_test_pause(void);
/** Tests : agit comme un menu Charger / Recommencer / Quitter. Retourne 1 s'il est refusé. */
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_menu(void);

#endif // MULTIJOUEUR_RESEAU_H
