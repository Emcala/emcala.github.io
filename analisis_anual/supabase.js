// ═══════════════════════════════════════════════════════════════
// Módulo Supabase — persistencia de los datos anuales de ventas
// Lee y escribe en la tabla public.analisis_anual_ventas.
// Usa el access_token de la sesión (EmcalaAuth) para autorizar
// contra las políticas RLS. No depende del estado interno de
// supabase-js; hace las peticiones con fetch a PostgREST.
// ═══════════════════════════════════════════════════════════════

'use strict';

const SUPABASE_URL = 'https://tdwdqgtnyqnsigzhhxsl.supabase.co';
const SUPABASE_ANON_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InRkd2RxZ3RueXFuc2lnemhoeHNsIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODMwOTE3NDcsImV4cCI6MjA5ODY2Nzc0N30.aiYnQ3g1HIk1e4G89sODitBqtPlzva_akCz5ruvLw-8';

// Las ventas del Análisis Anual viven en otro proyecto de Supabase (Portal Surcala Anual),
// para no llenar la base del Portal. Se llega a ellas por la función "anual", que valida la
// sesión del Portal y solo deja escribir al auditor. Maestro de clientes y nombres de
// vendedores/supervisores siguen en el proyecto principal.
const ANUAL_FN_URL = 'https://dobtjnypocgivltgxxuc.supabase.co/functions/v1/anual';
const ANUAL_TABLAS = ['analisis_anual_ventas', 'analisis_anual_meta', 'analisis_anual_meta_mes'];
function esRutaAnual(path) { return ANUAL_TABLAS.includes(String(path).split('?')[0]); }
function esRpcAnual(fn) { return String(fn).startsWith('analisis_anual_') && fn !== 'analisis_anual_clientes'; }

async function anualFetch(path, method, body, prefer) {
  const token = await getToken();
  if (!token) throw new Error('No hay sesión activa (sin token). Volvé a iniciar sesión.');
  const res = await fetch(ANUAL_FN_URL, {
    method: 'POST',
    headers: { 'Authorization': 'Bearer ' + token, 'Content-Type': 'application/json' },
    body: JSON.stringify({ path, method: method || 'GET', body, prefer })
  });
  const txt = await res.text();
  if (!res.ok) {
    const err = new Error(`Supabase ${res.status}: ${txt.slice(0, 300)}`);
    err.status = res.status;
    throw err;
  }
  if (!txt) return null;
  try { return JSON.parse(txt); } catch (e) { return txt; }
}

const TABLE_VENTAS = 'analisis_anual_ventas';
const TABLE_META = 'analisis_anual_meta';

// ── Obtener access_token vigente ──────────────────────────────
// 1) EmcalaAuth.getAccessToken() (usa supabase-js que ya renueva JWT)
// 2) Fallback: accessToken guardado en la sesión legacy
async function getToken() {
  try {
    if ((typeof EmcalaAuth !== 'undefined') && typeof EmcalaAuth.getAccessToken === 'function') {
      const t = await EmcalaAuth.getAccessToken();
      if (t) return t;
    }
    if ((typeof EmcalaAuth !== 'undefined') && EmcalaAuth.getSession) {
      const s = EmcalaAuth.getSession();
      if (s && s.accessToken) return s.accessToken;
    }
    // Último recurso: leer la sesión de supabase-js persistida en localStorage
    if (window.supabase && window.localStorage) {
      const keys = Object.keys(localStorage).filter(k => k.startsWith('sb-') && k.endsWith('-auth-token'));
      for (const k of keys) {
        try {
          const obj = JSON.parse(localStorage.getItem(k));
          const token = obj && obj.access_token;
          if (token) return token;
        } catch (e) { }
      }
    }
  } catch (e) { }
  return '';
}

// ── Petición genérica a PostgREST ─────────────────────────────
async function sbFetch(path, opts) {
  opts = opts || {};
  if (esRutaAnual(path)) return anualFetch(path, opts.method || 'GET', opts.body, opts.prefer);
  const token = await getToken();
  const headers = {
    'apikey': SUPABASE_ANON_KEY,
    'Authorization': 'Bearer ' + (token || SUPABASE_ANON_KEY),
    'Content-Type': 'application/json'
  };
  if (opts.prefer) headers['Prefer'] = opts.prefer;

  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    method: opts.method || 'GET',
    headers: headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined
  });

  if (!res.ok) {
    let msg = '';
    try { msg = (await res.text()).slice(0, 300); } catch (e) { }
    throw new Error(`Supabase ${res.status}: ${msg}`);
  }
  if (res.status === 204) return null;
  const ct = res.headers.get('content-type') || '';
  if (ct.indexOf('json') >= 0) return res.json();
  return res.text();
}

// ── Mapeo columna DB → campo interno (parseCSV usa camelCase) ─
function rowToCSV(r) {
  const f = r.fecha || '';
  const yNum = Number(r.yr) || (f.length >= 4 ? parseInt(f.slice(0, 4), 10) : null);
  const mStr = r.mes || (f.length >= 7 && typeof MESES !== 'undefined' ? MESES[parseInt(f.slice(5, 7), 10) - 1] || null : null);
  return {
    cod_s: r.codS ?? '', cod_s2: r.codS2 ?? '',
    un: r.un ?? '',
    hl: Number(r.hl) || 0, bul: Number(r.bul) || 0,
    cli: r.cli ?? '', prod: r.prod ?? '', dias: r.dias ?? '', canal: r.canal ?? '',
    calibre: r.calibre ?? '', prod2: r.prod2 ?? '', marca: r.marca ?? '',
    fecha: r.fecha || null,
    yr: yNum,
    mes: mStr
  };
}

// Nombres desde las tablas de búsqueda (código → nombre). Se traen una vez por carga.
async function cargarNombres() {
  const tomarTodo = async (path) => {
    let out = [];
    for (let off = 0; ; off += 1000) {
      const pag = await sbGetConReintentos(`${path}&limit=1000&offset=${off}`);
      out = out.concat(pag);
      if (pag.length < 1000) break;
    }
    return out;
  };
  const [sup, vend, cli] = await Promise.all([
    tomarTodo('supervisores_ventas?select=cod_s,nombre&order=cod_s'),
    tomarTodo('vendedores_ventas?select=cod_s2,nombre&order=cod_s2'),
    cargarClientesMaestro()
  ]);
  const mapa = (arr, k) => { const m = {}; arr.forEach(x => { m[x[k]] = x.nombre; }); return m; };
  return { sup: mapa(sup, 'cod_s'), vend: mapa(vend, 'cod_s2'), cli: cli };
}

