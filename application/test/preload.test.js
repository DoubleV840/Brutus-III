// Fusion des chantiers 3 et 4 : ce que le préchargement pose dans la page. La vérification de version du lobby
// (chantier 3) lit window.BRUTUS_PLATEFORME : « app » dans l'application, pour dire « mets à jour l'application ».
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

function precharger() {
  const poses = {};
  const electron = {
    contextBridge: { exposeInMainWorld: (nom, valeur) => { poses[nom] = valeur; } },
    ipcRenderer: { sendSync: () => ({ version: "0.1.0", plateforme: "darwin" }), invoke: async () => null, on() {}, send() {} },
  };
  const source = fs.readFileSync(path.join(import.meta.dirname, "..", "src", "preload.cjs"), "utf8");
  const module = { exports: {} };
  vm.runInNewContext(source, { require: (n) => (n === "electron" ? electron : require_(n)), module, exports: module.exports, console });
  return poses;
}
const require_ = (n) => { throw new Error("module inattendu dans le préchargement : " + n); };

test("préchargement : la page sait qu'elle tourne dans l'application (BRUTUS_PLATEFORME = 'app')", () => {
  const poses = precharger();
  assert.equal(poses.BRUTUS_PLATEFORME, "app");
  assert.equal(typeof poses.brutusApp, "object");
});
