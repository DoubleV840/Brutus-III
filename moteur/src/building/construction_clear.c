#include "construction_clear.h"

#include "building/building.h"
#include "building/connectable.h"
#include "building/construction.h"
#include "multijoueur/commande.h"
#include "building/rotation.h"
#include "building/monument.h"
#include "building/properties.h"
#include "city/figures.h"
#include "city/warning.h"
#include "core/config.h"
#include "core/string.h"
#include "figure/roamer_preview.h"
#include "figuretype/migrant.h"
#include "game/undo.h"
#include "graphics/color.h"
#include "graphics/window.h"
#include "map/aqueduct.h"
#include "map/bridge.h"
#include "map/building.h"
#include "map/building_tiles.h"
#include "map/grid.h"
#include "map/property.h"
#include "map/routing_terrain.h"
#include "map/terrain.h"
#include "map/tiles.h"
#include "multijoueur/commande.h" // Brutus III
#include "multijoueur/versus.h" // Brutus III
#include "translation/translation.h"
#include "window/popup_dialog.h"

#include <string.h>

static struct {
    int x_start;
    int y_start;
    int x_end;
    int y_end;
    int bridge_confirmed;
    int fort_confirmed;
    int monument_confirmed;
    int repair_confirmed;
    int repair_cost;
    int repairable_buildings[1000];
} confirm;

// Brutus III : zone de la confirmation affichée chez le joueur local (fort, pont, monument,
// réparation). Écrite seulement quand la fenêtre s'ouvre chez lui : la commande d'un autre
// joueur exécutée entre-temps ne la change pas.
static struct {
    int x_start;
    int y_start;
    int x_end;
    int y_end;
} confirmation_locale;

static void noter_confirmation_locale(void)
{
    confirmation_locale.x_start = confirm.x_start;
    confirmation_locale.y_start = confirm.y_start;
    confirmation_locale.x_end = confirm.x_end;
    confirmation_locale.y_end = confirm.y_end;
}

static building *get_deletable_building(int grid_offset)
{
    int building_id = map_building_at(grid_offset);
    if (!building_id) {
        return 0;
    }
    building *b = building_main(building_get(building_id));
    if (b->type == BUILDING_BURNING_RUIN || b->type == BUILDING_NATIVE_CROPS ||
        b->type == BUILDING_NATIVE_HUT || b->type == BUILDING_NATIVE_HUT_ALT ||
        b->type == BUILDING_NATIVE_HUT_ALT_2 || b->type == BUILDING_NATIVE_LARGE_HUT_ALT ||
        b->type == BUILDING_NATIVE_LARGE_HUT_ALT_2 ||
        b->type == BUILDING_NATIVE_MEETING || b->type == BUILDING_NATIVE_MONUMENT ||
        b->type == BUILDING_NATIVE_DECORATION || b->type == BUILDING_NATIVE_WATCHTOWER ||
        b->type == BUILDING_NATIVE_WELL || b->type == BUILDING_NATIVE_PALISADE ||
        building_properties_for_type(b->type)->shared) {
        return 0;
    }
    if (b->state == BUILDING_STATE_DELETED_BY_PLAYER || b->is_deleted) {
        return 0;
    }
    // Brutus III : en Versus, on ne démolit que les bâtiments de sa ville (la ville active est celle du joueur
    // qui envoie l'ordre ; dans l'interface, celle du joueur local : l'aperçu ne marque pas ceux de l'autre)
    if (brutus_versus_ignorer(b->brutus_proprietaire)) {
        return 0;
    }
    return b;
}

