// =============================================================
//  Sincronización PC  <->  Nube (Firebase Firestore, vía REST)
//  - Baja a la PC todo lo que los hermanos suben desde sus casas.
//  - Sube a la nube lo que se edita en la PC (aunque no haya internet,
//    queda pendiente y se sube cuando vuelve la conexión).
//  - Publica en la nube qué alabanza está en pantalla (para los músicos).
// =============================================================
const fs = require('fs');
const path = require('path');

const CAMPOS = ['titulo', 'cantante', 'tono', 'autor', 'letra', 'notas', 'creada', 'actualizada', 'borrada'];

// ---------- formato Firestore ----------
function enc(v) {
  if (v === null || v === undefined) return { nullValue: null };
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return Number.isInteger(v) ? { integerValue: String(v) } : { doubleValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(enc) } };
  if (typeof v === 'object') { const f = {}; for (const k in v) f[k] = enc(v[k]); return { mapValue: { fields: f } }; }
  return { stringValue: String(v) };
}
function dec(x) {
  if (!x) return null;
  if ('stringValue' in x) return x.stringValue;
  if ('booleanValue' in x) return x.booleanValue;
  if ('integerValue' in x) return Number(x.integerValue);
  if ('doubleValue' in x) return x.doubleValue;
  if ('timestampValue' in x) return x.timestampValue;
  if ('nullValue' in x) return null;
  if ('arrayValue' in x) return (x.arrayValue.values || []).map(dec);
  if ('mapValue' in x) return decCampos(x.mapValue.fields || {});
  return null;
}
function decCampos(f) { const o = {}; for (const k in f) o[k] = dec(f[k]); return o; }
function encCampos(o) { const f = {}; for (const k in o) f[k] = enc(o[k]); return f; }

// Compara sellos de tiempo "2026-11-26T12:00:00.123456Z" sin perder precisión
function claveSello(s) {
  if (!s) return '';
  const m = /^(.*?)(?:\.(\d+))?Z$/.exec(s);
  if (!m) return s;
  return String(Date.parse(m[1] + 'Z')).padStart(15, '0') + (m[2] || '').padEnd(9, '0');
}
const masNuevo = (a, b) => claveSello(a) > claveSello(b);

