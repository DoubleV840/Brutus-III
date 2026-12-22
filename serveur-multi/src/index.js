// Brutus III : relais WebSocket multijoueur (mission M5).
//
// Un Worker (routage, origine, version) + un Durable Object « Salon » par code de salon.
// Le relais n'a AUCUNE logique de jeu : il lit l'en-tête de 8 octets des messages binaires
// (type, destinataire), écrit le numéro de l'émetteur, et transmet dans l'ordre d'arrivée.
// Protocole complet : docs/protocole.md.

import { DurableObject } from "cloudflare:workers";

// ATTENTION : ce module ne doit exporter que `default` et `Salon` (workerd prend tout autre
// export pour un gestionnaire et refuse de charger le Worker). Constantes : ./protocole.js.
import {
  ALPHABET_CODE, DEST_AUTRES, DEST_TOUS, ESSAIS_CREATION, FERMETURE, INFO_MAX, LONGUEUR_CODE, MESSAGES, nettoyerPseudo,
  TAILLE_ENTETE, TAILLE_MAX_MESSAGE, TYPE, TYPES_CONNUS, TYPES_POUR_TOUS, TYPES_POUR_UN, VERSION_PROTOCOLE,
  RAPPORT_DUREE_S, RAPPORT_TAILLE_MAX, RAPPORTS_PAR_SALON, RAPPORTS_PAR_JOUR, NOM_QUOTA_RAPPORTS,
  RAPPORTS_LOCAUX_PAR_JOUR, NOM_QUOTA_RAPPORTS_LOCAUX, ORIGINE_APPLICATION,
  DEBIT_MESSAGES_PAR_S, DEBIT_RAFALE, DEBIT_BLOCAGE_MS,
  codeValide, origineAcceptee, rapportValide,
} from "./protocole.js";

// ---------------------------------------------------------------------------
// Worker : routage
// ---------------------------------------------------------------------------

export default {
  async fetch(requete, env) {
    const url = new URL(requete.url);

    if (url.pathname === "/sante") {
      return new Response("ok\n", { headers: { "content-type": "text/plain" } });
    }

    if (url.pathname === "/rapport") {
      return recevoirRapport(requete, env);
    }

    const creer = url.pathname === "/creer";
    const rejoindre = url.pathname.match(/^\/rejoindre\/([^/]+)$/);
    if (!creer && !rejoindre) {
      return reponseTexte(404, "Inconnu. Voir docs/protocole.md.");
    }
    if (!origineAcceptee(requete.headers.get("Origin"))) {
      return reponseTexte(403, "Origine refusée.");
    }
    if ((requete.headers.get("Upgrade") || "").toLowerCase() !== "websocket") {
      return reponseTexte(426, "Connexion WebSocket attendue.");
    }
    if (!(await adresseAutorisee(requete, env))) {
      return refuser("trop-de-connexions");
    }

    // Refus « propres » : la connexion WebSocket est acceptée, puis un message d'erreur
    // JSON est envoyé et la connexion fermée avec un code 4xxx (un navigateur ne peut pas
    // lire le statut HTTP d'un échec de connexion WebSocket).
    if (url.searchParams.get("version") !== String(VERSION_PROTOCOLE)) {
      return refuser("version");
    }

    if (creer) {
      const max = joueursMax(env);
      const demande = url.searchParams.get("joueurs");
      const joueurs = demande === null ? 2 : Number(demande);
      if (!Number.isInteger(joueurs) || joueurs < 2 || joueurs > max) {
        return refuser("requete-invalide", `Nombre de joueurs : de 2 à ${max}.`);
      }
      // M12 : ligne d'information de la partie (mode, carte, options), montrée à tous dans le salon.
      // Du texte seulement, sans effet sur le relais ; coupée à INFO_MAX caractères.
      const info = (url.searchParams.get("info") || "").slice(0, INFO_MAX);
      for (let essai = 0; essai < ESSAIS_CREATION; essai++) {
        const code = nouveauCode();
        const reponse = await versSalon(env, code, requete, { action: "creer", joueurs, info, pseudo: url.searchParams.get("pseudo") });
        if (reponse.status !== 409) {
          return reponse; // 101 (salon créé) ou autre erreur
        }
      }
      return reponseTexte(503, "Impossible de créer un salon, réessaie.");
    }

    const code = rejoindre[1].toUpperCase();
    if (!codeValide(code)) {
      return refuser("salon-inconnu");
    }
    const jeton = url.searchParams.get("jeton");
    return versSalon(env, code, requete, { action: "rejoindre", jeton: jeton || "", pseudo: url.searchParams.get("pseudo") });
  },
};

