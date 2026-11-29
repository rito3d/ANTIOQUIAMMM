// =============================================================
//  ALABANZAS MMM — Programa de Windows (.exe)
//  Abre el servidor dentro del programa (sin ventana negra) y muestra
//  el Control en su propia ventana. La pantalla LED se abre sola en el
//  segundo monitor (la LED), en pantalla completa.
//  Los datos, los videos de fondo y config.js quedan en:
//      Documentos\Alabanzas MMM
// =============================================================
const { app, BrowserWindow, Menu, shell, screen, dialog, session } = require('electron');
const path = require('path');
const fs = require('fs');
const os = require('os');

if (!app.requestSingleInstanceLock()) { app.quit(); return; }

const NOMBRE = 'Alabanzas MMM';
const CARPETA = path.join(app.getPath('documents'), NOMBRE);
const ORIGEN = __dirname; // archivos que vienen con el programa
let ventana = null, led = null, puerto = 3000, saliendo = false;

// ---------- primera vez: carpeta en Documentos y datos del programa anterior ----------
function copiarCarpeta(de, a) {
  if (!fs.existsSync(de)) return;
  fs.mkdirSync(a, { recursive: true });
  for (const n of fs.readdirSync(de)) {
    const x = path.join(de, n), y = path.join(a, n);
    if (fs.statSync(x).isDirectory()) copiarCarpeta(x, y);
    else if (!fs.existsSync(y)) fs.copyFileSync(x, y);
  }
}
// busca la carpeta "pc" del programa viejo (la que tiene datos/codigo-grupo.txt) en Escritorio, Documentos y Descargas
function buscarAnterior() {
  const lugares = ['desktop', 'documents', 'downloads'].map(k => { try { return app.getPath(k); } catch { return null; } })
    .concat([path.join(os.homedir(), 'OneDrive', 'Escritorio'), path.join(os.homedir(), 'OneDrive', 'Desktop'), path.join(os.homedir(), 'OneDrive', 'Documentos')])
    .filter(Boolean);
  const vistos = new Set();
  const buscar = (dir, nivel) => {
    if (nivel > 4 || vistos.has(dir)) return null;
    vistos.add(dir);
    if (path.resolve(dir) === path.resolve(CARPETA)) return null;
    if (fs.existsSync(path.join(dir, 'datos', 'codigo-grupo.txt')) && fs.existsSync(path.join(dir, 'server.js'))) return dir;
    let hijos = [];
    try { hijos = fs.readdirSync(dir, { withFileTypes: true }).filter(d => d.isDirectory() && !/^(\.|node_modules|AppData|\$)/i.test(d.name)); } catch {}
    for (const h of hijos) { const r = buscar(path.join(dir, h.name), nivel + 1); if (r) return r; }
    return null;
  };
  for (const l of lugares) { const r = buscar(l, 0); if (r) return r; }
  return null;
}
function traerAnterior(dir) {
  copiarCarpeta(path.join(dir, 'datos'), path.join(CARPETA, 'datos'));
  copiarCarpeta(path.join(dir, 'fondos'), path.join(CARPETA, 'fondos'));
  const cfg = path.join(dir, 'config.js');
  if (fs.existsSync(cfg)) fs.copyFileSync(cfg, path.join(CARPETA, 'config.js'));
}
async function prepararCarpeta() {
  const nueva = !fs.existsSync(path.join(CARPETA, 'datos', 'codigo-grupo.txt'));
  fs.mkdirSync(CARPETA, { recursive: true });
  if (nueva) {
    // si ya se usaba el programa con INICIAR.bat, se traen sus datos para seguir en el MISMO grupo
    let anterior = buscarAnterior();
    if (anterior) {
      const r = await dialog.showMessageBox({
        type: 'question', title: NOMBRE, buttons: ['Sí, traer mis datos', 'Elegir otra carpeta', 'Empezar de cero'], defaultId: 0, cancelId: 2,
        message: 'Encontré el programa que usabas antes',
        detail: `${anterior}\n\n¿Traigo de ahí las alabanzas, los videos de fondo, la configuración y el código del grupo? Así los celulares de los hermanos siguen conectados igual.`
      });
      if (r.response === 1) anterior = null;
      if (r.response === 2) anterior = '';
    }
    if (anterior === null) {
      const r = await dialog.showMessageBox({
        type: 'question', title: NOMBRE, buttons: ['Buscar la carpeta "pc"', 'Empezar de cero'], defaultId: 0, cancelId: 1,
        message: '¿Ya usabas Alabanzas MMM en esta PC?',
        detail: 'Si antes lo abrías con INICIAR.bat, elige esa carpeta "pc" para seguir con las mismas alabanzas y el mismo grupo de los celulares.\n\nSi es la primera vez, elige "Empezar de cero".'
      });
      if (r.response === 0) {
        const e = await dialog.showOpenDialog({ title: 'Elige la carpeta "pc" del programa anterior', properties: ['openDirectory'] });
        const d = e.filePaths && e.filePaths[0];
        if (d && fs.existsSync(path.join(d, 'datos'))) anterior = d;
        else if (d) await dialog.showMessageBox({ type: 'warning', title: NOMBRE, message: 'Esa carpeta no tiene la carpeta "datos". Se empieza de cero.' });
      }
    }
    if (anterior) traerAnterior(anterior);
  }
  // lo que falte (config.js, video de fondo de ejemplo) se copia del programa
  if (!fs.existsSync(path.join(CARPETA, 'config.js'))) fs.copyFileSync(path.join(ORIGEN, 'config.js'), path.join(CARPETA, 'config.js'));
  copiarCarpeta(path.join(ORIGEN, 'fondos'), path.join(CARPETA, 'fondos'));
}

