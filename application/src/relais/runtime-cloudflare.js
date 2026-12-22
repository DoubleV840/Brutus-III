// Brutus III pour ordinateur : imitation minimale du runtime Cloudflare (Workers + Durable Objects), juste ce
// qu'utilise serveur-multi/src/index.js, pour faire tourner le relais chez l'hôte d'une partie « En local ».
//
// Le code du relais n'est pas réécrit : outils/construire.mjs le copie et remplace seulement son import de
// « cloudflare:workers » par ce module. Ce qui est imité :
//   - DurableObject, et un espace de salons (env.SALONS : idFromName, get(id).fetch) ;
//   - pour chaque salon, une file d'événements (fetch, messages, fermetures, alarme) traités un par un, comme les
//     portes d'entrée d'un Durable Object ; un stockage en mémoire (get, put, deleteAll, setAlarm) ;
//   - l'API WebSocket d'hibernation (acceptWebSocket, getWebSockets, serializeAttachment, réponse automatique) ;
//   - WebSocketPair et une Response qui accepte le statut 101 avec sa WebSocket ;
//   - un espace KV en fichiers (rapports de partie gardés dans un dossier chez l'hôte).
// Le serveur réel (http + ws) est dans relais-local.js ; brancher() relie une WebSocket du Worker à la vraie.
import fs from "node:fs";
import path from "node:path";

export const WebSocket = Object.freeze({ CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 });

export class DurableObject {
  constructor(ctx, env) {
    this.ctx = ctx;
    this.env = env;
  }
}

const ReponseNode = globalThis.Response;

/** Response de Node, qui accepte en plus { status: 101, webSocket } comme celle des Workers. */
// Symbole plutôt que champ privé : undici lit `status` pendant le constructeur parent, avant les champs privés.
const STATUT = Symbol("statut");

export class Response extends ReponseNode {
  constructor(corps, init) {
    if (init && init.status === 101) {
      super(null, { ...init, status: 200 });
      this[STATUT] = 101;
      this.webSocket = init.webSocket || null;
    } else {
      super(corps, init);
      this.webSocket = null;
    }
  }

  get status() {
    return this[STATUT] ?? super.status;
  }
}

export class WebSocketRequestResponsePair {
  constructor(request, response) {
    this.request = request;
    this.response = response;
  }
}

/** Extrémité « serveur » d'une WebSocketPair : celle que garde le Worker. */
class ExtremiteServeur {
  constructor() {
    this.readyState = WebSocket.CONNECTING;
    this.reel = null; // vraie WebSocket (ws), une fois la poignée de main faite
    this.attente = []; // messages envoyés par le Worker avant la poignée de main
    this.fermeture = null; // fermeture demandée avant la poignée de main
    this.attache = null;
    this.tags = [];
    this.surMessage = null;
    this.surFermeture = null;
  }

  accept() {
    this.readyState = WebSocket.OPEN;
  }

  send(donnees) {
    if (this.readyState !== WebSocket.OPEN) {
      throw new Error("WebSocket fermée");
    }
    if (this.reel) {
      envoyerReel(this.reel, donnees);
    } else {
      this.attente.push(donnees);
    }
  }

  close(code = 1000, raison = "") {
    if (this.readyState >= WebSocket.CLOSING) return;
    this.readyState = WebSocket.CLOSING;
    if (this.reel) {
      this.reel.close(code, raison);
    } else {
      this.fermeture = { code, raison };
    }
  }

  serializeAttachment(valeur) {
    this.attache = structuredClone(valeur);
  }

  deserializeAttachment() {
    return structuredClone(this.attache);
  }
}

class ExtremiteClient {
  constructor(serveur) {
    this.serveur = serveur;
  }
}

export class WebSocketPair {
  constructor() {
    const serveur = new ExtremiteServeur();
    this[0] = new ExtremiteClient(serveur);
    this[1] = serveur;
  }
}

function envoyerReel(reel, donnees) {
  if (typeof donnees === "string") {
    reel.send(donnees);
  } else if (donnees instanceof ArrayBuffer) {
    reel.send(Buffer.from(donnees), { binary: true });
  } else {
    reel.send(Buffer.from(donnees.buffer, donnees.byteOffset, donnees.byteLength), { binary: true });
  }
}

/** Relie l'extrémité serveur d'une paire (via l'extrémité client rendue dans la Response 101) à la vraie WebSocket. */
export function brancher(client, reel) {
  const ws = client.serveur;
  ws.reel = reel;
  for (const d of ws.attente) envoyerReel(reel, d);
  ws.attente = [];
  if (ws.fermeture) {
    reel.close(ws.fermeture.code, ws.fermeture.raison);
  }
  reel.on("message", (donnees, binaire) => {
    if (ws.readyState !== WebSocket.OPEN || !ws.surMessage) return;
    ws.surMessage(binaire ? donnees.buffer.slice(donnees.byteOffset, donnees.byteOffset + donnees.byteLength) : donnees.toString("utf8"));
  });
  reel.on("close", (code, raison) => {
    ws.readyState = WebSocket.CLOSED;
    ws.surFermeture?.(code, String(raison || ""), true);
  });
  reel.on("error", () => {
    // « close » suit toujours une erreur de ws.
  });
}