function versSalon(env, code, requete, infos) {
  const stub = env.SALONS.get(env.SALONS.idFromName(code));
  const cible = new URL("https://salon/" + infos.action);
  cible.searchParams.set("code", code);
  if (infos.joueurs !== undefined) cible.searchParams.set("joueurs", String(infos.joueurs));
  if (infos.jeton) cible.searchParams.set("jeton", infos.jeton);
  if (infos.info) cible.searchParams.set("info", infos.info);
  if (infos.pseudo) cible.searchParams.set("pseudo", infos.pseudo); // M12
  return stub.fetch(new Request(cible, { headers: requete.headers }));
}

function nouveauCode() {
  // Tirage sans biais : on rejette les octets au-delà du plus grand multiple de 31.
  const n = ALPHABET_CODE.length;
  const limite = 256 - (256 % n);
  let code = "";
  while (code.length < LONGUEUR_CODE) {
    const octets = crypto.getRandomValues(new Uint8Array(16));
    for (const o of octets) {
      if (o < limite && code.length < LONGUEUR_CODE) code += ALPHABET_CODE[o % n];
    }
  }
  return code;
}

function nouveauJeton() {
  const octets = crypto.getRandomValues(new Uint8Array(16));
  return Array.from(octets, (o) => o.toString(16).padStart(2, "0")).join("");
}

function joueursMax(env) {
  const n = Number(env.JOUEURS_MAX);
  return Number.isInteger(n) && n >= 2 && n <= 4 ? n : 2;
}

function delaiFermetureMs(env) {
  const n = Number(env.DELAI_FERMETURE_S);
  return (Number.isFinite(n) && n > 0 ? n : 600) * 1000;
}

// Chantier 1 (12/2026) : rapport de partie envoyé par la page (journal du client réseau), rangé dans KV.
// Corps en text/plain (JSON) : pas de demande préalable CORS. Voir docs/protocole.md, « Rapports de partie ».
// Chantier 3 (12/2026) : origine exigée (un navigateur l'envoie toujours sur un POST d'un autre site), salon
// existant, compte tenu par le salon (plus de KV list, limitée elle aussi à 1 000 par jour sur l'offre gratuite),
// quota global du jour, corps lu avec un plafond, Vary: Origin, et 503 avec CORS si KV ou le salon échoue.
async function recevoirRapport(requete, env) {
  const origine = requete.headers.get("Origin");
  if (!origine || !origineAcceptee(origine)) {
    return reponseTexte(403, "Origine refusée.");
  }
  const repondre = (statut, texte) => {
    const r = texte ? reponseTexte(statut, texte) : new Response(null, { status: statut });
    r.headers.set("access-control-allow-origin", origine);
    r.headers.set("vary", "Origin");
    return r;
  };
  if (requete.method !== "POST") {
    return repondre(405, "POST attendu.");
  }
  if (!(await adresseAutorisee(requete, env))) {
    return repondre(429, "Trop de demandes depuis ton réseau : attends une minute.");
  }
  if (!env.RAPPORTS) {
    return repondre(503, "Rapports non configurés sur ce relais.");
  }
  if (Number(requete.headers.get("content-length") || 0) > RAPPORT_TAILLE_MAX) {
    return repondre(413, "Rapport trop gros.");
  }
  const texte = await lireCorpsBorne(requete, RAPPORT_TAILLE_MAX);
  if (texte === null) {
    return repondre(413, "Rapport trop gros.");
  }
  let objet;
  try {
    objet = JSON.parse(texte);
  } catch {
    return repondre(400, "JSON attendu.");
  }
  const valide = rapportValide(objet);
  if (!valide.ok) {
    return repondre(400, valide.erreur);
  }
  try {
    let quota;
    if (objet.enLocal === true) {
      // Partie « En local » (application pour ordinateur) : salon inconnu ici, quota du jour à part.
      if (origine !== ORIGINE_APPLICATION) {
        return repondre(403, "Origine refusée.");
      }
      quota = await demanderSalon(env, NOM_QUOTA_RAPPORTS_LOCAUX, "quota-rapport?max=" + RAPPORTS_LOCAUX_PAR_JOUR);
    } else {
      // Le salon d'abord (404 s'il n'existe pas, 429 s'il a déjà ses 5 rapports), puis le quota du jour.
      const salon = await demanderSalon(env, objet.code, "rapport");
      if (salon.status !== 200) {
        return repondre(salon.status, salon.status === 404 ? "Salon inconnu." : "Assez de rapports pour ce salon.");
      }
      quota = await demanderSalon(env, NOM_QUOTA_RAPPORTS, "quota-rapport?max=" + RAPPORTS_PAR_JOUR);
    }
    if (quota.status !== 200) {
      return repondre(429, "Assez de rapports pour aujourd'hui.");
    }
    const hasard = [...crypto.getRandomValues(new Uint8Array(4))].map((o) => o.toString(16).padStart(2, "0")).join("");
    await env.RAPPORTS.put("r:" + objet.code + ":" + new Date().toISOString() + ":" + hasard, texte, { expirationTtl: RAPPORT_DUREE_S });
  } catch {
    return repondre(503, "Rapport non rangé, réessaie plus tard.");
  }
  return repondre(204);
}