// Nombres de clientes: "Razon social" del maestro de CHESS (página Cargas), con los anulados incluidos.
// La lista se guarda en el navegador y solo se vuelve a bajar cuando cambia el maestro.
const CLIENTES_LS = 'aa_clientes_maestro';
let _clientesMaestro = null;
async function cargarClientesMaestro() {
  if (_clientesMaestro) return _clientesMaestro;
  let guardado = null;
  try { guardado = JSON.parse(localStorage.getItem(CLIENTES_LS) || 'null'); } catch (e) { guardado = null; }
  try {
    const r = await sbRpc('analisis_anual_clientes', { p_version: (guardado && guardado.version) || null });
    if (r && Array.isArray(r.clientes)) {
      const m = {};
      r.clientes.forEach(par => { if (par[0]) m[par[0]] = par[1] || ''; });
      guardado = { version: r.version, mapa: m };
      try { localStorage.setItem(CLIENTES_LS, JSON.stringify(guardado)); } catch (e) { }
    }
  } catch (e) {
    console.warn('[Análisis Anual] No se pudieron leer los nombres del maestro de clientes:', e.message);
  }
  _clientesMaestro = (guardado && guardado.mapa) || {};
  return _clientesMaestro;
}

// Las filas guardadas en la caché del navegador traen el nombre de cuando se bajaron:
// se les pone el nombre actual del maestro cada vez que se abre el dashboard.
async function aplicarNombresClientes(filasPorAnio) {
  const m = await cargarClientesMaestro();
  if (!m || !Object.keys(m).length) return;
  Object.keys(filasPorAnio).forEach(y => {
    const arr = filasPorAnio[y] || [];
    for (let i = 0; i < arr.length; i++) {
      const n = m[arr[i].cli];
      if (n) arr[i].cliN = n;
    }
  });
}

const MESES_ES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];

function dbRowToCSV(r, nombres, prodNombres) {
  const n = nombres || { sup: {}, vend: {}, cli: {} };
  const f = r.fecha ? String(r.fecha) : '';
  // yr/mes son columnas propias; la fecha queda sólo como respaldo para filas viejas
  const yrD = r.yr ? String(r.yr) : f.slice(0, 4);
  const mesD = r.mes || (f.length >= 7 ? MESES_ES[parseInt(f.slice(5, 7), 10) - 1] || '' : '');
  return {
    sdv: n.sup[r.cod_s] || '', codS: r.cod_s, sdv2: n.vend[r.cod_s2] || '', codS2: r.cod_s2,
    un: r.un, yr: yrD, mes: mesD,
    hl: Number(r.hl) || 0, bul: Number(r.bul) || 0,
    cli: r.cli, prod: r.prod, dias: r.dias, canal: r.canal,
    calibre: r.calibre, prod2: (prodNombres && prodNombres[r.prod]) || '', marca: r.marca,
    cliN: n.cli[r.cli] || '', fecha: r.fecha || ''
  };
}

// ── Lectura por rangos de id + keyset ─────────────────────────
// La tabla tiene más de 1 millón de filas: OFFSET es lento y supera el timeout
// de Supabase, así que se pagina por id (usa el índice de la clave primaria).
const LECTURA_LOTE = 10000;     // filas pedidas por página (acompañar con Max Rows = 10000 en Supabase)
const LECTURA_PARALELO = 6;     // sub-rangos leídos a la vez
const LECTURA_SUBRANGOS = 12;   // en cuántas partes contiguas se divide el rango de ids

async function sbGetConReintentos(path, intentos) {
  intentos = intentos || 3;
  let ultimoError;
  for (let n = 1; n <= intentos; n++) {
    try {
      if (esRutaAnual(path)) return await anualFetch(path, 'GET');
      const token = await getToken();
      const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
        headers: {
          'apikey': SUPABASE_ANON_KEY,
          'Authorization': 'Bearer ' + (token || SUPABASE_ANON_KEY)
        }
      });
      if (!res.ok) {
        let msg = '';
        try { msg = (await res.text()).slice(0, 200); } catch (e) { }
        throw new Error(`Supabase ${res.status}: ${msg}`);
      }
      return await res.json();
    } catch (e) {
      ultimoError = e;
      if (n < intentos) await new Promise(r => setTimeout(r, 400 * n));
    }
  }
  throw ultimoError;
}

// ── Pantalla de carga con barra de progreso (lectura y escritura) ──
function mostrarCarga(titulo, detalle, pct, nota) {
  let ov = document.getElementById('load-overlay');
  if (!ov) {
    ov = document.createElement('div');
    ov.id = 'load-overlay';
    ov.style.cssText = 'position:fixed;inset:0;z-index:9998;display:flex;align-items:center;justify-content:center;background:rgba(11,37,89,.78);backdrop-filter:blur(4px);-webkit-backdrop-filter:blur(4px);font-family:inherit;';
    ov.innerHTML =
      '<div style="width:min(460px,90vw);background:rgba(15,23,42,.96);border:1px solid rgba(255,255,255,.18);border-radius:16px;padding:26px 28px;color:#fff;text-align:center;box-shadow:0 20px 50px rgba(0,0,0,.5);">' +
      '<div id="load-ov-title" style="font-size:20px;font-weight:800;margin-bottom:6px;"></div>' +
      '<div id="load-ov-detail" style="font-size:13px;opacity:.75;margin-bottom:16px;"></div>' +
      '<div style="height:12px;background:rgba(255,255,255,.15);border-radius:8px;overflow:hidden;"><div id="load-ov-bar" style="height:100%;width:0%;background:#4ade80;border-radius:8px;transition:width .3s;"></div></div>' +
      '<div id="load-ov-pct" style="font-size:22px;font-weight:800;margin-top:12px;"></div>' +
      '<div id="load-ov-note" style="font-size:12px;opacity:.7;margin-top:10px;"></div>' +
      '</div>';
    document.body.appendChild(ov);
  }
  const p = Math.max(0, Math.min(100, Math.round(pct || 0)));
  document.getElementById('load-ov-title').textContent = titulo || '';
  document.getElementById('load-ov-detail').textContent = detalle || '';
  document.getElementById('load-ov-bar').style.width = p + '%';
  document.getElementById('load-ov-pct').textContent = p + '%';
  document.getElementById('load-ov-note').textContent = nota || '';
}
function ocultarCarga() {
  const ov = document.getElementById('load-overlay');
  if (ov) ov.remove();
}

