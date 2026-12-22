// Brutus III pour ordinateur : trouver toute seule une partie « En local ».
//
// L'application de l'hôte annonce sa partie chaque seconde, en UDP, sur le port PORT_DECOUVERTE : vers le groupe de
// multidiffusion GROUPE et en diffusion (générale et propre à chaque interface : Wi-Fi, câble, partage de connexion).
// Les autres applications écoutent ce port et montrent « Partie de <pseudo>, sur ce réseau ». L'adresse retenue pour
// rejoindre est l'adresse source de l'annonce reçue : celle de l'interface par laquelle l'hôte est joignable.
// L'annonce ne contient que : pseudo, code du salon, code court, port du relais, ligne d'information, places.
import crypto from "node:crypto";
import dgram from "node:dgram";
import os from "node:os";

import { codeValide, INFO_MAX, nettoyerPseudo } from "../../genere/serveur-multi/protocole.js";

export const PORT_DECOUVERTE = 47809;
export const GROUPE = "239.255.47.80";
const TAILLE_MAX = 1024;

/** Paquet d'annonce (JSON en UTF-8). */
export function paquetAnnonce(p) {
  return Buffer.from(JSON.stringify({
    brutus: 1, id: p.id, pseudo: p.pseudo || "", code: p.code, codeLocal: p.codeLocal || null, port: p.port,
    info: p.info || "", joueurs: p.joueurs, places: p.places, protocole: p.protocole,
  }));
}

const entier = (v, min, max) => Number.isInteger(v) && v >= min && v <= max;

/** Annonce lue, avec `adresse` = adresse source ; null pour tout paquet invalide. */
export function lireAnnonce(octets, adresse) {
  if (!octets || octets.length > TAILLE_MAX) return null;
  let o;
  try {
    o = JSON.parse(octets.toString("utf8"));
  } catch {
    return null;
  }
  if (!o || typeof o !== "object" || Array.isArray(o) || o.brutus !== 1) return null;
  if (typeof o.id !== "string" || !/^[a-z0-9]{1,32}$/.test(o.id)) return null;
  if (typeof o.code !== "string" || !codeValide(o.code)) return null;
  if (o.codeLocal !== null && (typeof o.codeLocal !== "string" || !codeValide(o.codeLocal))) return null;
  if (!entier(o.port, 1, 65535) || !entier(o.joueurs, 0, 64) || !entier(o.places, 1, 64) || !entier(o.protocole, 0, 1e6)) return null;
  if (typeof o.pseudo !== "string" || typeof o.info !== "string" || o.info.length > INFO_MAX) return null;
  return {
    id: o.id, pseudo: nettoyerPseudo(o.pseudo), code: o.code, codeLocal: o.codeLocal, port: o.port, info: o.info,
    joueurs: o.joueurs, places: o.places, protocole: o.protocole, adresse: String(adresse),
  };
}

/** Identifiant d'une application qui annonce (16 caractères hexadécimaux, au format que lireAnnonce accepte). */
export function identifiantAnnonce() {
  return crypto.randomBytes(8).toString("hex");
}

export function libellePartie(p) {
  return "Partie de " + (p.pseudo || "Joueur 1") + ", sur ce réseau";
}

function ipv4Externes(interfaces) {
  const liste = [];
  for (const adresses of Object.values(interfaces || {})) {
    for (const a of adresses || []) {
      if ((a.family === "IPv4" || a.family === 4) && !a.internal) liste.push(a);
    }
  }
  return liste;
}

const versEntier = (ip) => ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
const versIp = (n) => [n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255].join(".");

/** 255.255.255.255 et l'adresse de diffusion de chaque interface IPv4 externe. */
export function adressesDiffusion(interfaces = os.networkInterfaces()) {
  const toutes = new Set(["255.255.255.255"]);
  for (const a of ipv4Externes(interfaces)) {
    if (!a.netmask) continue;
    toutes.add(versIp((versEntier(a.address) | (~versEntier(a.netmask) >>> 0)) >>> 0));
  }
  return [...toutes];
}

/**
 * Annonceur de l'hôte. annoncer(partie) envoie tout de suite puis toutes les `intervalleMs` ; annoncer(null) arrête.
 * Une socket générale (groupe par l'interface par défaut, 255.255.255.255) et une socket par interface (groupe et
 * diffusion propres à l'interface), refaites quand les adresses de l'ordinateur changent.
 */
