// Brutus III pour ordinateur : prévenir quand une nouvelle version est publiée.
// Les versions de l'application sont des « releases » GitHub nommées application-vX.Y.Z (le fondateur les publie,
// voir application/README.md). Seule requête : la liste publique des versions, avec un User-Agent générique.
const DEPOT = "DoubleV840/Brutus-III";
const ETIQUETTE = /^application-v(\d+)\.(\d+)\.(\d+)$/;

export function comparerVersions(a, b) {
  const x = String(a).split(".").map(Number);
  const y = String(b).split(".").map(Number);
  for (let i = 0; i < 3; i++) {
    if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0) ? 1 : -1;
  }
  return 0;
}

/** { version, url } de la plus récente version publiée si elle est plus récente que `versionActuelle`, sinon null. */
export async function derniereVersion({ fetch = globalThis.fetch, versionActuelle, depot = DEPOT, delaiMs = 10000 } = {}) {
  try {
    const r = await fetch(`https://api.github.com/repos/${depot}/releases?per_page=30`, {
      headers: { Accept: "application/vnd.github+json", "User-Agent": "Brutus-III-application" },
      signal: AbortSignal.timeout(delaiMs),
    });
    if (!r.ok) return null;
    const liste = await r.json();
    if (!Array.isArray(liste)) return null;
    let meilleure = null;
    for (const v of liste) {
      const m = v && !v.draft && !v.prerelease && typeof v.tag_name === "string" ? ETIQUETTE.exec(v.tag_name) : null;
      if (!m || typeof v.html_url !== "string" || !v.html_url.startsWith(`https://github.com/${depot}/`)) continue;
      const version = m.slice(1).join(".");
      if (!meilleure || comparerVersions(version, meilleure.version) > 0) meilleure = { version, url: v.html_url };
    }
    return meilleure && comparerVersions(meilleure.version, versionActuelle) > 0 ? meilleure : null;
  } catch {
    return null;
  }
}
