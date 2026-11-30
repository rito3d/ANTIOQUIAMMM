// =============================================================
//  ALABANZAS MMM — Servidor local para la pantalla LED
//  Sin dependencias: solo necesita Node.js instalado en la PC.
//  Ejecutar:  node server.js   (o doble clic en INICIAR.bat)
//  Se sincroniza con la nube (Firebase) para que los hermanos suban
//  alabanzas desde sus casas. Configuración en config.js
// =============================================================
const http = require('http');
const vm = require('vm');
const { crearNube, masNuevo } = require('./sync');
const { crearRecursos } = require('./recursos');
const { crearBiblias } = require('./biblias');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');

const PUERTO = process.env.PUERTO || 3000;
// Programa (.exe): los datos, los fondos y config.js viven en Documentos\Alabanzas MMM
// (ALABANZAS_CARPETA). Con INICIAR.bat siguen en esta misma carpeta, como siempre.
const RAIZ = process.env.ALABANZAS_CARPETA || __dirname;
const PUBLICO = path.join(__dirname, 'public');
const FONDOS = path.join(RAIZ, 'fondos');
const DATOS = path.join(RAIZ, 'datos');
const ARCH_CANCIONES = path.join(DATOS, 'canciones.json');
const ARCH_ESTADO = path.join(DATOS, 'estado.json');
const RESPALDOS = path.join(DATOS, 'respaldos');
const RECURSOS = path.join(RAIZ, 'recursos');   // fotos, videos, presentaciones y audios del culto

for (const d of [FONDOS, DATOS, RESPALDOS, RECURSOS]) fs.mkdirSync(d, { recursive: true });

// ---------- Configuración (config.js) ----------
function leerConfig() {
  const arch = path.join(RAIZ, 'config.js');
  if (!fs.existsSync(arch)) return {};
  try {
    const codigo = fs.readFileSync(arch, 'utf8') + `
;({ firebaseConfig: typeof firebaseConfig !== 'undefined' ? firebaseConfig : null,
    CLAVE_HERMANOS: typeof CLAVE_HERMANOS !== 'undefined' ? CLAVE_HERMANOS : undefined,
    CLAVE_CONTROL: typeof CLAVE_CONTROL !== 'undefined' ? CLAVE_CONTROL : undefined,
    DIRECCION_WEB: typeof DIRECCION_WEB !== 'undefined' ? DIRECCION_WEB : '',
    CODIGO_GRUPO: typeof CODIGO_GRUPO !== 'undefined' ? CODIGO_GRUPO : '',
    NOMBRE_GRUPO: typeof NOMBRE_GRUPO !== 'undefined' ? NOMBRE_GRUPO : '' })`;
    return vm.runInNewContext(codigo, {}, { timeout: 1000 }) || {};
  } catch (e) {
    console.log('\n   ⚠ Hay un error en config.js: ' + e.message + '\n');
    return {};
  }
}
const CONFIG = leerConfig();