unsigned int building_construction_clear_select(int x_start, int y_start, int x_end, int y_end)
{
    unsigned int items_placed = 0;

    int x_min, x_max, y_min, y_max;
    map_grid_start_end_to_area(x_start, y_start, x_end, y_end, &x_min, &y_min, &x_max, &y_max);

    for (int y = y_min; y <= y_max; y++) {
        for (int x = x_min; x <= x_max; x++) {

            int grid_offset = map_grid_offset(x, y);
            building *b = get_deletable_building(grid_offset);

            if (map_property_is_deleted(grid_offset) || (b && map_property_is_deleted(b->grid_offset))) {
                continue;
            }

            map_building_tiles_mark_deleting(grid_offset);

            if (map_terrain_is(grid_offset, TERRAIN_BUILDING) && !b) {
                continue; // continue to not calculate in the cost of undestroyable buidlings since they're TERRAIN_NOT_CLEAR
            }

            if (map_terrain_is(grid_offset, TERRAIN_BUILDING) && b) {
                items_placed++;
            } else if (map_terrain_is(grid_offset, TERRAIN_ROCK | TERRAIN_ELEVATION | TERRAIN_ACCESS_RAMP)) {
                continue;
            } else if (map_terrain_is(grid_offset, TERRAIN_WATER)) { // keep the "bridge is free" bug from C3
                continue;
            } else if (map_terrain_is(grid_offset, TERRAIN_MARSHLAND)) {
                continue;
            } else if (map_terrain_is(grid_offset, TERRAIN_BEACH)) {
                continue;
            } else if (map_terrain_is(grid_offset, TERRAIN_AQUEDUCT)) {
                items_placed++;
            } else if (map_terrain_is(grid_offset, TERRAIN_HIGHWAY)) {
                items_placed += map_tiles_clear_highway(grid_offset, 1);
            } else if (map_terrain_is(grid_offset, TERRAIN_NOT_CLEAR)) {
                items_placed++;
            }
        }
    }
    return items_placed;
}

static int is_shared_building_at(int grid_offset)
{
    int building_id = map_building_at(grid_offset);
    if (!building_id) {
        return 0;
    }
    building *b = building_main(building_get(building_id));
    return building_properties_for_type(b->type)->shared;
}