// Lectura: reserva 0-5% para conectar y nombres, 5-100% para los sub-rangos
function mostrarProgresoLectura(pct) {
  mostrarCarga('Cargando datos', 'Descargando ventas desde Supabase…', 5 + pct * 0.95);
}

// ── Lectura: trae los datos de los años guardados y reconstruye DATA ──
// Sólo lee los años que figuran en analisis_anual_meta (si la meta está vacía,
// lee todo). Cada sub-rango de ids se recorre con keyset (id > último recibido),
// así funciona aunque Supabase limite cada respuesta; sólo cambia la cantidad de pedidos.
// Columnas que devuelve la función analisis_anual_leer_compacto (en este orden).
// Cada fila viaja como lista de valores, sin repetir los nombres de campo.
const COLS_COMPACTAS = ['id', 'cod_s', 'cod_s2', 'un', 'hl', 'bul', 'cli', 'prod', 'dias', 'canal', 'calibre', 'marca', 'yr', 'mes', 'fecha'];

// Descarga un sub-rango de ids en ventanas (LECTURA_LOTE ids cada una) con la función
// de la base. Sólo trae los años pedidos; la ventana se avanza por id, así que no hay OFFSET.
async function leerSubrango(rango, aniosFaltantes) {
  const filas = [];
  const yrs = aniosFaltantes.map(Number);
  let cursor = rango.lo - 1;
  while (cursor < rango.hi) {
    const hasta = Math.min(cursor + LECTURA_LOTE, rango.hi);
    const lote = await sbRpc('analisis_anual_leer_compacto', { p_yrs: yrs, p_desde: cursor + 1, p_hasta: hasta });
    if (Array.isArray(lote)) {
      for (const arr of lote) {
        const o = {};
        for (let i = 0; i < COLS_COMPACTAS.length; i++) o[COLS_COMPACTAS[i]] = arr[i];
        filas.push(o);
      }
    }
    cursor = hasta;
  }
  return filas;
}

// Nombre de producto (prod2) por código: una sola tabla chica en vez de repetirlo en cada fila
async function cargarProductos() {
  const pares = await sbRpc('analisis_anual_productos', {});
  const m = {};
  (Array.isArray(pares) ? pares : []).forEach(p => { m[p[0]] = p[1] || ''; });
  return m;
}

// ── Caché local persistente (IndexedDB) ───────────────────────
// Evita descargar cientos de megabytes de ventas en cada F5 (ahorro crítico de Egress).
const IDB_NAME = 'emcala_analisis_anual_db';
const IDB_VERSION = 1;
// Versión de las filas guardadas: subirla invalida la caché de los navegadores (p. ej. al agregar bultos)
const CACHE_VER = 2;
const IDB_STORE = 'ventas_cache';

function abrirDB() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) return reject(new Error('IndexedDB no soportado'));
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = (e) => {
      const db = e.target.result;
      if (!db.objectStoreNames.contains(IDB_STORE)) {
        db.createObjectStore(IDB_STORE, { keyPath: 'yr' });
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbObtenerAnio(yr) {
  try {
    const db = await abrirDB();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(String(yr));
      req.onsuccess = () => resolve(req.result || null);
      req.onerror = () => resolve(null);
    });
  } catch (e) { return null; }
}

async function idbGuardarAnio(yr, actualizado_en, rows, meses) {
  try {
    const db = await abrirDB();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put({ yr: String(yr), actualizado_en: actualizado_en || '', v: CACHE_VER, rows: rows, meses: meses || null });
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (e) { return false; }
}

async function idbLimpiarAnio(yr) {
  try {
    const db = await abrirDB();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      tx.objectStore(IDB_STORE).delete(String(yr));
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => resolve(false);
    });
  } catch (e) { return false; }
}

async function idbLimpiarNoListados(aniosActivos) {
  try {
    const db = await abrirDB();
    return new Promise((resolve) => {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      const req = store.getAllKeys();
      req.onsuccess = () => {
        const keys = req.result || [];
        keys.forEach(k => {
          if (!aniosActivos.has(String(k))) store.delete(k);
        });
        resolve(true);
      };
      req.onerror = () => resolve(false);
    });
  } catch (e) { return false; }
}

// ── Fechas de actualización por mes (tabla analisis_anual_meta_mes) ──
// Devuelve { 'yyyy': { 'Enero': 'fecha', ... } } o null si la tabla todavía no existe
// (antes de correr supabase_carga_por_mes.sql): en ese caso se trabaja por año completo.
async function leerMetaMeses() {
  try {
    const filas = await sbGetConReintentos('analisis_anual_meta_mes?select=yr,mes,actualizado_en', 1);
    const out = {};
    (Array.isArray(filas) ? filas : []).forEach(f => {
      const y = String(f.yr);
      if (!out[y]) out[y] = {};
      out[y][f.mes] = f.actualizado_en;
    });
    return out;
  } catch (e) { return null; }
}

// Meses guardados en una caché: los registros viejos (sin mapa de meses) toman la fecha del año
function mesesDeCache(cached) {
  if (cached.meses && typeof cached.meses === 'object') return cached.meses;
  const m = {};
  (cached.rows || []).forEach(r => { if (r.mes && !m[r.mes]) m[r.mes] = cached.actualizado_en; });
  return m;
}

