// Brutus III : pont entre le moteur et le client réseau JavaScript (voir reseau.h)
#include "multijoueur/reseau.h"
#include "multijoueur/entete.h"

#include "building/building.h"
#include "core/log.h"
#include "map/figure.h"
#include "map/terrain.h"
#include "map/grid.h"
#include "game/file.h"
#include "game/file_io.h"
#include "game/settings.h"
#include "game/state.h"
#include "graphics/window.h"
#include "multijoueur/commande.h"
#include "multijoueur/empreinte.h"
#include "multijoueur/menu.h"
#include "multijoueur/rejouage_interface.h"
#include "multijoueur/simulation.h"
#include "multijoueur/versus.h"
#include "city/view.h"
#include "building/construction.h"
#include "building/construction_clear.h"
#include "building/rotation.h"
#include "city/data_private.h"
#include "city/finance.h"
#include "map/building.h"
#include "building/variant.h"
#include "figure/action.h"
#include "figure/figure.h"
#include "figuretype/animal.h"
#include "window/building/utility.h"
#include "window/building_info.h"
#include "window/city.h"
#include "window/main_menu.h"

#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define SORTIE_MAX 32768

static struct {
    int actif;
    int pause_partagee;
    int demande_vitesse;
    int demande_pause;
    int refus_menu;
    int ville_quittee;
    uint64_t derniere_empreinte;
    int taille_sortie;
    uint8_t sortie[SORTIE_MAX];
    uint8_t tampon[BRUTUS_RESEAU_TAMPON];
} etat;

int brutus_reseau_actif(void)
{
    return etat.actif;
}

