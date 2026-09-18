'use strict';

// ── State ────────────────────────────────────────────────
let state = {
  procs: [],
  focus: { active: false, profileName: null, profiles: {} },
  procFilter: 'all',   // 'all' | 'app' | 'agent'
  procSort: 'ram',     // 'ram' | 'cpu' | 'name'
  procSearch: '',
  editingProfile: null, // null = new, string = name being edited
};

// ── Tab switching ────────────────────────────────────────
document.querySelectorAll('.tab').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('.tab').forEach(b => b.classList.remove('active'));
    document.querySelectorAll('.panel').forEach(p => p.classList.remove('active'));
    btn.classList.add('active');
    document.getElementById('tab-' + btn.dataset.tab).classList.add('active');
    api.refresh();
  });
});

// ── Gauges & header ──────────────────────────────────────
function gaugeColor(pct) {
  if (pct < 40) return 'var(--green)';
  if (pct < 70) return 'var(--orange)';
  return 'var(--red)';
}

const MP_LABELS = { normal: 'Normale', warn: 'Attention', critical: 'Critique' };
// Pression = 3 paliers discrets (pas de %) : on les projette sur la jauge en tiers,
// avec la même couleur que le reste de l'UI (mp-dot, notifications).
const MP_FILL  = { normal: 33, warn: 66, critical: 100 };
const MP_COLOR = { normal: 'var(--green)', warn: 'var(--orange)', critical: 'var(--red)' };

api.onStats(({ cpuPct, ramPct, ramUsedMB, ramFreeMB, ramTotalMB, memPressure }) => {
  // Header gauges
  const cpuFill = document.getElementById('cpu-fill');
  const ramFill = document.getElementById('ram-fill');
  cpuFill.style.width = cpuPct + '%';
  cpuFill.style.backgroundColor = gaugeColor(cpuPct);

  // Jauge RAM = pression mémoire (kern.memorystatus_vm_pressure_level), pas le % brut
  // utilisé : macOS compresse/cache agressivement, un % élevé n'indique pas un risque réel.
  const mp = memPressure ?? 'normal';
  ramFill.style.width = (MP_FILL[mp] ?? MP_FILL.normal) + '%';
  ramFill.style.backgroundColor = MP_COLOR[mp] ?? MP_COLOR.normal;
  document.getElementById('cpu-pct').textContent = cpuPct + '%';
  document.getElementById('ram-pct').textContent = MP_LABELS[mp] ?? '—';
  document.getElementById('ram-track').className = 'gauge-track mp-' + mp;

  // Aperçu stats
  document.getElementById('s-cpu').textContent       = cpuPct + '%';
  document.getElementById('s-ram-pct').textContent   = ramPct + '%';
  document.getElementById('s-ram-used').textContent  = fmtMB(ramUsedMB);
  document.getElementById('s-ram-free').textContent  = fmtMB(ramFreeMB);

  // Pression mémoire (kern.memorystatus_vm_pressure_level) — plus fiable que le % RAM
  document.getElementById('mp-dot').className = 'mp-dot mp-' + (memPressure ?? 'normal');
  document.getElementById('mp-label').textContent = 'Pression mémoire : ' + (MP_LABELS[memPressure] ?? '—');
});

// ── Focus state ──────────────────────────────────────────
api.onFocus(data => {
  state.focus = data;
  renderFocusPill();
  renderOverviewFocus();
  renderProfileList();
});

function renderFocusPill() {
  const pill = document.getElementById('focus-pill');
  const nameEl = document.getElementById('focus-pill-name');
  if (state.focus.active) {
    nameEl.textContent = '⚡ ' + (state.focus.profileName ?? 'Focus');
    pill.hidden = false;
  } else {
    pill.hidden = true;
  }
}

document.getElementById('focus-pill-off').addEventListener('click', () => {
  api.focusDeactivate();
});

// ── Caféinate ────────────────────────────────────────────
api.onCaffeinate(({ active }) => {
  const btn = document.getElementById('caffeine-toggle');
  btn.classList.toggle('active', active);
  btn.title = active
    ? 'Mise en veille bloquée — cliquer pour réactiver la veille'
    : 'Empêcher la mise en veille (caféinate)';
});

document.getElementById('caffeine-toggle').addEventListener('click', () => {
  api.caffeinateToggle();
});