// Descarga en paralelo un rango de ids, usando la función de lectura indicada
async function descargarRango(minId, maxId, leerFn, nombres, prodNombres, onPct) {
  const paso = Math.max(1, Math.ceil((maxId - minId + 1) / LECTURA_SUBRANGOS));
  const rangos = [];
  for (let lo = minId; lo <= maxId; lo += paso) rangos.push({ lo: lo, hi: Math.min(lo + paso - 1, maxId) });
  const resultados = new Array(rangos.length);
  let siguiente = 0, hechos = 0;
  const worker = async () => {
    while (true) {
      const i = siguiente++;
      if (i >= rangos.length) return;
      const filas = await leerFn(rangos[i]);
      resultados[i] = filas.map(r => dbRowToCSV(r, nombres, prodNombres));
      hechos++;
      if (onPct) onPct(hechos / rangos.length);
    }
  };
  await Promise.all(Array.from({ length: Math.min(LECTURA_PARALELO, rangos.length) }, worker));
  const out = [];
  for (const r of resultados) for (let k = 0; k < r.length; k++) out.push(r[k]);
  return out;
}

// Sub-rango de ids, solo de algunos meses de un año
async function leerSubrangoMeses(rango, yr, meses) {
  const filas = [];
  let cursor = rango.lo - 1;
  while (cursor < rango.hi) {
    const hasta = Math.min(cursor + LECTURA_LOTE, rango.hi);
    const lote = await sbRpc('analisis_anual_leer_compacto_mes', { p_yr: Number(yr), p_meses: meses, p_desde: cursor + 1, p_hasta: hasta });
    if (Array.isArray(lote)) {
      for (const arr of lote) {
        const o = {};
        for (let i = 0; i < COLS_COMPACTAS.length; i++) o[COLS_COMPACTAS[i]] = arr[i];
        filas.push(o);
      }
    }
    cursor = hasta;
  }
  return filas;
}

async function loadDatosDesdeSupabase(forzarSinCache) {
  try {
    const token = await getToken();
    if (!token) return { ok: false, error: 'No hay sesión activa (sin token)' };

    // 1) Metadatos por año y por mes: pocos KB de transferencia.
    const meta = await sbGetConReintentos(`${TABLE_META}?select=yr,actualizado_en`);
    const aniosMeta = (Array.isArray(meta) ? meta : []).filter(m => /^\d{4}$/.test(String(m.yr)));
    if (!aniosMeta.length) {
      await idbLimpiarNoListados(new Set());
      return { ok: true, rows: 0, empty: true };
    }
    await idbLimpiarNoListados(new Set(aniosMeta.map(m => String(m.yr))));
    const metaMeses = await leerMetaMeses();

    // 2) Por año: caché completa, caché + meses que cambiaron, o año completo
    const filasPorAnio = {};
    const aniosCompletos = [];   // se descargan enteros
    const parciales = [];        // { yr, meses: [...], base: filas que se conservan, mesesMeta }
    for (const m of aniosMeta) {
      const yStr = String(m.yr);
      const cached = forzarSinCache ? null : await idbObtenerAnio(yStr);
      const cacheOk = cached && cached.v === CACHE_VER && Array.isArray(cached.rows) && cached.rows.length > 0;
      if (cacheOk && cached.actualizado_en === m.actualizado_en) {
        filasPorAnio[yStr] = cached.rows;
        continue;
      }
      const mesesMeta = metaMeses && metaMeses[yStr];
      if (cacheOk && mesesMeta && Object.keys(mesesMeta).length) {
        const mesesCache = mesesDeCache(cached);
        const cambiados = Object.keys(mesesMeta).filter(mes => mesesCache[mes] !== mesesMeta[mes]);
        const vigentes = new Set(Object.keys(mesesMeta).filter(mes => !cambiados.includes(mes)));
        if (vigentes.size > 0) {
          parciales.push({
            yr: yStr, meses: cambiados, mesesMeta, actualizado_en: m.actualizado_en,
            base: cached.rows.filter(r => vigentes.has(r.mes))
          });
          continue;
        }
      }
      aniosCompletos.push(yStr);
    }

    // 3) Todo en caché: 0 KB de egress de ventas
    if (!aniosCompletos.length && parciales.every(p => !p.meses.length)) {
      for (const p of parciales) {
        filasPorAnio[p.yr] = p.base;
        await idbGuardarAnio(p.yr, p.actualizado_en, p.base, p.mesesMeta);
      }
      mostrarCarga('Cargando datos', 'Recuperando ventas desde almacenamiento local…', 100);
      await aplicarNombresClientes(filasPorAnio);
      return armarDATA(aniosMeta, filasPorAnio, true);
    }

    const [nombres, prodNombres] = await Promise.all([cargarNombres(), cargarProductos()]);

    // Avance: cada tramo pesa según la cantidad de filas estimadas
    const tramos = aniosCompletos.length + parciales.filter(p => p.meses.length).length;
    let tramoActual = 0;
    const avance = f => mostrarProgresoLectura(Math.round((tramoActual + f) / Math.max(tramos, 1) * 100));
    mostrarProgresoLectura(0);

    // 4a) Años completos (sin caché o sin fechas por mes)
    for (const yStr of aniosCompletos) {
      const filtroYr = `&yr=eq.${yStr}`;
      const primero = await sbGetConReintentos(`${TABLE_VENTAS}?select=id&order=id.asc&limit=1${filtroYr}`);
      let filas = [];
      if (Array.isArray(primero) && primero.length) {
        const ultimo = await sbGetConReintentos(`${TABLE_VENTAS}?select=id&order=id.desc&limit=1${filtroYr}`);
        filas = await descargarRango(Number(primero[0].id), Number(ultimo[0].id),
          r => leerSubrango(r, [yStr]), nombres, prodNombres, avance);
      }
      tramoActual++;
      const metaAnio = aniosMeta.find(m => String(m.yr) === yStr);
      await idbGuardarAnio(yStr, metaAnio ? metaAnio.actualizado_en : '', filas, metaMeses && metaMeses[yStr]);
      filasPorAnio[yStr] = filas;
    }

    // 4b) Solo los meses que cambiaron
    for (const p of parciales) {
      let nuevas = [];
      if (p.meses.length) {
        const rango = await sbRpc('analisis_anual_rango_meses', { p_yr: Number(p.yr), p_meses: p.meses });
        if (Array.isArray(rango) && rango.length === 2) {
          nuevas = await descargarRango(Number(rango[0]), Number(rango[1]),
            r => leerSubrangoMeses(r, p.yr, p.meses), nombres, prodNombres, avance);
        }
        tramoActual++;
        console.log(`[Análisis Anual] ${p.yr}: se descargaron solo ${p.meses.join(', ')} (${nuevas.length} filas).`);
      }
      const filas = p.base.concat(nuevas);
      await idbGuardarAnio(p.yr, p.actualizado_en, filas, p.mesesMeta);
      filasPorAnio[p.yr] = filas;
    }

    await aplicarNombresClientes(filasPorAnio);
    return armarDATA(aniosMeta, filasPorAnio, false);
  } catch (e) {
    return { ok: false, error: e.message };
  }
}

