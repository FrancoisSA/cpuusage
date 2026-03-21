const { app, Tray, Menu, nativeImage } = require('electron');
const os = require('os');
const { execSync } = require('child_process');

let tray = null;
let previousCpuInfo = null;

function getCpuLoad() {
  const cpus = os.cpus();

  if (!previousCpuInfo) {
    previousCpuInfo = cpus;
    return 0;
  }

  let totalIdle = 0;
  let totalTick = 0;

  cpus.forEach((cpu, i) => {
    const prev = previousCpuInfo[i];
    for (const type in cpu.times) {
      totalTick += cpu.times[type] - (prev.times[type] || 0);
    }
    totalIdle += cpu.times.idle - prev.times.idle;
  });

  previousCpuInfo = cpus;

  const load = 1 - totalIdle / totalTick;
  return Math.max(0, Math.min(1, load));
}

// Returns an interpolated color between two hex colors
function lerpColor(a, b, t) {
  const ah = parseInt(a.slice(1), 16);
  const bh = parseInt(b.slice(1), 16);
  const ar = (ah >> 16) & 0xff, ag = (ah >> 8) & 0xff, ab = ah & 0xff;
  const br = (bh >> 16) & 0xff, bg = (bh >> 8) & 0xff, bb = bh & 0xff;
  const r = Math.round(ar + (br - ar) * t);
  const g = Math.round(ag + (bg - ag) * t);
  const b2 = Math.round(ab + (bb - ab) * t);
  return `#${((1 << 24) | (r << 16) | (g << 8) | b2).toString(16).slice(1)}`;
}

// Thresholds: 0–40% green, 40–70% orange, 70–100% red
function getColor(load) {
  if (load < 0.4) {
    return lerpColor('#00CC44', '#FF8800', load / 0.4);
  } else if (load < 0.7) {
    return lerpColor('#FF8800', '#FF2222', (load - 0.4) / 0.3);
  }
  return '#FF2222';
}

function createCircleIcon(load) {
  const color = getColor(load);
  const size = 22;
  const r = size / 2 - 2;
  const cx = size / 2;
  const cy = size / 2;

  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}">
    <circle cx="${cx}" cy="${cy}" r="${r}" fill="${color}"/>
  </svg>`;

  return nativeImage.createFromDataURL(
    `data:image/svg+xml;base64,${Buffer.from(svg).toString('base64')}`
  );
}

function getTopProcess() {
  try {
    // Returns: "cpu_pct process_name" for the top CPU consumer (excluding idle/kernel)
    const out = execSync(
      "ps -A -o %cpu,ucomm | sort -rn | grep -v '^\\s*0\\.0' | head -1",
      { timeout: 900 }
    ).toString().trim();
    const parts = out.split(/\s+/);
    const pct = parseFloat(parts[0]);
    const name = parts.slice(1).join(' ');
    return { name, pct };
  } catch {
    return { name: '—', pct: 0 };
  }
}

function updateMenu(topProc) {
  const label = topProc.name
    ? `Top: ${topProc.name}  (${topProc.pct.toFixed(1)}%)`
    : 'Top process: —';

  const menu = Menu.buildFromTemplate([
    { label, enabled: false },
    { type: 'separator' },
    { label: 'Quit', click: () => app.quit() }
  ]);
  tray.setContextMenu(menu);
}

app.whenReady().then(() => {
  // Hide from the Dock — this is a pure menubar app
  if (app.dock) app.dock.hide();

  // Establish a baseline CPU reading
  getCpuLoad();

  tray = new Tray(createCircleIcon(0));
  tray.setToolTip('CPU Monitor — reading…');
  updateMenu({ name: '—', pct: 0 });

  setInterval(() => {
    const load = getCpuLoad();
    const pct = Math.round(load * 100);
    const topProc = getTopProcess();

    tray.setImage(createCircleIcon(load));
    tray.setToolTip(`CPU: ${pct}%`);
    updateMenu(topProc);
  }, 1000);
});

app.on('window-all-closed', () => {
  // Keep the app running even with no windows
});