function renderOverviewFocus() {
  const body    = document.getElementById('ov-focus-body');
  const actions = document.getElementById('ov-focus-actions');
  const f = state.focus;

  if (f.active) {
    const apps    = f.closedApps?.length    ? `${f.closedApps.length} app(s) fermée(s)` : '';
    const daemons = f.bootedDaemons?.length ? `${f.bootedDaemons.length} daemon(s) suspendu(s)` : '';
    body.textContent = `Profil « ${f.profileName} » actif — ${[apps, daemons].filter(Boolean).join(', ')}.`;
    actions.innerHTML = '';
    const off = mkBtn('Désactiver', 'btn-sm btn-ghost');
    off.addEventListener('click', () => api.focusDeactivate());
    actions.appendChild(off);
  } else {
    body.textContent = 'Aucun profil actif.';
    actions.innerHTML = '';
    const profiles = Object.keys(f.profiles ?? {});
    if (profiles.length === 0) {
      const hint = document.createElement('span');
      hint.style.cssText = 'font-size:12px;color:var(--text3)';
      hint.textContent = 'Créez un profil dans l\'onglet Focus.';
      actions.appendChild(hint);
    } else {
      profiles.forEach(name => {
        const btn = mkBtn('⚡ ' + name, 'btn-sm btn-ghost');
        btn.addEventListener('click', () => api.focusActivate(name));
        actions.appendChild(btn);
      });
    }
  }
}

// ── Process list ─────────────────────────────────────────
api.onProcs(procs => {
  state.procs = procs;
  renderProcList();
});

// Filter controls
document.querySelectorAll('#cat-filter .seg').forEach(btn => {
  btn.addEventListener('click', () => {
    document.querySelectorAll('#cat-filter .seg').forEach(b => b.classList.remove('active'));
    btn.classList.add('active');
    state.procFilter = btn.dataset.cat;
    renderProcList();
  });
});
document.getElementById('proc-search').addEventListener('input', e => {
  state.procSearch = e.target.value.toLowerCase();
  renderProcList();
});
document.getElementById('proc-sort').addEventListener('change', e => {
  state.procSort = e.target.value;
  renderProcList();
});

function renderProcList() {
  const container = document.getElementById('proc-list');
  let procs = state.procs;

  // Category filter
  if (state.procFilter === 'app')   procs = procs.filter(p => p.category === 'app');
  if (state.procFilter === 'agent') procs = procs.filter(p => p.category === 'agent');

  // Search filter
  if (state.procSearch) procs = procs.filter(p => p.name.toLowerCase().includes(state.procSearch));

  // Sort
  if (state.procSort === 'ram')  procs = [...procs].sort((a, b) => b.ramMB - a.ramMB);
  if (state.procSort === 'cpu')  procs = [...procs].sort((a, b) => b.cpuPct - a.cpuPct);
  if (state.procSort === 'name') procs = [...procs].sort((a, b) => a.name.localeCompare(b.name));

  if (!procs.length) {
    container.innerHTML = '<div class="empty-msg">Aucun processus</div>';
    return;
  }

  container.innerHTML = '';
  procs.forEach(p => container.appendChild(buildProcRow(p)));
}

function buildProcRow(p) {
  const row = document.createElement('div');
  row.className = 'proc-row' + (p.suspended ? ' suspended' : '') + (p.canControl ? '' : ' system-proc');

  const nameEl = document.createElement('div');
  nameEl.className = 'proc-name';
  nameEl.textContent = p.name;
  if (p.category === 'app') {
    const badge = document.createElement('span');
    badge.className = 'proc-badge';
    badge.textContent = 'app';
    nameEl.appendChild(badge);
  } else if (p.category === 'agent') {
    const badge = document.createElement('span');
    badge.className = 'proc-badge';
    badge.textContent = 'agent';
    nameEl.appendChild(badge);
  }
  nameEl.title = p.name + (p.launchctlLabel ? `\n${p.launchctlLabel}` : '');

  const ramEl = document.createElement('div');
  ramEl.className = 'proc-ram';
  ramEl.textContent = fmtMB(p.ramMB);

  const cpuEl = document.createElement('div');
  cpuEl.className = 'proc-cpu';
  cpuEl.textContent = p.cpuPct.toFixed(1) + '%';

  const acts = document.createElement('div');
  acts.className = 'proc-actions';

  if (p.canControl) {
    if (p.suspended) {
      const resumeBtn = mkProcBtn('▶', 'btn-resume', 'Reprendre');
      resumeBtn.addEventListener('click', () => api.resumeProcess(p.pid));
      acts.appendChild(resumeBtn);
    } else {
      const suspendBtn = mkProcBtn('⏸', 'btn-suspend', 'Suspendre');
      suspendBtn.addEventListener('click', () => api.suspendProcess(p.pid));
      acts.appendChild(suspendBtn);
    }
    const closeBtn = mkProcBtn('⊗', 'btn-close', 'Fermer');
    closeBtn.addEventListener('click', () => {
      closeBtn.textContent = '…';
      closeBtn.disabled = true;
      api.closeProcess(p.pid, p.launchctlLabel ?? null);
    });
    acts.appendChild(closeBtn);
  }

  row.appendChild(nameEl);
  row.appendChild(ramEl);
  row.appendChild(cpuEl);
  row.appendChild(acts);
  return row;
}

