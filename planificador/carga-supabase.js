// =====================================================================
// Carga de SKUs y Plana de Tareas a Supabase (desde el botón del Planificador).
// Solo el auditor puede escribir: lo valida RLS en la base, no este archivo.
//
// SKUs: columnas sku_id, short_description, full_description.
//   desc_larga guarda la tarea LIMPIA (claveTarea de api.js), no el texto original:
//   las tareas que solo cambian en HL o bultos quedan en una sola fila. Clave (id_sku, desc_larga).
//   short_description es opcional y no se guarda (desc_corta se eliminó de la tabla).
//   Al terminar bien, borra los SKUs que no vinieron en el archivo.
// Tareas: acepta la plana CRUDA de CMQ (CSV de ~100 MB) o una ya filtrada.
//   Columnas obligatorias: cliente_id, tarea, business, dia.
//   Filtros (se aplican acá, no hace falta filtrar a mano):
//     - DESC_DDC_WH = EMCALA S.R.L   (si la columna viene en el archivo)
//     - PILAR = VALUE_CREATION       (si la columna viene en el archivo)
//     - BUSINESS solo CZA o UNG      (siempre)
//     - CLIENTE_ID de 14 dígitos debe empezar con 181652; si no, se descarta.
//   El archivo se recorre línea por línea: no se arma la tabla completa en memoria.
//   El mes sale de DIA (AAAAMMDD, AAAA-MM-DD o DD/MM/AAAA). Si trae dos meses, se rechaza.
//   Al terminar bien, borra del mes las tareas que no vinieron en el archivo.
//
// Si una carga falla a la mitad, no se borra nada: se puede repetir.
// =====================================================================
(function () {
  const BATCH = 2000;
  const BUSINESS_OK = ['CZA', 'UNG'];   // Solo Cerveza y NABS cuentan para el CV
  const DDC_OK = 'EMCALA S.R.L';  // se compara sin puntos finales ni espacios de más
  const PILAR_OK = 'VALUE_CREATION';
  const PREFIJO_CLIENTE = '181652';
  const PARALELO = 2;
  const REINTENTOS = 4;

  // Misma regla que api.js: comillas, prefijo 18 de 14 dígitos, ceros a la izquierda.
  function normalizarCliente(raw) {
    let s = String(raw || '').replace(/"/g, '').trim();
    if (/^\d{14}$/.test(s) && s.indexOf('18') === 0) s = s.slice(8);
    return s.replace(/^0+/, '');
  }

  // Parser CSV con soporte de comillas (sin saltos de línea dentro de un campo).
  function parsearLinea(linea, sep) {
    const out = [];
    let cur = '';
    let entreComillas = false;
    for (let i = 0; i < linea.length; i++) {
      const c = linea[i];
      if (entreComillas) {
        if (c === '"') {
          if (linea[i + 1] === '"') { cur += '"'; i++; }
          else entreComillas = false;
        } else {
          cur += c;
        }
      } else if (c === '"') {
        entreComillas = true;
      } else if (c === sep) {
        out.push(cur);
        cur = '';
      } else {
        cur += c;
      }
    }
    out.push(cur);
    return out;
  }

  function detectarSeparador(primera) {
    if (primera.indexOf('\t') >= 0) return '\t';
    return primera.indexOf(';') >= 0 ? ';' : ',';
  }

  // Recorre el CSV línea por línea sin armar un array con todas las filas
  // (la plana cruda pesa ~100 MB). cb(cols) se llama por cada fila de datos.
  function recorrerCSV(texto, cb) {
    const limpio = String(texto || '');
    let inicio = limpio.charCodeAt(0) === 0xFEFF ? 1 : 0;
    let fin = limpio.indexOf('\n', inicio);
    if (fin < 0) fin = limpio.length;
    const primera = limpio.slice(inicio, fin).replace(/\r$/, '');
    const sep = detectarSeparador(primera);
    const headers = parsearLinea(primera, sep).map(h => h.trim().toLowerCase());
    let pos = fin + 1;
    return {
      headers: headers,
      recorrer: function () {
        while (pos < limpio.length) {
          let f = limpio.indexOf('\n', pos);
          if (f < 0) f = limpio.length;
          const linea = limpio.slice(pos, f).replace(/\r$/, '');
          pos = f + 1;
          if (!linea.trim()) continue;
          cb(parsearLinea(linea, sep));
        }
      }
    };
  }

  // DIA -> 'AAAA-MM'. Acepta AAAAMMDD, AAAA-MM-DD y DD/MM/AAAA.
  function mesDeDia(dia) {
    let m = /^(\d{4})(\d{2})(\d{2})$/.exec(dia);
    if (m) return m[1] + '-' + m[2];
    m = /^(\d{4})-(\d{2})-(\d{2})/.exec(dia);
    if (m) return m[1] + '-' + m[2];
    m = /^(\d{1,2})\/(\d{1,2})\/(\d{4})/.exec(dia);
    if (m) return m[3] + '-' + String(m[2]).padStart(2, '0');
    return null;
  }

  // CLIENTE_ID de la plana: 14 dígitos con prefijo 181652 -> número sin prefijo ni ceros.
  // Si ya viene normalizado (corto), se deja. Si es de 14 dígitos y no tiene el prefijo, se descarta.
  function normDdc(v) {
    return String(v || '').toUpperCase().replace(/\s+/g, ' ').trim().replace(/\.+$/, '');
  }

  function clienteDePlana(raw) {
    const s = String(raw || '').replace(/"/g, '').trim();
    if (!/^\d+$/.test(s)) return '';
    if (s.length === 14) {
      if (s.indexOf(PREFIJO_CLIENTE) !== 0) return '';
      return s.slice(8).replace(/^0+/, '');
    }
    return s.replace(/^0+/, '');
  }

  function parsearCSV(texto) {
    const limpio = String(texto || '').replace(/^﻿/, '');
    const lineas = limpio.split(/\r?\n/);
    const primera = lineas[0] || '';
    const sep = detectarSeparador(primera);
    const headers = parsearLinea(primera, sep).map(h => h.trim().toLowerCase());
    const filas = [];
    for (let i = 1; i < lineas.length; i++) {
      const l = lineas[i];
      if (!l || !l.trim()) continue;
      filas.push(parsearLinea(l, sep));
    }
    return { headers: headers, filas: filas };
  }

  function columna(headers, nombre) {
    const i = headers.indexOf(nombre);
    if (i < 0) throw new Error('Falta la columna "' + nombre + '" en el archivo.');
    return i;
  }

  // Reintenta un lote si Supabase corta por timeout (57014) o cae un 5xx.
  async function conReintentos(fn) {
    let ultimo = null;
    for (let i = 0; i < REINTENTOS; i++) {
      try {
        return await fn();
      } catch (e) {
        ultimo = e;
        if (!/57014|timeout|Supabase 5\d\d/i.test(e.message)) throw e;
        await new Promise(r => setTimeout(r, 1500 * (i + 1)));
      }
    }
    throw ultimo;
  }

  // Manda los datos en lotes, de a PARALELO lotes a la vez.
  async function enLotes(filas, enviar, onProgress, etiqueta) {
    const lotes = [];
    for (let i = 0; i < filas.length; i += BATCH) lotes.push(filas.slice(i, i + BATCH));
    let hechos = 0;
    let siguiente = 0;
    async function worker() {
      while (siguiente < lotes.length) {
        const lote = lotes[siguiente++];
        await conReintentos(() => enviar(lote));
        hechos += lote.length;
        if (onProgress) onProgress(etiqueta + ' ' + hechos.toLocaleString('es-AR') + ' de ' + filas.length.toLocaleString('es-AR'));
      }
    }
    const workers = [];
    for (let w = 0; w < Math.min(PARALELO, lotes.length); w++) workers.push(worker());
    await Promise.all(workers);
  }

  async function cargarSkus(texto, inicio, onProgress) {
    const { headers, filas } = parsearCSV(texto);
    const iId = columna(headers, 'sku_id');
    const iLarga = columna(headers, 'full_description');

    // Se guarda la tarea ya limpia (claveTarea de api.js: sin *BONUS*, "CNC - ON-", paréntesis ni HL),
    // que es lo único que leen las funciones del Planificador. Así ~560.000 filas quedan en ~4.000.
    if (typeof claveTarea !== 'function') throw new Error('Falta claveTarea (api.js). Recargá la página.');
    const vistos = new Set();
    const datos = [];
    for (const f of filas) {
      const id = (f[iId] || '').trim();
      if (!id) continue;
      const larga = claveTarea((f[iLarga] || '').trim());
      const clave = id + '\u0001' + larga;
      if (vistos.has(clave)) continue;
      vistos.add(clave);
      datos.push({
        id_sku: id,
        desc_larga: larga,
        updated_at: inicio
      });
    }
    if (datos.length === 0) throw new Error('No hay SKUs válidos en el archivo.');

    await enLotes(datos, function (lote) {
      return EmcalaAuth.sbRest('planificador_skus?on_conflict=id_sku,desc_larga', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: lote
      });
    }, onProgress, 'SKUs:');

    // Solo después de que todos los lotes salieron bien
    await EmcalaAuth.sbRest('planificador_skus?updated_at=lt.' + encodeURIComponent(inicio), {
      method: 'DELETE',
      prefer: 'return=minimal'
    });

    return { skus: datos.length };
  }

  async function cargarTareas(texto, inicio, onProgress) {
    const csv = recorrerCSV(texto, function (f) { procesar(f); });
    const headers = csv.headers;
    const iCli = columna(headers, 'cliente_id');
    const iTarea = columna(headers, 'tarea');
    const iBiz = columna(headers, 'business');
    const iDia = columna(headers, 'dia');
    const iDdc = headers.indexOf('desc_ddc_wh');   // opcionales: solo vienen en la plana cruda
    const iPilar = headers.indexOf('pilar');
    const iMarca = headers.indexOf('marca');       // opcionales: MARCA y SEGMENTO de la plana (si no vienen, quedan vacíos)
    const iSegmento = headers.indexOf('segmento');

    const meses = new Set();
    const vistos = new Set();
    const datos = [];
    const descartes = { ddc: 0, pilar: 0, business: 0, cliente: 0 };
    let leidas = 0;

    function procesar(f) {
      leidas++;
      if (iDdc >= 0 && normDdc(f[iDdc]) !== normDdc(DDC_OK)) { descartes.ddc++; return; }
      if (iPilar >= 0 && (f[iPilar] || '').trim().toUpperCase() !== PILAR_OK) { descartes.pilar++; return; }
      const biz = (f[iBiz] || '').trim().toUpperCase();
      if (BUSINESS_OK.indexOf(biz) < 0) { descartes.business++; return; }
      const cli = clienteDePlana(f[iCli]);
      if (!cli) { descartes.cliente++; return; }
      const tarea = (f[iTarea] || '').trim();
      if (!tarea) return;
      const dia = (f[iDia] || '').trim();
      const mes = mesDeDia(dia);
      if (!mes) throw new Error('Fecha inválida en la columna DIA: "' + dia + '"');
      meses.add(mes);
      const clave = mes + '\u0001' + cli + '\u0001' + tarea;
      if (vistos.has(clave)) return;
      vistos.add(clave);
      datos.push({
        mes: mes,
        cliente_id: cli,
        unidad_negocio: biz,
        tarea: tarea,
        marca: iMarca >= 0 ? ((f[iMarca] || '').trim().toUpperCase() || null) : null,
        segmento: iSegmento >= 0 ? ((f[iSegmento] || '').trim().toUpperCase() || null) : null,
        updated_at: inicio
      });
    }

    if (onProgress) onProgress('Filtrando plana...');
    csv.recorrer();
    if (iMarca < 0 || iSegmento < 0) console.warn('La plana no trae columna MARCA y/o SEGMENTO: el CV usará el texto de la tarea.');
    console.log('Plana de tareas: filas leídas', leidas, '· tareas únicas', datos.length, '· descartadas', descartes);
    if (datos.length === 0) throw new Error('No hay tareas válidas en el archivo.');
    if (meses.size > 1) {
      throw new Error('El archivo tiene fechas de más de un mes (' + Array.from(meses).join(', ') + '). Separalo por mes y subilo de a uno.');
    }
    const mes = Array.from(meses)[0];

    await enLotes(datos, function (lote) {
      return EmcalaAuth.sbRest('planificador_tareas?on_conflict=mes,cliente_id,tarea', {
        method: 'POST',
        prefer: 'resolution=merge-duplicates,return=minimal',
        body: lote
      });
    }, onProgress, 'Tareas:');

    // Solo después de que todos los lotes salieron bien: borra del mes lo que no vino
    await EmcalaAuth.sbRest(
      'planificador_tareas?mes=eq.' + encodeURIComponent(mes) + '&updated_at=lt.' + encodeURIComponent(inicio),
      { method: 'DELETE', prefer: 'return=minimal' }
    );

    return { mes: mes, tareas: datos.length, clientes: new Set(datos.map(d => d.cliente_id)).size, filasLeidas: leidas };
  }

  // Punto de entrada. opts: { skus, tareas, onProgress }
  async function cargarArchivo(texto, opts) {
    opts = opts || {};
    const inicio = new Date().toISOString();
    const resumen = {};
    if (opts.skus) Object.assign(resumen, await cargarSkus(texto, inicio, opts.onProgress));
    if (opts.tareas) Object.assign(resumen, await cargarTareas(texto, inicio, opts.onProgress));
    return resumen;
  }

  window.CargaSupabase = {
    cargarArchivo: cargarArchivo,
    normalizarCliente: normalizarCliente,
    parsearCSV: parsearCSV
  };
})();
