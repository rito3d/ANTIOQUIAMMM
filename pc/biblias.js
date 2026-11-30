// =============================================================
//  ALABANZAS MMM — Biblias para proyectar
//  Vienen incluidas (dominio público):
//    - Reina-Valera 1909 (español)
//    - Louis Segond 1910 (francés)
//  Se pueden agregar otras desde el Control (archivo .json o .xml):
//  se guardan en datos/biblias
// =============================================================
const fs = require('fs');
const path = require('path');

const NOMBRES_ES = 'Génesis|Éxodo|Levítico|Números|Deuteronomio|Josué|Jueces|Rut|1 Samuel|2 Samuel|1 Reyes|2 Reyes|1 Crónicas|2 Crónicas|Esdras|Nehemías|Ester|Job|Salmos|Proverbios|Eclesiastés|Cantares|Isaías|Jeremías|Lamentaciones|Ezequiel|Daniel|Oseas|Joel|Amós|Abdías|Jonás|Miqueas|Nahúm|Habacuc|Sofonías|Hageo|Zacarías|Malaquías|Mateo|Marcos|Lucas|Juan|Hechos|Romanos|1 Corintios|2 Corintios|Gálatas|Efesios|Filipenses|Colosenses|1 Tesalonicenses|2 Tesalonicenses|1 Timoteo|2 Timoteo|Tito|Filemón|Hebreos|Santiago|1 Pedro|2 Pedro|1 Juan|2 Juan|3 Juan|Judas|Apocalipsis'.split('|');

