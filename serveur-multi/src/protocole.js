// Brutus III : constantes et règles pures du protocole du relais (docs/protocole.md).
//
// Module à part : workerd traite CHAQUE export du module principal (src/index.js) comme un
// gestionnaire (ExportedHandler ou classe). Un export nommé de constante y fait échouer le
// chargement du Worker (« … is not of type ExportedHandler »). Le module principal ne doit
// donc exporter que `default` et la classe `Salon`.

export const VERSION_PROTOCOLE = 2; // chantier 2 : flux de jeu numéroté (données des TOUR, VITESSE, EMPREINTE)

// Taille maximale d'un message (binaire ou texte), en octets, en-tête compris.
export const TAILLE_MAX_MESSAGE = 65536;
export const TAILLE_ENTETE = 8;

// Codes de salon : 6 caractères, sans 0/O ni 1/I/L.
export const ALPHABET_CODE = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
export const LONGUEUR_CODE = 6;
export const ESSAIS_CREATION = 8;
// M12 : longueur maximale de la ligne d'information d'un salon (mode, carte, options ; paramètre « info » de /creer).
export const INFO_MAX = 200;
// Pseudo d'un joueur (paramètre « pseudo » de /creer et /rejoindre) : 20 caractères au plus.
export const PSEUDO_MAX = 20;

