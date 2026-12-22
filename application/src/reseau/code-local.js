// Brutus III pour ordinateur : code court d'une partie « En local ».
//
// Quand la box bloque l'annonce sur le réseau, l'invité tape le code de 6 caractères affiché chez l'hôte. Ce code
// contient l'adresse de l'hôte sur le réseau de la maison, rien d'autre : N = classe·2^27 + indicePort·2^24 + bits,
// écrit en base 31 avec l'alphabet des codes de salon (6 chiffres, poids fort d'abord ; 31^6 > 2^29).
//   classe 0 : 10.a.b.c        (24 bits : a.b.c)
//   classe 1 : 172.16-31.b.c   (20 bits : 4 bits pour 16-31, puis b.c)
//   classe 2 : 192.168.b.c     (16 bits)
//   classe 3 : 169.254.b.c     (16 bits : câble direct, adresse que l'ordinateur se donne seul)
//   indicePort : 0 à 7, port PORT_LOCAL + indicePort.
// Le salon lui-même est demandé ensuite au relais de l'hôte (GET /local/partie).
import dgram from "node:dgram";
import os from "node:os";

import { ALPHABET_CODE, codeValide, LONGUEUR_CODE } from "../../genere/serveur-multi/protocole.js";

export const PORT_LOCAL = 47800;
const BASE = ALPHABET_CODE.length;

function octets(ip) {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(String(ip));
  if (!m) return null;
  const o = m.slice(1).map(Number);
  return o.every((n) => n <= 255) ? o : null;
}

/** Famille privée de l'adresse (0 à 3, voir plus haut) ou -1. */
function classe(o) {
  if (o[0] === 10) return 0;
  if (o[0] === 172 && o[1] >= 16 && o[1] <= 31) return 1;
  if (o[0] === 192 && o[1] === 168) return 2;
  if (o[0] === 169 && o[1] === 254) return 3;
  return -1;
}

/** Code de 6 caractères pour l'hôte à l'adresse `ip` écoutant sur PORT_LOCAL + indicePort, ou null. */
export function encoderCodeLocal(ip, indicePort) {
  const o = octets(ip);
  if (!o || !Number.isInteger(indicePort) || indicePort < 0 || indicePort > 7) return null;
  const c = classe(o);
  if (c < 0) return null;
  const bits = c === 0 ? (o[1] << 16) | (o[2] << 8) | o[3] : c === 1 ? ((o[1] - 16) << 16) | (o[2] << 8) | o[3] : (o[2] << 8) | o[3];
  let n = c * 2 ** 27 + indicePort * 2 ** 24 + bits;
  let code = "";
  for (let i = 0; i < LONGUEUR_CODE; i++) {
    code = ALPHABET_CODE[n % BASE] + code;
    n = Math.floor(n / BASE);
  }
  return code;
}

/** { ip, port } pour un code local (minuscules et espaces acceptés), ou null. */
export function decoderCodeLocal(code) {
  const texte = String(code ?? "").replace(/\s+/g, "").toUpperCase();
  if (texte.length !== LONGUEUR_CODE) return null;
  let n = 0;
  for (const car of texte) {
    const v = ALPHABET_CODE.indexOf(car);
    if (v < 0) return null;
    n = n * BASE + v;
  }
  if (n >= 2 ** 29) return null;
  const c = Math.floor(n / 2 ** 27);
  const indice = Math.floor(n / 2 ** 24) % 8;
  const bits = n % 2 ** 24;
  let o;
  if (c === 0) {
    o = [10, bits >> 16, (bits >> 8) & 255, bits & 255];
  } else if (c === 1) {
    if (bits >= 2 ** 20) return null;
    o = [172, 16 + (bits >> 16), (bits >> 8) & 255, bits & 255];
  } else {
    if (bits >= 2 ** 16) return null;
    o = [c === 2 ? 192 : 169, c === 2 ? 168 : 254, bits >> 8, bits & 255];
  }
  return { ip: o.join("."), port: PORT_LOCAL + indice };
}

const RANG = [2, 1, 0, 3]; // ordre de préférence par classe : 192.168, 172.16/12, 10/8, 169.254