// ── Focus profiles ───────────────────────────────────────
function renderProfileList() {
  const container = document.getElementById('profile-list');
  const profiles  = state.focus.profiles ?? {};
  const names     = Object.keys(profiles);

  if (!names.length) {
    container.innerHTML = '<div class="empty-msg">Aucun profil — cliquez sur « + Créer »</div>';
    return;
  }

  container.innerHTML = '';
  names.forEach(name => {
    const p    = profiles[name];
    const card = document.createElement('div');
    card.className = 'profile-card' + (state.focus.active && state.focus.profileName === name ? ' active-profile' : '');

    const info = document.createElement('div');
    info.className = 'profile-info';
    info.innerHTML = `<div class="profile-name">${esc(name)}</div>
      <div class="profile-meta">${p.apps?.length ?? 0} app(s) · ${p.daemons?.length ?? 0} daemon(s)</div>`;

    const actions = document.createElement('div');
    actions.className = 'profile-actions';

    const editBtn = mkBtn('✏️', 'btn-icon');
    editBtn.title = 'Modifier';
    editBtn.addEventListener('click', () => openEditor(name));
    actions.appendChild(editBtn);

    if (state.focus.active && state.focus.profileName === name) {
      const offBtn = mkBtn('Désactiver', 'btn-sm btn-ghost');
      offBtn.addEventListener('click', () => api.focusDeactivate());
      actions.appendChild(offBtn);
    } else {
      const onBtn = mkBtn('⚡ Activer', 'btn-sm btn-primary');
      onBtn.addEventListener('click', () => api.focusActivate(name));
      actions.appendChild(onBtn);
    }

    card.appendChild(info);
    card.appendChild(actions);
    container.appendChild(card);
  });
}

// Profile editor
document.getElementById('btn-new-profile').addEventListener('click', () => openEditor(null));

function openEditor(name) {
  state.editingProfile = name;
  const overlay  = document.getElementById('editor-overlay');
  const titleEl  = document.getElementById('editor-title');
  const nameIn   = document.getElementById('ed-name');
  const appsIn   = document.getElementById('ed-apps');
  const daemonsIn= document.getElementById('ed-daemons');
  const delBtn   = document.getElementById('ed-delete');

  if (name) {
    const p = state.focus.profiles[name] ?? {};
    titleEl.textContent  = 'Modifier « ' + name + ' »';
    nameIn.value         = name;
    appsIn.value         = (p.apps    ?? []).join('\n');
    daemonsIn.value      = (p.daemons ?? []).join('\n');
    delBtn.hidden = false;
  } else {
    titleEl.textContent  = 'Nouveau profil';
    nameIn.value         = '';
    appsIn.value         = '';
    daemonsIn.value      = '';
    delBtn.hidden = true;
  }

  overlay.hidden = false;
}

function closeEditor() {
  document.getElementById('editor-overlay').hidden = true;
  state.editingProfile = null;
}

document.getElementById('editor-cancel').addEventListener('click', closeEditor);

document.getElementById('ed-save').addEventListener('click', async () => {
  const name      = document.getElementById('ed-name').value.trim();
  const apps      = parseLines(document.getElementById('ed-apps').value);
  const daemons   = parseLines(document.getElementById('ed-daemons').value);

  if (!name) { document.getElementById('ed-name').focus(); return; }

  const profile = { apps, daemons };

  if (state.editingProfile && state.editingProfile !== name) {
    // Renamed: delete old, create new
    await api.profDelete(state.editingProfile);
    await api.profCreate({ name, ...profile });
  } else if (state.editingProfile) {
    await api.profUpdate(state.editingProfile, profile);
  } else {
    await api.profCreate({ name, ...profile });
  }
  closeEditor();
});