/** Chantier 3 : action interne d'un Durable Object (salon ou quota), sans WebSocket. */
function demanderSalon(env, nom, action) {
  const stub = env.SALONS.get(env.SALONS.idFromName(nom));
  return stub.fetch(new Request("https://salon/" + action, { method: "POST" }));
}

/** Chantier 3 : lit le corps sans dépasser `max` octets (null au-delà : la lecture s'arrête là). */
async function lireCorpsBorne(requete, max) {
  if (!requete.body) {
    return "";
  }
  const lecteur = requete.body.getReader();
  const morceaux = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lecteur.read();
    if (done) {
      break;
    }
    total += value.byteLength;
    if (total > max) {
      await lecteur.cancel().catch(() => {});
      return null;
    }
    morceaux.push(value);
  }
  const tout = new Uint8Array(total);
  let p = 0;
  for (const m of morceaux) {
    tout.set(m, p);
    p += m.byteLength;
  }
  return new TextDecoder().decode(tout);
}

function reponseTexte(statut, texte) {
  return new Response(texte + "\n", { status: statut, headers: { "content-type": "text/plain; charset=utf-8" } });
}

function erreurJson(code, message) {
  return JSON.stringify({ type: "erreur", code, message: message || MESSAGES[code] || code });
}

/**
 * Audit B1 : limite par adresse IP (liaison de limitation de Cloudflare LIMITE_ADRESSE, voir wrangler.jsonc).
 * Sans la liaison (relais « En local » de l'application) ou si elle échoue, rien n'est limité.
 */
async function adresseAutorisee(requete, env) {
  if (!env.LIMITE_ADRESSE) {
    return true;
  }
  try {
    const { success } = await env.LIMITE_ADRESSE.limit({ key: requete.headers.get("CF-Connecting-IP") || "local" });
    return success;
  } catch {
    return true;
  }
}

function refuser(code, message) {
  const [client, serveur] = Object.values(new WebSocketPair());
  serveur.accept();
  serveur.send(erreurJson(code, message));
  serveur.close(FERMETURE[code], code);
  return new Response(null, { status: 101, webSocket: client });
}

// ---------------------------------------------------------------------------
// Durable Object : un salon
// ---------------------------------------------------------------------------
//
// Stockage (clé « salon ») : { code, joueursMax, info, creeLe, jetons: [jeton du joueur 0, …] }.
// Le numéro d'un joueur est sa place dans `jetons` (ordre d'arrivée, 0 = hôte). Une place
// libérée par l'hôte (expulsion) vaut null et sera reprise par le prochain arrivant.
// Chaque WebSocket porte { joueur, actif } (serializeAttachment) : l'état survit à
// l'hibernation, rien d'utile n'est gardé seulement en mémoire.
//
// Concurrence : toutes les décisions (numéro attribué, connexion remplacée, connexion
// acceptée) sont prises SANS « await » entre elles ; les écritures du stockage ne sont
// attendues qu'à la fin. Deux arrivées simultanées ne peuvent donc pas se croiser.
//
// Alarme : tant que le salon existe, une alarme est posée (à chaque arrivée et à chaque
// départ, échéance = maintenant + délai). À l'échéance, s'il reste quelqu'un elle est
// reposée ; sinon le salon est effacé. Même si un départ n'a pas été vu (éviction du
// runtime), le salon finit donc par être fermé.