// ---------- servidor ----------
function encenderServidor() {
  return new Promise((ok, mal) => {
    process.env.ALABANZAS_CARPETA = CARPETA;
    const s = require('./server.js');
    puerto = s.PUERTO;
    // el programa está en la PC de la iglesia: entra solo como Control, sin escribir la clave
    s.alListo = () => session.defaultSession.cookies.set({
      url: `http://localhost:${puerto}`, name: 'sesion', value: s.crearSesion('control'),
      expirationDate: Math.floor((Date.now() + s.DURACION_SESION) / 1000), sameSite: 'lax'
    }).then(ok, ok);
    s.alError = mal;
  });
}

// ---------- ventanas ----------
function pantallaLED() {
  const prin = screen.getPrimaryDisplay();
  return screen.getAllDisplays().find(d => d.id !== prin.id) || null;
}
function abrirLED() {
  if (led && !led.isDestroyed()) { led.show(); led.focus(); return; }
  const d = pantallaLED();
  const b = d ? d.bounds : { x: 80, y: 80, width: 960, height: 540 };
  led = new BrowserWindow({
    x: b.x, y: b.y, width: b.width, height: b.height, title: NOMBRE + ' — Pantalla LED',
    backgroundColor: '#000000', autoHideMenuBar: true, fullscreen: !!d, frame: !d,
    icon: path.join(ORIGEN, 'icono.png'), webPreferences: { backgroundThrottling: false }
  });
  led.setMenu(null);
  led.loadURL(`http://localhost:${puerto}/proyector`);
  led.on('closed', () => { led = null; });
  // Esc = salir de pantalla completa / cerrar
  led.webContents.on('before-input-event', (e, i) => { if (i.type === 'keyDown' && i.key === 'Escape' && !d) led.close(); });
}
function cerrarLED() { if (led && !led.isDestroyed()) led.close(); }