// Cartes réseau virtuelles (machines virtuelles, WSL, Docker, VPN, partage Internet du Mac) : leur adresse privée
// ne mène pas aux autres joueurs. Elles passent après les vraies cartes.
const VIRTUELLES = /vEthernet|VirtualBox|vboxnet|VMware|vmnet|docker|bridge|utun|tun|tap|Hyper-V|WSL|Parallels|vnic|ZeroTier|Tailscale/i;

/**
 * Adresses IPv4 non internes de l'ordinateur : vraies cartes d'abord, privées d'abord (box, partage de connexion),
 * puis les autres.
 */
export function adressesLocales(interfaces = os.networkInterfaces()) {
  const liste = [];
  for (const [nom, adresses] of Object.entries(interfaces || {})) {
    for (const a of adresses || []) {
      if ((a.family === "IPv4" || a.family === 4) && !a.internal && octets(a.address)) {
        liste.push({ ip: a.address, virtuelle: VIRTUELLES.test(nom) });
      }
    }
  }
  const rang = (x) => {
    const c = classe(octets(x.ip));
    return (x.virtuelle ? 10 : 0) + (c < 0 ? 9 : RANG.indexOf(c));
  };
  return liste.map((x, i) => ({ ...x, i })).sort((a, b) => rang(a) - rang(b) || a.i - b.i).map((x) => x.ip);
}

/**
 * L'adresse de l'ordinateur à mettre dans le code, ou null : celle de la route par défaut (`parDefaut`, voir
 * adresseParDefaut) si elle est à l'ordinateur et peut avoir un code, sinon la première dans l'ordre ci-dessus.
 */
export function adresseDuCode(interfaces, parDefaut = null) {
  const liste = adressesLocales(interfaces).filter((ip) => encoderCodeLocal(ip, 0) !== null);
  return parDefaut && liste.includes(parDefaut) ? parDefaut : (liste[0] ?? null);
}

/**
 * Adresse que l'ordinateur utiliserait pour sortir du réseau (route par défaut), ou null. Aucun paquet n'est envoyé :
 * une socket UDP « connectée » suffit à le savoir, même sans internet tant que la box ou le téléphone fait la route.
 */
export function adresseParDefaut({ delaiMs = 500 } = {}) {
  return new Promise((resoudre) => {
    const s = dgram.createSocket("udp4");
    const fin = (ip) => {
      clearTimeout(minuterie);
      try { s.close(); } catch { /* déjà fermée */ }
      resoudre(ip);
    };
    const minuterie = setTimeout(() => fin(null), delaiMs);
    s.on("error", () => fin(null));
    try {
      s.connect(53, "1.1.1.1", (e) => {
        if (e) return fin(null);
        try { fin(s.address().address); } catch { fin(null); }
      });
    } catch {
      fin(null);
    }
  });
}

/** Code court de l'hôte dont le relais écoute sur `port`, avec le réseau du moment ; null s'il n'en a pas. */
export function codePourPort(port, { interfaces = os.networkInterfaces(), parDefaut = null } = {}) {
  const adresse = adresseDuCode(interfaces, parDefaut);
  return adresse ? encoderCodeLocal(adresse, port - PORT_LOCAL) : null;
}

/**
 * Invité : retrouve la partie de l'hôte à partir du code court seul (quand l'annonce n'arrive pas).
 * → { base, code, codeLocal, pseudo } ou { erreur } (texte pour le joueur).
 */
export async function trouverParCode(codeLocal, { fetch = globalThis.fetch, delaiMs = 4000 } = {}) {
  const adresse = decoderCodeLocal(codeLocal);
  if (!adresse) return { erreur: "Ce code ne correspond à aucune partie « En local »." };
  const introuvable = { erreur: "Aucune partie avec ce code sur ce réseau." };
  try {
    const r = await fetch(`http://${adresse.ip}:${adresse.port}/local/partie`, { signal: AbortSignal.timeout(delaiMs) });
    if (!r.ok) return introuvable;
    const p = await r.json();
    if (!p || typeof p.code !== "string" || !codeValide(p.code)) return introuvable;
    return {
      base: `ws://${adresse.ip}:${adresse.port}`, code: p.code,
      codeLocal: String(codeLocal).replace(/\s+/g, "").toUpperCase(), pseudo: typeof p.pseudo === "string" ? p.pseudo : "",
    };
  } catch {
    return introuvable;
  }
}