export class Salon extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.salon = null;
    // Audit B1 : seau de jetons de chaque connexion, et places refusées jusqu'à un instant donné (numéro → ms). En
    // mémoire seulement : après une mise en sommeil du salon, tout repart plein (sans conséquence).
    this.seaux = new Map();
    this.bloques = new Map();
    ctx.blockConcurrencyWhile(async () => {
      this.salon = (await ctx.storage.get("salon")) || null;
    });
    // Maintien de connexion sans réveiller l'objet : « ping » (texte) → « pong ».
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair("ping", "pong"));
  }

  async fetch(requete) {
    const url = new URL(requete.url);
    const action = url.pathname.slice(1);
    const code = url.searchParams.get("code");
    const pseudo = nettoyerPseudo(url.searchParams.get("pseudo")); // M12 : pseudo du joueur (facultatif)

    // Chantier 3 : rapports de partie. Le salon doit exister et en compte 5 au plus (RAPPORTS_PAR_SALON).
    if (action === "rapport") {
      if (!this.salon) {
        return new Response(null, { status: 404 });
      }
      const deja = this.salon.rapports || 0;
      if (deja >= RAPPORTS_PAR_SALON) {
        return new Response(null, { status: 429 });
      }
      this.salon.rapports = deja + 1;
      await this.ctx.storage.put("salon", this.salon);
      return new Response(null, { status: 200 });
    }
    // Chantier 3 : quota global du jour (instance NOM_QUOTA_RAPPORTS seulement, jamais un salon).
    if (action === "quota-rapport") {
      const jour = new Date().toISOString().slice(0, 10);
      const q = (await this.ctx.storage.get("quota")) || { jour, n: 0 };
      if (q.jour !== jour) {
        q.jour = jour;
        q.n = 0;
      }
      const max = Math.min(RAPPORTS_PAR_JOUR, Number(url.searchParams.get("max")) || RAPPORTS_PAR_JOUR);
      if (q.n >= max) {
        return new Response(null, { status: 429 });
      }
      q.n++;
      await this.ctx.storage.put("quota", q);
      return new Response(null, { status: 200 });
    }

    if (action === "creer") {
      if (this.salon) {
        return new Response("pris", { status: 409 }); // le Worker tire un autre code
      }
      this.salon = {
        code,
        joueursMax: Number(url.searchParams.get("joueurs")),
        info: (url.searchParams.get("info") || "").slice(0, INFO_MAX),
        creeLe: Date.now(),
        jetons: [nouveauJeton()],
        pseudos: [nettoyerPseudo(url.searchParams.get("pseudo"))], // M12
      };
      return this.accepter(0, false);
    }

    if (action === "rejoindre") {
      if (!this.salon) {
        return refuser("salon-inconnu");
      }
      const jeton = url.searchParams.get("jeton");
      if (jeton) {
        const joueur = this.salon.jetons.indexOf(jeton);
        if (joueur < 0) {
          return refuser("jeton-invalide");
        }
        if ((this.bloques.get(joueur) || 0) > Date.now()) {
          return refuser("trop-de-messages");
        }
        // Une ancienne connexion de ce joueur (onglet resté ouvert, réseau coupé non détecté)
        // est fermée : la nouvelle prend sa place.
        for (const ws of this.sockets(joueur)) {
          desactiver(ws, joueur);
          envoyer(ws, erreurJson("remplace"));
          fermer(ws, FERMETURE.remplace, "remplace");
        }
        if (pseudo) this.pseudo(joueur, pseudo); // au retour, le pseudo peut avoir changé
        return this.accepter(joueur, true);
      }
      // Première place libérée, sinon une nouvelle place.
      let joueur = this.salon.jetons.indexOf(null);
      if (joueur < 0) {
        if (this.salon.jetons.length >= this.salon.joueursMax) {
          return refuser("salon-plein");
        }
        joueur = this.salon.jetons.length;
      }
      this.salon.jetons[joueur] = nouveauJeton();
      this.pseudo(joueur, pseudo); // une place reprise perd le pseudo de l'ancien joueur
      return this.accepter(joueur, false);
    }

    return new Response("inconnu", { status: 404 });
  }

  /**
   * Accepte la connexion du joueur, lui envoie « bienvenue » et prévient les autres.
   * Tout est fait sans attente ; le stockage et l'alarme ne sont attendus qu'à la fin.
   */
  async accepter(joueur, reconnexion) {
    const [client, serveur] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(serveur, ["j" + joueur]);
    serveur.serializeAttachment({ joueur, actif: true });

    serveur.send(JSON.stringify({
      type: "bienvenue",
      version: VERSION_PROTOCOLE,
      code: this.salon.code,
      joueur,
      jeton: this.salon.jetons[joueur],
      joueursMax: this.salon.joueursMax,
      info: this.salon.info || "",
      reconnexion,
      joueurs: this.etatJoueurs(),
    }));
    this.annoncer({ type: reconnexion ? "joueur-revenu" : "joueur-arrive", joueur }, serveur);

    const ecritures = [this.ctx.storage.setAlarm(Date.now() + delaiFermetureMs(this.env))];
    ecritures.push(this.ctx.storage.put("salon", this.salon)); // M12 : aussi au retour (le pseudo peut changer)
    await Promise.all(ecritures);
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Envoie un message de session à toutes les connexions actives sauf `sauf`. */
  annoncer(message, sauf, restantes = this.actives()) {
    const texte = JSON.stringify({ ...message, joueurs: this.etatJoueurs(restantes) });
    for (const ws of restantes) {
      if (ws !== sauf) envoyer(ws, texte);
    }
  }

  /** Connexions actives (hors connexions retirées par le serveur). */
  actives() {
    return this.ctx.getWebSockets().filter((ws) => {
      const a = ws.deserializeAttachment();
      return a && a.actif && ws.readyState === WebSocket.OPEN;
    });
  }

  sockets(joueur) {
    return this.actives().filter((ws) => ws.deserializeAttachment().joueur === joueur);
  }

  /** M12 : pseudo d'une place (salons créés avant M12 : pas de tableau). */
  pseudo(joueur, pseudo) {
    if (!this.salon.pseudos) this.salon.pseudos = [];
    this.salon.pseudos[joueur] = pseudo || "";
  }

  /** État des places attribuées (les places libérées n'apparaissent pas). M12 : avec le pseudo de chacun. */
  etatJoueurs(actives = this.actives()) {
    const connectes = new Set(actives.map((ws) => ws.deserializeAttachment().joueur));
    const pseudos = this.salon.pseudos || [];
    const etat = [];
    this.salon.jetons.forEach((jeton, joueur) => {
      if (jeton !== null) etat.push({ joueur, connecte: connectes.has(joueur), pseudo: pseudos[joueur] || "" });
    });
    return etat;
  }

  // Aucun « await » avant la fin de ce chemin : les messages sont traités un par un, dans
  // l'ordre d'arrivée au salon, et chaque destinataire les reçoit dans ce même ordre.
  async webSocketMessage(ws, message) {
    const a = ws.deserializeAttachment();
    if (!a || !a.actif || !this.salon) return;

    // Audit B1 : seau de jetons de la connexion ; vide, elle est fermée et la place refusée une minute.
    const maintenant = Date.now();
    const seau = this.seaux.get(ws) || { jetons: DEBIT_RAFALE, t: maintenant };
    seau.jetons = Math.min(DEBIT_RAFALE, seau.jetons + ((maintenant - seau.t) * DEBIT_MESSAGES_PAR_S) / 1000) - 1;
    seau.t = maintenant;
    this.seaux.set(ws, seau);
    if (seau.jetons < 0) {
      this.seaux.delete(ws);
      this.bloques.set(a.joueur, maintenant + DEBIT_BLOCAGE_MS);
      desactiver(ws, a.joueur);
      envoyer(ws, erreurJson("trop-de-messages"));
      fermer(ws, FERMETURE["trop-de-messages"], "trop-de-messages");
      await this.annoncerDepart(a.joueur, ws);
      return;
    }

    const taille = typeof message === "string" ? new TextEncoder().encode(message).byteLength : message.byteLength;
    if (taille > TAILLE_MAX_MESSAGE) {
      // Rien n'est relayé ; la connexion est fermée (le client peut revenir avec son jeton).
      desactiver(ws, a.joueur);
      envoyer(ws, erreurJson("message-trop-gros"));
      fermer(ws, FERMETURE["message-trop-gros"], "message-trop-gros");
      await this.annoncerDepart(a.joueur, ws);
      return;
    }
    if (typeof message === "string") {
      await this.messageTexte(ws, a.joueur, message);
      return;
    }

    const octets = new Uint8Array(message);
    if (octets.length < TAILLE_ENTETE || !TYPES_CONNUS.has(octets[0])) {
      envoyer(ws, erreurJson("message-invalide"));
      return;
    }
    const type = octets[0];
    const dest = octets[2];
    if (dest !== DEST_TOUS && dest !== DEST_AUTRES && dest >= this.salon.joueursMax) {
      envoyer(ws, erreurJson("message-invalide"));
      return;
    }
    // TOUR, VITESSE, EMPREINTE : à tous, émetteur compris. SAUVEGARDE : l'hôte l'envoie à
    // qui il veut ; un invité seulement à l'hôte (cas d'un hôte qui a rechargé sa page).
    if ((TYPES_POUR_TOUS.has(type) && dest !== DEST_TOUS)
      || (TYPES_POUR_UN.has(type) && (dest === DEST_TOUS || dest === DEST_AUTRES))
      || (type === TYPE.SAUVEGARDE && a.joueur !== 0 && dest !== 0)) {
      envoyer(ws, erreurJson("destinataire-interdit"));
      return;
    }

    // Le serveur écrit l'émetteur : un joueur ne peut pas parler au nom d'un autre.
    octets[1] = a.joueur;
    for (const cible of this.actives()) {
      const j = cible.deserializeAttachment().joueur;
      if (dest === DEST_TOUS || (dest === DEST_AUTRES && cible !== ws) || dest === j) {
        envoyer(cible, octets);
      }
    }
  }

  /** Trames texte du client : seule la demande d'expulsion de l'hôte existe (et « ping »). */
  async messageTexte(ws, joueur, texte) {
    let m = null;
    try {
      m = JSON.parse(texte);
    } catch {
      // m reste null
    }
    if (!m || m.type !== "expulser") {
      envoyer(ws, erreurJson("message-invalide"));
      return;
    }
    if (joueur !== 0) {
      envoyer(ws, erreurJson("reserve-a-l-hote"));
      return;
    }
    const cible = m.joueur;
    if (!Number.isInteger(cible) || cible < 1 || cible >= this.salon.jetons.length || this.salon.jetons[cible] === null) {
      envoyer(ws, erreurJson("message-invalide", "Expulsion : numéro de joueur invalide."));
      return;
    }
    // La place est libérée et le jeton annulé, puis la connexion fermée, puis tous sont prévenus.
    this.salon.jetons[cible] = null;
    for (const autre of this.sockets(cible)) {
      desactiver(autre, cible);
      envoyer(autre, erreurJson("expulse"));
      fermer(autre, FERMETURE.expulse, "expulse");
    }
    this.annoncer({ type: "joueur-expulse", joueur: cible }, null);
    await this.ctx.storage.put("salon", this.salon);
  }

  async webSocketClose(ws) {
    this.seaux.delete(ws);
    await this.depart(ws);
  }

  async webSocketError(ws) {
    await this.depart(ws);
  }

  async depart(ws) {
    const a = ws.deserializeAttachment();
    fermer(ws, 1000, "au revoir");
    // Connexion déjà retirée par le serveur (remplacée, expulsée, message trop gros) : déjà traitée.
    if (!a || !a.actif) return;
    desactiver(ws, a.joueur);
    await this.annoncerDepart(a.joueur, ws);
  }

  /** Prévient les autres si `joueur` n'a plus de connexion ; salon vide : alarme de fermeture. */
  async annoncerDepart(joueurParti, ws) {
    if (!this.salon) return;
    const restantes = this.actives().filter((autre) => autre !== ws);
    if (!restantes.some((autre) => autre.deserializeAttachment().joueur === joueurParti)) {
      this.annoncer({ type: "joueur-parti", joueur: joueurParti }, null, restantes);
    }
    if (restantes.length === 0) {
      await this.ctx.storage.setAlarm(Date.now() + delaiFermetureMs(this.env));
    }
  }

  /** Échéance : salon vide → effacé (son code devient inconnu) ; sinon l'alarme est reposée. */
  async alarm() {
    if (!this.salon) return;
    if (this.actives().length > 0) {
      await this.ctx.storage.setAlarm(Date.now() + delaiFermetureMs(this.env));
      return;
    }
    // Le salon est oublié AVANT l'attente : un retour pendant l'effacement reçoit
    // « salon-inconnu » au lieu de rejoindre un salon fantôme.
    this.salon = null;
    await this.ctx.storage.deleteAll();
  }
}

function envoyer(ws, donnees) {
  try {
    ws.send(donnees);
  } catch {
    // Connexion en cours de fermeture : le départ sera traité par webSocketClose.
  }
}

function desactiver(ws, joueur) {
  try {
    ws.serializeAttachment({ joueur, actif: false });
  } catch {
    // Connexion déjà fermée : elle n'apparaît plus dans getWebSockets().
  }
}

function fermer(ws, code, raison) {
  try {
    ws.close(code, raison);
  } catch {
    // Déjà fermée.
  }
}
