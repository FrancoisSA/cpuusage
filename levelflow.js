'use strict';
// Enchaînement d'un niveau Debloat : confirmation → authentification → debloat →
// (niveau Total) fermeture des apps inutiles.
//
// Sorti de main.js pour être TESTABLE : toutes les actions (dialogue, Touch ID, sudo,
// liste et fermeture des apps) sont injectées. Règles :
//   - aucune erreur avalée : chaque étape est journalisée, et un échec de la liste
//     des apps apparaît dans le résultat au lieu de donner « 0 app » en silence ;
//   - les apps sont fermées même si debloat n'a « rien à changer » (cas courant :
//     tout est déjà désactivé) ou s'il échoue ; seules l'annulation et un Touch ID
//     refusé empêchent la fermeture.

/**
 * @typedef {object} LevelDeps
 * @property {(def:object, apps:object[]) => Promise<boolean>} confirm   true si l'utilisateur valide
 * @property {(def:object) => Promise<boolean>} canUseTouchId
 * @property {(def:object) => Promise<void>} promptTouchId              rejette si refusé/annulé
 * @property {(level:string) => Promise<object>} applyTouchId           {ok, cancelled, output, needsSetup}
 * @property {(level:string) => Promise<object>} applyAdmin             {ok, cancelled, output}
 * @property {() => Promise<object|null>} getStatus
 * @property {() => Promise<object[]>} listAppsToClose
 * @property {(apps:object[]) => Promise<string>} closeApps            résumé lisible
 * @property {{info:Function, warn:Function, error:Function}} log
 */

/** Liste des apps sans jamais lever : l'erreur est rendue, pas avalée. */
async function safeList(deps) {
  try {
    return { apps: await deps.listAppsToClose(), error: null };
  } catch (err) {
    deps.log.error('[levelflow] Liste des apps impossible: ' + err.message);
    return { apps: [], error: err.message };
  }
}

/** Authentifie puis applique debloat (Touch ID si possible, sinon dialogue admin). */
async function applyDebloat(level, def, deps) {
  if (await deps.canUseTouchId(def)) {
    try {
      await deps.promptTouchId(def);
    } catch (err) {
      // Pas de repli silencieux sur le mot de passe : refus = arrêt.
      deps.log.info(`[levelflow] Touch ID refusé (${level}): ${err.message}`);
      return { ok: false, cancelled: true, output: 'Touch ID refusé ou annulé : ' + err.message };
    }
    const res = await deps.applyTouchId(level);
    deps.log.info(`[levelflow] debloat ${level} via sudo -n: ok=${res.ok} needsSetup=${!!res.needsSetup}`);
    if (!res.needsSetup) return res;
  }
  const res = await deps.applyAdmin(level);
  deps.log.info(`[levelflow] debloat ${level} via dialogue admin: ok=${res.ok} cancelled=${!!res.cancelled}`);
  return res;
}

/**
 * Exécute un niveau de bout en bout.
 * @param {string} level clé du niveau
 * @param {{title:string, closesApps?:boolean}} def définition du niveau
 * @param {LevelDeps} deps
 * @returns {Promise<{ok:boolean, cancelled:boolean, output:string, status:object|null}>}
 */
async function runLevel(level, def, deps) {
  deps.log.info(`[levelflow] Demande du niveau ${level}`);
  const before = def.closesApps ? await safeList(deps) : { apps: [], error: null };

  if (!(await deps.confirm(def, before.apps))) {
    deps.log.info(`[levelflow] ${level} annulé à la confirmation`);
    return { ok: false, cancelled: true, output: 'Annulé', status: null };
  }

  let res;
  try {
    res = await applyDebloat(level, def, deps);
  } catch (err) {
    deps.log.error(`[levelflow] debloat ${level} en erreur: ${err.message}`);
    res = { ok: false, cancelled: false, output: err.message };
  }
  if (res.cancelled) return { ...res, status: null };

  let output = res.output ?? '';
  if (def.closesApps) {
    // Liste recalculée : des apps ont pu s'ouvrir ou se fermer pendant l'authentification.
    const now = await safeList(deps);
    let appsMsg;
    if (now.error) appsMsg = 'ERREUR, liste des apps impossible : ' + now.error;
    else {
      // Appelé même sans app à fermer : closeApps arrête aussi les démons rattachés (isdaemon).
      deps.log.info(`[levelflow] Fermeture de ${now.apps.length} app(s): ${now.apps.map(a => a.name).join(', ') || '—'}`);
      try { appsMsg = await deps.closeApps(now.apps); }
      catch (err) {
        deps.log.error('[levelflow] Fermeture des apps en erreur: ' + err.message);
        appsMsg = 'ERREUR à la fermeture : ' + err.message;
      }
    }
    deps.log.info('[levelflow] Apps : ' + appsMsg);
    output = `${output}\n\nApps : ${appsMsg}`.trim();
  }

  let status = null;
  try { status = await deps.getStatus(); }
  catch (err) { deps.log.warn('[levelflow] État debloat illisible: ' + err.message); }

  return { ok: res.ok, cancelled: false, output, status };
}

module.exports = { runLevel };