function crearBiblias({ incluidas, propias }) {
  fs.mkdirSync(propias, { recursive: true });
  const cache = new Map(); // id -> biblia completa (se carga solo cuando se usa)

  function archivos() {
    const l = [];
    for (const [dir, propia] of [[incluidas, false], [propias, true]]) {
      let n = [];
      try { n = fs.readdirSync(dir).filter(f => f.endsWith('.json')); } catch {}
      for (const f of n) l.push({ arch: path.join(dir, f), id: f.replace(/\.json$/, ''), propia });
    }
    return l;
  }
  function cargar(id) {
    if (cache.has(id)) return cache.get(id);
    const a = archivos().find(x => x.id === id);
    if (!a) return null;
    try {
      const b = JSON.parse(fs.readFileSync(a.arch, 'utf8'));
      b.id = id; b.propia = a.propia;
      cache.set(id, b);
      return b;
    } catch (e) { console.log('   ⚠ No se pudo leer la Biblia ' + a.arch + ': ' + e.message); return null; }
  }
  // lista con libros y cuántos versículos tiene cada capítulo (sin el texto)
  let listaCache = null;
  function lista() {
    if (listaCache) return listaCache;
    listaCache = archivos().map(a => {
      const b = cargar(a.id); if (!b) return null;
      return { id: a.id, nombre: b.nombre, abrev: b.abrev || b.nombre, idioma: b.idioma || '', propia: a.propia,
        libros: b.libros.map(l => ({ n: l.n, v: l.c.map(c => c.length) })) };
    }).filter(Boolean).sort((x, y) => (x.propia - y.propia) || ((x.idioma === 'es' ? 0 : 1) - (y.idioma === 'es' ? 0 : 1)) || x.nombre.localeCompare(y.nombre));
    return listaCache;
  }
  function capitulo(id, l, c) {
    const b = cargar(id); if (!b) return null;
    const libro = b.libros[l]; if (!libro) return null;
    const cap = libro.c[c]; if (!cap) return null;
    return { libro: libro.n, capitulo: c + 1, abrev: b.abrev || b.nombre, versiculos: cap };
  }

  // ---------- importar una Biblia (varios formatos conocidos) ----------
  function limpiar(t) { return String(t ?? '').replace(/<[^>]+>/g, '').replace(/\s+/g, ' ').trim(); }
  function convertir(texto) {
    texto = texto.replace(/^﻿/, '');
    if (/^\s*</.test(texto)) return desdeXML(texto);
    const d = JSON.parse(texto);
    // formato propio
    if (d && Array.isArray(d.libros)) return { nombre: d.nombre, abrev: d.abrev, idioma: d.idioma, libros: d.libros.map(l => ({ n: l.n, c: l.c.map(c => c.map(limpiar)) })) };
    const libros = Array.isArray(d) ? d : d.books || d.libros || d.Books;
    if (!Array.isArray(libros)) throw new Error('No reconozco el formato del archivo');
    const res = libros.map((b, i) => {
      const caps = b.chapters || b.capitulos || b.Chapters || [];
      return {
        n: b.name && NOMBRES_ES[i] && !/[áéíóú]/i.test(b.name) && libros.length === 66 ? NOMBRES_ES[i] : (b.name || b.nombre || b.book || NOMBRES_ES[i] || 'Libro ' + (i + 1)),
        c: caps.map(c => {
          if (Array.isArray(c)) return c.map(v => limpiar(typeof v === 'object' ? (v.text ?? v.texto) : v));
          const vs = c.verses || c.versiculos || c.Verses || [];
          return vs.slice().sort((a, b) => (+(a.verse ?? a.number ?? a.v) || 0) - (+(b.verse ?? b.number ?? b.v) || 0)).map(v => limpiar(typeof v === 'object' ? (v.text ?? v.texto ?? v.t) : v));
        })
      };
    });
    return { nombre: d.translation || d.name || d.nombre, abrev: d.abbreviation || d.abrev, idioma: d.language || d.idioma, libros: res };
  }
  // Zefania XML (<XMLBIBLE><BIBLEBOOK bname><CHAPTER><VERS vnumber>texto</VERS>)
  function desdeXML(x) {
    const at = (s, n) => { const m = new RegExp(n + '\\s*=\\s*"([^"]*)"', 'i').exec(s); return m ? m[1] : ''; };
    const libros = [];
    const reLibro = /<BIBLEBOOK\b([^>]*)>([\s\S]*?)<\/BIBLEBOOK>/gi; let mb;
    while ((mb = reLibro.exec(x))) {
      const caps = [];
      const reCap = /<CHAPTER\b[^>]*>([\s\S]*?)<\/CHAPTER>/gi; let mc;
      while ((mc = reCap.exec(mb[2]))) {
        const vs = []; const reV = /<VERS\b[^>]*>([\s\S]*?)<\/VERS>/gi; let mv;
        while ((mv = reV.exec(mc[1]))) vs.push(limpiar(mv[1]));
        caps.push(vs);
      }
      const i = libros.length;
      libros.push({ n: at(mb[1], 'bname') || NOMBRES_ES[i] || 'Libro ' + (i + 1), c: caps });
    }
    if (!libros.length) throw new Error('No reconozco el formato del archivo (se aceptan JSON o XML Zefania)');
    const t = /<title>([^<]*)<\/title>/i.exec(x);
    return { nombre: t ? t[1] : '', libros };
  }
  function importar(nombreArchivo, texto) {
    const b = convertir(texto);
    b.libros = (b.libros || []).filter(l => l.c && l.c.length);
    if (!b.libros.length) throw new Error('El archivo no tiene libros');
    const base = String(nombreArchivo || 'biblia').replace(/\.(json|xml)$/i, '');
    b.nombre = String(b.nombre || base).slice(0, 80);
    b.abrev = String(b.abrev || base).slice(0, 16);
    const id = 'propia-' + base.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40);
    fs.writeFileSync(path.join(propias, id + '.json'), JSON.stringify({ nombre: b.nombre, abrev: b.abrev, idioma: b.idioma || '', libros: b.libros }));
    cache.delete(id); listaCache = null;
    return { id, nombre: b.nombre, libros: b.libros.length };
  }
  function borrar(id) {
    const a = archivos().find(x => x.id === id && x.propia);
    if (!a) return false;
    fs.unlinkSync(a.arch); cache.delete(id); listaCache = null;
    return true;
  }
  return { lista, capitulo, importar, borrar };
}

module.exports = { crearBiblias };