function armarDATA(aniosMeta, filasPorAnio, desdeCache) {
  const rows = [];
  aniosMeta.forEach(m => {
    const arr = filasPorAnio[String(m.yr)] || [];
    for (let i = 0; i < arr.length; i++) rows.push(arr[i]);
  });
  const years = new Set(rows.map(r => r.yr));
  DATA = DATA.filter(r => !years.has(r.yr)).concat(rows);
  if (desdeCache) console.log(`[Análisis Anual] ${rows.length} filas cargadas desde IndexedDB (0 KB de egress de ventas).`);
  return { ok: true, rows: rows.length, desdeCache };
}

// Función global disponible en consola para forzar re-descarga completa
window.forzarRecargaSupabase = async function () {
  mostrarCarga('Cargando datos', 'Descargando todo desde Supabase (sin caché local)…', 2);
  try {
    const res = await loadDatosDesdeSupabase(true);
    if (res.ok && res.rows > 0) {
      if (typeof renderAll === 'function') renderAll();
      if (typeof refreshLastUpdate === 'function') await refreshLastUpdate();
    }
    return res;
  } finally {
    ocultarCarga();
  }
};

// ── Metadatos: "última actualización" por año ─────────────────
async function loadMetaSupabase() {
  try {
    const token = await getToken();
    if (!token) return {};
    const data = await sbFetch(`${TABLE_META}?select=*`);
    if (!Array.isArray(data)) return {};
    const out = {};
    data.forEach(m => { out[m.yr] = m; });
    return out;
  } catch (e) { return {}; }
}

// ── Nombres: actualiza las tablas de búsqueda (código → nombre) ──
// Las filas de ventas guardan solo códigos; los nombres viven en estas tablas.
// Sin esto, un vendedor/supervisor nuevo aparecería sin nombre (los clientes salen del maestro).
async function upsertarNombres(rows) {
  const unicos = (kCod, kNom) => {
    const m = new Map();
    rows.forEach(r => {
      const c = String(r[kCod] ?? '').trim();
      const n = String(r[kNom] ?? '').trim();
      if (c && n && !m.has(c)) m.set(c, n);
    });
    return Array.from(m, ([c, n]) => ({ c, n }));
  };
  const sets = [
    ['supervisores_ventas', 'cod_s', unicos('codS', 'sdv')],
    ['vendedores_ventas', 'cod_s2', unicos('codS2', 'sdv2')]
    // Los clientes ya no se guardan acá: el nombre sale del maestro de clientes (analisis_anual_clientes)
  ];
  for (const [tabla, col, items] of sets) {
    const payload = items.map(x => ({ [col]: x.c, nombre: x.n }));
    for (let i = 0; i < payload.length; i += 1000) {
      await sbFetch(`${tabla}?on_conflict=${col}`, {
        method: 'POST',
        body: payload.slice(i, i + 1000),
        prefer: 'resolution=merge-duplicates,return=minimal'
      });
    }
  }
}

const BORRADO_RANGO = 25000;
const INSERT_LOTE = 1500;      // filas por POST (con 5000 se pasaba del statement_timeout)
const INSERT_PARALELO = 2;     // POST en paralelo (antes 4: competían entre sí por el timeout)
const BORRADO_RPC_LOTE = 50000;
let _rpcBorradoOk = null; // null = sin probar, true = RPC disponible, false = usar respaldo por bloques

function esTimeout(e) {
  const m = String((e && e.message) || '');
  return m.indexOf('57014') >= 0 || /statement timeout/i.test(m);
}

function rpcNoExiste(e) {
  const m = String((e && e.message) || '');
  return (!!e && e.status === 404) || m.indexOf('PGRST202') >= 0 || /Could not find the function/i.test(m);
}

// ── Inserción de un lote con reintentos ───────────────────────
// Un INSERT cancelado por statement_timeout (57014) hace rollback completo de su
// transacción: no deja filas a medias, así que reintentarlo (o partirlo) no duplica.
async function insertarLoteConReintentos(lote, profundidad, onInsertado) {
  profundidad = profundidad || 0;
  for (let intento = 0; intento < 3; intento++) {
    try {
      await sbFetch(TABLE_VENTAS, { method: 'POST', body: lote, prefer: 'return=minimal' });
      if (onInsertado) onInsertado(lote.length);
      return;
    } catch (e) {
      if (!esTimeout(e)) throw e;
      if (lote.length > 250 && profundidad < 3) {
        const mid = lote.length >> 1;
        await insertarLoteConReintentos(lote.slice(0, mid), profundidad + 1, onInsertado);
        await insertarLoteConReintentos(lote.slice(mid), profundidad + 1, onInsertado);
        return;
      }
      if (intento < 2) await new Promise(r => setTimeout(r, 1500 * (intento + 1)));
    }
  }
  throw new Error('Supabase 500: statement timeout repetido al insertar');
}

// ── Llamada a una función RPC de Postgres (POST /rest/v1/rpc/<fn>) ──
async function sbRpc(fn, args) {
  if (esRpcAnual(fn)) return anualFetch('rpc/' + fn, 'POST', args || {});
  const token = await getToken();
  if (!token) throw new Error('No hay sesión activa (sin token). Volvé a iniciar sesión.');
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      'apikey': SUPABASE_ANON_KEY,
      'Authorization': 'Bearer ' + token,
      'Content-Type': 'application/json'
    },
    body: JSON.stringify(args || {})
  });
  if (!res.ok) {
    let msg = '';
    try { msg = (await res.text()).slice(0, 300); } catch (e) { }
    const err = new Error(`Supabase ${res.status}: ${msg}`);
    err.status = res.status;
    throw err;
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.indexOf('json') >= 0) return res.json();
  return res.text();
}