static unsigned int clear_land_confirmed(int x_start, int y_start, int x_end, int y_end)
{
    unsigned int items_placed = 0;
    game_undo_restore_building_state();
    game_undo_restore_map(0);
    int x_min, x_max, y_min, y_max;
    map_grid_start_end_to_area(x_start, y_start, x_end, y_end, &x_min, &y_min, &x_max, &y_max);

    int highways_removed = 0;
    int radius = 0;

    for (int y = y_min; y <= y_max; y++) {
        for (int x = x_min; x <= x_max; x++) {

            int grid_offset = map_grid_offset(x, y);
            if (map_terrain_is(grid_offset, TERRAIN_ROCK | TERRAIN_ELEVATION | TERRAIN_ACCESS_RAMP)) {
                continue;
            }
            if (map_terrain_is(grid_offset, TERRAIN_MARSHLAND)) {
                continue;
            }
            if (map_terrain_is(grid_offset, TERRAIN_BEACH)) {
                continue;
            }

            if (map_terrain_is(grid_offset, TERRAIN_BUILDING) && is_shared_building_at(grid_offset)) {

                building *b = building_get(map_building_at(grid_offset));
                game_undo_add_building(b);

                if (b->subtype.instances > 0) {
                    b->subtype.instances--;
                }
            }

            if (map_terrain_is(grid_offset, TERRAIN_BUILDING) && !map_is_bridge(grid_offset) &&
                !is_shared_building_at(grid_offset)) {

                building *b = get_deletable_building(grid_offset);
                if (!b) {
                    continue;
                }
                if (b->type == BUILDING_FORT_GROUND || building_is_fort(b->type)) {
                    if (confirm.fort_confirmed != 1) {
                        continue;
                    }
                    if (confirm.fort_confirmed == 1) {
                        game_undo_disable();
                    }
                }
                if (building_monument_is_monument(b)) {
                    if (confirm.monument_confirmed != 1) {
                        continue;
                    }
                    if (confirm.monument_confirmed == 1) {
                        game_undo_disable();
                    }
                }
                if (b->house_size && b->house_population) {
                    figure *homeless = figure_create_homeless(b, b->house_population, 1);
                    b->house_population = 0;
                    b->figure_id = homeless->id;
                }
                if (b->state != BUILDING_STATE_DELETED_BY_PLAYER) {
                    if (b->type == BUILDING_SHIPYARD && b->figure_id) {
                        figure *f = figure_get(b->figure_id);
                        f->state = FIGURE_STATE_DEAD;
                    }
                    items_placed++;
                    game_undo_add_building(b);
                }
                b->state = BUILDING_STATE_DELETED_BY_PLAYER;
                b->is_deleted = 1;
                building *space = b;
                for (int i = 0; i < 9; i++) {
                    if (space->prev_part_building_id <= 0) {
                        break;
                    }
                    space = building_get(space->prev_part_building_id);
                    game_undo_add_building(space);
                    space->state = BUILDING_STATE_DELETED_BY_PLAYER;
                }
                space = b;
                for (int i = 0; i < 9; i++) {
                    space = building_next(space);
                    if (space->id <= 0) {
                        break;
                    }
                    game_undo_add_building(space);
                    space->state = BUILDING_STATE_DELETED_BY_PLAYER;
                }
            } else if (map_terrain_is(grid_offset, TERRAIN_AQUEDUCT)) {
                map_terrain_remove(grid_offset, TERRAIN_CLEARABLE & ~TERRAIN_HIGHWAY);
                items_placed++;
                map_aqueduct_remove(grid_offset);
            } else if (map_terrain_is(grid_offset, TERRAIN_WATER)) { // only bridges fall here
                int figures_on_bridge = map_bridge_has_figures(grid_offset);
                if (city_figures_total_invading_enemies() > 3) { // 3 is also the amount to determine immigration
                    city_warning_show(WARNING_ENEMIES_PREVENT_BRIDGE_DESTRUCTION, NEW_WARNING_SLOT);
                } else if (figures_on_bridge == 2 || (figures_on_bridge && !config_get(CONFIG_GP_CH_ALWAYS_DESTROY_BRIDGES))) {
                    city_warning_show(WARNING_PEOPLE_ON_BRIDGE, NEW_WARNING_SLOT);
                } else if (confirm.bridge_confirmed == 1) {
                    map_bridge_remove(grid_offset, 0);
                    items_placed++;
                }
            } else if (map_terrain_is(grid_offset, TERRAIN_HIGHWAY)) {
                int next_highways_removed = map_tiles_clear_highway(grid_offset, 0);
                highways_removed += next_highways_removed;
                items_placed += next_highways_removed;
            } else if (map_terrain_is(grid_offset, TERRAIN_NOT_CLEAR)) {
                if (map_terrain_is(grid_offset, TERRAIN_ROAD | TERRAIN_GARDEN)) {
                    map_property_clear_plaza_earthquake_or_overgrown_garden(grid_offset);
                }
                if (map_terrain_is(grid_offset, TERRAIN_RUBBLE)) {
                    //rubble state handling:

                    if (map_building_rubble_building_id(grid_offset)) {

                        int rubble_id = map_building_rubble_building_id(grid_offset);
                        if (rubble_id) {
                            map_building_set_rubble_grid_building_id(grid_offset, 0, 1); // remove rubble marker
                            building *rubble_building = building_get(rubble_id);

                            if (rubble_building->state == BUILDING_STATE_RUBBLE ||
                                rubble_building->type == BUILDING_BURNING_RUIN) {
                                int ruins_left = map_building_ruins_left(rubble_id);
                                if (!ruins_left) { //dont remove buildings until their last rubble is gone
                                    rubble_building->state = BUILDING_STATE_DELETED_BY_GAME;
                                }
                            } else if (rubble_building->state == BUILDING_STATE_UNUSED) {
                                // intentional fallthrough - unused buildings are corrupt if they exist on the grid.
                                // dont change state, just remove reference on the grid - addressed after if {} block
                            } else {
                                rubble_building->state = BUILDING_STATE_DELETED_BY_GAME;
                            }
                        }
                    }
                }
                map_terrain_remove(grid_offset, TERRAIN_CLEARABLE);
                items_placed++;
            }
        }
    }

    if (x_max - x_min <= y_max - y_min) {
        radius = y_max - y_min + 3;
    } else {
        radius = x_max - x_min + 3;
    }
    if (highways_removed) {
        x_min -= 1;
        y_min -= 1;
        x_max += 1;
        y_max += 1;
    }
    map_tiles_update_region_empty_land(x_min, y_min, x_max, y_max);
    map_tiles_update_region_meadow(x_min, y_min, x_max, y_max);
    map_tiles_update_region_rubble(x_min, y_min, x_max, y_max);
    map_tiles_update_all_gardens();
    map_tiles_update_area_roads(x_min, y_min, radius);
    map_tiles_update_area_highways(x_min - 1, y_min - 1, radius);
    map_tiles_update_all_plazas();
    map_tiles_update_region_aqueducts(x_min - 3, y_min - 3, x_max + 3, y_max + 3);
    map_routing_update_land();
    map_routing_update_walls();
    map_routing_update_water();
    building_update_state(); // the update of b state is needed to determine the right images for walls/palisades
    map_tiles_update_area_walls(x_min, y_min, radius + 1);
    building_connectable_update_connections();
    figure_roamer_preview_reset(BUILDING_CLEAR_LAND);
    window_invalidate();

    return items_placed;
}