export function creerAnnonceur({ port = PORT_DECOUVERTE, groupe = GROUPE, intervalleMs = 1000, interfaces = () => os.networkInterfaces() } = {}) {
  let partie = null;
  let minuterie = null;
  let parInterface = new Map(); // adresse → { socket, diffusion }
  const generale = ouvrirSocket(null);

  function ouvrirSocket(adresse) {
    const s = dgram.createSocket({ type: "udp4", reuseAddr: true });
    s.on("error", () => {});
    s.bind(adresse ? { address: adresse, port: 0 } : 0, () => {
      try {
        s.setBroadcast(true);
        s.setMulticastTTL(1);
        s.setMulticastLoopback(true);
        if (adresse) s.setMulticastInterface(adresse);
      } catch {
        // interface partie entre-temps
      }
      s.pret = true;
      if (partie) envoyer();
    });
    return s;
  }

  function actualiserInterfaces() {
    const actuelles = new Map(ipv4Externes(interfaces()).map((a) => [a.address, a]));
    for (const [adresse, e] of parInterface) {
      if (!actuelles.has(adresse)) {
        e.socket.close();
        parInterface.delete(adresse);
      }
    }
    for (const [adresse, a] of actuelles) {
      if (!parInterface.has(adresse)) {
        parInterface.set(adresse, { socket: ouvrirSocket(adresse), diffusion: adressesDiffusion({ x: [a] }).filter((d) => d !== "255.255.255.255") });
      }
    }
  }

  const ignorer = () => {};
  function envoyer() {
    if (!partie) return;
    const paquet = paquetAnnonce(partie);
    if (generale.pret) {
      generale.send(paquet, port, groupe, ignorer);
      generale.send(paquet, port, "255.255.255.255", ignorer);
    }
    for (const { socket, diffusion } of parInterface.values()) {
      if (!socket.pret) continue;
      socket.send(paquet, port, groupe, ignorer);
      for (const d of diffusion) socket.send(paquet, port, d, ignorer);
    }
  }

  return {
    annoncer(p) {
      partie = p ? { ...p } : null;
      clearInterval(minuterie);
      minuterie = null;
      if (!partie) return;
      actualiserInterfaces();
      envoyer();
      minuterie = setInterval(() => {
        actualiserInterfaces();
        envoyer();
      }, intervalleMs);
    },
    arreter() {
      clearInterval(minuterie);
      partie = null;
      try { generale.close(); } catch { /* déjà fermée */ }
      for (const e of parInterface.values()) {
        try { e.socket.close(); } catch { /* déjà fermée */ }
      }
      parInterface = new Map();
    },
  };
}

/**
 * Écoute des annonces. `surChangement(parties)` à chaque partie apparue, changée ou disparue (sans annonce depuis
 * `expirationMs`). Les parties complètes (joueurs >= places) sont écartées.
 */
export function creerEcouteur({ port = PORT_DECOUVERTE, groupe = GROUPE, expirationMs = 3500, surChangement = () => {}, interfaces = () => os.networkInterfaces() } = {}) {
  const vues = new Map(); // id → { partie, vu }
  const socket = dgram.createSocket({ type: "udp4", reuseAddr: true });
  socket.on("error", () => {});

  function rejoindreGroupe() {
    try { socket.addMembership(groupe); } catch { /* déjà membre, ou pas d'interface par défaut */ }
    for (const a of ipv4Externes(interfaces())) {
      try { socket.addMembership(groupe, a.address); } catch { /* déjà membre */ }
    }
  }

  const liste = () => [...vues.values()].map((v) => v.partie).sort((a, b) => a.pseudo.localeCompare(b.pseudo) || a.id.localeCompare(b.id));
  const signaler = () => surChangement(liste());

  socket.on("message", (octets, source) => {
    const p = lireAnnonce(octets, source.address);
    if (!p) return;
    const avant = vues.get(p.id);
    if (p.joueurs >= p.places) {
      if (avant) {
        vues.delete(p.id);
        signaler();
      }
      return;
    }
    // Annonce reçue par plusieurs chemins : on garde l'adresse déjà retenue tant qu'elle reste fraîche.
    const retenue = avant ? { ...p, adresse: avant.partie.adresse } : p;
    vues.set(p.id, { partie: retenue, vu: Date.now() });
    if (!avant || JSON.stringify(avant.partie) !== JSON.stringify(retenue)) signaler();
  });
  socket.bind(port, () => rejoindreGroupe());

  const menage = setInterval(() => {
    let change = false;
    for (const [id, v] of vues) {
      if (Date.now() - v.vu > expirationMs) {
        vues.delete(id);
        change = true;
      }
    }
    if (change) signaler();
    rejoindreGroupe(); // une interface apparue (câble branché, partage de connexion activé)
  }, Math.min(1000, Math.max(100, expirationMs / 4)));

  return {
    parties: liste,
    arreter() {
      clearInterval(menage);
      try { socket.close(); } catch { /* déjà fermée */ }
    },
  };
}
