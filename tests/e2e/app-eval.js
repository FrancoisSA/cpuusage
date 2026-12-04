'use strict';
// Évalue une expression dans le processus main de MacMonitor lancé avec --inspect=9229.
// Usage : node tests/e2e/app-eval.js "<expression JS (peut être une promesse)>"
// Outil de test local uniquement (l'inspecteur n'écoute que sur 127.0.0.1).
(async () => {
  const list = await (await fetch('http://127.0.0.1:9229/json/list')).json();
  const ws = new WebSocket(list[0].webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
  const reply = new Promise((res) => { ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id === 1) res(m); }; });
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate', params: {
    expression: process.argv[2], awaitPromise: true, returnByValue: true, includeCommandLineAPI: true } }));
  const m = await reply;
  const r = m.result?.result;
  console.log(m.result?.exceptionDetails ? 'EXCEPTION: ' + JSON.stringify(m.result.exceptionDetails.exception?.description ?? m.result.exceptionDetails)
    : JSON.stringify(r?.value ?? r, null, 1));
  ws.close();
})().catch((e) => { console.error('[app-eval] ' + e.message); process.exit(1); });