// Código secreto del grupo en la nube: se crea solo la primera vez y se guarda en datos/codigo-grupo.txt
function codigoGrupo() {
  if (CONFIG.CODIGO_GRUPO && String(CONFIG.CODIGO_GRUPO).length >= 16) return String(CONFIG.CODIGO_GRUPO).trim();
  const arch = path.join(DATOS, 'codigo-grupo.txt');
  try { const c = fs.readFileSync(arch, 'utf8').trim(); if (c.length >= 16) return c; } catch {}
  const letras = 'abcdefghjkmnpqrstuvwxyz23456789';
  let c = 'mmm-';
  for (const b of crypto.randomBytes(20)) c += letras[b % letras.length];
  fs.writeFileSync(arch, c);
  return c;
}
const CODIGO = codigoGrupo();
const ENLACE_GRUPO = CONFIG.DIRECCION_WEB ? String(CONFIG.DIRECCION_WEB).replace(/#.*$/, '') + '#' + CODIGO : '';

// ---------- Claves de acceso (para la red WiFi de la iglesia) ----------
//  CLAVE_HERMANOS: para agregar/editar alabanzas y ver acordes (se comparte con el grupo)
//  CLAVE_CONTROL:  para manejar la pantalla LED y los fondos (solo el encargado)
const CLAVE_HERMANOS = String(process.env.CLAVE_HERMANOS || CONFIG.CLAVE_HERMANOS || 'alabanzas');
const CLAVE_CONTROL = String(process.env.CLAVE_CONTROL || CONFIG.CLAVE_CONTROL || 'control');
const CLAVES_POR_DEFECTO = CLAVE_HERMANOS === 'alabanzas' || CLAVE_CONTROL === 'control';
if (CLAVE_HERMANOS === CLAVE_CONTROL) console.log('   ⚠ CLAVE_HERMANOS y CLAVE_CONTROL deben ser distintas.');
const ARCH_SECRETO = path.join(DATOS, 'secreto.key');
let SECRETO;
try { SECRETO = fs.readFileSync(ARCH_SECRETO, 'utf8').trim(); } catch {}
if (!SECRETO) { SECRETO = crypto.randomBytes(32).toString('hex'); fs.writeFileSync(ARCH_SECRETO, SECRETO); }
const DURACION_SESION = 365 * 24 * 3600 * 1000; // un año: entran una vez y queda recordado

function firmar(rol, expira) {
  const clave = rol === 'control' ? CLAVE_CONTROL : CLAVE_HERMANOS; // si cambias la clave, se cierran las sesiones
  return crypto.createHmac('sha256', SECRETO).update(`${rol}.${expira}.${clave}`).digest('base64url');
}
function crearSesion(rol) { const exp = Date.now() + DURACION_SESION; return `${rol}.${exp}.${firmar(rol, exp)}`; }
function rolDe(req) {
  const m = /(?:^|;\s*)sesion=([^;]+)/.exec(req.headers.cookie || '');
  if (!m) return null;
  const [rol, exp, firma] = decodeURIComponent(m[1]).split('.');
  if (!['hermano', 'control'].includes(rol) || !(+exp > Date.now())) return null;
  const esperada = firmar(rol, exp);
  if (!firma || firma.length !== esperada.length || !crypto.timingSafeEqual(Buffer.from(firma), Buffer.from(esperada))) return null;
  return rol;
}
function igualSeguro(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest(), hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
// la última IP de X-Forwarded-For es la que puso el proxy del Synology (no se puede falsificar)
function ipDe(req) { const l = String(req.headers['x-forwarded-for'] || '').split(',').map(x => x.trim()).filter(Boolean); return l.length ? l[l.length - 1] : req.socket.remoteAddress; }
function esHttps(req) { return req.headers['x-forwarded-proto'] === 'https' || !!req.socket.encrypted; }

// Bloqueo contra quien intenta adivinar la clave: 8 intentos fallidos = 15 minutos bloqueado
const intentos = new Map();
function bloqueado(ip) { const x = intentos.get(ip); return x && x.hasta > Date.now(); }
function fallo(ip) {
  const x = intentos.get(ip) || { n: 0, hasta: 0 };
  x.n++; if (x.n >= 8) { x.hasta = Date.now() + 15 * 60 * 1000; x.n = 0; }
  intentos.set(ip, x);
}
setInterval(() => { const ahora = Date.now(); for (const [ip, x] of intentos) if (x.hasta < ahora && x.n === 0) intentos.delete(ip); }, 3600 * 1000);

// ---------- Datos ----------
function leerJSON(arch, porDefecto) {
  try { return JSON.parse(fs.readFileSync(arch, 'utf8')); } catch { return porDefecto; }
}
function guardarJSON(arch, datos) {
  const tmp = arch + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(datos, null, 2), 'utf8');
  fs.renameSync(tmp, arch);
}

let canciones = leerJSON(ARCH_CANCIONES, []);
// cultos armados en la app de los celulares (c_ culto, t_ alabanza del culto, b_ bloque), tal como vienen de la nube
const ARCH_PROGRAMA = path.join(DATOS, 'programa.json');
let programa = leerJSON(ARCH_PROGRAMA, {});
let estado = Object.assign({
  cancionId: null,      // canción en pantalla
  seccion: 0,           // número de diapositiva
  fondo: null,          // archivo de video/imagen en /fondos
  negro: false,         // pantalla en negro
  ocultarTexto: false,  // solo fondo, sin letra
  mostrarCantante: true,
  tamanoLetra: 100,     // % del tamaño automático
  listaCulto: [],       // ids de canciones del culto de hoy
  modo: 'cancion',      // qué se ve: 'cancion' | 'recurso' | 'biblia'
  recurso: null,        // { id, p }  foto / video / página de presentación en pantalla
  medio: { play: true, n: 0 },          // video en pantalla: reproduciendo y n.º de reinicios
  audio: null,          // { id, play, n }  audio sonando en la PC
  biblia: null,         // { ver, ver2, l, c, v }  versículo en pantalla (libro, capítulo, versículo desde 0)
  brillo: 100,          // brillo de toda la pantalla LED (para que no encandile)
  recursosHoy: []       // recursos y pasajes del culto de hoy: [{ t:'r', id } | { t:'b', ver, l, c, v }]
}, leerJSON(ARCH_ESTADO, {}));
if (!Array.isArray(estado.recursosHoy)) estado.recursosHoy = [];

// ---------- Cultos (Dominical, Enseñanza…) para ordenar los recursos ----------
const ARCH_CULTOS = path.join(DATOS, 'cultos.json');
let cultos = leerJSON(ARCH_CULTOS, null) || [{ id: 'dominical', nombre: 'Dominical' }, { id: 'ensenanza', nombre: 'Enseñanza' }];

// ---------- Recursos y Biblias ----------
const recursos = crearRecursos({
  carpeta: RECURSOS, archivoDatos: path.join(DATOS, 'recursos.json'),
  alCambiar: () => emitir('recursos', {}),
  // si se borra un recurso, sale de la pantalla y de la lista de hoy
  alBorrar: ids => {
    let c = false;
    const antes = estado.recursosHoy.length;
    estado.recursosHoy = estado.recursosHoy.filter(x => !(x.t === 'r' && ids.includes(x.id)));
    if (antes !== estado.recursosHoy.length) c = true;
    if (estado.recurso && ids.includes(estado.recurso.id)) { estado.recurso = null; if (estado.modo === 'recurso') estado.modo = 'cancion'; c = true; }
    if (estado.audio && ids.includes(estado.audio.id)) { estado.audio = null; c = true; }
    if (c) { guardarEstado(); emitir('estado', estado); }
  }
});
const biblias = crearBiblias({ incluidas: path.join(__dirname, 'biblias'), propias: path.join(DATOS, 'biblias') });

function guardarCanciones() {
  guardarJSON(ARCH_CANCIONES, canciones);
  // respaldo diario
  const hoy = new Date().toISOString().slice(0, 10);
  const resp = path.join(RESPALDOS, `canciones-${hoy}.json`);
  try {
    fs.copyFileSync(ARCH_CANCIONES, resp);
    // se guardan los últimos 60 días
    const viejos = fs.readdirSync(RESPALDOS).filter(f => /^canciones-\d{4}-\d\d-\d\d\.json$/.test(f)).sort().slice(0, -60);
    for (const f of viejos) fs.unlinkSync(path.join(RESPALDOS, f));
  } catch {}
}
function guardarEstado() { guardarJSON(ARCH_ESTADO, estado); }
// las borradas se guardan marcadas (para avisar a la nube), pero no se muestran
const visibles = () => canciones.filter(c => !c.borrada).map(({ _pendiente, ...c }) => c);
const existe = id => canciones.some(c => c.id === id && !c.borrada);

// ---------- Eventos en vivo (SSE) ----------
const clientes = new Set();
function emitir(tipo, datos) {
  const msg = `event: ${tipo}\ndata: ${JSON.stringify(datos)}\n\n`;
  for (const res of clientes) { try { res.write(msg); } catch {} }
}
setInterval(() => { for (const res of clientes) { try { res.write(': ping\n\n'); } catch {} } }, 20000);

// ---------- Nube ----------
const nube = crearNube({
  config: CONFIG, datosDir: DATOS, codigo: CODIGO,
  urlAuth: process.env.URL_AUTH, urlToken: process.env.URL_TOKEN, urlFirestore: process.env.URL_FIRESTORE,
  obtenerCanciones: () => canciones,
  guardar: () => guardarCanciones(),
  // llegan alabanzas desde la nube: se queda la versión más nueva
  aplicarRemotas(remotas) {
    let n = 0;
    for (const r of remotas) {
      const local = canciones.find(c => c.id === r.id);
      const limpia = {
        id: r.id, titulo: String(r.titulo || 'Sin título'), cantante: r.cantante || '', tono: r.tono || '', autor: r.autor || '',
        letra: r.letra || '', notas: r.notas || '', creada: r.creada || r.actualizada || '', actualizada: r.actualizada || '', borrada: !!r.borrada
      };
      if (!local) { canciones.push(limpia); n++; continue; }
      if (local._pendiente && local.actualizada > limpia.actualizada) continue; // lo de la PC es más nuevo
      const igual = ['titulo', 'cantante', 'tono', 'autor', 'letra', 'notas', 'borrada'].every(k => (local[k] ?? '') === (limpia[k] ?? '') || (k === 'borrada' && !!local[k] === limpia[k]));
      Object.assign(local, limpia); delete local._pendiente;
      if (!igual) n++;
    }
    if (n) {
      guardarCanciones();
      const antes = estado.listaCulto.length;
      estado.listaCulto = estado.listaCulto.filter(existe);
      if (estado.cancionId && !existe(estado.cancionId)) { estado.cancionId = null; estado.seccion = 0; }
      if (antes !== estado.listaCulto.length) guardarEstado();
      emitir('canciones', {}); emitir('estado', estado);
    }
    return n;
  },
  obtenerCulto: () => estado.listaCulto.slice(),
  aplicarPrograma(docs) {
    for (const d of docs) programa[d.id] = d;
    guardarJSON(ARCH_PROGRAMA, programa);
    return docs.length;
  },
  revisarCulto: () => revisarCulto(),
  aplicarCulto(lista) {
    estado.listaCulto = lista.filter(existe).filter((id, i, a) => a.indexOf(id) === i);
    guardarEstado(); emitir('estado', estado);
  },
  obtenerEnVivo: () => ({ cancionId: estado.cancionId || '', seccion: estado.seccion || 0 }),
  alBajar: n => console.log(`   [nube] ${n} alabanza(s) nueva(s) o cambiada(s) guardadas en la PC`),
  alCambiarEstado: e => emitir('nube', e)
});

// ---------- Culto de hoy armado en la app ----------
// Si en la app hay un culto con fecha de hoy, sus alabanzas (en el orden de la app, con quién canta y el tono)
// pasan solas a la lista "Culto de hoy" del Control. Se puede cambiar a mano; si en la app lo cambian, se vuelve a poner.
function hoyLocal() { const d = new Date(); return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0'); }
function cultoDeApp() {
  const hoy = hoyLocal();
  const cultos = Object.values(programa).filter(d => d.id.startsWith('c_') && !d.borrada && d.fecha === hoy)
    .sort((a, b) => String(a.actualizada || '').localeCompare(String(b.actualizada || '')));
  if (!cultos.length) return null;
  const turnos = [];
  for (const cu of cultos) {
    const rango = cu.primero === 'coros' ? ['coros', 'adoracion', ''] : ['adoracion', 'coros', ''];
    const r = t => { const i = rango.indexOf(t.tipo || ''); return i < 0 ? 2 : i; };
    Object.values(programa).filter(t => t.id.startsWith('t_') && !t.borrada && t.cultoId === cu.id)
      .sort((a, b) => r(a) - r(b) || (+a.orden || 0) - (+b.orden || 0)).forEach(t => turnos.push(t));
  }
  return { nombre: cultos.map(c => c.nombre || 'Culto').join(' + '), fecha: hoy, turnos };
}
function revisarCulto() {
  const c = cultoDeApp();
  const ids = c ? c.turnos.map(t => t.cancionId).filter(existe).filter((id, i, a) => a.indexOf(id) === i) : [];
  const info = {};
  if (c) for (const t of c.turnos) if (!info[t.cancionId]) info[t.cancionId] = { cantante: t.cantante || '', tono: t.tono || '' };
  const firma = c ? JSON.stringify([c.nombre, c.fecha, ids, info]) : '';
  if (firma === (estado.cultoAppFirma || '')) return;
  estado.cultoAppFirma = firma;
  estado.cultoApp = c ? { nombre: c.nombre, fecha: c.fecha, info } : null;
  if (c) estado.listaCulto = ids;
  guardarEstado(); emitir('estado', estado);
  if (c) console.log(`   [nube] culto de hoy de la app: ${c.nombre} (${ids.length} alabanzas)`);
}
revisarCulto();
setInterval(revisarCulto, 60000); // por si cambia el día con el programa abierto

// Si copias videos directamente a la carpeta "fondos" (por ejemplo desde Windows a la carpeta del Synology),
// el Control los muestra solo, sin recargar.
let tFondos;
try { fs.watch(FONDOS, () => { clearTimeout(tFondos); tFondos = setTimeout(() => emitir('fondos', {}), 1500); }); } catch {}

// ---------- Utilidades HTTP ----------
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.ico': 'image/x-icon',
  '.mp4': 'video/mp4', '.webm': 'video/webm', '.mov': 'video/quicktime', '.m4v': 'video/mp4', '.mkv': 'video/x-matroska',
  '.bmp': 'image/bmp', '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.ogg': 'audio/ogg', '.m4a': 'audio/mp4', '.aac': 'audio/aac', '.flac': 'audio/flac', '.opus': 'audio/ogg'
};
const EXT_FONDO = ['.mp4', '.webm', '.mov', '.m4v', '.jpg', '.jpeg', '.png', '.gif', '.webp'];

function json(res, codigo, datos) {
  res.writeHead(codigo, { 'Content-Type': TIPOS['.json'], 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(datos));
}
function leerCuerpo(req, limite = 2e6) {
  return new Promise((ok, mal) => {
    let datos = ''; let tam = 0;
    req.on('data', c => { tam += c.length; if (tam > limite) { mal(new Error('Demasiado grande')); req.destroy(); } else datos += c; });
    req.on('end', () => { try { ok(datos ? JSON.parse(datos) : {}); } catch (e) { mal(e); } });
    req.on('error', mal);
  });
}
function servirArchivo(req, res, arch) {
  fs.stat(arch, (err, st) => {
    if (err || !st.isFile()) { res.writeHead(404); return res.end('No encontrado'); }
    const tipo = TIPOS[path.extname(arch).toLowerCase()] || 'application/octet-stream';
    const rango = req.headers.range;
    if (rango) { // necesario para que los videos se reproduzcan en bucle sin cortes
      const m = /bytes=(\d*)-(\d*)/.exec(rango);
      let ini = m && m[1] ? parseInt(m[1]) : 0;
      let fin = m && m[2] ? parseInt(m[2]) : st.size - 1;
      if (ini >= st.size) { res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end(); }
      fin = Math.min(fin, st.size - 1);
      res.writeHead(206, { 'Content-Type': tipo, 'Content-Range': `bytes ${ini}-${fin}/${st.size}`, 'Accept-Ranges': 'bytes', 'Content-Length': fin - ini + 1 });
      fs.createReadStream(arch, { start: ini, end: fin }).pipe(res);
    } else {
      res.writeHead(200, { 'Content-Type': tipo, 'Content-Length': st.size, 'Accept-Ranges': 'bytes', 'Cache-Control': tipo.startsWith('text/') ? 'no-cache' : 'max-age=3600' });
      fs.createReadStream(arch).pipe(res);
    }
  });
}
function dentroDe(base, rel) {
  const p = path.normalize(path.join(base, rel));
  return p.startsWith(base + path.sep) || p === base ? p : null;
}
function normalizarId(n) { return String(n).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 30) || 'culto'; }
function leerTexto(req, limite) {
  return new Promise((ok, mal) => {
    const partes = []; let tam = 0;
    req.on('data', c => { tam += c.length; if (tam > limite) { mal(new Error('Archivo demasiado grande')); req.destroy(); } else partes.push(c); });
    req.on('end', () => ok(Buffer.concat(partes).toString('utf8')));
    req.on('error', mal);
  });
}
function nombreSeguro(n) {
  return String(n || '').replace(/[\\/:*?"<>|]+/g, '_').replace(/^\.+/, '').slice(0, 120);
}
function ipsLocales() {
  const ips = [];
  for (const lista of Object.values(os.networkInterfaces()))
    for (const i of lista || []) if (i.family === 'IPv4' && !i.internal) ips.push(i.address);
  return ips;
}
function listarFondos() {
  return fs.readdirSync(FONDOS)
    .filter(f => EXT_FONDO.includes(path.extname(f).toLowerCase()))
    .sort((a, b) => a.localeCompare(b))
    .map(f => ({ nombre: f, tipo: /\.(mp4|webm|mov|m4v)$/i.test(f) ? 'video' : 'imagen' }));
}

// ---------- Rutas ----------
const servidor = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  let ruta;
  try { ruta = decodeURIComponent(url.pathname); } catch { res.writeHead(400); return res.end(); }
  try {
    // ===== Acceso =====
    if (ruta === '/api/login' && req.method === 'POST') {
      const ip = ipDe(req);
      if (bloqueado(ip)) return json(res, 429, { error: 'Demasiados intentos. Espera 15 minutos.' });
      const { clave } = await leerCuerpo(req, 2000);
      let rol = null;
      if (igualSeguro(clave, CLAVE_CONTROL)) rol = 'control';
      else if (igualSeguro(clave, CLAVE_HERMANOS)) rol = 'hermano';
      if (!rol) { fallo(ip); return json(res, 401, { error: 'Clave incorrecta' }); }
      intentos.delete(ip);
      res.setHeader('Set-Cookie', `sesion=${crearSesion(rol)}; Path=/; Max-Age=${DURACION_SESION / 1000}; HttpOnly; SameSite=Lax${esHttps(req) ? '; Secure' : ''}`);
      return json(res, 200, { rol });
    }
    if (ruta === '/api/salir') {
      res.setHeader('Set-Cookie', 'sesion=; Path=/; Max-Age=0; HttpOnly; SameSite=Lax');
      res.writeHead(302, { Location: '/login' }); return res.end();
    }
    const libres = ['/login', '/estilo.css', '/icono.svg', '/manifest.json'];
    if (libres.includes(ruta)) {
      return servirArchivo(req, res, path.join(PUBLICO, ruta === '/login' ? 'login.html' : ruta.slice(1)));
    }
    const rol = rolDe(req);
    const esPagina = !ruta.startsWith('/api/') && ruta !== '/eventos' && !ruta.startsWith('/fondos/') && !ruta.startsWith('/recursos/') && !/\.\w+$/.test(ruta);
    const necesitaControl = ruta === '/control' || ruta === '/api/respaldo' ||
      (/^\/api\/(fondos|recursos|cultos|biblias)/.test(ruta) && req.method !== 'GET');
    if (!rol || (necesitaControl && rol !== 'control')) {
      if (esPagina) {
        res.writeHead(302, { Location: '/login?volver=' + encodeURIComponent(ruta) + (necesitaControl ? '&control=1' : '') });
        return res.end();
      }
      return json(res, rol ? 403 : 401, { error: rol ? 'Solo el encargado de la pantalla puede hacer esto' : 'Debes entrar con la clave' });
    }

    // --- eventos en vivo
    if (ruta === '/eventos') {
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`event: estado\ndata: ${JSON.stringify(estado)}\n\n`);
      clientes.add(res);
      req.on('close', () => clientes.delete(res));
      return;
    }

    // --- canciones
    if (ruta === '/api/canciones' && req.method === 'GET') return json(res, 200, visibles());
    if (ruta === '/api/canciones' && req.method === 'POST') {
      const c = await leerCuerpo(req);
      if (!c.titulo || !String(c.titulo).trim()) return json(res, 400, { error: 'Falta el título' });
      const ahora = new Date().toISOString();
      const limpia = {
        titulo: String(c.titulo).trim().slice(0, 150),
        cantante: String(c.cantante || '').trim().slice(0, 80),
        tono: String(c.tono || '').trim().slice(0, 12),
        autor: String(c.autor || '').trim().slice(0, 100),
        letra: String(c.letra || '').replace(/\r\n/g, '\n').slice(0, 30000),
        notas: String(c.notas || '').trim().slice(0, 500)
      };
      let cancion = c.id && canciones.find(x => x.id === c.id);
      if (cancion) Object.assign(cancion, limpia, { actualizada: ahora, borrada: false, _pendiente: true });
      else { cancion = Object.assign({ id: crypto.randomUUID(), creada: ahora, actualizada: ahora, borrada: false, _pendiente: true }, limpia); canciones.push(cancion); }
      guardarCanciones();
      emitir('canciones', { id: cancion.id });
      nube.marcarCancion();
      const { _pendiente, ...sin } = cancion;
      return json(res, 200, sin);
    }
    if (ruta.startsWith('/api/canciones/') && req.method === 'DELETE') {
      const id = ruta.split('/').pop();
      const c = canciones.find(x => x.id === id && !x.borrada);
      if (!c) return json(res, 404, { error: 'No existe' });
      Object.assign(c, { borrada: true, actualizada: new Date().toISOString(), _pendiente: true });
      const enCulto = estado.listaCulto.includes(id);
      estado.listaCulto = estado.listaCulto.filter(x => x !== id);
      if (estado.cancionId === id) { estado.cancionId = null; estado.seccion = 0; }
      guardarCanciones(); guardarEstado();
      emitir('canciones', { id }); emitir('estado', estado);
      nube.marcarCancion(); if (enCulto) nube.marcarCulto();
      return json(res, 200, { ok: true });
    }

    // --- estado de la pantalla
    if (ruta === '/api/estado' && req.method === 'GET') return json(res, 200, estado);
    if (ruta === '/api/estado' && req.method === 'POST') {
      const cambios = await leerCuerpo(req);
      // los hermanos solo pueden armar la lista del culto; la pantalla la maneja el control
      const permitidos = rol === 'control'
        ? ['cancionId', 'seccion', 'fondo', 'negro', 'ocultarTexto', 'mostrarCantante', 'tamanoLetra', 'listaCulto',
           'modo', 'recurso', 'medio', 'audio', 'biblia', 'brillo', 'recursosHoy']
        : ['listaCulto'];
      if (Object.keys(cambios).some(k => !permitidos.includes(k))) return json(res, 403, { error: 'Solo el encargado de la pantalla puede hacer esto' });
      if ('listaCulto' in cambios) cambios.listaCulto = (Array.isArray(cambios.listaCulto) ? cambios.listaCulto : [])
        .filter(existe).filter((id, i, a) => a.indexOf(id) === i);
      const antes = { culto: JSON.stringify(estado.listaCulto), id: estado.cancionId, sec: estado.seccion };
      for (const k of permitidos) if (k in cambios) estado[k] = cambios[k];
      if (!Array.isArray(estado.listaCulto)) estado.listaCulto = [];
      estado.seccion = Math.max(0, parseInt(estado.seccion) || 0);
      estado.tamanoLetra = Math.min(200, Math.max(40, parseInt(estado.tamanoLetra) || 100));
      if (!['cancion', 'recurso', 'biblia'].includes(estado.modo)) estado.modo = 'cancion';
      estado.brillo = Math.min(100, Math.max(20, parseInt(estado.brillo) || 100));
      if (!Array.isArray(estado.recursosHoy)) estado.recursosHoy = [];
      estado.recursosHoy = estado.recursosHoy.filter(x => x && (x.t === 'b' || (x.t === 'r' && recursos.buscar(x.id)))).slice(0, 200);
      const entero = (x, max) => Math.min(max, Math.max(0, parseInt(x) || 0));
      if (estado.recurso) estado.recurso = recursos.buscar(String(estado.recurso.id)) ? { id: String(estado.recurso.id), p: entero(estado.recurso.p, 998) } : null;
      if (estado.biblia) { const b = estado.biblia; estado.biblia = b.ver ? { ver: String(b.ver), ver2: String(b.ver2 || ''), l: entero(b.l, 200), c: entero(b.c, 200), v: entero(b.v, 200) } : null; }
      if (estado.audio) estado.audio = { id: String(estado.audio.id), play: !!estado.audio.play, n: entero(estado.audio.n, 1e9) };
      estado.medio = { play: !(estado.medio && estado.medio.play === false), n: entero(estado.medio && estado.medio.n, 1e9) };
      if (estado.audio && !recursos.buscar(estado.audio.id)) estado.audio = null;

      guardarEstado();
      emitir('estado', estado);
      if (JSON.stringify(estado.listaCulto) !== antes.culto) nube.marcarCulto();
      if (estado.cancionId !== antes.id || estado.seccion !== antes.sec) nube.marcarEnVivo();
      return json(res, 200, estado);
    }

    // --- fondos (videos animados / imágenes)
    if (ruta === '/api/fondos' && req.method === 'GET') return json(res, 200, listarFondos());
    if (ruta === '/api/fondos' && req.method === 'POST') {
      const nombre = nombreSeguro(url.searchParams.get('nombre'));
      if (!nombre || !EXT_FONDO.includes(path.extname(nombre).toLowerCase()))
        return json(res, 400, { error: 'Formato no permitido. Usa MP4, WEBM, MOV, JPG o PNG.' });
      const destino = path.join(FONDOS, nombre);
      const tmp = destino + '.subiendo';
      const salida = fs.createWriteStream(tmp);
      req.pipe(salida);
      salida.on('finish', () => { fs.renameSync(tmp, destino); emitir('fondos', {}); json(res, 200, { ok: true, nombre }); });
      salida.on('error', e => json(res, 500, { error: e.message }));
      return;
    }
    if (ruta.startsWith('/api/fondos/') && req.method === 'DELETE') {
      const arch = dentroDe(FONDOS, nombreSeguro(ruta.slice('/api/fondos/'.length)));
      if (arch && fs.existsSync(arch)) fs.unlinkSync(arch);
      emitir('fondos', {});
      return json(res, 200, { ok: true });
    }
    if (ruta.startsWith('/fondos/')) {
      const arch = dentroDe(FONDOS, ruta.slice('/fondos/'.length));
      return arch ? servirArchivo(req, res, arch) : (res.writeHead(403), res.end());
    }

    // --- recursos del culto (fotos, videos, presentaciones, audios)
    if (ruta === '/api/recursos' && req.method === 'GET') return json(res, 200, recursos.visibles());
    if (ruta === '/api/recursos' && req.method === 'POST') {
      const nombre = nombreSeguro(url.searchParams.get('nombre'));
      try {
        const r = await recursos.subir(req, {
          nombre, permanente: url.searchParams.get('permanente') === '1',
          cultos: (url.searchParams.get('cultos') || '').split(',').filter(Boolean)
        });
        return json(res, 200, r);
      } catch (e) { return json(res, 400, { error: e.message }); }
    }
    let m;
    if ((m = /^\/api\/recursos\/([\w-]+)\/pagina\/(\d+)$/.exec(ruta)) && req.method === 'POST') {
      await recursos.subirPagina(req, m[1], +m[2]); return json(res, 200, { ok: true });
    }
    if ((m = /^\/api\/recursos\/([\w-]+)\/listo$/.exec(ruta)) && req.method === 'POST') {
      const { paginas } = await leerCuerpo(req, 2000);
      const r = recursos.terminarPaginas(m[1], paginas);
      return r ? json(res, 200, r) : json(res, 400, { error: 'No se pudo leer el PDF' });
    }
    if ((m = /^\/api\/recursos\/([\w-]+)\/a-fondo$/.exec(ruta)) && req.method === 'POST') {
      const n = recursos.aFondo(m[1], FONDOS);
      if (n) emitir('fondos', {});
      return n ? json(res, 200, { nombre: n }) : json(res, 400, { error: 'Solo fotos y videos pueden ser fondo' });
    }
    if ((m = /^\/api\/recursos\/([\w-]+)$/.exec(ruta))) {
      if (req.method === 'POST') { const r = recursos.cambiar(m[1], await leerCuerpo(req, 10000)); return r ? json(res, 200, r) : json(res, 404, { error: 'No existe' }); }
      if (req.method === 'DELETE') { recursos.borrar(m[1]); return json(res, 200, { ok: true }); }
    }
    if (ruta.startsWith('/recursos/')) {
      const arch = dentroDe(RECURSOS, ruta.slice('/recursos/'.length));
      return arch ? servirArchivo(req, res, arch) : (res.writeHead(403), res.end());
    }

    // --- cultos (Dominical, Enseñanza, …)
    if (ruta === '/api/cultos' && req.method === 'GET') return json(res, 200, cultos);
    if (ruta === '/api/cultos' && req.method === 'POST') {
      const { nombre } = await leerCuerpo(req, 2000);
      const n = String(nombre || '').trim().slice(0, 40);
      if (!n) return json(res, 400, { error: 'Escribe el nombre del culto' });
      let id = normalizarId(n), i = 2;
      while (cultos.some(c => c.id === id)) id = normalizarId(n) + '-' + i++;
      cultos.push({ id, nombre: n }); guardarJSON(ARCH_CULTOS, cultos); emitir('cultos', {});
      return json(res, 200, { id, nombre: n });
    }
    if ((m = /^\/api\/cultos\/([\w-]+)$/.exec(ruta)) && req.method === 'DELETE') {
      cultos = cultos.filter(c => c.id !== m[1]); guardarJSON(ARCH_CULTOS, cultos);
      recursos.quitarCulto(m[1]); emitir('cultos', {});
      return json(res, 200, { ok: true });
    }

    // --- Biblias
    if (ruta === '/api/biblias' && req.method === 'GET') return json(res, 200, biblias.lista());
    if (ruta === '/api/biblias' && req.method === 'POST') {
      try {
        const texto = await leerTexto(req, 60e6);
        const r = biblias.importar(nombreSeguro(url.searchParams.get('nombre')), texto);
        emitir('biblias', {}); return json(res, 200, r);
      } catch (e) { return json(res, 400, { error: 'No se pudo agregar la Biblia: ' + e.message }); }
    }
    if ((m = /^\/api\/biblias\/([\w-]+)$/.exec(ruta)) && req.method === 'DELETE') {
      biblias.borrar(m[1]); emitir('biblias', {}); return json(res, 200, { ok: true });
    }
    if ((m = /^\/api\/biblias\/([\w-]+)\/(\d+)\/(\d+)$/.exec(ruta))) {
      const c = biblias.capitulo(m[1], +m[2], +m[3]);
      if (!c) return json(res, 404, { error: 'No existe' });
      res.setHeader('Cache-Control', 'max-age=86400');
      res.writeHead(200, { 'Content-Type': TIPOS['.json'] }); return res.end(JSON.stringify(c));
    }

    // --- información (direcciones para conectarse)
    if (ruta === '/api/info') return json(res, 200, {
      ips: ipsLocales(), puerto: PUERTO, rol, clavesPorDefecto: CLAVES_POR_DEFECTO,
      nube: nube.estado(), enlaceGrupo: rol === 'control' ? ENLACE_GRUPO : '', codigoGrupo: rol === 'control' ? CODIGO : '',
      direccionWeb: CONFIG.DIRECCION_WEB || ''
    });

    // --- respaldo descargable
    if (ruta === '/api/respaldo') {
      res.writeHead(200, { 'Content-Type': TIPOS['.json'], 'Content-Disposition': 'attachment; filename="alabanzas-respaldo.json"' });
      return res.end(JSON.stringify(visibles(), null, 2));
    }

    // --- páginas
    const paginas = { '/': 'index.html', '/control': 'control.html', '/proyector': 'proyector.html', '/musicos': 'musicos.html' };
    if (paginas[ruta]) return servirArchivo(req, res, path.join(PUBLICO, paginas[ruta]));
    const arch = dentroDe(PUBLICO, ruta.slice(1));
    if (arch) return servirArchivo(req, res, arch);
    res.writeHead(404); res.end('No encontrado');
  } catch (e) {
    console.error(e);
    json(res, 500, { error: e.message });
  }
});