/** Pseudo nettoyé : sans caractères de contrôle, espaces resserrés, coupé à PSEUDO_MAX (chaîne vide si rien). */
export function nettoyerPseudo(texte) {
  return Array.from(String(texte || "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim())
    .slice(0, PSEUDO_MAX).join("").trim();
}

// Types des messages binaires (octet 0 de l'en-tête).
export const TYPE = {
  TOUR: 0x01,
  VITESSE: 0x02,
  EMPREINTE: 0x03,
  SAUVEGARDE_DEMANDE: 0x04,
  SAUVEGARDE: 0x05,
  CHAT: 0x10,
  PING: 0x11,
  PRESENCE: 0x12, // M7 : vue et curseur d'un joueur (jamais dans la simulation)
  SIGNAL: 0x13, // M7 : signal posé sur la carte
  PRET: 0x14, // lobby : le joueur est prêt (1) ou non (0) ; la partie démarre quand tous le sont
  CONNEXION: 0x15, // chantier 2 : signalisation de la connexion directe (WebRTC), à un joueur précis
};
export const TYPES_CONNUS = new Set(Object.values(TYPE));

// Destinataires (octet 2 de l'en-tête). 0 à 3 : un joueur précis.
export const DEST_TOUS = 0xff; // tout le salon, émetteur compris
export const DEST_AUTRES = 0xfe; // tout le salon sauf l'émetteur

// Types qui doivent aller à tout le salon, émetteur compris : sinon le flux diffère d'un
// joueur à l'autre et la partie se désynchronise sans aucune erreur.
export const TYPES_POUR_TOUS = new Set([TYPE.TOUR, TYPE.VITESSE, TYPE.EMPREINTE]);
// Types qui vont à un seul joueur (chantier 2 : la signalisation d'une connexion directe concerne une paire).
export const TYPES_POUR_UN = new Set([TYPE.CONNEXION]);

// Codes de fermeture WebSocket (4000-4999 : réservés aux applications).
export const FERMETURE = {
  "version": 4000,
  "salon-inconnu": 4001,
  "salon-plein": 4002,
  "jeton-invalide": 4003,
  "requete-invalide": 4004,
  "remplace": 4005,
  "expulse": 4006,
  "message-trop-gros": 4009,
  "trop-de-messages": 4010,
  "trop-de-connexions": 4011,
};

export const MESSAGES = {
  "version": "Une nouvelle version du jeu est en ligne : rechargez la page.",
  "trop-de-messages": "Trop de messages envoyés : connexion coupée pendant une minute.",
  "trop-de-connexions": "Trop de connexions depuis ton réseau : attends une minute.",
  "salon-inconnu": "Aucun salon avec ce code (ou il a été fermé).",
  "salon-plein": "Ce salon est complet.",
  "jeton-invalide": "Jeton de reconnexion inconnu pour ce salon.",
  "requete-invalide": "Requête invalide.",
  "remplace": "Ce joueur s'est reconnecté depuis une autre connexion.",
  "expulse": "L'hôte t'a retiré du salon.",
  "message-trop-gros": "Message trop gros (64 Kio au plus).",
  "message-invalide": "Message invalide (en-tête trop court, type ou destinataire inconnu).",
  "destinataire-interdit": "Destinataire interdit pour ce type de message.",
  "reserve-a-l-hote": "Seul l'hôte (joueur 0) peut faire cette demande.",
};

// Chantier 4 (12/2026) : origine de la page dans l'application pour ordinateur (Electron, protocole brutus://jeu).
export const ORIGINE_APPLICATION = "brutus://jeu";

export function origineAcceptee(origine) {
  // Pas d'en-tête Origin : client hors navigateur (démo Node, tests). Un tel client peut
  // de toute façon mettre l'origine qu'il veut ; la vérification protège les joueurs contre
  // une page d'un autre site ouverte dans leur navigateur, pas contre l'abus (voir M13).
  if (origine === null) return true;
  if (origine === "https://brutus.ivwi.fr") return true;
  if (origine === ORIGINE_APPLICATION) return true;
  return /^https?:\/\/(localhost|127\.0\.0\.1)(:\d{1,5})?$/.test(origine);
}

export function codeValide(code) {
  if (code.length !== LONGUEUR_CODE) return false;
  for (const c of code) {
    if (!ALPHABET_CODE.includes(c)) return false;
  }
  return true;
}

// Chantier 1 (12/2026) : rapports de partie. La page envoie, en cas de divergences à répétition, de
// récupération abandonnée ou à la demande du joueur (« Signaler un problème »), le journal du client réseau.
// Le relais le range dans KV (liaison RAPPORTS), 30 jours, 5 au plus par salon. Voir docs/protocole.md.
// Audit B1 (12/2026) : limite de débit. Chaque connexion a un seau de jetons : DEBIT_MESSAGES_PAR_S messages par
// seconde en continu, DEBIT_RAFALE d'un coup (le jeu à 500 % en envoie environ 115 par seconde). Au-delà, la
// connexion est fermée et la place de ce joueur refusée pendant DEBIT_BLOCAGE_MS. Un message reçu est facturé même
// refusé : seule la fermeture arrête la dépense. La limite par adresse IP (/creer, /rejoindre, /rapport) est la
// liaison LIMITE_ADRESSE de wrangler.jsonc.
export const DEBIT_MESSAGES_PAR_S = 300;
export const DEBIT_RAFALE = 600;
export const DEBIT_BLOCAGE_MS = 60000;
export const RAPPORT_TAILLE_MAX = 65536;
export const RAPPORTS_PAR_SALON = 5;
export const RAPPORT_DUREE_S = 2592000;
// Chantier 3 (12/2026) : quota global de rapports par jour (UTC), tous salons confondus. L'offre gratuite de KV
// permet 1 000 écritures par jour : un abus (beaucoup de salons créés) ne peut pas l'épuiser. Le compte est tenu
// par une instance spéciale du Durable Object, dont le nom n'est jamais un code de salon valide.
export const RAPPORTS_PAR_JOUR = 200;
export const NOM_QUOTA_RAPPORTS = "~quota-rapports";
// Rapports différés d'une partie « En local » (chantier 4) : gardés chez l'hôte, envoyés par l'application quand
// internet revient, marqués `enLocal: true`. Leur salon n'existe que sur le relais local de l'hôte : pas de salon
// exigé, mais l'origine de l'application et un quota du jour à part, qui ne prend rien aux parties en ligne.
export const RAPPORTS_LOCAUX_PAR_JOUR = 50;
export const NOM_QUOTA_RAPPORTS_LOCAUX = "~quota-rapports-locaux";
export const MOTIFS_RAPPORT = new Set(["divergences", "recuperation-abandonnee", "signalement"]);

export function rapportValide(objet) {
  if (!objet || typeof objet !== "object" || Array.isArray(objet)) return { ok: false, erreur: "objet attendu" };
  if (typeof objet.code !== "string" || !codeValide(objet.code)) return { ok: false, erreur: "code de salon invalide" };
  if (typeof objet.version !== "string") return { ok: false, erreur: "version attendue" };
  if (!MOTIFS_RAPPORT.has(objet.motif)) return { ok: false, erreur: "motif inconnu" };
  if (objet.enLocal !== undefined && typeof objet.enLocal !== "boolean") return { ok: false, erreur: "enLocal : booléen attendu" };
  if (!Array.isArray(objet.lignes) || objet.lignes.some((l) => typeof l !== "string")) {
    return { ok: false, erreur: "lignes : tableau de textes attendu" };
  }
  if (new TextEncoder().encode(JSON.stringify(objet)).length > RAPPORT_TAILLE_MAX) {
    return { ok: false, erreur: "rapport trop gros" };
  }
  return { ok: true };
}