function menu() {
  const abrir = p => () => shell.openPath(p);
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Pantalla LED', submenu: [
      { label: 'Abrir pantalla LED', accelerator: 'F5', click: abrirLED },
      { label: 'Cerrar pantalla LED', accelerator: 'Shift+F5', click: cerrarLED },
      { type: 'separator' },
      { label: 'Abrir el Control en el navegador', click: () => shell.openExternal(`http://localhost:${puerto}/control`) }
    ] },
    { label: 'Carpetas', submenu: [
      { label: 'Videos de fondo', click: abrir(path.join(CARPETA, 'fondos')) },
      { label: 'Datos y respaldos', click: abrir(path.join(CARPETA, 'datos')) },
      { label: 'Configuración (config.js)', click: () => shell.openPath(path.join(CARPETA, 'config.js')) },
      { label: 'Carpeta de Alabanzas MMM', click: abrir(CARPETA) }
    ] },
    { label: 'Ver', submenu: [
      { label: 'Recargar', accelerator: 'Ctrl+R', click: () => ventana && ventana.reload() },
      { label: 'Pantalla completa', accelerator: 'F11', click: () => ventana && ventana.setFullScreen(!ventana.isFullScreen()) },
      { type: 'separator' },
      { label: 'Más grande', accelerator: 'Ctrl+Plus', role: 'zoomIn' },
      { label: 'Más pequeño', accelerator: 'Ctrl+-', role: 'zoomOut' },
      { label: 'Tamaño normal', accelerator: 'Ctrl+0', role: 'resetZoom' }
    ] },
    { label: 'Ayuda', submenu: [
      { label: 'Direcciones para los celulares (WiFi)', click: () => {
        const ips = Object.values(os.networkInterfaces()).flat().filter(x => x && x.family === 'IPv4' && !x.internal).map(x => x.address);
        dialog.showMessageBox(ventana, { type: 'info', title: NOMBRE, message: 'Dentro de la iglesia (mismo WiFi)',
          detail: ips.map(ip => `App de alabanzas:  http://${ip}:${puerto}\nMúsicos:  http://${ip}:${puerto}/musicos`).join('\n\n') || 'No hay red conectada.' });
      } },
      { label: 'Acerca de', click: () => dialog.showMessageBox(ventana, { type: 'info', title: NOMBRE, message: `${NOMBRE} ${app.getVersion()}`, detail: `Datos en: ${CARPETA}` }) }
    ] }
  ]));
}

function abrirControl() {
  ventana = new BrowserWindow({
    width: 1360, height: 860, minWidth: 900, minHeight: 600, title: NOMBRE, show: false,
    backgroundColor: '#10131a', icon: path.join(ORIGEN, 'icono.png'), webPreferences: { backgroundThrottling: false }
  });
  ventana.loadURL(`http://localhost:${puerto}/control`);
  ventana.once('ready-to-show', () => { ventana.maximize(); ventana.show(); });
  // enlaces externos (WhatsApp, GitHub…) se abren en el navegador
  ventana.webContents.setWindowOpenHandler(({ url }) => {
    if (/\/proyector(\?|$)/.test(url)) { abrirLED(); return { action: 'deny' }; }
    if (url.startsWith(`http://localhost:${puerto}`)) return { action: 'allow' };
    shell.openExternal(url); return { action: 'deny' };
  });
  ventana.on('close', e => {
    if (saliendo) return;
    const r = dialog.showMessageBoxSync(ventana, {
      type: 'question', buttons: ['Cerrar', 'Cancelar'], defaultId: 1, cancelId: 1, title: NOMBRE,
      message: '¿Cerrar Alabanzas MMM?', detail: 'Se apaga la pantalla LED y los celulares de la iglesia dejan de conectarse a esta PC. (La app de los hermanos por internet sigue funcionando.)'
    });
    if (r !== 0) e.preventDefault(); else { saliendo = true; cerrarLED(); }
  });
  ventana.on('closed', () => { ventana = null; app.quit(); });
}

app.on('second-instance', () => { if (ventana) { if (ventana.isMinimized()) ventana.restore(); ventana.focus(); } });
app.on('window-all-closed', () => app.quit());

app.whenReady().then(async () => {
  try {
    await prepararCarpeta();
    await encenderServidor();
  } catch (e) {
    await dialog.showMessageBox({
      type: 'error', title: NOMBRE, message: 'No se pudo encender Alabanzas MMM',
      detail: e && e.code === 'EADDRINUSE'
        ? `El puerto ${puerto} ya está en uso. Seguramente está abierta la ventana negra del programa antiguo (INICIAR.bat): ciérrala y vuelve a abrir Alabanzas MMM.`
        : String(e && e.message || e)
    });
    return app.quit();
  }
  menu();
  abrirControl();
  // si hay una segunda pantalla (la LED), la pantalla se abre sola en ella
  if (pantallaLED()) setTimeout(abrirLED, 1500);
  screen.on('display-added', () => setTimeout(() => { if (!led) abrirLED(); }, 1500));
});
