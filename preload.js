const { contextBridge, ipcRenderer } = require('electron');

// Expose a typed, minimal API to the renderer — no raw Node access
contextBridge.exposeInMainWorld('api', {
  // Push events (main → renderer)
  onStats:     (cb) => ipcRenderer.on('system:stats',      (_, d) => cb(d)),
  onProcs:     (cb) => ipcRenderer.on('process:list',      (_, d) => cb(d)),
  onFocus:     (cb) => ipcRenderer.on('focus:state',       (_, d) => cb(d)),
  onScheduler: (cb) => ipcRenderer.on('scheduler:summary', (_, d) => cb(d)),
  onTm:        (cb) => ipcRenderer.on('tm:status',         (_, d) => cb(d)),
  onCaffeinate:(cb) => ipcRenderer.on('caffeinate:state',   (_, d) => cb(d)),

  // Process actions
  closeProcess:   (pid, label) => ipcRenderer.invoke('process:close',   { pid, label }),
  suspendProcess: (pid)        => ipcRenderer.invoke('process:suspend',  { pid }),
  resumeProcess:  (pid)        => ipcRenderer.invoke('process:resume',   { pid }),

  // Focus profile actions
  focusActivate:   (name)         => ipcRenderer.invoke('focus:activate',  { name }),
  focusDeactivate: ()             => ipcRenderer.invoke('focus:deactivate'),
  profCreate:      (profile)      => ipcRenderer.invoke('focus:create',    profile),
  profUpdate:      (name, profile)=> ipcRenderer.invoke('focus:update',    { name, profile }),
  profDelete:      (name)         => ipcRenderer.invoke('focus:delete',    { name }),

  // Request a full data push (called on tab switch or panel open)
  refresh: () => ipcRenderer.invoke('data:request'),

  // Open schedule.json in default editor
  openSchedule: () => ipcRenderer.invoke('open:schedule'),

  // System actions (moved from the old right-click menu into the panel)
  openActivityMonitor: () => ipcRenderer.invoke('system:activityMonitor'),
  purgeTimeMachine:    () => ipcRenderer.invoke('tm:purge'),
  quit:                () => ipcRenderer.invoke('system:quit'),
  caffeinateToggle:    () => ipcRenderer.invoke('caffeinate:toggle'),

  // Debloat : état, aperçu (sans root) et application (dialogue admin macOS)
  debloatInfo:    ()      => ipcRenderer.invoke('debloat:info'),
  debloatPreview: (level) => ipcRenderer.invoke('debloat:preview', { level }),
  debloatApply:   (level) => ipcRenderer.invoke('debloat:apply',   { level }),
  debloatTouchId: (action) => ipcRenderer.invoke('debloat:touchid', { action }),

  // Mode LLM : fermer les apps inutiles (liste calculée côté main)
  llmKeepView: ()               => ipcRenderer.invoke('llm:keepView'),
  llmSetKeep:  (bundleId, keep) => ipcRenderer.invoke('llm:setKeep', { bundleId, keep }),
  llmClose:   () => ipcRenderer.invoke('llm:close'),
  llmReopen:  () => ipcRenderer.invoke('llm:reopen'),
});