document.getElementById('ed-delete').addEventListener('click', async () => {
  if (!state.editingProfile) return;
  await api.profDelete(state.editingProfile);
  closeEditor();
});

// ── Planificateur ────────────────────────────────────────
api.onScheduler(({ schedules, cycleRules, cpuThreshold, ramThreshold, intervalSeconds }) => {
  const list = document.getElementById('sched-list');
  list.innerHTML = '';

  const rows = [];

  schedules?.forEach(r => {
    if (r.app && r.action && r.time) {
      rows.push({ cls: 'rule-time', label: 'Horaire', text: `${r.time}  ${r.action === 'open' ? '▶' : '■'}  ${r.app}` });
    }
  });
  cycleRules?.forEach(r => {
    if (r.app) rows.push({ cls: 'rule-cycle', label: 'Cycle', text: `${r.app}  toutes les ${r.everyMinutes} min` });
  });
  if (cpuThreshold?.app) rows.push({ cls: 'rule-thresh', label: 'CPU', text: `${cpuThreshold.app}  si CPU > ${cpuThreshold.pct}%` });
  if (ramThreshold?.app) rows.push({ cls: 'rule-thresh', label: 'RAM', text: `${ramThreshold.app}  si RAM > ${ramThreshold.mb} MB` });

  if (!rows.length) {
    list.innerHTML = '<div class="empty-msg">Aucune règle configurée</div>';
  } else {
    rows.forEach(({ cls, label, text }) => {
      const row = document.createElement('div');
      row.className = `sched-row ${cls}`;
      row.innerHTML = `<div class="sched-lbl">${esc(label)}</div><div>${esc(text)}</div>`;
      list.appendChild(row);
    });
  }

  const intervalRow = document.createElement('div');
  intervalRow.className = 'sched-row';
  intervalRow.innerHTML = `<div class="sched-lbl">Intervalle</div><div>toutes les ${intervalSeconds}s</div>`;
  list.appendChild(intervalRow);
});

api.onTm(({ lastBackupAge, stale, purgeEnabled, nextPurge, alertEnabled, maxAgeDays }) => {
  const block = document.getElementById('tm-block');
  const icon  = stale ? '⚠️' : '✅';
  const rows  = [];

  rows.push(['Dernière sauvegarde', lastBackupAge ? `${icon} il y a ${lastBackupAge}` : `${icon} inconnue`]);
  if (purgeEnabled && nextPurge) rows.push(['Purge snapshot', `🧹 ${nextPurge} (Touch ID)`]);
  if (alertEnabled && maxAgeDays) rows.push(['Alerte si > ', `${maxAgeDays} jour(s)`]);

  block.innerHTML = '<div class="ofc-title" style="margin-bottom:8px">Time Machine</div>' +
    rows.map(([k, v]) => `<div class="tm-row"><span class="tm-key">${esc(k)}</span><span class="tm-val">${esc(v)}</span></div>`).join('');
});

document.getElementById('btn-open-sched').addEventListener('click', () => {
  api.openSchedule();
});

document.getElementById('btn-purge-tm').addEventListener('click', () => {
  api.purgeTimeMachine();
});

// ── Actions système (pied de panneau) ────────────────────
document.getElementById('btn-activity').addEventListener('click', () => api.openActivityMonitor());
document.getElementById('btn-quit').addEventListener('click', () => api.quit());

// ── Utilitaires ──────────────────────────────────────────
function fmtMB(mb) {
  if (!mb && mb !== 0) return '—';
  if (mb >= 1024) return (mb / 1024).toFixed(1) + ' GB';
  return mb + ' MB';
}

function esc(s) {
  return String(s ?? '').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

function parseLines(str) {
  return str.split('\n').map(s => s.trim()).filter(Boolean);
}

function mkBtn(label, classes) {
  const btn = document.createElement('button');
  btn.className = classes;
  btn.textContent = label;
  return btn;
}

function mkProcBtn(icon, extraClass, title) {
  const btn = document.createElement('button');
  btn.className = `proc-btn ${extraClass}`;
  btn.textContent = icon;
  btn.title = title;
  return btn;
}

// ── Init ─────────────────────────────────────────────────
api.refresh();