async function limpiarMetaSeguro(yr) {
  try {
    await sbFetch(`${TABLE_META}?yr=eq.${yr}`, { method: 'DELETE', prefer: 'return=minimal' });
    await idbLimpiarAnio(yr);
  } catch (e) { console.warn('No se pudo limpiar la fecha de actualización de ' + yr, e); }
}

// ── Borrado con RPC (analisis_anual_borrar_bloque, requiere supabase_setup_v3.sql) ──
// Cada llamada borra hasta BORRADO_RPC_LOTE filas del año. Se repite hasta que
// la función devuelve 0: ese cero es la verificación (no hace falta un SELECT extra).
async function borrarAnioConRpc(yr, onProgress) {
  let borradas = 0;
  while (true) {
    let n = 0;
    let intentos = 0;
    while (true) {
      try {
        n = Number(await sbRpc('analisis_anual_borrar_bloque', { p_yr: Number(yr), p_limite: BORRADO_RPC_LOTE }));
        break;
      } catch (e) {
        intentos++;
        if (!esTimeout(e) || intentos >= 3) { e.borrado = borradas > 0; throw e; }
        await new Promise(r => setTimeout(r, 1000 * intentos));
      }
    }
    if (!n) break;
    borradas += n;
    if (onProgress) onProgress({ yr, done: borradas, total: 0, fase: 'borrando' });
  }
  return { borradas, verificado: true, modo: 'rpc' };
}

// ── Borrado de respaldo: bloques de id (usa la clave primaria) ──
async function borrarAnioPorBloques(yr, onProgress) {
  // Máximo id global una sola vez (índice de la PK, rápido).
  const ultimoGlobal = await sbFetch(`${TABLE_VENTAS}?select=id&order=id.desc&limit=1`);
  if (!Array.isArray(ultimoGlobal) || !ultimoGlobal.length) return { borradas: 0, verificado: true, modo: 'bloques' };
  const maxIdGlobal = Number(ultimoGlobal[0].id);

  const bloques = [];
  for (let lo = 1; lo <= maxIdGlobal; lo += BORRADO_RANGO) bloques.push(lo);

  for (let i = 0; i < bloques.length; i++) {
    const lo = bloques[i];
    try {
      await sbFetch(`${TABLE_VENTAS}?yr=eq.${yr}&id=gte.${lo}&id=lt.${lo + BORRADO_RANGO}`, {
        method: 'DELETE',
        prefer: 'return=minimal'
      });
    } catch (e) {
      e.borrado = i > 0; // Si es el primer bloque, todavía no se borró nada
      throw e;
    }
    if (onProgress) onProgress({ yr, done: 0, total: 0, fase: 'borrando', rango: i + 1, rangos: bloques.length });
  }

  // Verificación: si el servidor corta por tiempo, no se frena la carga; se informa.
  let quedan;
  try {
    quedan = await sbFetch(`${TABLE_VENTAS}?select=id&yr=eq.${yr}&limit=1`);
  } catch (e) {
    if (esTimeout(e)) return { borradas: null, verificado: false, modo: 'bloques' };
    throw e;
  }
  if (Array.isArray(quedan) && quedan.length) {
    const e = new Error('El servidor no confirmó el borrado de ' + yr + ' (revisá que tu usuario tenga rol auditor activo).');
    e.borrado = true;
    throw e;
  }
  return { borradas: null, verificado: true, modo: 'bloques' };
}

// Usa el RPC si existe; si todavía no se ejecutó supabase_setup_v3.sql, usa el respaldo.
async function borrarAnioEnSupabase(yr, onProgress) {
  if (_rpcBorradoOk !== false) {
    try {
      const r = await borrarAnioConRpc(yr, onProgress);
      _rpcBorradoOk = true;
      return r;
    } catch (e) {
      if (e.borrado || !rpcNoExiste(e)) throw e;
      _rpcBorradoOk = false;
      console.warn('La función analisis_anual_borrar_bloque no existe; se usa borrado por bloques. Ejecutá supabase_setup_v3.sql.');
    }
  }
  return borrarAnioPorBloques(yr, onProgress);
}

