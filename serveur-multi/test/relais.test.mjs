// Brutus III : tests du relais sur le vrai runtime (workerd, via l'API de wrangler).
// Lancer : cd serveur-multi && npm test   (il faut pouvoir ouvrir un port sur 127.0.0.1)
import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { randomBytes } from "node:crypto";

import {
  ClientRelais, DEST_AUTRES, DEST_TOUS, Reception, TAILLE_MAX_MESSAGE, TYPE,
  encoder, morceauxSauvegarde,
} from "../client/client.mjs";
import { demarrerRelais } from "../client/serveur-local.mjs";

const ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
let relais;
const ouverts = [];

function client(c) {
  ouverts.push(c);
  return c;
}

async function salonADeux() {
  const hote = client(ClientRelais.creer(relais.base));
  const b = await hote.bienvenue();
  const invite = client(ClientRelais.rejoindre(relais.base, b.code));
  await invite.bienvenue();
  await hote.attendreType("joueur-arrive");
  return { hote, invite, code: b.code };
}

async function refusAttendu(c, code, fermeture) {
  const e = await c.attendreType("erreur");
  assert.equal(e.code, code);
  const f = await fermetureRecue(c);
  if (f) assert.equal(f.code, fermeture);
}

/**
 * Fermeture par le serveur. Exigé : la trame de fermeture est reçue (readyState ≥ 2), en
 * 2 s au plus. L'événement « close » (et donc son code) est vérifié s'il arrive : en local
 * (wrangler 4.165 / workerd), quand le serveur ferme une connexion hibernée qui n'a encore
 * rien envoyé, la connexion TCP reste ouverte et « close » n'arrive pas (vu le 19/11/2026 ;
 * à revérifier en ligne en M13). Le client doit donc agir sur le message « erreur ».
 * Retourne { code, raison } ou null.
 */
async function fermetureRecue(c, delai = 2000) {
  let minuteur;
  const f = await Promise.race([c.ferme, new Promise((r) => { minuteur = setTimeout(() => r(null), delai); })]);
  clearTimeout(minuteur);
  assert.ok(f || c.ws.readyState >= 2, `aucune trame de fermeture en ${delai} ms (readyState ${c.ws.readyState})`);
  return f;
}

/**
 * Barrière sans attente fixe : `emetteur` envoie un CHAT témoin à tout le salon. Le salon
 * traite les messages dans l'ordre, donc quand un récepteur reçoit le témoin, tout ce qui lui
 * était destiné avant est arrivé. Retourne, pour chaque récepteur, les messages reçus avant.
 */
let numeroTemoin = 0;
async function barriere(emetteur, ...recepteurs) {
  const temoin = "témoin " + ++numeroTemoin;
  emetteur.envoyer(TYPE.CHAT, 0, new TextEncoder().encode(temoin), DEST_TOUS);
  const avant = [];
  for (const c of recepteurs) {
    const liste = [];
    for (;;) {
      const m = await c.attendre();
      if (m.binaire && new TextDecoder().decode(m.donnees) === temoin) break;
      liste.push(m);
    }
    avant.push(liste);
  }
  return avant;
}

/** Poignée de main WebSocket faite à la main : statut HTTP (101 accepté, 403 origine refusée…). */
function poignee(chemin, origine) {
  return new Promise((resoudre, rejeter) => {
    const headers = {
      Connection: "Upgrade",
      Upgrade: "websocket",
      "Sec-WebSocket-Version": "13",
      "Sec-WebSocket-Key": randomBytes(16).toString("base64"),
    };
    if (origine) headers.Origin = origine;
    const req = http.request(new URL(chemin, relais.http), { headers });
    req.on("upgrade", (res, socket) => {
      socket.destroy();
      resoudre(res.statusCode);
    });
    req.on("response", (res) => {
      res.resume();
      resoudre(res.statusCode);
    });
    req.on("error", rejeter);
    req.end();
  });
}

function memes(recu, attendu) {
  assert.ok(recu instanceof Uint8Array, "sauvegarde non reçue");
  assert.ok(Buffer.from(recu).equals(Buffer.from(attendu)), "sauvegarde différente");
}

async function recevoirSauvegarde(c) {
  const reception = new Reception();
  for (;;) {
    const m = await c.attendreType("binaire");
    if (m.type !== TYPE.SAUVEGARDE) continue;
    const complete = reception.ajouter(m.donnees);
    assert.equal(reception.erreur, null);
    if (complete) return { sauvegarde: complete, joueur: m.joueur, tick: m.tick };
  }
}

const attendreMs = (ms) => new Promise((r) => setTimeout(r, ms));

before(async () => {
  // Délai de fermeture court pour tester l'alarme ; 4 joueurs permis (comme en production).
  relais = await demarrerRelais({ DELAI_FERMETURE_S: 1, JOUEURS_MAX: 4 });
});