function crearNube(op) {
  const { config, datosDir, codigo } = op;
  const fb = config.firebaseConfig || {};
  const habilitada = !!(fb.apiKey && fb.projectId);
  const URL_AUTH = op.urlAuth || 'https://identitytoolkit.googleapis.com';
  const URL_TOKEN = op.urlToken || 'https://securetoken.googleapis.com';
  const URL_FS = op.urlFirestore || 'https://firestore.googleapis.com';
  const RAIZ_DOCS = `projects/${fb.projectId}/databases/(default)/documents`;
  const GRUPO = `${RAIZ_DOCS}/grupos/${codigo}`;
  const ARCH = path.join(datosDir, 'nube.json');

  let mem = { refreshToken: null, ultimoSello: null, cultoSello: null, cultoPendiente: false, inicializado: false };
  try { Object.assign(mem, JSON.parse(fs.readFileSync(ARCH, 'utf8'))); } catch {}
  const guardarMem = () => { try { fs.writeFileSync(ARCH, JSON.stringify(mem, null, 2)); } catch {} };

  let token = null, tokenVence = 0;
  let estado = { habilitada, conectada: false, ultimaSync: null, pendientes: 0, error: habilitada ? null : 'Nube no configurada (falta config.js)' };
  let enVivoPendiente = false, ocupado = false, otraVez = false, espera = 8000, temporizador = null;

  function avisar(cambios) { Object.assign(estado, cambios); estado.pendientes = op.obtenerCanciones().filter(c => c._pendiente).length + (mem.cultoPendiente ? 1 : 0); op.alCambiarEstado && op.alCambiarEstado({ ...estado }); }

  async function pedir(url, opciones = {}) {
    const r = await fetch(url, { ...opciones, signal: AbortSignal.timeout(20000) });
    const texto = await r.text();
    let j = null; try { j = texto ? JSON.parse(texto) : null; } catch {}
    if (!r.ok) {
      const msg = (j && j.error && (j.error.message || j.error.status)) || r.statusText;
      const e = new Error(`${r.status} ${msg}`); e.status = r.status; throw e;
    }
    return j;
  }

  async function asegurarToken() {
    if (token && Date.now() < tokenVence - 120000) return token;
    if (mem.refreshToken) {
      try {
        const j = await pedir(`${URL_TOKEN}/v1/token?key=${fb.apiKey}`, {
          method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body: `grant_type=refresh_token&refresh_token=${encodeURIComponent(mem.refreshToken)}`
        });
        token = j.id_token; tokenVence = Date.now() + (+j.expires_in || 3600) * 1000;
        mem.refreshToken = j.refresh_token; guardarMem();
        return token;
      } catch (e) { if (e.status !== 400) throw e; mem.refreshToken = null; }
    }
    const j = await pedir(`${URL_AUTH}/v1/accounts:signUp?key=${fb.apiKey}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ returnSecureToken: true })
    });
    token = j.idToken; tokenVence = Date.now() + (+j.expiresIn || 3600) * 1000;
    mem.refreshToken = j.refreshToken; guardarMem();
    return token;
  }
  const cab = () => ({ Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' });

  async function commit(writes) {
    if (!writes.length) return null;
    return pedir(`${URL_FS}/v1/${RAIZ_DOCS}:commit`, { method: 'POST', headers: cab(), body: JSON.stringify({ writes }) });
  }
  // mascara: solo se cambian esos campos (lo demás que haya en la nube se conserva)
  const escrituraCon = (nombre, datos, mascara) => ({
    update: { name: nombre, fields: encCampos(datos) },
    ...(mascara ? { updateMask: { fieldPaths: Object.keys(datos) } } : {}),
    updateTransforms: [{ fieldPath: 'sello', setToServerValue: 'REQUEST_TIME' }]
  });
  async function leerDoc(rel) {
    try { return await pedir(`${URL_FS}/v1/${GRUPO}/${rel}`, { headers: cab() }); }
    catch (e) { if (e.status === 404) return null; throw e; }
  }

  // ---------- pasos de la sincronización ----------
  async function asegurarGrupo() {
    if (mem.grupoCreado) return;
    const info = await leerDoc('estado/info');
    if (!info) await commit([escrituraCon(`${GRUPO}/estado/info`, { nombre: config.NOMBRE_GRUPO || 'Alabanzas', creado: new Date().toISOString() })]);
    mem.grupoCreado = true; guardarMem();
  }

  async function subirCanciones() {
    if (!mem.inicializado) { // la primera vez, sube todo lo que ya había en la PC
      for (const c of op.obtenerCanciones()) c._pendiente = true;
      mem.inicializado = true; guardarMem(); op.guardar();
    }
    const pend = op.obtenerCanciones().filter(c => c._pendiente).slice(0, 200);
    if (!pend.length) return;
    const version = new Map(pend.map(c => [c.id, c.actualizada]));
    await commit(pend.map(c => {
      const d = {}; for (const k of CAMPOS) d[k] = c[k] ?? (k === 'borrada' ? false : '');
      return escrituraCon(`${GRUPO}/canciones/${c.id}`, d, true);
    }));
    // solo se marca como subida si no la volvieron a editar mientras se subía
    for (const c of op.obtenerCanciones()) if (version.has(c.id) && version.get(c.id) === c.actualizada) delete c._pendiente;
    op.guardar();
  }

  async function bajarCanciones() {
    let cambiadas = 0;
    for (let vuelta = 0; vuelta < 20; vuelta++) {
      const consulta = {
        structuredQuery: {
          from: [{ collectionId: 'canciones' }],
          orderBy: [{ field: { fieldPath: 'sello' }, direction: 'ASCENDING' }],
          limit: 300
        }
      };
      if (mem.ultimoSello) consulta.structuredQuery.where = { fieldFilter: { field: { fieldPath: 'sello' }, op: 'GREATER_THAN', value: { timestampValue: mem.ultimoSello } } };
      const res = await pedir(`${URL_FS}/v1/${GRUPO}:runQuery`, { method: 'POST', headers: cab(), body: JSON.stringify(consulta) });
      const docs = (res || []).filter(x => x.document).map(x => x.document);
      if (!docs.length) break;
      const remotas = docs.map(d => ({ ...decCampos(d.fields || {}), id: d.name.split('/').pop() }));
      cambiadas += op.aplicarRemotas(remotas);
      mem.ultimoSello = remotas[remotas.length - 1].sello;
      guardarMem();
      if (docs.length < 300) break;
    }
    return cambiadas;
  }

  // Cultos que se arman en la app (Cultos → culto con sus alabanzas): documentos c_ (culto), t_ (alabanza del culto), b_ (bloque)
  async function bajarPrograma() {
    let n = 0;
    for (let vuelta = 0; vuelta < 20; vuelta++) {
      const consulta = { structuredQuery: { from: [{ collectionId: 'estado' }], orderBy: [{ field: { fieldPath: 'sello' }, direction: 'ASCENDING' }], limit: 300 } };
      if (mem.progSello) consulta.structuredQuery.where = { fieldFilter: { field: { fieldPath: 'sello' }, op: 'GREATER_THAN', value: { timestampValue: mem.progSello } } };
      const res = await pedir(`${URL_FS}/v1/${GRUPO}:runQuery`, { method: 'POST', headers: cab(), body: JSON.stringify(consulta) });
      const docs = (res || []).filter(x => x.document).map(x => x.document);
      if (!docs.length) break;
      const lista = docs.map(d => ({ ...decCampos(d.fields || {}), id: d.name.split('/').pop() }));
      const prog = lista.filter(x => /^(c_|t_|b_)/.test(x.id));
      if (prog.length) n += op.aplicarPrograma ? op.aplicarPrograma(prog) : 0;
      mem.progSello = lista[lista.length - 1].sello;
      guardarMem();
      if (docs.length < 300) break;
    }
    return n;
  }

  async function sincronizarCulto() {
    if (mem.cultoPendiente) {
      const lista = op.obtenerCulto();
      const r = await commit([escrituraCon(`${GRUPO}/estado/culto`, { lista, actualizada: new Date().toISOString() })]);
      const sello = r && r.writeResults && r.writeResults[0] && r.writeResults[0].transformResults && r.writeResults[0].transformResults[0];
      if (JSON.stringify(op.obtenerCulto()) === JSON.stringify(lista)) mem.cultoPendiente = false;
      if (sello && sello.timestampValue) mem.cultoSello = sello.timestampValue;
      guardarMem();
      return;
    }
    const d = await leerDoc('estado/culto');
    if (!d) return;
    const remoto = decCampos(d.fields || {});
    if (remoto.sello && masNuevo(remoto.sello, mem.cultoSello)) {
      mem.cultoSello = remoto.sello; guardarMem();
      op.aplicarCulto(Array.isArray(remoto.lista) ? remoto.lista : []);
    }
  }

  async function subirEnVivo() {
    if (!enVivoPendiente) return;
    enVivoPendiente = false;
    const v = op.obtenerEnVivo();
    await commit([{ update: { name: `${GRUPO}/estado/envivo`, fields: encCampos({ ...v, actualizada: new Date().toISOString() }) } }]);
  }

  async function ciclo() {
    if (!habilitada) return;
    if (ocupado) { otraVez = true; return; }
    ocupado = true; otraVez = false;
    try {
      await asegurarToken();
      await asegurarGrupo();
      await subirEnVivo();
      await subirCanciones();
      const n = await bajarCanciones();     // primero las alabanzas...
      if (n) op.alBajar && op.alBajar(n);
      await sincronizarCulto();             // ...y después la lista del culto que las usa
      try { await bajarPrograma(); } catch (e) { console.log('   [nube] cultos de la app: ' + e.message); }
      op.revisarCulto && op.revisarCulto();  // el culto de hoy armado en la app → lista del Control
      espera = 8000;
      avisar({ conectada: true, ultimaSync: new Date().toISOString(), error: null });
    } catch (e) {
      espera = Math.min(60000, espera * 1.6);
      const sinInternet = e.name === 'TimeoutError' || e.name === 'TypeError' || /fetch failed|ENOTFOUND|ECONN|EAI_AGAIN/i.test(e.message + (e.cause ? e.cause.code : ''));
      if (e.status === 401 || e.status === 403) token = null;
      avisar({ conectada: false, error: sinInternet ? 'Sin internet: se guardará todo y se subirá al volver la conexión' : e.message });
      if (!sinInternet) console.log('   [nube] ' + e.message);
    } finally {
      ocupado = false;
      clearTimeout(temporizador);
      temporizador = setTimeout(ciclo, otraVez ? 300 : espera);
    }
  }
  function pronto() { clearTimeout(temporizador); temporizador = setTimeout(ciclo, 600); }

  return {
    habilitada,
    iniciar() { if (habilitada) ciclo(); else avisar({}); },
    marcarCulto() { mem.cultoPendiente = true; guardarMem(); avisar({}); pronto(); },
    marcarCancion() { avisar({}); pronto(); },
    marcarEnVivo() { enVivoPendiente = true; pronto(); },
    estado: () => ({ ...estado }),
    _claveSello: claveSello
  };
}

module.exports = { crearNube, masNuevo };