// Brutus III : la réponse à la confirmation devient une commande (appliquée au tick suivant)
static void envoyer_confirmation(int quoi, int accepted)
{
    int32_t p[6] = { confirmation_locale.x_start, confirmation_locale.y_start,
        confirmation_locale.x_end, confirmation_locale.y_end, quoi, accepted == 1 };
    brutus_commande_envoyer(BRUTUS_CMD_DEMOLIR_CONFIRME, 6, p);
}

static void confirm_delete_fort(int accepted, int checked)
{
    envoyer_confirmation(1, accepted); // Brutus III
}

static void confirm_delete_bridge(int accepted, int checked)
{
    envoyer_confirmation(2, accepted); // Brutus III
}

static void confirm_delete_monument(int accepted, int checked)
{
    envoyer_confirmation(3, accepted); // Brutus III
}

static void scan_auto_confirm(int x_start, int y_start, int x_end, int y_end); // Brutus III

void building_construction_brutus_demolir_confirme(int x_start, int y_start, int x_end, int y_end,
    int quoi, int accepte)
{
    // Brutus III : reproduit l'état de confirmation de building_construction_clear_land()
    confirm.fort_confirmed = 0;
    confirm.bridge_confirmed = 0;
    confirm.monument_confirmed = 0;
    confirm.repair_confirmed = 0;
    scan_auto_confirm(x_start, y_start, x_end, y_end);
    int valeur = accepte ? 1 : -1;
    if (quoi == 1) {
        confirm.fort_confirmed = valeur;
    } else if (quoi == 2) {
        confirm.bridge_confirmed = valeur;
    } else if (quoi == 3) {
        confirm.monument_confirmed = valeur;
    }
    confirm.x_start = x_start;
    confirm.y_start = y_start;
    confirm.x_end = x_end;
    confirm.y_end = y_end;
    clear_land_confirmed(x_start, y_start, x_end, y_end);
}

static void scan_auto_confirm(int x_start, int y_start, int x_end, int y_end)
{
    int x_min, x_max, y_min, y_max;
    map_grid_start_end_to_area(x_start, y_start, x_end, y_end, &x_min, &y_min, &x_max, &y_max);
    for (int y = y_min; y <= y_max; y++) {
        for (int x = x_min; x <= x_max; x++) {
            int building_id = map_building_at(map_grid_offset(x, y));
            if (building_id && !brutus_versus_ignorer(building_get(building_id)->brutus_proprietaire)) { // Brutus III
                building *b = building_get(building_id);
                if (building_monument_is_monument(b) && building_monument_type_is_mini_monument(b->type)) {
                    confirm.monument_confirmed = 1;
                }
            }
        }
    }
}

