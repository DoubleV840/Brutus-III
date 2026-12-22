// Code court de secours d'une partie « En local » : il encode l'adresse de l'hôte (adresse privée + indice du port).
import { describe, test } from "node:test";
import assert from "node:assert/strict";

import { ALPHABET_CODE } from "../../serveur-multi/src/protocole.js";
import { adresseDuCode, adressesLocales, codePourPort, decoderCodeLocal, encoderCodeLocal, trouverParCode } from "../src/reseau/code-local.js";

describe("code local", () => {
  test("aller-retour pour chaque famille d'adresses privées et chaque port", () => {
    for (const ip of ["10.1.2.3", "10.255.255.255", "172.20.10.2", "172.16.0.1", "172.31.255.254", "192.168.1.23",
      "192.168.0.0", "169.254.7.9"]) {
      for (let indice = 0; indice < 8; indice++) {
        const code = encoderCodeLocal(ip, indice);
        assert.equal(code.length, 6, ip);
        assert.ok([...code].every((c) => ALPHABET_CODE.includes(c)), code);
        assert.deepEqual(decoderCodeLocal(code), { ip, port: 47800 + indice }, `${ip} ${indice}`);
      }
    }
  });

  test("pas de code hors des adresses privées ou pour un port hors liste", () => {
    for (const ip of ["8.8.8.8", "100.64.0.1", "172.32.0.1", "192.169.0.1", "127.0.0.1", "pas une ip", "1.2.3"]) {
      assert.equal(encoderCodeLocal(ip, 0), null, ip);
    }
    assert.equal(encoderCodeLocal("192.168.1.2", 8), null);
    assert.equal(encoderCodeLocal("192.168.1.2", -1), null);
  });

  test("lecture tolérante (minuscules, espaces), codes faux refusés", () => {
    const code = encoderCodeLocal("192.168.1.23", 0);
    assert.deepEqual(decoderCodeLocal(" " + code.toLowerCase().slice(0, 3) + " " + code.slice(3) + " "), { ip: "192.168.1.23", port: 47800 });
    for (const faux of ["", "ABCDE", "ABCDEFG", "ABCDE0", "ABCDEI", "999999", null, undefined]) {
      assert.equal(decoderCodeLocal(faux), null, String(faux));
    }
  });

  test("adresses locales : privées d'abord, internes et IPv6 écartées", () => {
    const interfaces = {
      lo0: [{ family: "IPv4", address: "127.0.0.1", internal: true }],
      utun3: [{ family: "IPv4", address: "100.70.1.2", internal: false }],
      en5: [{ family: "IPv4", address: "169.254.3.4", internal: false }],
      en0: [{ family: "IPv6", address: "fe80::1", internal: false }, { family: "IPv4", address: "192.168.1.23", internal: false }],
      en7: [{ family: 4, address: "10.0.0.8", internal: false }],
    };
    assert.deepEqual(adressesLocales(interfaces), ["192.168.1.23", "10.0.0.8", "169.254.3.4", "100.70.1.2"]);
    assert.equal(adresseDuCode(interfaces), "192.168.1.23");
    assert.equal(adresseDuCode({ utun3: interfaces.utun3 }), null);
  });
});

describe("adresse du code : la vraie carte réseau, pas une carte virtuelle", () => {
  const v4 = (address) => [{ address, family: "IPv4", internal: false }];
  test("VirtualBox, WSL, Hyper-V, VMware passent après la vraie carte", () => {
    assert.equal(adresseDuCode({ "Wi-Fi": v4("172.20.10.3"), "VirtualBox Host-Only Network": v4("192.168.56.1") }), "172.20.10.3");
    assert.equal(adresseDuCode({ Ethernet: v4("10.0.0.12"), "vEthernet (WSL)": v4("172.27.144.1") }), "10.0.0.12");
    assert.equal(adresseDuCode({ vmnet8: v4("192.168.200.1"), en0: v4("10.1.2.3"), bridge100: v4("192.168.2.1") }), "10.1.2.3");
    assert.equal(adresseDuCode({ "VMware Network Adapter VMnet1": v4("192.168.10.1") }), "192.168.10.1", "seule adresse : gardée");
  });

  test("l'adresse de la route par défaut passe en premier si elle est à l'ordinateur", () => {
    const interfaces = { en0: v4("192.168.1.5"), en5: v4("10.0.0.3") };
    assert.equal(adresseDuCode(interfaces, "10.0.0.3"), "10.0.0.3");
    assert.equal(adresseDuCode(interfaces, "8.8.8.8"), "192.168.1.5", "adresse étrangère ignorée");
    assert.equal(adresseDuCode(interfaces, null), "192.168.1.5");
  });

  test("le code suit le réseau du moment (maison puis train)", () => {
    const maison = codePourPort(47801, { interfaces: { en0: v4("192.168.1.10") } });
    const train = codePourPort(47801, { interfaces: { en0: v4("172.20.10.2") } });
    assert.notEqual(maison, train);
    assert.deepEqual(decoderCodeLocal(train), { ip: "172.20.10.2", port: 47801 });
    assert.equal(codePourPort(47801, { interfaces: { utun3: v4("100.70.1.2") } }), null);
  });
});

describe("rejoindre avec le code seul (box qui bloque l'annonce)", () => {
  const code = encoderCodeLocal("192.168.1.23", 1);

  test("le relais de l'hôte donne le salon", async () => {
    const demandes = [];
    const faux = async (url) => {
      demandes.push(String(url));
      return { ok: true, status: 200, json: async () => ({ code: "ABCDEF", pseudo: "Willi", codeLocal: code }) };
    };
    assert.deepEqual(await trouverParCode(code.toLowerCase(), { fetch: faux }),
      { base: "ws://192.168.1.23:47801", code: "ABCDEF", codeLocal: code, pseudo: "Willi" });
    assert.deepEqual(demandes, ["http://192.168.1.23:47801/local/partie"]);
  });

  test("code faux, hôte injoignable ou sans partie : message clair", async () => {
    assert.deepEqual(await trouverParCode("ABC", { fetch: async () => { throw new Error("non appelé"); } }),
      { erreur: "Ce code ne correspond à aucune partie « En local »." });
    assert.deepEqual(await trouverParCode(code, { fetch: async () => { throw new Error("injoignable"); } }),
      { erreur: "Aucune partie avec ce code sur ce réseau." });
    assert.deepEqual(await trouverParCode(code, { fetch: async () => ({ ok: false, status: 404 }) }),
      { erreur: "Aucune partie avec ce code sur ce réseau." });
    assert.deepEqual(await trouverParCode(code, { fetch: async () => ({ ok: true, status: 200, json: async () => ({ code: "x" }) }) }),
      { erreur: "Aucune partie avec ce code sur ce réseau." });
  });
});