servidor.on('error', e => {
  if (e.code === 'EADDRINUSE') console.log(`\n   ⚠ El puerto ${PUERTO} ya está en uso: el programa ya está abierto (¿quedó abierta la ventana negra de INICIAR.bat?).\n`);
  else console.error(e);
  if (process.send) process.send({ tipo: 'error', codigo: e.code });
  module.exports.alError && module.exports.alError(e);
});
module.exports = { PUERTO, CARPETA: RAIZ, servidor, nube, crearSesion, DURACION_SESION };
servidor.listen(PUERTO, '0.0.0.0', () => {
  module.exports.alListo && module.exports.alListo();
  const ips = ipsLocales();
  console.log('\n  ==============================================');
  console.log('   ALABANZAS MMM  —  servidor encendido');
  console.log('  ==============================================\n');
  console.log(`   En esta PC:`);
  console.log(`     Control .......... http://localhost:${PUERTO}/control`);
  console.log(`     Pantalla LED ..... http://localhost:${PUERTO}/proyector\n`);
  console.log('   Para los hermanos (mismo WiFi), desde el celular:');
  for (const ip of ips) console.log(`     App alabanzas .... http://${ip}:${PUERTO}`);
  for (const ip of ips) console.log(`     Músicos .......... http://${ip}:${PUERTO}/musicos`);
  console.log(`\n   Canciones guardadas en: ${ARCH_CANCIONES}`);
  console.log(`   Videos de fondo en:     ${FONDOS}`);
  console.log(`   Recursos del culto en:  ${RECURSOS}\n`);
  if (CLAVES_POR_DEFECTO) console.log('   ⚠ Se usan las claves de ejemplo (alabanzas / control). Puedes cambiarlas en config.js\n');
  if (nube.habilitada) {
    console.log('   ☁  Nube conectada (Firebase). Las alabanzas de los hermanos se guardan aqui solas.');
    if (ENLACE_GRUPO) console.log(`   Enlace para el grupo: ${ENLACE_GRUPO}\n`);
    else console.log(`   Codigo del grupo: ${CODIGO}\n`);
  } else console.log('   ☁  Nube sin configurar: solo funciona dentro de la iglesia (ver LEEME.txt)\n');
  nube.iniciar();
  console.log('   No cierres esta ventana mientras se usa la app.\n');
});