unsigned int building_construction_clear_land(int x_start, int y_start, int x_end, int y_end)
{
    confirm.fort_confirmed = 0;
    confirm.bridge_confirmed = 0;
    confirm.monument_confirmed = 0;
    confirm.repair_confirmed = 0;

    int x_min, x_max, y_min, y_max;
    map_grid_start_end_to_area(x_start, y_start, x_end, y_end, &x_min, &y_min, &x_max, &y_max);

    int ask_confirm_bridge = 0;
    int ask_confirm_fort = 0;
    int ask_confirm_monument = 0;
    for (int y = y_min; y <= y_max; y++) {
        for (int x = x_min; x <= x_max; x++) {
            int grid_offset = map_grid_offset(x, y);
            int building_id = map_building_at(grid_offset);
            if (building_id && !brutus_versus_ignorer(building_get(building_id)->brutus_proprietaire)) { // Brutus III
                building *b = building_get(building_id);
                if (building_is_fort(b->type) || b->type == BUILDING_FORT_GROUND) {
                    ask_confirm_fort = 1;
                }
                if (building_monument_is_monument(b)) {
                    if (building_monument_type_is_mini_monument(b->type)) {
                        confirm.monument_confirmed = 1;
                    } else {
                        ask_confirm_monument = 1;
                    }
                }
            }
            if (map_is_bridge(grid_offset)) {
                ask_confirm_bridge = 1;
            }

        }
    }
    confirm.x_start = x_start;
    confirm.y_start = y_start;
    confirm.x_end = x_end;
    confirm.y_end = y_end;
    // Brutus III : la confirmation ne s'ouvre que chez le joueur qui a envoyé la commande ;
    // sa réponse revient par la commande demolir-confirme. Le résultat est le même chez tous.
    int pour_moi = brutus_interface_pour_moi();
    if (pour_moi && (ask_confirm_fort || ask_confirm_monument || ask_confirm_bridge)) {
        noter_confirmation_locale();
    }
    if (ask_confirm_fort) {
        if (pour_moi) {
            window_popup_dialog_show(POPUP_DIALOG_DELETE_FORT, confirm_delete_fort, 2);
        }
        return BUILDING_CONSTRUCTION_CLEAR_LAND_INTERRUPTED;
    } else if (ask_confirm_monument) {
        if (pour_moi) {
            window_popup_dialog_show_confirmation(translation_for(TR_CONFIRM_DELETE_MONUMENT), 0, 0, confirm_delete_monument);
        }
        return BUILDING_CONSTRUCTION_CLEAR_LAND_INTERRUPTED;
    } else if (ask_confirm_bridge) {
        if (pour_moi) {
            window_popup_dialog_show(POPUP_DIALOG_DELETE_BRIDGE, confirm_delete_bridge, 2);
        }
        return BUILDING_CONSTRUCTION_CLEAR_LAND_INTERRUPTED;
    } else {
        return clear_land_confirmed(x_start, y_start, x_end, y_end);
    }
}

color_t building_construction_clear_color(void)
{
    if (building_construction_type() == BUILDING_CLEAR_LAND) {
        return COLOR_MASK_RED;
    } else if (building_construction_type() == BUILDING_REPAIR_LAND) {
        return COLOR_MASK_GREEN;
    }
    return COLOR_MASK_NONE;
}

static int was_building_counted(int building_id, int count_of_processed)
{
    for (int i = 0; i < count_of_processed; i++) {
        if (confirm.repairable_buildings[i] == building_id) {
            return 1;
        }
    }
    return 0;
}

static int repair_land_confirmed(int measure_only, int x_start, int y_start, int x_end, int y_end, int *buildings_count)
{
    grid_slice *slice = map_grid_get_grid_slice_from_corners(x_start, y_start, x_end, y_end);
    int repairable_buildings = 0;
    int repair_cost = 0;
    // Measure phase - count buildings and calculate cost
    for (int i = 0; i < slice->size; i++) {
        int grid_offset = slice->grid_offsets[i];
        if (measure_only) {
            map_property_mark_deleted(grid_offset);
        }
        int building_id = map_building_rubble_building_id(grid_offset);
        if (building_id) {
            building *b = building_get(building_id);
            if (building_can_repair(b)) {
                if (b->type == BUILDING_WAREHOUSE_SPACE) { // swap the b pointer for the main warehouse building
                    b = building_get(map_building_rubble_building_id(b->data.rubble.og_grid_offset));
                }
                if (!was_building_counted(b->id, repairable_buildings)) {
                    if (measure_only) {
                        repair_cost += building_repair_cost_at(slice->grid_offsets[i]);
                    } else {
                        repair_cost += building_repair_at(slice->grid_offsets[i]); // Actually perform the repair
                    }
                    if (!building_properties_for_type(b->type)->shared) {
                        confirm.repairable_buildings[repairable_buildings] = b->id;
                    }
                    repairable_buildings++;
                }
            } else {
                if (building_monument_is_limited(b->type)) {
                    city_warning_show(WARNING_REPAIR_MONUMENT, NEW_WARNING_SLOT);
                } else {
                    city_warning_show(WARNING_REPAIR_IMPOSSIBLE, NEW_WARNING_SLOT);
                }
            }
        }
    }
    if (buildings_count) {
        *buildings_count = repairable_buildings;
    }
    return repair_cost;
}