after(async () => {
  for (const c of ouverts) {
    try { c.ws.close(); } catch { /* déjà fermé */ }
  }
  await relais?.arreter();
});

describe("relais Brutus III", () => {
  // Chantier 1 (12/2026) : rapports de partie, rangés dans KV (liaison RAPPORTS simulée en local).
  async function envoyerRapport(corps, origine = "https://brutus.ivwi.fr") {
    const headers = { "content-type": "text/plain" };
    if (origine) headers.Origin = origine;
    return fetch(new URL("/rapport", relais.http), { method: "POST", headers, body: typeof corps === "string" ? corps : JSON.stringify(corps) });
  }

  test("rapport de partie : rangé (204), 6e du même salon refusé (429)", async () => {
    // Chantier 3 : le compte est tenu par le salon, qui doit exister.
    const a = await salonADeux();
    const b = await salonADeux();
    const r = { code: a.code, version: "test", motif: "divergences", lignes: ["0.0 s divergence"] };
    for (let i = 0; i < 5; i++) {
      const rep = await envoyerRapport(r);
      assert.equal(rep.status, 204, `rapport ${i + 1}`);
      assert.equal(rep.headers.get("access-control-allow-origin"), "https://brutus.ivwi.fr");
      assert.match(rep.headers.get("vary") || "", /Origin/);
    }
    assert.equal((await envoyerRapport(r)).status, 429);
    assert.equal((await envoyerRapport({ ...r, code: b.code })).status, 204, "un autre salon a son propre quota");
  });

  test("rapport de partie : origine inconnue (403), corps invalide (400), trop gros (413), GET (405)", async () => {
    const { code } = await salonADeux();
    const r = { code, version: "test", motif: "signalement", lignes: [] };
    assert.equal((await envoyerRapport(r, "https://autre.exemple")).status, 403);
    assert.equal((await envoyerRapport("pas du json")).status, 400);
    assert.equal((await envoyerRapport({ ...r, motif: "autre" })).status, 400);
    assert.equal((await envoyerRapport({ ...r, lignes: ["x".repeat(70000)] })).status, 413);
    assert.equal((await fetch(new URL("/rapport", relais.http), { headers: { Origin: "https://brutus.ivwi.fr" } })).status, 405);
  });

  // Chantier 3 : protection de /rapport (origine exigée, salon existant, corps lu avec un plafond).
  test("rapport de partie : sans origine refusé (403)", async () => {
    const { code } = await salonADeux();
    assert.equal((await envoyerRapport({ code, version: "test", motif: "signalement", lignes: [] }, null)).status, 403);
  });

  test("rapport de partie : salon inconnu refusé (404), avec l'en-tête CORS", async () => {
    const rep = await envoyerRapport({ code: "ZZZZ22", version: "test", motif: "signalement", lignes: [] });
    assert.equal(rep.status, 404);
    assert.equal(rep.headers.get("access-control-allow-origin"), "https://brutus.ivwi.fr");
    assert.match(rep.headers.get("vary") || "", /Origin/);
  });

  // Fusion des chantiers 3 et 4 : rapport d'une partie « En local », gardé chez l'hôte puis envoyé par l'application
  // quand internet revient. Son salon n'existe que sur le relais local : pas de salon exigé ici, mais l'origine de
  // l'application, et un quota du jour à part (les parties en ligne gardent le leur).
  test("rapport différé d'une partie « En local » : rangé sans salon, origine de l'application exigée", async () => {
    const r = { code: "MNPA22", version: "test", motif: "signalement", lignes: [], enLocal: true };
    assert.equal((await envoyerRapport(r, "brutus://jeu")).status, 204);
    assert.equal((await envoyerRapport(r, "https://brutus.ivwi.fr")).status, 403);
    assert.equal((await envoyerRapport(r, null)).status, 403);
  });

  test("rapports « En local » : 50 par jour, sans toucher aux rapports des parties en ligne", async () => {
    const r = { code: "MNPB22", version: "test", motif: "signalement", lignes: [], enLocal: true };
    let ranges = 0;
    for (let i = 0; i < 60; i++) {
      if ((await envoyerRapport(r, "brutus://jeu")).status === 204) ranges++;
    }
    assert.ok(ranges <= 50, `${ranges} rapports « En local » rangés`);
    assert.equal((await envoyerRapport(r, "brutus://jeu")).status, 429);
    const { code } = await salonADeux();
    assert.equal((await envoyerRapport({ code, version: "test", motif: "signalement", lignes: [] })).status, 204);
  });

  test("rapport de partie : corps en flux sans content-length, trop gros (413)", async () => {
    const morceau = new TextEncoder().encode("x".repeat(10000));
    let n = 0;
    const flux = new ReadableStream({
      pull(c) {
        if (n++ < 7) c.enqueue(morceau);
        else c.close();
      },
    });
    const rep = await fetch(new URL("/rapport", relais.http), {
      method: "POST", headers: { "content-type": "text/plain", Origin: "https://brutus.ivwi.fr" }, body: flux, duplex: "half",
    });
    assert.equal(rep.status, 413);
  });

  test("santé", async () => {
    const r = await fetch(new URL("/sante", relais.http));
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "ok\n");
  });

  test("ligne d'information du salon (M12) : donnée à la création, reçue par tous, coupée à 200 caractères", async () => {
    const info = "Versus, carte « Brutus - Deux rives », combat activé, 10 ans";
    const hote = client(ClientRelais.creer(relais.base, { info }));
    const b = await hote.bienvenue();
    assert.equal(b.info, info);
    const invite = client(ClientRelais.rejoindre(relais.base, b.code));
    assert.equal((await invite.bienvenue()).info, info);
    const long = client(ClientRelais.creer(relais.base, { info: "x".repeat(500) }));
    assert.equal((await long.bienvenue()).info.length, 200);
    const sans = client(ClientRelais.creer(relais.base));
    assert.equal((await sans.bienvenue()).info, "");
  });

  test("pseudos (M12) : donnés à l'arrivée, nettoyés, vus par tous, changés au retour", async () => {
    const hote = client(ClientRelais.creer(relais.base, { pseudo: "  Léa\u0007  la   Grande " }));
    const b = await hote.bienvenue();
    assert.deepEqual(b.joueurs, [{ joueur: 0, connecte: true, pseudo: "Léa la Grande" }]);
    const invite = client(ClientRelais.rejoindre(relais.base, b.code, { pseudo: "Marcus".repeat(10) }));
    const bi = await invite.bienvenue();
    assert.equal(bi.joueurs[1].pseudo, "MarcusMarcusMarcusMa"); // 20 caractères
    const arrive = await hote.attendreType("joueur-arrive");
    assert.equal(arrive.joueurs[1].pseudo, "MarcusMarcusMarcusMa");
    // Retour avec le jeton et un nouveau pseudo
    invite.fermer();
    await hote.attendreType("joueur-parti");
    const retour = client(ClientRelais.rejoindre(relais.base, b.code, { jeton: bi.jeton, pseudo: "Marcus" }));
    assert.equal((await retour.bienvenue()).joueurs[1].pseudo, "Marcus");
    assert.equal((await hote.attendreType("joueur-revenu")).joueurs[1].pseudo, "Marcus");
    // Retour sans pseudo : il garde le sien
    retour.fermer();
    await hote.attendreType("joueur-parti");
    const retour2 = client(ClientRelais.rejoindre(relais.base, b.code, { jeton: bi.jeton }));
    assert.equal((await retour2.bienvenue()).joueurs[1].pseudo, "Marcus");
  });

  test("créer puis rejoindre : code, numéros, jetons, annonces", async () => {
    const hote = client(ClientRelais.creer(relais.base));
    const b = await hote.bienvenue();
    assert.equal(b.version, 2);
    assert.equal(b.joueur, 0);
    assert.equal(b.joueursMax, 2);
    assert.equal(b.reconnexion, false);
    assert.match(b.code, /^[A-Z0-9]{6}$/);
    for (const c of b.code) assert.ok(ALPHABET.includes(c), "caractère ambigu : " + c);
    assert.match(b.jeton, /^[0-9a-f]{32}$/);
    assert.deepEqual(b.joueurs, [{ joueur: 0, connecte: true, pseudo: "" }]);

    // Le code se tape aussi en minuscules.
    const invite = client(ClientRelais.rejoindre(relais.base, b.code.toLowerCase()));
    const bi = await invite.bienvenue();
    assert.equal(bi.joueur, 1);
    assert.equal(bi.code, b.code);
    assert.notEqual(bi.jeton, b.jeton);
    assert.deepEqual(bi.joueurs, [{ joueur: 0, connecte: true, pseudo: "" }, { joueur: 1, connecte: true, pseudo: "" }]);

    const arrive = await hote.attendreType("joueur-arrive");
    assert.equal(arrive.joueur, 1);
  });

  test("relais dans un ordre stable, émetteur écrit par le serveur, tours vides", async () => {
    const { hote, invite } = await salonADeux();
    const N = 200;
    for (let t = 0; t < N; t++) {
      // Tour vide (en-tête seul) une fois sur deux ; octet joueur faux, corrigé par le serveur.
      const donnees = t % 2 ? new Uint8Array([t & 0xff, 1, 2]) : new Uint8Array(0);
      const mh = encoder(TYPE.TOUR, t, donnees);
      mh[1] = 3;
      hote.envoyerBrut(mh);
      invite.envoyer(TYPE.TOUR, t, new Uint8Array(0));
    }
    const recu = async (c) => {
      const l = [];
      for (let i = 0; i < 2 * N; i++) {
        const m = await c.attendreType("binaire");
        l.push(`${m.type}:${m.joueur}:${m.tick}:${m.donnees.length}`);
      }
      return l;
    };
    const [lh, li] = await Promise.all([recu(hote), recu(invite)]);
    // Les deux joueurs voient exactement le même flux (émetteur compris)…
    assert.deepEqual(lh, li);
    // … et l'ordre de chaque émetteur est conservé, tours vides compris.
    for (const j of [0, 1]) {
      const ticks = lh.filter((s) => s.split(":")[1] === String(j)).map((s) => Number(s.split(":")[2]));
      assert.deepEqual(ticks, [...Array(N).keys()]);
    }
    assert.ok(lh.includes("1:0:0:0"), "tour vide de l'hôte relayé");
    assert.ok(lh.includes("1:0:1:3"), "tour de l'hôte avec ses données");
    assert.ok(!lh.some((s) => s.startsWith("1:3:")), "joueur réécrit par le serveur");
  });

  test("ordre identique à 4 joueurs qui envoient en même temps", async () => {
    const hote = client(ClientRelais.creer(relais.base, { joueurs: 4 }));
    const b = await hote.bienvenue();
    const joueurs = [hote];
    for (let n = 1; n < 4; n++) {
      const c = client(ClientRelais.rejoindre(relais.base, b.code));
      await c.bienvenue();
      joueurs.push(c);
    }
    // Annonces d'arrivée consommées par une barrière, puis 50 tours chacun en même temps.
    await barriere(hote, ...joueurs);
    const N = 50;
    for (let t = 0; t < N; t++) for (const c of joueurs) c.envoyer(TYPE.TOUR, t);
    const flux = await Promise.all(joueurs.map(async (c) => {
      const l = [];
      for (let i = 0; i < 4 * N; i++) {
        const m = await c.attendreType("binaire");
        l.push(`${m.joueur}:${m.tick}`);
      }
      return l;
    }));
    for (const f of flux.slice(1)) assert.deepEqual(f, flux[0]);
  });

  test("messages de session et destinataires", async () => {
    const { hote, invite } = await salonADeux();
    // Vitesse et pause, à tout le salon.
    invite.envoyer(TYPE.VITESSE, 120, new Uint8Array([100, 0, 1]));
    for (const c of [hote, invite]) {
      const m = await c.attendreType("binaire");
      assert.equal(m.type, TYPE.VITESSE);
      assert.equal(m.joueur, 1);
      assert.equal(m.tick, 120);
      assert.deepEqual([...m.donnees], [100, 0, 1]);
    }
    // Empreinte, à tout le salon.
    const e = new Uint8Array(8);
    new DataView(e.buffer).setBigUint64(0, 0x0123456789abcdefn, true);
    hote.envoyer(TYPE.EMPREINTE, 500, e);
    for (const c of [hote, invite]) {
      const me = await c.attendreType("binaire");
      assert.equal(me.type, TYPE.EMPREINTE);
      assert.equal(new DataView(me.donnees.buffer, me.donnees.byteOffset).getBigUint64(0, true), 0x0123456789abcdefn);
    }
    // Demande de sauvegarde à l'hôte ; chat aux autres ; ping de l'invité à lui-même.
    invite.envoyer(TYPE.SAUVEGARDE_DEMANDE, 0, undefined, 0);
    invite.envoyer(TYPE.CHAT, 0, new TextEncoder().encode("salut"), DEST_AUTRES);
    invite.envoyer(TYPE.PING, 0, new Uint8Array([9]), 1);
    // M7 : présence aux autres, signal à tous.
    invite.envoyer(TYPE.PRESENCE, 0, new Uint8Array(24), DEST_AUTRES);
    invite.envoyer(TYPE.SIGNAL, 0, new Uint8Array(4), DEST_TOUS);
    // Lobby : « prêt », à tous.
    invite.envoyer(TYPE.PRET, 0, new Uint8Array([1]), DEST_TOUS);
    const [avantHote, avantInvite] = await barriere(invite, hote, invite);
    assert.deepEqual(avantHote.map((m) => [m.type, m.joueur]),
      [[TYPE.SAUVEGARDE_DEMANDE, 1], [TYPE.CHAT, 1], [TYPE.PRESENCE, 1], [TYPE.SIGNAL, 1], [TYPE.PRET, 1]]);
    assert.deepEqual(avantInvite.map((m) => m.type), [TYPE.PING, TYPE.SIGNAL, TYPE.PRET]);
  });

  test("TOUR, VITESSE et EMPREINTE : seulement à tout le salon", async () => {
    const { hote, invite } = await salonADeux();
    for (const [type, dest] of [[TYPE.TOUR, 1], [TYPE.TOUR, DEST_AUTRES], [TYPE.VITESSE, DEST_AUTRES], [TYPE.EMPREINTE, 0]]) {
      hote.envoyer(type, 1, new Uint8Array(8), dest);
      assert.equal((await hote.attendreType("erreur")).code, "destinataire-interdit");
    }
    // Rien n'a été relayé et la connexion reste ouverte.
    const [avant] = await barriere(hote, invite);
    assert.deepEqual(avant, []);
    assert.equal(hote.fermeture, null);
  });

  test("CONNEXION (chantier 2) : seulement à un joueur précis", async () => {
    const { hote, invite } = await salonADeux();
    invite.envoyer(TYPE.CONNEXION, 0, new TextEncoder().encode('{"n":1,"s":{}}'), 0);
    const [recus] = await barriere(invite, hote);
    assert.deepEqual(recus.map((m) => [m.type, m.joueur]), [[TYPE.CONNEXION, 1]]);
    for (const dest of [DEST_TOUS, DEST_AUTRES]) {
      hote.envoyer(TYPE.CONNEXION, 0, new Uint8Array(4), dest);
      assert.equal((await hote.attendreType("erreur")).code, "destinataire-interdit");
    }
  });

  test("ping texte : pong automatique", async () => {
    const { hote } = await salonADeux();
    hote.ws.send("ping");
    await hote.attendreType("pong");
  });

  test("sauvegarde de 100 Ko en 2 morceaux, de l'hôte aux autres", async () => {
    const { hote, invite } = await salonADeux();
    const sauvegarde = new Uint8Array(100 * 1024);
    for (let i = 0; i < sauvegarde.length; i++) sauvegarde[i] = (i * 7 + 3) & 0xff;
    const morceaux = morceauxSauvegarde(sauvegarde, 4242);
    assert.equal(morceaux.length, 2);
    for (const m of morceaux) hote.envoyerBrut(m);
    const r = await recevoirSauvegarde(invite);
    memes(r.sauvegarde, sauvegarde);
    assert.equal(r.tick, 4242);
    assert.equal(r.joueur, 0);
    const [avant] = await barriere(invite, hote);
    assert.deepEqual(avant, [], "l'hôte ne reçoit pas sa propre sauvegarde");
  });

  test("sauvegarde en 4 morceaux entrelacés de tours", async () => {
    const { hote, invite } = await salonADeux();
    const sauvegarde = new Uint8Array(200000).map((_, i) => (i * 31) & 0xff);
    const morceaux = morceauxSauvegarde(sauvegarde, 900);
    assert.equal(morceaux.length, 4);
    for (const [i, m] of morceaux.entries()) {
      hote.envoyerBrut(m);
      invite.envoyer(TYPE.TOUR, 900 + i);
    }
    const reception = new Reception();
    const tours = [];
    let complete = null;
    while (!complete || tours.length < 4) {
      const m = await invite.attendreType("binaire");
      if (m.type === TYPE.TOUR) tours.push(m.tick);
      else complete = reception.ajouter(m.donnees) || complete;
      assert.equal(reception.erreur, null);
    }
    memes(complete, sauvegarde);
    assert.deepEqual(tours, [900, 901, 902, 903]);
  });

  test("invité → hôte : sauvegarde permise vers l'hôte seulement", async () => {
    const { hote, invite } = await salonADeux();
    // Un invité ne peut pas envoyer de sauvegarde à tous (la connexion reste ouverte).
    invite.envoyerBrut(morceauxSauvegarde(new Uint8Array(10), 1, undefined, DEST_AUTRES)[0]);
    assert.equal((await invite.attendreType("erreur")).code, "destinataire-interdit");
    invite.envoyerBrut(morceauxSauvegarde(new Uint8Array(10), 1, undefined, DEST_TOUS)[0]);
    assert.equal((await invite.attendreType("erreur")).code, "destinataire-interdit");
    // Mais il peut la renvoyer à l'hôte (hôte qui a rechargé sa page).
    const s = new Uint8Array(70000).fill(42);
    for (const m of morceauxSauvegarde(s, 12, undefined, 0)) invite.envoyerBrut(m);
    const r = await recevoirSauvegarde(hote);
    memes(r.sauvegarde, s);
    assert.equal(r.joueur, 1);
  });

  test("message invalide signalé sans fermer", async () => {
    const { hote } = await salonADeux();
    hote.envoyerBrut(new Uint8Array([1, 0, 0]));
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");
    hote.envoyerBrut(encoder(0x7e, 0));
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");
    hote.envoyer(TYPE.CHAT, 0, undefined, 3); // joueur 3 : hors d'un salon à 2
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");
    hote.ws.send("bonjour");
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");
    hote.ws.send(JSON.stringify({ type: "autre" }));
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");
    assert.equal(hote.fermeture, null);
  });

  test("message trop gros refusé", async () => {
    const { hote, invite } = await salonADeux();
    // Exactement la limite : relayé.
    hote.envoyer(TYPE.CHAT, 0, new Uint8Array(TAILLE_MAX_MESSAGE - 8), DEST_AUTRES);
    assert.equal((await invite.attendreType("binaire")).donnees.length, TAILLE_MAX_MESSAGE - 8);
    // Un octet de plus : erreur puis fermeture 4009, et les autres sont prévenus.
    hote.envoyer(TYPE.CHAT, 0, new Uint8Array(TAILLE_MAX_MESSAGE - 7), DEST_AUTRES);
    await refusAttendu(hote, "message-trop-gros", 4009);
    assert.equal((await invite.attendreType("joueur-parti")).joueur, 0);
    const [avant] = await barriere(invite, invite);
    assert.deepEqual(avant, []);
  });

  // Audit B1 : limite de débit. Chaque connexion a un seau de jetons (300 messages par seconde, rafale de 600) ;
  // au-delà, elle est fermée et son jeton refusé une minute (sinon un seul client épuise le quota du jour).
  test("débit : trop de messages, connexion coupée et jeton refusé une minute", async () => {
    const { hote, invite, code } = await salonADeux();
    for (let i = 0; i < 2000; i++) hote.envoyer(TYPE.PRESENCE, 0, new Uint8Array(24), DEST_AUTRES);
    await refusAttendu(hote, "trop-de-messages", 4010);
    assert.equal((await invite.attendreType("joueur-parti")).joueur, 0);
    const retour = client(ClientRelais.rejoindre(relais.base, code, { jeton: hote.jeton }));
    await refusAttendu(retour, "trop-de-messages", 4010);
  });

  test("débit : le rythme du jeu à 500 % passe sans coupure", async () => {
    const { hote, invite } = await salonADeux();
    // 150 messages par seconde pendant 3 s (le jeu à 500 % en envoie environ 115), par paquets de 15.
    for (let k = 0; k < 30; k++) {
      for (let i = 0; i < 15; i++) hote.envoyer(TYPE.PRESENCE, 0, new Uint8Array(24), DEST_AUTRES);
      await attendreMs(100);
    }
    const [avant] = await barriere(hote, invite);
    assert.equal(avant.filter((m) => m.binaire && m.type === TYPE.PRESENCE).length, 450);
    assert.equal(hote.fermeture, null);
    assert.ok(!hote.file.some((m) => m.type === "erreur"), "aucune erreur pour l'hôte");
  });

  test("salon plein", async () => {
    const { code } = await salonADeux();
    const troisieme = client(ClientRelais.rejoindre(relais.base, code));
    await refusAttendu(troisieme, "salon-plein", 4002);
  });

  test("salon de 4 joueurs, limite réglable", async () => {
    const hote = client(ClientRelais.creer(relais.base, { joueurs: 4 }));
    const b = await hote.bienvenue();
    assert.equal(b.joueursMax, 4);
    for (const n of [1, 2, 3]) {
      const c = client(ClientRelais.rejoindre(relais.base, b.code));
      assert.equal((await c.bienvenue()).joueur, n);
    }
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, b.code)), "salon-plein", 4002);
    await refusAttendu(client(ClientRelais.creer(relais.base, { joueurs: 5 })), "requete-invalide", 4004);
    await refusAttendu(client(ClientRelais.creer(relais.base, { joueurs: 1 })), "requete-invalide", 4004);
  });

  test("invités qui arrivent en même temps : numéros et jetons distincts et cohérents", async () => {
    const hote = client(ClientRelais.creer(relais.base, { joueurs: 4 }));
    const b = await hote.bienvenue();
    const invites = [1, 2, 3].map(() => client(ClientRelais.rejoindre(relais.base, b.code)));
    const bienvenues = await Promise.all(invites.map((c) => c.bienvenue()));
    assert.deepEqual(bienvenues.map((x) => x.joueur).sort(), [1, 2, 3]);
    assert.equal(new Set(bienvenues.map((x) => x.jeton)).size, 3);
    // Chaque jeton ramène bien à la place annoncée avec lui.
    for (const c of invites) {
      const retour = client(ClientRelais.rejoindre(relais.base, b.code, { jeton: c.jeton }));
      assert.equal((await retour.bienvenue()).joueur, c.joueur);
      await refusAttendu(c, "remplace", 4005);
    }
  });

  test("code inconnu", async () => {
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, "ZZZZZZ")), "salon-inconnu", 4001);
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, "ABC")), "salon-inconnu", 4001);
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, "AB0O1I")), "salon-inconnu", 4001);
  });

  test("version différente ou absente", async () => {
    await refusAttendu(client(ClientRelais.creer(relais.base, { version: 1 })), "version", 4000);
    await refusAttendu(client(ClientRelais.creer(relais.base, { version: null })), "version", 4000);
    const { code } = await salonADeux();
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code, { version: 0 })), "version", 4000);
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code, { version: null })), "version", 4000);
  });

  test("origine", async () => {
    assert.equal(await poignee("/creer?version=2", "http://localhost:8000"), 101);
    assert.equal(await poignee("/creer?version=2", "http://127.0.0.1:8000"), 101);
    assert.equal(await poignee("/creer?version=2", "https://brutus.ivwi.fr"), 101);
    assert.equal(await poignee("/creer?version=2", null), 101);
    assert.equal(await poignee("/creer?version=2", "brutus://jeu"), 101); // chantier 4 : application pour ordinateur
    assert.equal(await poignee("/creer?version=2", "https://exemple.com"), 403);
    assert.equal(await poignee("/creer?version=2", "https://brutus.ivwi.fr.exemple.com"), 403);
    assert.equal(await poignee("/rejoindre/ABCDEF?version=2", "http://localhost.exemple.com"), 403);
  });

  test("déconnexion puis reconnexion avec le jeton, à la même place", async () => {
    const { hote, invite, code } = await salonADeux();
    const jeton = invite.jeton;
    await invite.fermer();
    const parti = await hote.attendreType("joueur-parti");
    assert.equal(parti.joueur, 1);
    assert.deepEqual(parti.joueurs, [{ joueur: 0, connecte: true, pseudo: "" }, { joueur: 1, connecte: false, pseudo: "" }]);

    // La place est gardée : un nouveau venu sans jeton trouve le salon plein.
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code)), "salon-plein", 4002);
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code, { jeton: "0".repeat(32) })), "jeton-invalide", 4003);

    const retour = client(ClientRelais.rejoindre(relais.base, code, { jeton }));
    const b = await retour.bienvenue();
    assert.equal(b.joueur, 1);
    assert.equal(b.reconnexion, true);
    assert.equal(b.jeton, jeton);
    assert.equal((await hote.attendreType("joueur-revenu")).joueur, 1);

    // Le relais reprend.
    retour.envoyer(TYPE.TOUR, 77);
    const m = await hote.attendreType("binaire");
    assert.equal(m.joueur, 1);
    assert.equal(m.tick, 77);

    // Reconnexion alors que l'ancienne connexion est encore ouverte : l'ancienne est fermée,
    // et les autres voient « joueur-revenu » SANS « joueur-parti » avant.
    const double = client(ClientRelais.rejoindre(relais.base, code, { jeton }));
    assert.equal((await double.bienvenue()).joueur, 1);
    await refusAttendu(retour, "remplace", 4005);
    const [avant] = await barriere(double, hote);
    assert.deepEqual(avant.map((x) => x.type), ["joueur-revenu"]);
  });

  test("jeton d'un autre salon refusé", async () => {
    const a = await salonADeux();
    const b = await salonADeux();
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, a.code, { jeton: b.invite.jeton })), "jeton-invalide", 4003);
  });

  test("même jeton utilisé deux fois en même temps : une seule connexion reste", async () => {
    const { hote, invite, code } = await salonADeux();
    const jeton = invite.jeton;
    const x = client(ClientRelais.rejoindre(relais.base, code, { jeton }));
    const y = client(ClientRelais.rejoindre(relais.base, code, { jeton }));
    await Promise.all([x.bienvenue(), y.bienvenue()]);
    await refusAttendu(invite, "remplace", 4005);
    // L'une des deux nouvelles connexions a été remplacée par l'autre.
    const premiere = await Promise.any([x, y].map((c) => c.attendreType("erreur").then((e) => {
      assert.equal(e.code, "remplace");
      return c;
    })));
    const restante = premiere === x ? y : x;
    const f = await fermetureRecue(premiere);
    if (f) assert.equal(f.code, 4005);
    // Un tour de l'hôte n'arrive qu'une fois au joueur 1, sur la connexion restante.
    hote.envoyer(TYPE.TOUR, 5);
    const [avant] = await barriere(hote, restante);
    assert.deepEqual(avant.filter((m) => m.binaire).map((m) => m.tick), [5]);
    assert.equal(restante.fermeture, null);
  });

  test("l'hôte part : pas remplacé, il revient à sa place", async () => {
    const { hote, invite, code } = await salonADeux();
    const jeton = hote.jeton;
    await hote.fermer();
    assert.equal((await invite.attendreType("joueur-parti")).joueur, 0);
    const retour = client(ClientRelais.rejoindre(relais.base, code, { jeton }));
    assert.equal((await retour.bienvenue()).joueur, 0);
    assert.equal((await invite.attendreType("joueur-revenu")).joueur, 0);
    // L'hôte revenu peut de nouveau envoyer la sauvegarde.
    for (const m of morceauxSauvegarde(new Uint8Array(5), 10)) retour.envoyerBrut(m);
    memes((await recevoirSauvegarde(invite)).sauvegarde, new Uint8Array(5));
  });

  test("expulsion par l'hôte : la place est libérée et reprise", async () => {
    const { hote, invite, code } = await salonADeux();
    // Seul l'hôte peut expulser, et pas lui-même.
    invite.expulser(1);
    assert.equal((await invite.attendreType("erreur")).code, "reserve-a-l-hote");
    hote.expulser(0);
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");
    hote.expulser(3);
    assert.equal((await hote.attendreType("erreur")).code, "message-invalide");

    // Joueur déconnecté qui garde la place : l'hôte la libère.
    const ancien = invite.jeton;
    await invite.fermer();
    await hote.attendreType("joueur-parti");
    hote.expulser(1);
    const ex = await hote.attendreType("joueur-expulse");
    assert.equal(ex.joueur, 1);
    assert.deepEqual(ex.joueurs, [{ joueur: 0, connecte: true, pseudo: "" }]);
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code, { jeton: ancien })), "jeton-invalide", 4003);

    // Un ami prend la place libérée ; expulsé alors qu'il est connecté, il est fermé en 4006.
    const ami = client(ClientRelais.rejoindre(relais.base, code));
    const b = await ami.bienvenue();
    assert.equal(b.joueur, 1);
    assert.notEqual(b.jeton, ancien);
    await hote.attendreType("joueur-arrive");
    hote.expulser(1);
    await refusAttendu(ami, "expulse", 4006);
    assert.equal((await hote.attendreType("joueur-expulse")).joueur, 1);
    const [avant] = await barriere(hote, hote);
    assert.deepEqual(avant, [], "pas de joueur-parti après une expulsion");
  });

  test("salon occupé : l'alarme est reposée, il reste ouvert", async () => {
    const { hote, invite, code } = await salonADeux();
    await attendreMs(2500); // plus de deux échéances de 1 s
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code)), "salon-plein", 4002);
    hote.envoyer(TYPE.TOUR, 3);
    assert.equal((await invite.attendreType("binaire")).tick, 3);
  });

  test("salon fermé quand tout le monde est parti depuis le délai", async () => {
    const { hote, invite, code } = await salonADeux();
    const jeton = hote.jeton;
    await invite.fermer();
    await hote.fermer();
    // Retour avant le délai (1 s pour ce test) : le salon existe encore.
    const vite = client(ClientRelais.rejoindre(relais.base, code, { jeton }));
    await vite.bienvenue();
    await vite.fermer();
    // Sans jeton, on ne repousse pas l'alarme : « salon-plein » tant qu'il existe, puis inconnu.
    let code_ = "salon-plein";
    const fin = Date.now() + 15000;
    while (code_ === "salon-plein" && Date.now() < fin) {
      await attendreMs(300);
      const c = client(ClientRelais.rejoindre(relais.base, code));
      code_ = (await c.attendreType("erreur")).code;
    }
    assert.equal(code_, "salon-inconnu");
    await refusAttendu(client(ClientRelais.rejoindre(relais.base, code, { jeton })), "salon-inconnu", 4001);
  });
});

// Audit B1 : limite par adresse IP (liaison de limitation de Cloudflare) sur /creer, /rejoindre et /rapport :
// un relais à part, avec une limite basse (3 par minute).
// Le relais « En local » de l'application n'a pas cette limite (réseau de la maison) : sauté pour lui.
describe("relais Brutus III : limite par adresse", { skip: process.env.BRUTUS_RELAIS === "application" }, () => {
  let petit;
  before(async () => {
    petit = await demarrerRelais({}, { limiteParAdresse: 3 });
  });
  after(async () => {
    await petit?.arreter();
  });

  test("au-delà de la limite, connexion refusée avec un message clair", async () => {
    for (let i = 0; i < 3; i++) {
      await client(ClientRelais.creer(petit.base)).bienvenue();
    }
    const refuse = client(ClientRelais.creer(petit.base));
    const e = await refuse.attendreType("erreur");
    assert.equal(e.code, "trop-de-connexions");
    assert.match(e.message, /attends une minute/);
    const r = await fetch(new URL("/rapport", petit.http), {
      method: "POST", headers: { "content-type": "text/plain", Origin: "https://brutus.ivwi.fr" }, body: "{}",
    });
    assert.equal(r.status, 429);
  });
});

