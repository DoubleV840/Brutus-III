// Découverte des parties « En local » : l'hôte annonce sa partie (UDP, multidiffusion + diffusion), les autres
// applications l'écoutent. Les tests « port : » ouvrent des sockets UDP (hors bac à sable).
import { after, describe, test } from "node:test";
import assert from "node:assert/strict";

import {
  adressesDiffusion, creerAnnonceur, creerEcouteur, identifiantAnnonce, libellePartie, lireAnnonce, paquetAnnonce,
} from "../src/reseau/decouverte.js";

const partie = { id: "a1b2c3", pseudo: "Willi", code: "ABCDEF", codeLocal: "GHJKMN", port: 47800, info: "Coop à 2", joueurs: 1, places: 2, protocole: 1 };
const attendre = (ms) => new Promise((r) => setTimeout(r, ms));

async function jusqua(condition, ms = 4000) {
  const fin = Date.now() + ms;
  while (Date.now() < fin) {
    if (condition()) return true;
    await attendre(25);
  }
  return false;
}

describe("annonces", () => {
  test("aller-retour, avec l'adresse source", () => {
    const lue = lireAnnonce(paquetAnnonce(partie), "192.168.1.23");
    assert.deepEqual(lue, { ...partie, adresse: "192.168.1.23" });
  });

  test("l'identifiant d'une application est accepté par les autres", () => {
    const a = identifiantAnnonce();
    const b = identifiantAnnonce();
    assert.notEqual(a, b);
    assert.ok(lireAnnonce(paquetAnnonce({ ...partie, id: a, info: "Coop à 2, carte Caesarea" }), "192.168.1.23"));
  });

  test("paquets invalides refusés", () => {
    const ok = JSON.parse(paquetAnnonce(partie).toString());
    const variantes = [
      Buffer.from("pas du json"),
      Buffer.from(JSON.stringify({ ...ok, brutus: 2 })),
      Buffer.from(JSON.stringify({ ...ok, code: "abc" })),
      Buffer.from(JSON.stringify({ ...ok, port: 70000 })),
      Buffer.from(JSON.stringify({ ...ok, id: undefined })),
      Buffer.from(JSON.stringify({ ...ok, pseudo: 12 })),
      Buffer.from(JSON.stringify({ ...ok, info: "x".repeat(2000) })),
      Buffer.from("[]"),
    ];
    for (const v of variantes) assert.equal(lireAnnonce(v, "192.168.1.23"), null, v.toString().slice(0, 60));
  });

  test("pseudo trop long ou avec des caractères de contrôle : nettoyé", () => {
    const lue = lireAnnonce(paquetAnnonce({ ...partie, pseudo: "Wi\u0007lli" + "x".repeat(40) }), "10.0.0.2");
    assert.equal(lue.pseudo, "Willi" + "x".repeat(15));
  });

  test("libellé : « Partie de <pseudo>, sur ce réseau »", () => {
    assert.equal(libellePartie({ pseudo: "Willi" }), "Partie de Willi, sur ce réseau");
    assert.equal(libellePartie({ pseudo: "" }), "Partie de Joueur 1, sur ce réseau");
  });

  test("adresses de diffusion : générale et de chaque interface", () => {
    const interfaces = {
      en0: [{ family: "IPv4", address: "192.168.1.23", netmask: "255.255.255.0", internal: false }],
      bridge100: [{ family: "IPv4", address: "172.20.10.2", netmask: "255.255.255.240", internal: false }],
      lo0: [{ family: "IPv4", address: "127.0.0.1", netmask: "255.0.0.0", internal: true }],
    };
    assert.deepEqual(adressesDiffusion(interfaces).sort(), ["172.20.10.15", "192.168.1.255", "255.255.255.255"]);
  });
});

describe("port : annonce et écoute sur le réseau", () => {
  const ouverts = [];
  after(() => ouverts.forEach((o) => o.arreter()));
  const port = 47000 + Math.floor(Math.random() * 900);

  test("port : la partie annoncée apparaît chez deux écouteurs, puis disparaît après l'arrêt", async () => {
    const vues = [[], []];
    const e1 = creerEcouteur({ port, expirationMs: 800, surChangement: (p) => { vues[0] = p; } });
    const e2 = creerEcouteur({ port, expirationMs: 800, surChangement: (p) => { vues[1] = p; } });
    ouverts.push(e1, e2);
    const annonceur = creerAnnonceur({ port, intervalleMs: 150 });
    ouverts.push(annonceur);
    annonceur.annoncer(partie);
    assert.ok(await jusqua(() => vues[0].length === 1 && vues[1].length === 1), "annonce reçue par les deux écouteurs");
    assert.equal(e1.parties()[0].pseudo, "Willi");
    assert.match(e1.parties()[0].adresse, /^\d+\.\d+\.\d+\.\d+$/);
    annonceur.annoncer(null);
    assert.ok(await jusqua(() => e1.parties().length === 0), "partie oubliée après l'arrêt de l'annonce");
  });

  test("port : partie complète écartée", async () => {
    const e = creerEcouteur({ port: port + 1, expirationMs: 800, surChangement: () => {} });
    ouverts.push(e);
    const annonceur = creerAnnonceur({ port: port + 1, intervalleMs: 150 });
    ouverts.push(annonceur);
    annonceur.annoncer({ ...partie, joueurs: 2, places: 2 });
    await attendre(600);
    assert.equal(e.parties().length, 0);
    annonceur.annoncer({ ...partie, joueurs: 1 });
    assert.ok(await jusqua(() => e.parties().length === 1));
  });
});
