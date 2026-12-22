// Brutus III pour ordinateur : ce que la page du jeu reçoit de l'application, sous le nom window.brutusApp.
// La page s'en sert seulement quand elle le trouve (web/shell.html.in, web/application.js) ; sur le site, il
// n'existe pas. Rien d'autre de l'ordinateur n'est accessible à la page.
"use strict";
const { contextBridge, ipcRenderer } = require("electron");

const info = ipcRenderer.sendSync("app:info");
const url = (prefixe) => (chemin) => "brutus://jeu/" + prefixe + "/" + String(chemin).split("/").map(encodeURIComponent).join("/");
const ecouter = (canal) => (rappel) => {
  ipcRenderer.on(canal, (_ev, valeur) => rappel(valeur));
};

// Chantier 3 : la vérification de version du lobby lit window.BRUTUS_PLATEFORME (« mets à jour l'application »).
contextBridge.exposeInMainWorld("BRUTUS_PLATEFORME", "app");

contextBridge.exposeInMainWorld("brutusApp", {
  version: info.version,
  plateforme: info.plateforme,
  jeu: {
    etat: () => ipcRenderer.invoke("jeu:etat"),
    choisir: () => ipcRenderer.invoke("jeu:choisir"),
    url: url("jeu"),
  },
  donnees: {
    liste: () => ipcRenderer.invoke("donnees:liste"),
    url: url("donnees"),
    ecrire: (chemin, octets) => ipcRenderer.invoke("donnees:ecrire", String(chemin), octets),
    supprimer: (chemin) => ipcRenderer.invoke("donnees:supprimer", String(chemin)),
  },
  local: {
    heberger: () => ipcRenderer.invoke("local:heberger"),
    annoncer: (partie) => ipcRenderer.invoke("local:annoncer", partie || null),
    chercher: (oui) => ipcRenderer.invoke("local:chercher", !!oui),
    surParties: ecouter("local:parties"),
    trouver: (code) => ipcRenderer.invoke("local:trouver", String(code || "")),
  },
  surMiseAJour: ecouter("mise-a-jour"),
  ouvrirLien: (lien) => ipcRenderer.invoke("lien:ouvrir", String(lien)),
});