/**
 * La poignée de main n'a pas abouti après le 101 du Worker (client parti entre-temps) : l'extrémité serveur est
 * fermée comme le ferait Cloudflare, pour que le Worker libère la place (webSocketClose).
 */
export function abandonner(client) {
  const ws = client.serveur;
  if (ws.reel || ws.readyState === WebSocket.CLOSED) return;
  ws.readyState = WebSocket.CLOSED;
  ws.attente = [];
  ws.surFermeture?.(1006, "", false);
}

/**
 * Espace de Durable Objects (liaison env.SALONS). Une instance de `Classe` par nom, créée à la première demande.
 * `env` est l'objet passé aux instances (il contient l'espace lui-même, ajouté par l'appelant).
 */
export function creerEspaceSalons(Classe, env) {
  const salons = new Map();

  function creerSalon(nom) {
    const donnees = new Map();
    const sockets = new Set();
    let autoReponse = null;
    let minuterie = null;
    let file = Promise.resolve();
    const enFile = (f) => {
      const p = file.then(f);
      file = p.catch((e) => console.error("[relais local]", e));
      return p;
    };
    const salon = { donnees, sockets, enFile, arreter: () => clearTimeout(minuterie) };

    const ctx = {
      id: { name: nom, toString: () => nom },
      storage: {
        get: async (cle) => (donnees.has(cle) ? structuredClone(donnees.get(cle)) : undefined),
        put: async (cle, valeur) => {
          donnees.set(cle, structuredClone(valeur));
        },
        delete: async (cle) => donnees.delete(cle),
        deleteAll: async () => {
          donnees.clear();
        },
        setAlarm: async (quand) => {
          clearTimeout(minuterie);
          const t = quand instanceof Date ? quand.getTime() : Number(quand);
          minuterie = setTimeout(() => {
            minuterie = null;
            enFile(() => instance.alarm()).then(() => {
              if (donnees.size === 0 && sockets.size === 0 && salons.get(nom) === salon) salons.delete(nom);
            });
          }, Math.max(0, t - Date.now()));
          minuterie.unref?.();
        },
        deleteAlarm: async () => {
          clearTimeout(minuterie);
          minuterie = null;
        },
      },
      blockConcurrencyWhile: (f) => enFile(f),
      setWebSocketAutoResponse: (paire) => {
        autoReponse = paire || null;
      },
      acceptWebSocket: (ws, tags = []) => {
        ws.readyState = WebSocket.OPEN;
        ws.tags = tags;
        sockets.add(ws);
        ws.surMessage = (m) => {
          if (autoReponse && m === autoReponse.request) {
            try { ws.send(autoReponse.response); } catch { /* fermée */ }
            return;
          }
          enFile(() => instance.webSocketMessage(ws, m));
        };
        ws.surFermeture = (code, raison, propre) => {
          enFile(() => instance.webSocketClose(ws, code, raison, propre)).finally(() => sockets.delete(ws));
        };
      },
      getWebSockets: (tag) => [...sockets].filter((ws) => ws.readyState !== WebSocket.CLOSED && (!tag || ws.tags.includes(tag))),
    };
    const instance = new Classe(ctx, env);
    salon.fetch = (requete) => enFile(() => instance.fetch(requete));
    return salon;
  }

  function obtenir(nom) {
    let s = salons.get(nom);
    if (!s) {
      s = creerSalon(nom);
      salons.set(nom, s);
    }
    return s;
  }

  return {
    idFromName: (nom) => String(nom),
    get: (id) => ({ fetch: (requete) => obtenir(String(id)).fetch(requete) }),
    salons,
    arreter() {
      for (const s of salons.values()) s.arreter();
      salons.clear();
    },
  };
}

/**
 * Espace KV rangé dans un dossier : un fichier par clé (nom encodé : il ne peut pas sortir du dossier).
 * L'expiration demandée n'est pas appliquée : chez l'hôte, les rapports restent jusqu'à ce qu'on les efface.
 */
export function creerKvFichiers(dossier) {
  const SUFFIXE = ".json";
  const fichier = (cle) => path.join(dossier, encodeURIComponent(String(cle)) + SUFFIXE);
  return {
    dossier,
    async put(cle, valeur) {
      fs.mkdirSync(dossier, { recursive: true });
      fs.writeFileSync(fichier(cle), String(valeur));
    },
    async get(cle) {
      try {
        return fs.readFileSync(fichier(cle), "utf8");
      } catch {
        return null;
      }
    },
    async list({ prefix = "", limit = 1000 } = {}) {
      let noms = [];
      try {
        noms = fs.readdirSync(dossier);
      } catch {
        // dossier pas encore créé
      }
      const cles = noms.filter((n) => n.endsWith(SUFFIXE)).map((n) => {
        try { return decodeURIComponent(n.slice(0, -SUFFIXE.length)); } catch { return null; }
      }).filter((c) => c !== null && c.startsWith(prefix)).sort();
      return { keys: cles.slice(0, limit).map((name) => ({ name })), list_complete: cles.length <= limit };
    },
  };
}
