// =============================================================
//  ALABANZAS MMM — Recursos del culto
//  Fotos, videos, presentaciones (PowerPoint / PDF) y audios.
//  Cada recurso puede ser:
//    - temporal: se borra solo 12 horas después de subirlo
//    - permanente ("Siempre"): el lema de la iglesia, las ofrendas…
//  Se guardan en la carpeta "recursos" y la lista en datos/recursos.json
// =============================================================
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');

const HORAS_TEMPORAL = 12;
const FORMATOS = {
  imagen: ['.jpg', '.jpeg', '.png', '.gif', '.webp', '.bmp'],
  video: ['.mp4', '.webm', '.mov', '.m4v', '.mkv'],
  audio: ['.mp3', '.wav', '.ogg', '.m4a', '.aac', '.flac', '.opus'],
  presentacion: ['.ppt', '.pptx', '.pps', '.ppsx', '.odp', '.pdf']
};
function tipoDe(nombre) {
  const ext = path.extname(nombre).toLowerCase();
  for (const [t, l] of Object.entries(FORMATOS)) if (l.includes(ext)) return t;
  return null;
}

function crearRecursos({ carpeta, archivoDatos, alCambiar, alBorrar }) {
  fs.mkdirSync(carpeta, { recursive: true });
  let lista = [];
  try { lista = JSON.parse(fs.readFileSync(archivoDatos, 'utf8')); } catch {}
  const guardar = () => {
    const tmp = archivoDatos + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(lista, null, 2)); fs.renameSync(tmp, archivoDatos);
  };
  const buscar = id => lista.find(r => r.id === id);
  const visibles = () => lista.filter(r => r.listo !== false).slice().sort((a, b) => String(b.creado).localeCompare(String(a.creado)));

  function rutaDe(r) { return path.join(carpeta, r.archivo); }
  function borrarArchivos(r) {
    try { fs.rmSync(rutaDe(r), { recursive: true, force: true }); } catch {}
  }
  function borrar(id) {
    const r = buscar(id); if (!r) return false;
    borrarArchivos(r);
    lista = lista.filter(x => x.id !== id);
    guardar(); alBorrar && alBorrar([id]); alCambiar();
    return true;
  }
  // los temporales se borran solos cuando pasan las 12 horas (y los que quedaron a medio subir)
  function limpiar() {
    const ahora = Date.now();
    const vencidos = lista.filter(r => (!r.permanente && r.expira && Date.parse(r.expira) < ahora) ||
      (r.listo === false && ahora - Date.parse(r.creado) > 3600 * 1000));
    if (!vencidos.length) return;
    for (const r of vencidos) { borrarArchivos(r); console.log(`   [recursos] se borró "${r.nombre}" (pasaron ${HORAS_TEMPORAL} h)`); }
    const ids = vencidos.map(r => r.id);
    lista = lista.filter(r => !ids.includes(r.id));
    guardar(); alBorrar && alBorrar(ids); alCambiar();
  }
  // archivos sueltos en la carpeta que ya no están en la lista
  try {
    const usados = new Set(lista.map(r => r.archivo));
    for (const f of fs.readdirSync(carpeta)) if (!usados.has(f)) fs.rmSync(path.join(carpeta, f), { recursive: true, force: true });
  } catch {}
  setTimeout(limpiar, 3000);
  setInterval(limpiar, 5 * 60 * 1000);

  function nuevo({ nombre, tipo, permanente, cultos, ext }) {
    const id = crypto.randomUUID().slice(0, 12);
    const ahora = new Date();
    const r = {
      id, nombre: String(nombre || 'Recurso').replace(/\.[^.]+$/, '').slice(0, 120), tipo,
      archivo: tipo === 'presentacion' ? id : id + ext, paginas: 0,
      permanente: !!permanente, cultos: Array.isArray(cultos) ? cultos : [],
      creado: ahora.toISOString(), expira: new Date(ahora.getTime() + HORAS_TEMPORAL * 3600 * 1000).toISOString(),
      oscuro: 0, ajuste: 'contener', listo: tipo !== 'presentacion'
    };
    lista.push(r);
    return r;
  }
  function cambiar(id, c) {
    const r = buscar(id); if (!r) return null;
    if ('nombre' in c) r.nombre = String(c.nombre || r.nombre).slice(0, 120);
    if ('permanente' in c) {
      r.permanente = !!c.permanente;
      // si se vuelve temporal, tiene 12 horas desde ahora
      if (!r.permanente) r.expira = new Date(Date.now() + HORAS_TEMPORAL * 3600 * 1000).toISOString();
    }
    if ('cultos' in c && Array.isArray(c.cultos)) r.cultos = c.cultos.map(String).slice(0, 30);
    if ('oscuro' in c) r.oscuro = Math.min(90, Math.max(0, parseInt(c.oscuro) || 0));
    if ('ajuste' in c) r.ajuste = c.ajuste === 'llenar' ? 'llenar' : 'contener';
    guardar(); alCambiar();
    return r;
  }
  function quitarCulto(cultoId) {
    let n = 0;
    for (const r of lista) if (r.cultos.includes(cultoId)) { r.cultos = r.cultos.filter(x => x !== cultoId); n++; }
    if (n) { guardar(); alCambiar(); }
  }

  // ---------- PowerPoint -> imágenes (en Windows, con PowerPoint o WPS instalado) ----------
  const SCRIPT_PPT = `
$ErrorActionPreference = 'Stop'
$app = $null
foreach ($p in 'PowerPoint.Application', 'KWPP.Application', 'WPP.Application') {
  try { $app = New-Object -ComObject $p; break } catch {}
}
if (-not $app) { Write-Output 'SIN_PROGRAMA'; exit 2 }
$antes = 0; try { $antes = $app.Presentations.Count } catch {}
$pres = $app.Presentations.Open($env:PPT_ORIGEN, -1, 0, 0)
$i = 1
foreach ($s in $pres.Slides) {
  $s.Export((Join-Path $env:PPT_DESTINO ('{0:D3}.png' -f $i)), 'PNG', 1920, 1080)
  $i++
}
$pres.Close()
if ($antes -eq 0) { try { $app.Quit() } catch {} }
Write-Output ('LISTO ' + ($i - 1))
`;
  function convertirPPT(origen, destino) {
    return new Promise(ok => {
      if (process.platform !== 'win32') return ok({ error: 'Solo se puede convertir PowerPoint en Windows' });
      let salida = '';
      const p = spawn('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', SCRIPT_PPT], {
        env: Object.assign({}, process.env, { PPT_ORIGEN: origen, PPT_DESTINO: destino }), windowsHide: true
      });
      const t = setTimeout(() => { try { p.kill(); } catch {} }, 4 * 60 * 1000);
      p.stdout.on('data', d => salida += d); p.stderr.on('data', d => salida += d);
      p.on('error', e => { clearTimeout(t); ok({ error: e.message }); });
      p.on('close', () => {
        clearTimeout(t);
        const m = /LISTO (\d+)/.exec(salida);
        if (m && +m[1] > 0) return ok({ paginas: +m[1] });
        ok({ error: /SIN_PROGRAMA/.test(salida) ? 'sin-programa' : salida.trim().split('\n').pop() || 'No se pudo convertir' });
      });
    });
  }

  // ---------- subir un archivo (llega directo, sin cargar todo en memoria) ----------
  function subir(req, { nombre, permanente, cultos }) {
    return new Promise((ok, mal) => {
      const tipo = tipoDe(nombre);
      if (!tipo) return mal(new Error('Formato no permitido. Usa fotos (JPG, PNG), videos (MP4), audios (MP3, WAV), PowerPoint o PDF.'));
      const ext = path.extname(nombre).toLowerCase();
      const r = nuevo({ nombre, tipo, permanente, cultos, ext });
      let destino = rutaDe(r);
      if (tipo === 'presentacion') { fs.mkdirSync(destino, { recursive: true }); destino = path.join(destino, 'original' + ext); }
      const tmp = destino + '.subiendo';
      const salida = fs.createWriteStream(tmp);
      req.pipe(salida);
      req.on('aborted', () => { salida.destroy(); try { fs.unlinkSync(tmp); } catch {} lista = lista.filter(x => x !== r); });
      salida.on('error', e => { lista = lista.filter(x => x !== r); mal(e); });
      salida.on('finish', async () => {
        fs.renameSync(tmp, destino);
        if (tipo !== 'presentacion') { guardar(); alCambiar(); return ok({ recurso: r }); }
        guardar();
        if (ext === '.pdf') return ok({ recurso: r, convertirPdf: '/recursos/' + r.archivo + '/original.pdf' });
        // PowerPoint: se convierte cada diapositiva en imagen
        const c = await convertirPPT(destino, rutaDe(r));
        if (c.paginas) {
          r.paginas = c.paginas; r.listo = true; guardar(); alCambiar();
          return ok({ recurso: r });
        }
        borrar(r.id);
        mal(new Error(c.error === 'sin-programa'
          ? 'Para usar PowerPoint en esta PC hace falta PowerPoint o WPS instalado. También puedes guardar la presentación como PDF (Archivo → Exportar → PDF) y subir el PDF.'
          : 'No se pudo abrir la presentación: ' + c.error + '. Prueba guardarla como PDF y subir el PDF.'));
      });
    });
  }
  // PDF: el Control convierte cada página en imagen y la manda aquí
  function subirPagina(req, id, n) {
    return new Promise((ok, mal) => {
      const r = buscar(id);
      if (!r || r.tipo !== 'presentacion' || !(n >= 1 && n <= 999)) return mal(new Error('No existe'));
      const destino = path.join(rutaDe(r), String(n).padStart(3, '0') + '.png');
      const salida = fs.createWriteStream(destino);
      req.pipe(salida);
      salida.on('finish', () => ok());
      salida.on('error', mal);
    });
  }
  function terminarPaginas(id, paginas) {
    const r = buscar(id); if (!r) return null;
    r.paginas = Math.max(0, Math.min(999, parseInt(paginas) || 0));
    r.listo = r.paginas > 0;
    if (!r.listo) { borrar(id); return null; }
    try { fs.rmSync(path.join(rutaDe(r), 'original.pdf'), { force: true }); } catch {}
    guardar(); alCambiar();
    return r;
  }
  // copiar una foto o un video a "Fondos" (para usarlo detrás de la letra)
  function aFondo(id, carpetaFondos) {
    const r = buscar(id);
    if (!r || !['imagen', 'video'].includes(r.tipo)) return null;
    const ext = path.extname(r.archivo);
    let nombre = r.nombre.replace(/[\\/:*?"<>|]+/g, '_') + ext, i = 2;
    while (fs.existsSync(path.join(carpetaFondos, nombre))) nombre = `${r.nombre} (${i++})${ext}`;
    fs.copyFileSync(rutaDe(r), path.join(carpetaFondos, nombre));
    return nombre;
  }

  return { visibles, buscar, borrar, cambiar, subir, subirPagina, terminarPaginas, aFondo, quitarCulto, tipoDe };
}

module.exports = { crearRecursos, FORMATOS, HORAS_TEMPORAL };
