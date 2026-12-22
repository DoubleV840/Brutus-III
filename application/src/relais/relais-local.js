// Brutus III pour ordinateur : le relais d'une partie « En local », lancé par l'application de l'hôte.
//
// C'est le code du relais Cloudflare (serveur-multi/src, copié dans genere/ par outils/construire.mjs) qui décide
// de tout : salons, codes, jetons, origines, destinataires, rapports. Ce fichier ne fait que le brancher sur un
// serveur http + ws de Node, à travers l'imitation du runtime (runtime-cloudflare.js). Seule route en plus :
// GET /local/partie, la partie que l'hôte annonce (pour rejoindre avec le code court quand l'annonce n'arrive pas).
// Aucun fichier du jeu ne passe jamais par ici.
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { WebSocketServer } from "ws";

import { PORT_LOCAL } from "../reseau/code-local.js";
import { abandonner, brancher, creerEspaceSalons, creerKvFichiers, Response } from "./runtime-cloudflare.js";

const GENERE = path.resolve(import.meta.dirname, "..", "..", "genere", "serveur-multi");

/** Ports essayés par l'hôte, dans l'ordre (le code court en garde l'indice, de 0 à 7). */
export const PORTS_LOCAUX = Array.from({ length: 8 }, (_, i) => PORT_LOCAL + i);
const CORPS_MAX = 1 << 20;

async function chargerWorker() {
  const index = path.join(GENERE, "index.js");
  if (!fs.existsSync(index)) {
    throw new Error("Relais local absent : lancer « node outils/construire.mjs » dans application/.");
  }
  const module = await import(new URL("file://" + index).href);
  const vars = JSON.parse(fs.readFileSync(path.join(GENERE, "vars.json"), "utf8"));
  return { worker: module.default, Salon: module.Salon, vars };
}

function versRequete(req, corps) {
  const entetes = new Headers();
  for (let i = 0; i < req.rawHeaders.length; i += 2) {
    try {
      entetes.append(req.rawHeaders[i], req.rawHeaders[i + 1]);
    } catch {
      // en-tête refusé par Headers : sans effet sur le relais
    }
  }
  const url = new URL(req.url, "http://" + (req.headers.host || "relais-local"));
  return new Request(url, { method: req.method, headers: entetes, body: corps && corps.length ? corps : undefined });
}

function lireCorps(req) {
  return new Promise((resoudre, rejeter) => {
    const morceaux = [];
    let taille = 0;
    req.on("data", (m) => {
      taille += m.length;
      if (taille > CORPS_MAX) {
        rejeter(new Error("trop gros"));
        req.destroy();
        return;
      }
      morceaux.push(m);
    });
    req.on("end", () => resoudre(Buffer.concat(morceaux)));
    req.on("error", rejeter);
  });
}

function cleValide(cle) {
  return typeof cle === "string" && /^[A-Za-z0-9+/]{22}==$/.test(cle) && Buffer.from(cle, "base64").length === 16;
}

function ecouter(serveur, hote, ports) {
  return new Promise((resoudre, rejeter) => {
    let i = 0;
    const essayer = () => {
      const surErreur = (e) => {
        serveur.off("listening", surEcoute);
        if (e.code === "EADDRINUSE" && i < ports.length - 1) {
          i++;
          essayer();
        } else {
          rejeter(e);
        }
      };
      const surEcoute = () => {
        serveur.off("error", surErreur);
        resoudre(serveur.address().port);
      };
      serveur.once("error", surErreur);
      serveur.once("listening", surEcoute);
      serveur.listen(ports[i], hote);
    };
    essayer();
  });
}

/**
 * Démarre le relais local. `vars` remplace des variables de wrangler.jsonc ; `dossierRapports` reçoit les rapports
 * de partie (liaison RAPPORTS). Retourne { base, http, port, arreter(), definirPartie(objet|null) } ; base et http
 * visent 127.0.0.1 quand le relais écoute sur toutes les interfaces (la page de l'hôte passe par là).
 */
export async function demarrerRelaisLocal({ hote = "0.0.0.0", ports = PORTS_LOCAUX, vars = {}, dossierRapports } = {}) {
  const { worker, Salon, vars: defauts } = await chargerWorker();
  const env = {};
  for (const [nom, valeur] of Object.entries({ ...defauts, ...vars })) env[nom] = String(valeur);
  if (dossierRapports) env.RAPPORTS = creerKvFichiers(dossierRapports);
  env.SALONS = creerEspaceSalons(Salon, env);
  let partie = null;

  const serveur = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, "http://relais-local");
      if (url.pathname === "/local/partie") {
        if (req.method !== "GET" || !partie) {
          res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("Aucune partie.\n");
        } else {
          res.writeHead(200, { "content-type": "application/json; charset=utf-8" }).end(JSON.stringify(partie));
        }
        return;
      }
      const corps = req.method === "GET" || req.method === "HEAD" ? null : await lireCorps(req);
      const reponse = await worker.fetch(versRequete(req, corps), env);
      const entetes = {};
      reponse.headers.forEach((v, k) => { entetes[k] = v; });
      res.writeHead(reponse.status, entetes).end(Buffer.from(await reponse.arrayBuffer()));
    } catch (e) {
      if (!res.headersSent) res.writeHead(e.message === "trop gros" ? 413 : 500);
      res.end();
    }
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 << 20 });
  serveur.on("upgrade", async (req, socket, tete) => {
    socket.on("error", () => {});
    let reponse;
    try {
      // Poignée de main WebSocket invalide : refusée avant le Worker (sinon il donnerait une place à un fantôme).
      const cle = req.headers["sec-websocket-key"];
      reponse = req.headers["sec-websocket-version"] !== "13" || !cleValide(cle)
        ? new Response("Poignée de main WebSocket invalide.\n", { status: 400 })
        : await worker.fetch(versRequete(req, null), env);
    } catch (e) {
      console.error("[relais local]", e);
      reponse = new Response("Erreur du relais local.\n", { status: 500 });
    }
    if (reponse.status === 101 && reponse.webSocket) {
      let branche = false;
      socket.once("close", () => {
        if (!branche) abandonner(reponse.webSocket);
      });
      if (socket.destroyed) {
        abandonner(reponse.webSocket);
        return;
      }
      wss.handleUpgrade(req, socket, tete, (reel) => {
        branche = true;
        brancher(reponse.webSocket, reel);
      });
      return;
    }
    const corps = Buffer.from(await reponse.arrayBuffer());
    let tetes = `HTTP/1.1 ${reponse.status} ${http.STATUS_CODES[reponse.status] || ""}\r\n`;
    reponse.headers.forEach((v, k) => { if (k !== "content-length") tetes += `${k}: ${v}\r\n`; });
    socket.end(tetes + `content-length: ${corps.length}\r\nconnection: close\r\n\r\n` + corps.toString("latin1"), "latin1");
  });

  const port = await ecouter(serveur, hote, ports);
  const visible = hote === "0.0.0.0" || hote === "::" ? "127.0.0.1" : hote;
  return {
    base: `ws://${visible}:${port}`,
    http: `http://${visible}:${port}/`,
    port,
    definirPartie(objet) {
      partie = objet ? structuredClone(objet) : null;
    },
    arreter() {
      env.SALONS.arreter();
      for (const c of wss.clients) c.terminate();
      return new Promise((resoudre) => {
        serveur.close(() => resoudre());
        serveur.closeAllConnections?.();
      });
    },
  };
}