// ── Escritura: reemplaza un año completo ──────────────────────
// Orden:
//   1) Valida año y filas ANTES de tocar nada.
//   2) Quita la carga anterior del año (RPC o respaldo).
//   3) Inserta la carga nueva en lotes chicos, con reintento y partición ante timeout.
//   4) Actualiza nombres y metadato.
// Devuelve { ok, inserted?, borradas?, warning?, error?, estado? }
// estado: 'sin_cambios' (año intacto) | 'anio_vacio' (se quitó y no se subió nada)
//         | 'incompleto' (se quitó y la subida quedó a medias)
async function guardarAnioEnSupabase(yr, rows, onProgress) {
  let despuesDeBorrar = false;
  try {
    const token = await getToken();
    if (!token) return { ok: false, estado: 'sin_cambios', error: 'No hay sesión activa (sin token). Volvé a iniciar sesión.' };

    // Validación previa: si algo no cierra, no se borra nada.
    const yrNum = Number(yr);
    if (!Number.isInteger(yrNum) || yrNum < 2000 || yrNum > 2100) {
      return { ok: false, estado: 'sin_cambios', error: 'Año inválido: "' + yr + '". Revisá que la columna Fecha del CSV tenga una fecha válida.' };
    }
    if (!rows || !rows.length) {
      return { ok: false, estado: 'sin_cambios', error: 'No hay filas para guardar el año ' + yr };
    }
    if (rows.some(r => String(r.yr) !== String(yr))) {
      return { ok: false, estado: 'sin_cambios', error: 'Hay filas de otro año mezcladas en la carga de ' + yr + '. No se guardó nada.' };
    }

    // 1) Quitar la carga anterior del mismo año
    let borrado;
    try {
      borrado = await borrarAnioEnSupabase(yr, onProgress);
    } catch (eB) {
      if (eB.borrado) {
        await limpiarMetaSeguro(yr);
        return {
          ok: false, estado: 'incompleto',
          error: eB.message + ' Pudo quedar parte de la carga anterior de ' + yr + ' borrada: el año quedó INCOMPLETO, volvé a subir el archivo de ' + yr + '.'
        };
      }
      return {
        ok: false, estado: 'sin_cambios',
        error: eB.message + ' No se borró nada: la carga anterior de ' + yr + ' sigue intacta. Podés volver a intentarlo.'
      };
    }
    despuesDeBorrar = true; // desde acá, si algo falla el año queda sin datos

    // 2) Insertar la carga nueva en lotes, en paralelo
    const payload = rows.map(rowToCSV);
    const lotes = [];
    for (let i = 0; i < payload.length; i += INSERT_LOTE) lotes.push(payload.slice(i, i + INSERT_LOTE));
    let inserted = 0;
    let siguiente = 0;
    let fallo = null;
    if (onProgress) onProgress({ yr, done: 0, total: payload.length, fase: 'insertando' });
    const worker = async () => {
      while (!fallo) {
        const i = siguiente++;
        if (i >= lotes.length) return;
        try {
          await insertarLoteConReintentos(lotes[i], 0, n => {
            inserted += n;
            if (onProgress) onProgress({ yr, done: inserted, total: payload.length, fase: 'insertando' });
          });
        } catch (e) {
          fallo = fallo || e;
          return;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(INSERT_PARALELO, lotes.length) }, worker));
    if (fallo) {
      const estado = inserted > 0 ? 'incompleto' : 'anio_vacio';
      await limpiarMetaSeguro(yr);
      const situacion = estado === 'anio_vacio' ? 'quedó SIN datos en Supabase' : 'quedó INCOMPLETO en Supabase';
      return {
        ok: false, estado,
        error: 'Se quitó la carga anterior de ' + yr + ' y la subida se cortó (' + fallo.message + '): ' + yr + ' ' + situacion + '. Volvé a subir el archivo de ' + yr + '.'
      };
    }

    const warnings = [];
    if (borrado.verificado === false) {
      warnings.push('No se pudo confirmar que la carga anterior de ' + yr + ' se borró por completo (tiempo de espera del servidor). Si ves filas duplicadas, ejecutá supabase_setup_v3.sql y volvé a subir el archivo.');
    }

    // 3) Nombres nuevos en las tablas de búsqueda (si falla, no se pierde la carga)
    try { await upsertarNombres(rows); }
    catch (eN) {
      const w = 'No se pudieron actualizar los nombres (clientes/vendedores/supervisores nuevos quedarán sin nombre): ' + eN.message;
      console.warn(w);
      warnings.push(w);
    }

    // 4) Fechas de actualización del año y de cada mes (si falla, los datos igual quedaron guardados)
    try {
      const reg = await registrarCarga(yr, resumenPorMes(rows), true, inserted);
      // Guardar de inmediato en el IndexedDB local del auditor que subió el archivo
      await actualizarCacheAuditor(yr, rows, reg.actualizado_en);
    } catch (eM) {
      warnings.push('Los datos se guardaron, pero no se pudo registrar la fecha de actualización: ' + eM.message);
    }

    return { ok: true, inserted, borradas: borrado.borradas, warning: warnings.join(' ') };
  } catch (e) {
    return { ok: false, estado: despuesDeBorrar ? 'anio_vacio' : 'sin_cambios', error: e.message };
  }
}

// ── Registro de la subida (fechas por mes y por año) ──────────
// Usa analisis_anual_registrar_meses (supabase_carga_por_mes.sql). Si todavía no existe,
// guarda solo la fecha del año como antes. Devuelve la fecha registrada o null.
function nombreUsuarioActual() {
  return ((typeof EmcalaAuth !== 'undefined') && EmcalaAuth.getSession)
    ? (EmcalaAuth.getSession().nombre || EmcalaAuth.getSession().usuario || '')
    : '';
}

// Huella de cada mes: cantidad de filas, HL y bultos. Si coincide con la guardada, el mes no cambió.
function resumenPorMes(rows) {
  const c = {};
  rows.forEach(r => {
    if (!r.mes) return;
    const m = c[r.mes] || (c[r.mes] = { n: 0, hl: 0, bul: 0 });
    m.n++; m.hl += Number(r.hl) || 0; m.bul += Number(r.bul) || 0;
  });
  Object.keys(c).forEach(k => { c[k].hl = Math.round(c[k].hl * 1e4) / 1e4; c[k].bul = Math.round(c[k].bul * 1e4) / 1e4; });
  return c;
}

// Huellas guardadas en Supabase: { 'yyyy': { 'Enero': { n, hl, bul } } } o null si falta el SQL
async function leerHuellasMeses() {
  try {
    const filas = await sbGetConReintentos('analisis_anual_meta_mes?select=yr,mes,filas,hl,bul', 1);
    const out = {};
    (Array.isArray(filas) ? filas : []).forEach(f => {
      (out[String(f.yr)] = out[String(f.yr)] || {})[f.mes] = { n: Number(f.filas) || 0, hl: Number(f.hl) || 0, bul: Number(f.bul) || 0 };
    });
    return out;
  } catch (e) { return null; }
}

function mismaHuella(a, b) {
  return !!a && !!b && a.n === b.n && Math.abs(a.hl - b.hl) < 0.01 && Math.abs(a.bul - b.bul) < 0.01;
}

async function registrarCarga(yr, resumen, anioCompleto, filasAnio) {
  const meses = Object.keys(resumen);
  try {
    const res = await sbRpc('analisis_anual_registrar_meses', {
      p_yr: String(yr), p_meses: meses, p_filas: meses.map(m => resumen[m].n),
      p_hl: meses.map(m => resumen[m].hl), p_bul: meses.map(m => resumen[m].bul),
      p_por: nombreUsuarioActual(), p_anio_completo: !!anioCompleto
    });
    return { actualizado_en: res && res.actualizado_en, porMes: true };
  } catch (e) {
    if (!rpcNoExiste(e)) throw e;
    if (!anioCompleto) throw new Error('Falta ejecutar supabase_carga_por_mes.sql en Supabase para subir por mes.');
    // Respaldo: solo la fecha del año (comportamiento anterior)
    const fechaISO = new Date().toISOString();
    await sbFetch(TABLE_META, {
      method: 'POST',
      body: { yr: String(yr), actualizado_en: fechaISO, filas: filasAnio, actualizado_por: nombreUsuarioActual() },
      prefer: 'resolution=merge-duplicates,return=representation'
    });
    const m = await sbFetch(`${TABLE_META}?select=actualizado_en&yr=eq.${yr}`);
    return { actualizado_en: Array.isArray(m) && m[0] ? m[0].actualizado_en : fechaISO, porMes: false };
  }
}