int brutus_reseau_menu_refuse(void)
{
    if (!etat.actif) {
        return 0;
    }
    etat.refus_menu++;
    return 1;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_refus_menu(void)
{
    int n = etat.refus_menu;
    etat.refus_menu = 0;
    return n;
}

void brutus_reseau_ville_quittee(void)
{
    if (etat.actif) {
        etat.ville_quittee = 1;
    }
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_ville_est_quittee(void)
{
    return etat.ville_quittee;
}

// Pour les tests : simule le retour au menu principal pendant une partie à deux.
BRUTUS_RESEAU_EXPORT void brutus_reseau_test_quitter_ville(void)
{
    // Comme le joueur : retour au menu principal (qui signale la ville quittée). Une ville restée à l'écran
    // après « ville quittée » serait prise pour la mission suivante (fin de mission en multijoueur, 11/2026).
    window_main_menu_show(0);
}

BRUTUS_RESEAU_EXPORT uint8_t *brutus_reseau_tampon(void)
{
    return etat.tampon;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_activer(int joueur)
{
    if (joueur < 0 || joueur >= BRUTUS_JOUEURS_MAX) {
        return 0;
    }
    etat.actif = 1;
    etat.taille_sortie = 0;
    etat.demande_vitesse = 0;
    etat.demande_pause = 0;
    etat.refus_menu = 0;
    etat.ville_quittee = 0;
    brutus_multijoueur_definir(1);
    brutus_joueur_local_definir(joueur);
    return 1;
}

BRUTUS_RESEAU_EXPORT void brutus_reseau_desactiver(void)
{
    etat.actif = 0;
    etat.taille_sortie = 0;
    etat.pause_partagee = 0;
    etat.ville_quittee = 0;
    brutus_multijoueur_definir(0);
    brutus_joueur_local_definir(0);
    game_state_unpause();
}

int brutus_reseau_deposer(int type, int nb_params, const int32_t *params)
{
    int attendus = brutus_commande_nb_params((brutus_commande_type) type);
    if (!brutus_commande_nom((brutus_commande_type) type) || 2 + attendus * 4 > SORTIE_MAX - etat.taille_sortie) {
        log_error("Brutus III : commande de l'interface perdue (boîte de sortie pleine)", 0, 0);
        return 0;
    }
    uint8_t *p = etat.sortie + etat.taille_sortie;
    p[0] = (uint8_t) type;
    p[1] = (uint8_t) attendus;
    p += 2;
    for (int i = 0; i < attendus; i++) {
        int32_t v = i < nb_params ? params[i] : 0; // paramètres manquants : 0, comme dans la file locale
        uint32_t u = (uint32_t) v;
        p[0] = (uint8_t) (u & 0xff);
        p[1] = (uint8_t) ((u >> 8) & 0xff);
        p[2] = (uint8_t) ((u >> 16) & 0xff);
        p[3] = (uint8_t) ((u >> 24) & 0xff);
        p += 4;
    }
    etat.taille_sortie = (int) (p - etat.sortie);
    return 1;
}

void brutus_reseau_demander_vitesse(int delta)
{
    if (delta > 0) {
        etat.demande_vitesse++;
    } else if (delta < 0) {
        etat.demande_vitesse--;
    }
}

void brutus_reseau_demander_pause(void)
{
    etat.demande_pause++;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_sortie(void)
{
    int taille = etat.taille_sortie;
    if (taille > BRUTUS_RESEAU_TAMPON) {
        taille = BRUTUS_RESEAU_TAMPON;
    }
    memcpy(etat.tampon, etat.sortie, (size_t) taille);
    etat.taille_sortie = 0;
    return taille;
}

static int lire_i32(const uint8_t *p, int32_t *v)
{
    uint32_t u = (uint32_t) p[0] | ((uint32_t) p[1] << 8) | ((uint32_t) p[2] << 16) | ((uint32_t) p[3] << 24);
    *v = (int32_t) u;
    return 1;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_entree(int joueur, uint32_t tick, int taille)
{
    if (joueur < 0 || joueur >= BRUTUS_JOUEURS_MAX || taille < 0 || taille > BRUTUS_RESEAU_TAMPON) {
        return 0;
    }
    const uint8_t *d = etat.tampon;
    // 1re passe : tout le tour est valide, ou il est rejeté en entier (jamais de lecture hors du tampon).
    int pos = 0;
    while (pos < taille) {
        if (pos + 2 > taille) {
            return 0;
        }
        brutus_commande_type type = (brutus_commande_type) d[pos];
        int nb = d[pos + 1];
        if (!brutus_commande_nom(type) || nb != brutus_commande_nb_params(type) ||
            pos + 2 + nb * 4 > taille) {
            return 0;
        }
        pos += 2 + nb * 4;
    }
    // 2e passe : mise en file (joueur et tick de l'en-tête du message).
    pos = 0;
    while (pos < taille) {
        brutus_commande cmd;
        memset(&cmd, 0, sizeof(cmd));
        cmd.type = (brutus_commande_type) d[pos];
        cmd.nb_params = d[pos + 1];
        cmd.joueur = joueur;
        cmd.tick = tick;
        for (int i = 0; i < cmd.nb_params; i++) {
            lire_i32(d + pos + 2 + i * 4, &cmd.p[i]);
        }
        brutus_commande_ajouter(&cmd);
        pos += 2 + cmd.nb_params * 4;
    }
    return 1;
}

static void appliquer_pause_partagee(void)
{
    // La pause de l'interface et celle de maintenance.c sont locales : seule la pause partagée compte.
    if (etat.pause_partagee) {
        game_state_pause();
    } else {
        game_state_unpause();
    }
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_avancer(int n)
{
    brutus_menu_versus_lancer(); // M12 : partie créée en Versus, commandes du passage en Versus (hôte)
    int faits = brutus_avancer_ticks(n);
    appliquer_pause_partagee();
    return faits;
}

BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_tick(void)
{
    return brutus_tick_absolu();
}

static uint64_t empreinte_avec_detail(const char *chemin)
{
    // M6b : le détail par morceau est écrit à côté (lu par JS, gardé pour diagnostiquer une divergence).
    FILE *detail = fopen(chemin, "w");
    // M12 : calculée comme dans la simulation (ville 0 active), pas sur la ville vue : en Versus réseau,
    // chaque joueur voit sa ville, et city_data désigne la ville active.
    brutus_simulation_debut();
    uint64_t h = brutus_empreinte_partie_detail(detail);
    brutus_simulation_fin();
    if (detail) {
        fclose(detail);
    }
    return h;
}

BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_empreinte(void)
{
    etat.derniere_empreinte = empreinte_avec_detail(BRUTUS_RESEAU_DETAIL);
    return (uint32_t) (etat.derniere_empreinte & 0xffffffffu);
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_interface_test(int image)
{
    // Chantier 1 (12/2026) : entre deux ticks, l'interface ne doit rien changer à la partie. En Versus, la
    // ville active hors simulation est la ville vue (0 chez l'hôte, 1 chez l'invité) : une écriture de
    // l'interface y ferait diverger les joueurs. Les commandes que l'interface enverrait sont ignorées,
    // comme dans le rejouage « interface ouverte » (seul le bot joue).
    uint64_t avant = empreinte_avec_detail(BRUTUS_GARDE_AVANT);
    brutus_reseau_test_brut(BRUTUS_GARDE_AVANT ".bin"); // octet par octet, lu par le test en cas d'écart
    brutus_commandes_interface_ignorer(1);
    brutus_interface_test_image(image);
    brutus_interface_test_dessiner(image);
    if (image % 25 == 13) {
        window_draw(1); // la ville elle-même (ou la fenêtre ouverte), comme à chaque image dans la page
    }
    brutus_commandes_interface_ignorer(0);
    uint64_t apres = empreinte_avec_detail(BRUTUS_GARDE_APRES);
    if (avant != apres) {
        brutus_reseau_test_brut(BRUTUS_GARDE_APRES ".bin");
    }
    return avant == apres;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_empreinte_stable(void)
{
    // Chantier 1 (12/2026) : l'empreinte ne doit dépendre que de la partie, pas de ce qui traîne dans la
    // mémoire libre. On salit la mémoire libre (gros blocs remplis puis libérés : les sauvegardes les
    // réutilisent) entre deux calculs ; ils doivent donner la même chose.
    uint64_t h1 = brutus_empreinte_partie();
    for (size_t t = 1024; t <= 8u * 1024u * 1024u; t *= 2) {
        void *p = malloc(t);
        if (p) {
            memset(p, 0xA5, t);
            free(p);
        }
    }
    uint64_t h2 = brutus_empreinte_partie();
    return h1 == h2;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_fiches_stockage(void)
{
    // Chantier 1 (12/2026) : la fiche d'un entrepôt ou d'un grenier recalcule son accès à la route. Ce calcul ne
    // doit rien changer à la partie, même quand l'accès gardé par la simulation n'est plus celui que la fiche
    // trouve (accès périmé, simulé ici puis remis). Retourne (fiches ouvertes << 16) | fiches fautives.
    static const building_type types[] = { BUILDING_WAREHOUSE, BUILDING_GRANARY };
    int ouvertes = 0, fautives = 0;
    for (int t = 0; t < 2; t++) {
        for (building *b = building_first_of_type(types[t]); b; b = b->next_of_type) {
            if (b->state != BUILDING_STATE_IN_USE) {
                continue;
            }
            unsigned char ax = b->road_access_x, ay = b->road_access_y;
            b->road_access_x = 0;
            b->road_access_y = 0;
            uint64_t avant = brutus_empreinte_partie();
            window_building_info_show(b->grid_offset);
            window_city_show();
            ouvertes++;
            if (brutus_empreinte_partie() != avant) {
                fautives++;
            }
            b->road_access_x = ax;
            b->road_access_y = ay;
        }
    }
    return (ouvertes << 16) | fautives;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_cle_partagee(int cle)
{
    // Chantier 3 (12/2026) : 1 si l'option fait partie de l'en-tête de partie (la même chez tous en multijoueur).
    return brutus_entete_cle_partagee(cle);
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_troupeaux(void)
{
    // Chantier 1 (12/2026) : le fantôme d'un bâtiment posé sur un mouton ou un zèbre au repos le pousse à côté
    // (figure_animal_try_nudge_at). Hors simulation, en multijoueur, cela ne doit rien changer à la partie.
    // Retourne (animaux essayés << 16) | essais qui ont changé la partie.
    int essais = 0, fautifs = 0;
    for (unsigned int i = 1; i < figure_count(); i++) {
        figure *f = figure_get(i);
        if (f->state != FIGURE_STATE_ALIVE || (f->type != FIGURE_SHEEP && f->type != FIGURE_ZEBRA) ||
            f->action_state != FIGURE_ACTION_196_HERD_ANIMAL_AT_REST) {
            continue;
        }
        uint64_t avant = brutus_empreinte_partie();
        figure_animal_try_nudge_at(f->grid_offset, f->grid_offset, 1);
        essais++;
        if (brutus_empreinte_partie() != avant) {
            fautifs++;
        }
    }
    return (essais << 16) | fautifs;
}

// Chantier 3 (12/2026) : n-ième case dégagée (sans bâtiment ni personnage, ses 4 voisines aussi), en partant du centre
// de la carte ; -1 si aucune.
static int test_case_degagee(int rang)
{
    static const int voisins[5] = { 0, -GRID_SIZE, 1, GRID_SIZE, -1 };
    int cx = GRID_SIZE / 2, cy = GRID_SIZE / 2;
    for (int rayon = 0; rayon < GRID_SIZE / 2; rayon++) {
        for (int y = cy - rayon; y <= cy + rayon; y++) {
            for (int x = cx - rayon; x <= cx + rayon; x++) {
                if ((y != cy - rayon && y != cy + rayon && x != cx - rayon && x != cx + rayon) ||
                    !map_grid_is_inside(x - 2, y - 2, 5)) {
                    continue;
                }
                int ok = 1;
                for (int v = 0; v < 5 && ok; v++) {
                    int c = map_grid_offset(x, y) + voisins[v];
                    ok = !map_terrain_is(c, TERRAIN_NOT_CLEAR) && !map_has_figure_at(c);
                }
                if (ok && rang-- == 0) {
                    return map_grid_offset(x, y);
                }
            }
        }
    }
    return -1;
}

// Chantier 3 (12/2026) : construire sur la case d'un mouton ou d'un zèbre au repos, par la commande (comme un clic).
static void test_construire_puits(int x, int y)
{
    brutus_commande c;
    memset(&c, 0, sizeof(c));
    c.type = BRUTUS_CMD_CONSTRUIRE;
    c.joueur = brutus_joueur_local();
    c.tick = brutus_tick_absolu();
    c.nb_params = 9;
    int32_t p[9] = { BUILDING_WELL, x, y, x, y, 0, 0, 0, city_view_orientation() };
    memcpy(c.p, p, sizeof(p));
    brutus_commande_ajouter(&c);
    brutus_commandes_appliquer(c.tick);
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_troupeaux_construction(void)
{
    // Chantier 3 (12/2026) : en solo, le fantôme pousse l'animal au repos hors du chantier pendant le survol ; en
    // multijoueur il ne le fait plus (chantier 1 : divergence), et la case restait bloquée jusqu'à ce que le troupeau
    // reparte de lui-même. La commande construire doit pousser l'animal (dans la simulation : même résultat chez
    // tous) ; le 2e essai réussit. Le critère qui distingue est « poussé par la 1re commande ».
    // À la fin d'un test seulement (recharge la partie). Scénario déterministe : jusqu'à 2 moutons ou zèbres de la
    // carte sont mis, chacun à son tour, au repos sur une case dégagée dont les 4 voisines le sont aussi (un troupeau
    // entouré d'arbres ne bouge pas, en solo non plus), puis on construit un puits sur cette case.
    // Retourne (animaux essayés << 16) | (poussés par la 1re commande << 8) | puits posés au 2e essai.
    static const char *chemin = "/tmp/brutus-test-troupeaux.svx";
    int candidats[2];
    int nb = 0;
    for (unsigned int i = 1; i < figure_count() && nb < 2; i++) {
        figure *f = figure_get(i);
        if (f->state == FIGURE_STATE_ALIVE && (f->type == FIGURE_SHEEP || f->type == FIGURE_ZEBRA)) {
            candidats[nb++] = i;
        }
    }
    if (!nb || !brutus_reseau_sauvegarder(chemin)) {
        return 0;
    }
    int pousses = 0, reussies = 0;
    for (int r = 0; r < nb; r++) {
        brutus_reseau_charger(chemin);
        figure *f = figure_get(candidats[r]);
        int case_animal = test_case_degagee(r);
        if (case_animal < 0) {
            break;
        }
        int x = map_grid_offset_to_x(case_animal), y = map_grid_offset_to_y(case_animal);
        brutus_simulation_debut();
        map_figure_delete(f);
        f->x = f->destination_x = f->previous_tile_x = x;
        f->y = f->destination_y = f->previous_tile_y = y;
        f->grid_offset = case_animal;
        f->cross_country_x = 15 * x;
        f->cross_country_y = 15 * y;
        map_figure_add(f);
        f->action_state = FIGURE_ACTION_196_HERD_ANIMAL_AT_REST;
        city_finance_treasury_add(100000);
        brutus_simulation_fin();
        test_construire_puits(x, y);
        pousses += f->action_state == FIGURE_ACTION_197_HERD_ANIMAL_MOVING;
        brutus_avancer_ticks(40);
        test_construire_puits(x, y);
        int id = map_building_at(case_animal);
        reussies += id && building_get(id)->type == BUILDING_WELL;
    }
    brutus_reseau_charger(chemin);
    return (nb << 16) | (pousses << 8) | reussies;
}

static int test_mois_lieux;

BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_test_mois(const char *chemin)
{
    // Chantier 1 (12/2026) : charge la partie, joue un changement de mois (taxes, tourisme…) et rend l'empreinte
    // repliée sur 32 bits. Le test la compare entre un moteur qui tourne depuis longtemps et un moteur neuf (page
    // rechargée) : le résultat ne doit dépendre que de la partie.
    if (!brutus_reseau_charger(chemin)) {
        return 0;
    }
    brutus_simulation_debut();
    // Ville de 2 000 habitants et lieux de spectacle mis en service avec au moins un employé : un ou deux lieux par
    // type comptent alors pour le tourisme (couverture 500 à 1 000), les suivants non.
    city_data.population.population = 2000;
    for (unsigned int i = 1; i < building_count(); i++) {
        building *b = building_get(i);
        if (b->state != BUILDING_STATE_UNUSED && (b->type == BUILDING_TAVERN ||
            b->type == BUILDING_THEATER || b->type == BUILDING_AMPHITHEATER || b->type == BUILDING_ARENA)) {
            b->state = BUILDING_STATE_IN_USE;
            if (!b->num_workers) {
                b->num_workers = 1;
            }
        }
    }
    city_finance_handle_month_change();
    test_mois_lieux = 0;
    for (unsigned int i = 1; i < building_count(); i++) {
        building *b = building_get(i);
        if (b->is_tourism_venue && b->state == BUILDING_STATE_IN_USE && b->num_workers) {
            test_mois_lieux += b->tourism_disabled ? 1 : 256; // désactivés en bas, actifs au-dessus
        }
    }
    brutus_simulation_fin();
    uint64_t h = brutus_empreinte_partie();
    return (uint32_t) (h ^ (h >> 32));
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_lieux_tourisme(void)
{
    // Lieux de spectacle du dernier brutus_reseau_test_mois : actifs × 256 + désactivés pour le tourisme
    return test_mois_lieux;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_bouton_reparer(void)
{
    // Chantier 1 (12/2026) : le bouton « Réparer le bâtiment » de la fiche d'une ruine, cliqué hors simulation,
    // ne doit pas changer la partie (il envoie une commande ; ici les commandes de l'interface sont jetées).
    // Retourne (ruines essayées << 16) | clics qui ont changé la partie. Ne change rien si tout va bien.
    int essais = 0, fautifs = 0;
    for (unsigned int i = 1; i < building_count() && essais < 4; i++) {
        building *b = building_get(i);
        if ((b->state == BUILDING_STATE_RUBBLE || b->type == BUILDING_BURNING_RUIN) &&
            b->brutus_proprietaire == brutus_ville_active() && building_can_repair(b)) {
            uint64_t avant = brutus_empreinte_partie();
            brutus_commandes_interface_ignorer(1);
            window_building_rubble_reparer(b->grid_offset);
            brutus_commandes_interface_ignorer(0);
            essais++;
            if (brutus_empreinte_partie() != avant) {
                fautifs++;
            }
        }
    }
    return (essais << 16) | fautifs;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_reparations(void)
{
    // Chantier 1 (12/2026) : la réparation d'un bâtiment (commande reparer-confirme) ne doit pas dépendre du type
    // de bâtiment choisi par le joueur local (terrain requis : roche, pré, eau, arbres). Même partie rechargée, même
    // ruine réparée, type local différent : même empreinte. À la fin d'un test seulement (recharge la partie).
    // Retourne (ruines essayées << 16) | (réparations réussies << 8) | réparations qui dépendent du type local.
    // Dernière variante (BUILDING_REPAIR_LAND) : même outil que la référence, mais rotation locale non nulle
    // (variante des bâtiments qui en ont : tour, kiosque, colonne, barrage…).
    static const building_type types_locaux[] = {
        BUILDING_MARBLE_QUARRY, BUILDING_WHEAT_FARM, BUILDING_CLAY_PIT, BUILDING_TIMBER_YARD, BUILDING_REPAIR_LAND
    };
    static const char *chemin = "/tmp/brutus-test-reparations.svx";
    // Jusqu'à 4 ruines, d'abord celles d'un bâtiment à variantes (la rotation locale y compte)
    int ruines[4];
    int nb = 0;
    for (int passe = 0; passe < 2; passe++) {
        for (unsigned int i = 1; i < building_count() && nb < 4; i++) {
            building *b = building_get(i);
            if ((b->state == BUILDING_STATE_RUBBLE || b->type == BUILDING_BURNING_RUIN) &&
                b->brutus_proprietaire == brutus_ville_active() && building_can_repair(b)) {
                building_type og = b->data.rubble.og_type ? b->data.rubble.og_type : b->type;
                if ((passe == 0) == (building_variant_has_variants(og) != 0)) {
                    ruines[nb++] = b->grid_offset;
                }
            }
        }
    }
    // Pas de ruine d'un bâtiment à variantes en général : une ruine devient celle d'une colonne
    // décorative (12 variantes), pour que la rotation locale compte. Avant la sauvegarde : vaut pour tout le test.
    int colonne = 0;
    if (nb && !building_variant_has_variants(building_get(map_building_rubble_building_id(ruines[0]))->data.rubble.og_type)) {
        for (int r = 0; r < nb; r++) {
            building *b = building_get(map_building_rubble_building_id(ruines[r]));
            if (b->type == BUILDING_BURNING_RUIN || b->size == 1) { // ruine incendiée : og_type et og_size font foi
                b->data.rubble.og_type = BUILDING_DECORATIVE_COLUMN;
                b->data.rubble.og_size = 1;
                colonne = 1 + r;
                break;
            }
        }
    }
    if (!brutus_reseau_sauvegarder(chemin)) {
        return -1;
    }
    int reussies = 0, fautives = 0;
    for (int r = 0; r < nb; r++) {
        int x = map_grid_offset_to_x(ruines[r]), y = map_grid_offset_to_y(ruines[r]);
        uint64_t reference = 0;
        for (int v = -1; v < (int) (sizeof(types_locaux) / sizeof(types_locaux[0])); v++) {
            brutus_reseau_charger(chemin);
            uint64_t avant = brutus_empreinte_partie();
            // Référence : l'outil « réparer » en main, comme en solo quand le joueur confirme la réparation
            building_construction_set_type(v < 0 ? BUILDING_REPAIR_LAND : types_locaux[v], 0);
            building_rotation_brutus_ecrire(v == (int) (sizeof(types_locaux) / sizeof(types_locaux[0])) - 1 ? 1 : 0,
                v == (int) (sizeof(types_locaux) / sizeof(types_locaux[0])) - 1 ? 3 : 0, 1);
            brutus_simulation_debut();
            building_construction_brutus_reparer_confirme(x, y, x, y);
            brutus_simulation_fin();
            uint64_t apres = brutus_empreinte_partie();
            building_construction_set_type(BUILDING_REPAIR_LAND, 0); // efface aussi le terrain requis
            building_construction_clear_type();
            if (v < 0) {
                reference = apres;
                reussies += apres != avant;
            } else if (apres != reference) {
                fautives++;
                break;
            }
        }
    }
    brutus_reseau_charger(chemin);
    return (colonne << 20) | (nb << 16) | (reussies << 8) | fautives;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_derniere_fiche(void)
{
    return brutus_interface_test_derniere_fiche();
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_test_brut(const char *chemin)
{
    // Tests (M12) : contenu brut de l'état (numéro de morceau, taille, octets), pour comparer deux joueurs
    // octet par octet après une divergence.
    FILE *f = fopen(chemin, "wb");
    if (!f) {
        return 0;
    }
    brutus_simulation_debut();
    game_file_io_brutus_empreinte_detail(0, f);
    brutus_simulation_fin();
    fclose(f);
    return 1;
}

BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_empreinte_haute(void)
{
    return (uint32_t) (etat.derniere_empreinte >> 32);
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_sauvegarder(const char *chemin)
{
    // La file est vide aux frontières de groupe (JS n'y met les commandes qu'au moment de jouer).
    brutus_simulation_debut();
    int ok = game_file_write_saved_game(chemin);
    brutus_simulation_fin();
    return ok ? 1 : 0;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_charger(const char *chemin)
{
    // M12 : chacun garde sa vue d'une resynchronisation à l'autre (la sauvegarde a celle de l'hôte) ;
    // à l'arrivée dans une partie Versus, la vue part de l'entrée de sa ville.
    int avait_partie = brutus_reseau_jeu_en_cours();
    int camera_x, camera_y;
    city_view_get_camera(&camera_x, &camera_y);
    if (!brutus_resynchroniser(chemin)) {
        return 0;
    }

    appliquer_pause_partagee();
    etat.ville_quittee = 0;
    window_city_show();
    if (avait_partie) {
        city_view_set_camera(camera_x, camera_y);
    } else {
        brutus_versus_aller_chez_moi();
    }
    return 1;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_jeu_en_cours(void)
{
    window_id id = window_get_id();
    // La fenêtre « Multijoueur » ouverte depuis la ville la laisse en jeu (créer, chat, latences).
    return (id >= WINDOW_CITY && id <= WINDOW_TRADE_LEDGER) || brutus_menu_au_dessus_de_la_ville();
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_demande_vitesse(void)
{
    int d = etat.demande_vitesse;
    etat.demande_vitesse = 0;
    return d;
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_demande_pause(void)
{
    int d = etat.demande_pause;
    etat.demande_pause = 0;
    return d;
}

BRUTUS_RESEAU_EXPORT void brutus_reseau_vitesse_appliquer(int pourcent, int pause)
{
    setting_set_game_speed(pourcent);
    etat.pause_partagee = pause ? 1 : 0;
    appliquer_pause_partagee();
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_vitesse(void)
{
    return setting_game_speed();
}

BRUTUS_RESEAU_EXPORT int brutus_reseau_en_pause(void)
{
    return etat.pause_partagee;
}

BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_commandes_appliquees(void)
{
    return brutus_commandes_total_appliquees();
}

BRUTUS_RESEAU_EXPORT uint32_t brutus_reseau_commandes_refusees(void)
{
    return brutus_commandes_total_refusees();
}

// Pour le bot de test : fait ce que font les touches de vitesse et de pause de l'interface.
BRUTUS_RESEAU_EXPORT void brutus_reseau_test_vitesse(int delta)
{
    brutus_reseau_demander_vitesse(delta);
}

BRUTUS_RESEAU_EXPORT void brutus_reseau_test_pause(void)
{
    brutus_reseau_demander_pause();
}

// Pour les tests : agit comme un menu Charger / Recommencer / Quitter (1 = refusé car partie à deux).
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_menu(void)
{
    return brutus_reseau_menu_refuse();
}

// Pour le bot de test (pas d'interface sous Node) : numéro d'une commande d'après son nom du journal.
BRUTUS_RESEAU_EXPORT int brutus_reseau_type_par_nom(const char *nom)
{
    for (int t = 1; t < BRUTUS_CMD_NOMBRE; t++) {
        const char *n = brutus_commande_nom((brutus_commande_type) t);
        if (n && strcmp(n, nom) == 0) {
            return t;
        }
    }
    return 0;
}

// Pour le bot de test : fait ce que fait l'interface (brutus_commande_envoyer). Les paramètres sont
// dans le tampon (nb x i32 petit-boutiste). La commande part dans la boîte de sortie.
BRUTUS_RESEAU_EXPORT int brutus_reseau_injecter(int type, int nb_params)
{
    if (nb_params < 0 || nb_params > BRUTUS_COMMANDE_MAX_PARAMS || !brutus_commande_nom((brutus_commande_type) type)) {
        return 0;
    }
    int32_t p[BRUTUS_COMMANDE_MAX_PARAMS] = { 0 };
    for (int i = 0; i < nb_params; i++) {
        lire_i32(etat.tampon + i * 4, &p[i]);
    }
    brutus_commande_envoyer((brutus_commande_type) type, nb_params, p);
    return 1;
}

// ------------------------------------------------------------------ tests : route de Rome coupée

#include "city/finance.h"
#include "city/map.h"
#include "city/message.h"
#include "city/population.h"
#include "map/grid.h"

static void ecrire_test_i32(int i, int v)
{
    uint8_t *d = etat.tampon + i * 4;
    d[0] = (uint8_t) (v & 0xff);
    d[1] = (uint8_t) ((v >> 8) & 0xff);
    d[2] = (uint8_t) ((v >> 16) & 0xff);
    d[3] = (uint8_t) ((v >> 24) & 0xff);
}

// Écrit dans le tampon : entrée x, y, sortie x, y, les bornes de la carte (x min, y min, x max, y max),
// puis la population et le trésor.
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_entree(void)
{
    const map_tile *entree = city_map_entry_point();
    const map_tile *sortie = city_map_exit_point();
    int x_min = 0, y_min = 0, x_max = map_grid_width() - 1, y_max = map_grid_height() - 1;
    int v[10] = { entree->x, entree->y, sortie->x, sortie->y, x_min, y_min, x_max, y_max,
        city_population(), city_finance_treasury() };
    for (int i = 0; i < 10; i++) {
        ecrire_test_i32(i, v[i]);
    }
    return map_grid_is_valid_offset(entree->grid_offset) && map_grid_is_valid_offset(sortie->grid_offset);
}

// Messages « route de Rome » présents dans la liste : 1 avertissement, 2 obstruée (murs retirés), 4 bloquée
// (dernier bâtiment détruit).
BRUTUS_RESEAU_EXPORT int brutus_reseau_test_route_rome(void)
{
    int vus = 0;
    for (int i = 0; i < city_message_count(); i++) {
        // Versus : seulement les messages que voit ce joueur (ceux de sa ville et ceux de tous)
        if (!city_message_brutus_visible(city_message_get(i))) {
            continue;
        }
        int type = city_message_get(i)->message_type;
        if (type == MESSAGE_ROAD_TO_ROME_WARNING) {
            vus |= 1;
        } else if (type == MESSAGE_ROAD_TO_ROME_OBSTRUCTED) {
            vus |= 2;
        } else if (type == MESSAGE_ROAD_TO_ROME_BLOCKED) {
            vus |= 4;
        }
    }
    return vus;
}