static void confirm_repair_buildings(int accepted, int checked)
{
    if (accepted == 1) {
        confirm.repair_confirmed = 1;
    } else {
        confirm.repair_confirmed = -1;
    }
    if (accepted == 1) {
        // Brutus III : la réparation passe par la file de commandes (BRUTUS_CMD_REPARER_CONFIRME)
        brutus_commande_4(BRUTUS_CMD_REPARER_CONFIRME, confirmation_locale.x_start, confirmation_locale.y_start,
            confirmation_locale.x_end, confirmation_locale.y_end);
    }
}

// Brutus III : exécution de la commande reparer-confirme
void building_construction_brutus_reparer_confirme(int x_start, int y_start, int x_end, int y_end)
{
    // Chantier 1 (12/2026) : la pose du bâtiment réparé vérifie le terrain requis du type choisi dans le menu
    // (building_construction_can_place_on_terrain) : celui du joueur local, pas celui de l'envoyeur. Comme en
    // solo, où l'outil « réparer » est en main quand on confirme, on le met le temps de la commande, puis l'état
    // d'interface du joueur local est remis (sinon une carrière choisie chez l'un fait échouer la réparation).
    building_construction_brutus_sauver();
    building_construction_set_type(BUILDING_REPAIR_LAND, 0);
    if (brutus_multijoueur_actif()) {
        // La variante d'un bâtiment réparé (tour, kiosque, colonne…) vient de la rotation locale : celle de chacun
        // diffère. En multijoueur, rotation par défaut le temps de la réparation (le solo garde la sienne).
        building_rotation_brutus_ecrire(0, 0, 1);
    }
    memset(confirm.repairable_buildings, 0, sizeof(confirm.repairable_buildings));
    repair_land_confirmed(0, x_start, y_start, x_end, y_end, 0);
    building_construction_brutus_restaurer();
}

int building_construction_repair_land(int measure_only, int x_start, int y_start, int x_end, int y_end, int *buildings_count)
{
    confirm.repair_confirmed = 0;
    memset(confirm.repairable_buildings, 0, sizeof(confirm.repairable_buildings)); // reset the array
    if (measure_only) {
        return repair_land_confirmed(measure_only, x_start, y_start, x_end, y_end, buildings_count);
    }

    int repairable_buildings = 0;    // First, measure to see if there are any repairable buildings and get the cost
    int repair_cost = repair_land_confirmed(1, x_start, y_start, x_end, y_end, &repairable_buildings);

    if (repairable_buildings > 0) {        // Store the coordinates and cost for the confirmation callback
        confirm.x_start = x_start;
        confirm.y_start = y_start;
        confirm.x_end = x_end;
        confirm.y_end = y_end;
        confirm.repair_cost = repair_cost;

        static uint8_t big_buffer[120];
        memset(big_buffer, 0, sizeof(big_buffer)); // Clear buffer
        const uint8_t *custom_text = translation_for(TR_CONFIRM_REPAIR_BUILDINGS_TITLE);

        int offset = 0;
        const uint8_t *prefix = translation_for(TR_CONFIRM_REPAIR_BUILDINGS);
        string_copy(prefix, &big_buffer[offset], sizeof(big_buffer) - offset);
        offset += string_length(prefix);
        big_buffer[offset++] = ' ';

        offset += string_from_int(&big_buffer[offset], repair_cost, 0);
        big_buffer[offset++] = ' ';

        const uint8_t *currency = lang_get_string(6, 0);
        string_copy(currency, &big_buffer[offset], sizeof(big_buffer) - offset);
        offset += string_length(currency);

        big_buffer[offset++] = '?';
        big_buffer[offset] = '\0';
        const uint8_t *pointer = big_buffer;

        // Brutus III : seulement chez le joueur qui a envoyé la commande construire (réparation)
        if (brutus_interface_pour_moi()) {
            noter_confirmation_locale();
            window_popup_dialog_show_confirmation(custom_text, pointer, 0, confirm_repair_buildings);
        }
        return repair_cost;
    } else {
        return 0;// No buildings to repair, return 0 cost
    }
}