// Caché del auditor después de subir: queda igual a lo que verán los demás, sin re-descargar
async function actualizarCacheAuditor(yr, filasAnio, actualizado_en) {
  if (!actualizado_en) return;
  const metaMeses = await leerMetaMeses();
  await idbGuardarAnio(String(yr), actualizado_en, filasAnio, metaMeses && metaMeses[String(yr)]);
}

// Inserta filas en lotes, en paralelo (mismo esquema que la carga anual)
async function insertarFilas(payload, onAvance) {
  const lotes = [];
  for (let i = 0; i < payload.length; i += INSERT_LOTE) lotes.push(payload.slice(i, i + INSERT_LOTE));
  let inserted = 0, siguiente = 0, fallo = null;
  const worker = async () => {
    while (!fallo) {
      const i = siguiente++;
      if (i >= lotes.length) return;
      try {
        await insertarLoteConReintentos(lotes[i], 0, n => { inserted += n; if (onAvance) onAvance(inserted); });
      } catch (e) { fallo = fallo || e; return; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(INSERT_PARALELO, lotes.length) }, worker));
  return { inserted, fallo };
}

// ── Escritura: reemplaza solo algunos meses de un año ─────────
// rowsMeses: filas del CSV de los meses elegidos. filasAnioPantalla: el año completo
// ya combinado en pantalla (meses viejos + nuevos), para la caché del auditor.
// Devuelve el mismo formato que guardarAnioEnSupabase.
async function guardarMesesEnSupabase(yr, meses, rowsMeses, filasAnioPantalla, onProgress) {
  let tocado = false;
  try {
    const token = await getToken();
    if (!token) return { ok: false, estado: 'sin_cambios', error: 'No hay sesión activa (sin token). Volvé a iniciar sesión.' };
    const yrNum = Number(yr);
    if (!Number.isInteger(yrNum) || yrNum < 2000 || yrNum > 2100) return { ok: false, estado: 'sin_cambios', error: 'Año inválido: "' + yr + '".' };
    if (!meses.length || !rowsMeses.length) return { ok: false, estado: 'sin_cambios', error: 'No hay filas para guardar en ' + yr + '.' };
    if (rowsMeses.some(r => String(r.yr) !== String(yr) || !meses.includes(r.mes))) {
      return { ok: false, estado: 'sin_cambios', error: 'Hay filas de otro mes o año mezcladas en la carga de ' + yr + '. No se guardó nada.' };
    }

    const porMes = {};
    rowsMeses.forEach(r => { (porMes[r.mes] = porMes[r.mes] || []).push(r); });
    const total = rowsMeses.length;
    let hechas = 0;

    for (const mes of meses) {
      // 1) Quitar el mes anterior
      let borradas = 0;
      while (true) {
        let n = 0, intentos = 0;
        while (true) {
          try {
            n = Number(await sbRpc('analisis_anual_borrar_mes', { p_yr: yrNum, p_mes: mes, p_limite: BORRADO_RPC_LOTE }));
            break;
          } catch (e) {
            if (rpcNoExiste(e)) throw new Error('Falta ejecutar supabase_carga_por_mes.sql en Supabase para subir por mes.');
            intentos++;
            if (!esTimeout(e) || intentos >= 3) throw e;
            await new Promise(r => setTimeout(r, 1000 * intentos));
          }
        }
        if (!n) break;
        borradas += n;
        tocado = true;
        if (onProgress) onProgress({ yr, done: hechas, total, fase: 'borrando', mes, borradas });
      }
      tocado = true;

      // 2) Insertar el mes nuevo
      const { fallo } = await insertarFilas((porMes[mes] || []).map(rowToCSV), n => {
        if (onProgress) onProgress({ yr, done: hechas + n, total, fase: 'insertando', mes });
      });
      if (fallo) throw fallo;
      hechas += (porMes[mes] || []).length;
    }

    const warnings = [];
    try { await upsertarNombres(rowsMeses); }
    catch (eN) { warnings.push('No se pudieron actualizar los nombres (clientes/vendedores/supervisores nuevos quedarán sin nombre): ' + eN.message); }

    try {
      const reg = await registrarCarga(yr, resumenPorMes(rowsMeses), false);
      await actualizarCacheAuditor(yr, filasAnioPantalla, reg.actualizado_en);
    } catch (eM) {
      warnings.push('Los datos se guardaron, pero no se pudo registrar la fecha de actualización: ' + eM.message);
    }
    return { ok: true, inserted: total, warning: warnings.join(' ') };
  } catch (e) {
    if (tocado) {
      // No se toca la fecha: quien ya tiene el mes en caché sigue viendo la versión anterior
      // hasta que se vuelva a subir (y ahí la fecha nueva obliga a re-descargarlo).
      return { ok: false, estado: 'incompleto', error: e.message + ' Algún mes de ' + yr + ' pudo quedar INCOMPLETO: volvé a subirlo.' };
    }
    return { ok: false, estado: 'sin_cambios', error: e.message + ' No se tocó nada de ' + yr + '.' };
  }
}

// ── Indica si el usuario actual puede escribir (rol auditor) ──
function puedeEscribir() {
  try {
    const s = (typeof EmcalaAuth !== 'undefined') && EmcalaAuth.getSession
      ? EmcalaAuth.getSession()
      : null;
    return !!s && String(s.rol || '').toLowerCase() === 'auditor';
  } catch (e) {
    // Fallback: si no hay EmcalaAuth, permitir (modo sin login).
    return true;
  }
}
