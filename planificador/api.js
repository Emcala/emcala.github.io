// =====================================================================
    // Datos que validan el CV — se leen de SUPABASE al importar ventas:
    //   1) Maestro de SKUs habilitados (RPC planificador_skus_ids: id_sku distintos)
    //   2) Plana de Tareas del mes comercial (planificador_tareas, solo CZA y UNG)
    //   3) Días de visita por cliente (maestro de clientes de CHESS, vista clientes_activos, página Cargas)
    // Nada de esto pasa por el GAS ni queda cacheado de la apertura de la página.
    // =====================================================================
    // skuMaster se declara en main.js: [{ id }] — csv-parser.js solo usa el id como compuerta
    let tareasMaster = null;        // { clienteId: Set(tarea) }
    let tareasUng = null;           // { clienteId: Set(tarea) } solo tareas con BUSINESS = UNG (CV NABS único)
    let tareasMeta = null;          // { clienteId: { tarea: {marca, segmento} } } tal como vienen en la plana
    let skusPorTarea = null;        // { claveTarea: Set(sku normalizado) } SKUs que validan cada tarea (RPC planificador_skus_tarea)
    let marcaSkus = null;           // { MARCA: Set(sku normalizado) } marcas sacadas de los SKUs que validan (RPC planificador_skus_marcas)
    let tareasSyncedMonth = null;
    let planasCV = {};              // { 'AAAA-MM': plana leída } para la importación en curso
    let visitasMaster = null;       // { clienteId: Set(díaSemana 0-6) }  (1 = lunes ... 6 = sábado)

    function loadSkuMaster() {
      if (!skuMaster) skuMaster = [];
    }

    function normalizarIdCliente(raw) {
      return String(raw || '').replace(/["']/g, '').trim().replace(/^0+/, '');
    }

    async function syncSkus() {
      const res = await EmcalaAuth.sbRest('rpc/planificador_skus_ids', { method: 'POST', body: {} });
      const filas = await res.json();
      skuMaster = (filas || []).map(f => ({ id: f.id_sku })).filter(x => x.id);
      console.log('SKUs habilitados (Supabase):', skuMaster.length);
      return skuMaster.length;
    }

    // Marcas: se detectan en la descripción de los SKUs que validan (SQL, planificador_skus_marcas)
    // y en el texto de la tarea (acá). MANTENER LAS DOS LISTAS IGUALES.
    const MARCAS_CV = [
      ['GATORADE', /GATORADE/], ['RED BULL', /RED ?BULL/], ['ROCKSTAR', /ROCKSTAR/], ['PEPSI', /PEPSI/],
      ['7 UP', /7 ?UP|SEVEN ?UP/], ['H2OH', /H2OH|H2O/], ['PASO DE LOS TOROS', /PASO DE LOS TOROS/], ['MIRINDA', /MIRINDA/],
      ['STELLA', /STELLA/], ['QUILMES', /QUILMES/], ['1890', /1890/], ['MICHELOB', /MICHELOB/], ['ANDES', /ANDES/],
      ['CORONA', /CORONA/], ['PATAGONIA', /PATAGONIA/], ['BRAHMA', /BRAHMA/], ['BUDWEISER', /BUDWEISER/],
      ['BAJO CERO', /BAJO CERO/], ['GOOSE', /GOOSE/], ['TEMPLE', /TEMPLE/], ['FLYING FISH', /FLYING FISH/]
    ];
    function marcasDeTexto(u) {
      const r = [];
      for (const par of MARCAS_CV) if (par[1].test(u)) r.push(par[0]);
      return r;
    }

    // Clave para enlazar la tarea de la plana con la descripción de la base de SKUs. Ignora lo que cambia por cliente
    // o por formato: *BONUS*, "CNC - ON-", lo que va entre paréntesis y "0.12 HL". MISMA REGLA que planificador_skus_tarea() en SQL.
    function claveTarea(s) {
      return String(s || '').toUpperCase()
        .replace(/\*BONUS\*/g, '').replace(/CNC - ON-/g, '').replace(/\(.*?\)/g, '')
        .replace(/[0-9.]+ HL/g, '').replace(/\s+/g, ' ').trim();
    }

    async function syncSkusTarea() {
      const res = await EmcalaAuth.sbRest('rpc/planificador_skus_tarea', { method: 'POST', body: {} });
      const filas = await res.json();
      const map = {};
      let n = 0;
      for (const f of (filas || [])) {
        const sku = normalizeSku(f.id_sku);
        if (!sku || !f.clave) continue;
        if (!map[f.clave]) map[f.clave] = new Set();
        map[f.clave].add(sku);
        n++;
      }
      skusPorTarea = map;
      console.log('SKUs por tarea (Supabase):', n, 'pares en', Object.keys(map).length, 'tareas');
      return n;
    }

    async function syncMarcas() {
      const res = await EmcalaAuth.sbRest('rpc/planificador_skus_marcas', { method: 'POST', body: {} });
      const filas = await res.json();
      const map = {};
      let n = 0;
      for (const f of (filas || [])) {
        const sku = normalizeSku(f.id_sku);
        if (!sku || !f.marca) continue;
        if (!map[f.marca]) map[f.marca] = new Set();
        map[f.marca].add(sku);
        n++;
      }
      marcaSkus = map;
      console.log('Marcas de los SKUs que validan (Supabase):', n, 'pares SKU-marca en', Object.keys(map).length, 'marcas');
      return n;
    }

    // Tareas del cliente ya clasificadas: segmento (por texto, como siempre), si es NABS (BUSINESS = UNG)
    // y qué SKUs la validan. Tarea con marca -> solo SKUs de esa marca. Tarea genérica -> cualquier SKU del segmento.
    function construirTareasCliente(clientId, normClientId) {
      const set = tareasMaster && (tareasMaster[clientId] || tareasMaster[normClientId]);
      if (!set) return [];
      const ung = tareasUng && (tareasUng[clientId] || tareasUng[normClientId]);
      const out = [];
      for (const t of set) {
        const tUpper = String(t).trim().toUpperCase();
        const meta = (tareasMeta && (tareasMeta[clientId] || tareasMeta[normClientId]) || {})[t] || {};
        // MARCA de la plana: MULTIMARCA / NA = tarea genérica. Si no viene (plana vieja), se detecta por el texto.
        const marcaPlana = String(meta.marca || '').trim().toUpperCase();
        const generica = marcaPlana === 'MULTIMARCA' || marcaPlana === 'NA';
        // "(NO INCLUYE RED BULL)": esa marca queda afuera, no es la marca de la tarea
        let texto = tUpper, excluidas = null;
        const mEx = tUpper.match(/NO INCLUYE ([^)\-]*)/);
        if (mEx) { excluidas = marcasDeTexto(mEx[1]); texto = tUpper.replace(mEx[0], ''); }
        // Siglas en la tarea, ej. "VOLUMEN LATONES (QC - BR - BUD - AO - SA)": solo valen SKUs de esas marcas.
        // Si alguna sigla no se conoce, la tarea queda genérica (no se arriesga a excluir de más).
        const SIGLAS = { QC: 'QUILMES', BR: 'BRAHMA', BUD: 'BUDWEISER', AO: 'ANDES', SA: 'STELLA' };
        let marcasSiglas = [];
        const mSig = tUpper.match(/\(([A-Z]{2,3}(?: - [A-Z]{2,3})+)\)/);
        if (mSig) {
          const cods = mSig[1].split(' - ');
          if (cods.every(c => SIGLAS[c])) marcasSiglas = cods.map(c => SIGLAS[c]);
        }
        let marcas = [];
        if (marcasSiglas.length) {
          marcas = marcasSiglas;
        } else if (!generica) {
          marcas = marcaPlana ? marcasDeTexto(marcaPlana) : [];
          if (!marcas.length) marcas = marcasDeTexto(texto);
        }
        let permitidos = null;
        const enlazados = skusPorTarea && skusPorTarea[claveTarea(t)];
        if (enlazados && enlazados.size) {
          permitidos = enlazados;   // la tarea está en la base de SKUs: valen exactamente sus SKUs
        } else if (marcas.length && marcaSkus) {   // si no está, se valida por marca
          permitidos = new Set();
          for (const m of marcas) if (marcaSkus[m]) marcaSkus[m].forEach(x => permitidos.add(x));
          if (permitidos.size === 0) permitidos = null;   // marca sin SKUs en el maestro: se trata como genérica
        }
        // Segmento de cerveza: SEGMENTO de la plana (VALUE, CORE, CORE+, PREMIUM, SUPER PREMIUM). Si no viene, por texto.
        const seg = String(meta.segmento || '').trim().toUpperCase().replace(/\s*\+/g, '+').replace(/\s+/g, ' ');   // "CORE +" -> "CORE+"
        const segConocido = ['VALUE', 'CORE', 'CORE+', 'CORE PLUS', 'PREMIUM', 'SUPER PREMIUM'].indexOf(seg) >= 0;
        let tAbove, tCore, tValue;
        if (segConocido) {
          tValue = seg === 'VALUE';
          tCore = seg === 'CORE';
          tAbove = seg === 'CORE+' || seg === 'CORE PLUS' || seg === 'PREMIUM' || seg === 'SUPER PREMIUM';
        } else {
          tAbove = tUpper.includes('ANDES') || tUpper.includes('FLYING FISH') || tUpper.includes('MICHELOB') || tUpper.includes('STELLA') || tUpper.includes('PATAGONIA') || tUpper.includes('CORONA') || tUpper.includes('GOOSE') || tUpper.includes('TEMPLE');
          tCore = tUpper.includes('QUILMES') || tUpper.includes('BRAHMA') || tUpper.includes('BUDWEISER');
          tValue = tUpper.includes('1890') || tUpper.includes('BAJO CERO');
        }
        // Balanced: Michelob Ultra, Stella Pure Gold y cervezas 0.0% (por marca/texto). Latones: la tarea dice LATON 710 o LATONES.
        const tBalanced = tUpper.includes('MICHELOB') || (tUpper.includes('STELLA') && tUpper.includes('PURE GOLD')) || tUpper.includes('SIN ALCOHOL') || tUpper.includes('CERO ALCOHOL') || tUpper.includes('0.0%');
        const tLatones = tUpper.includes('LATON');   // "LATON 710" o "VOLUMEN LATONES" (= latón 710)
        out.push({
          tAbove: tAbove, tCore: tCore, tValue: tValue, tBalanced: tBalanced, tLatones: tLatones,
          tCerveza: tAbove || tCore || tValue || tBalanced || tUpper.includes('CERVEZA') || tUpper.includes('CZA'),
          tNabs: !!(ung && ung.has(t)),
          permitidos: permitidos, excluidas: excluidas
        });
      }
      return out;
    }

    function tareaValidaSku(tk, sku) {
      if (tk.permitidos) return tk.permitidos.has(sku);
      if (tk.excluidas && marcaSkus) {
        for (const m of tk.excluidas) if (marcaSkus[m] && marcaSkus[m].has(sku)) return false;
      }
      return true;
    }

    // Lee la plana del mes de a páginas (PostgREST devuelve hasta 1.000 filas por pedido).
    async function leerPlana(cMonth) {
      const PAGINA = 1000;
      const map = {};
      const ung = {};
      const meta = {};
      let total = 0;
      for (let offset = 0; ; offset += PAGINA) {
        const res = await EmcalaAuth.sbRest(
          'planificador_tareas?select=cliente_id,tarea,unidad_negocio,marca,segmento' +
          '&mes=eq.' + encodeURIComponent(cMonth) +
          '&unidad_negocio=in.(CZA,UNG)' +
          '&order=id.asc&limit=' + PAGINA + '&offset=' + offset
        );
        const filas = await res.json();
        for (const f of filas) {
          const id = normalizarIdCliente(f.cliente_id);
          if (!id || !f.tarea) continue;
          if (!map[id]) map[id] = new Set();
          map[id].add(f.tarea);
          if (f.marca || f.segmento) {
            if (!meta[id]) meta[id] = {};
            meta[id][f.tarea] = { marca: f.marca || null, segmento: f.segmento || null };
          }
          if (String(f.unidad_negocio || '').trim().toUpperCase() === 'UNG') {
            if (!ung[id]) ung[id] = new Set();
            ung[id].add(f.tarea);
          }
          total++;
        }
        if (filas.length < PAGINA) break;
      }
      console.log('Plana de Tareas (Supabase)', cMonth, ':', total, 'tareas en', Object.keys(map).length, 'clientes');
      return { tareas: map, ung: ung, meta: meta, clientes: Object.keys(map).length };
    }

    // La VENTA cuenta para el mes de la entrega; las TAREAS, para el mes del día de visita (fecha del Planificador).
    // Ej.: visita 30/12 con entrega 04/01 -> venta de enero, tareas de diciembre.
    // Por eso se leen dos planas: la del mes comercial y la del mes anterior (su primer día se visita ese mes).
    async function syncTareas(cMonth) {
      const p = cMonth.split('-').map(Number);
      const anterior = p[1] === 1 ? (p[0] - 1) + '-12' : p[0] + '-' + String(p[1] - 1).padStart(2, '0');
      const [previa, actual] = await Promise.all([leerPlana(anterior), leerPlana(cMonth)]);
      planasCV = {};
      if (previa.clientes) planasCV[anterior] = previa;
      if (actual.clientes) planasCV[cMonth] = actual;
      return Object.keys(planasCV).length;
    }

    // Deja activa la plana que valida ese día y devuelve su mes. Si la de ese mes todavía no se cargó, usa la anterior.
    function usarPlanaDe(plannerDate) {
      const mes = plannerDate.slice(0, 7), meses = Object.keys(planasCV).sort();
      const usada = meses.filter(m => m <= mes).pop() || meses[0];
      if (usada && usada !== tareasSyncedMonth) {
        tareasMaster = planasCV[usada].tareas;
        tareasUng = planasCV[usada].ung;
        tareasMeta = planasCV[usada].meta;
        tareasSyncedMonth = usada;
      }
      return usada;
    }

    // "LUN,JUE" -> Set(1, 4). "0" o vacío -> Set vacío (cliente sin día de visita).
    const DIAS_SEMANA = { DOM: 0, LUN: 1, MAR: 2, MIE: 3, 'MIÉ': 3, JUE: 4, VIE: 5, SAB: 6, 'SÁB': 6 };
    function parsearDiasVisita(txt) {
      const dias = new Set();
      String(txt || '').toUpperCase().split(/[,\/\s\-]+/).forEach(t => {
        const d = DIAS_SEMANA[t.substring(0, 3)];
        if (d !== undefined) dias.add(d);
      });
      return dias;
    }

    // Maestro de clientes de CHESS (se carga desde la página Cargas), solo activos (vista clientes_activos):
    // cliente + dias_maestro ("Fuerza de venta 1 Dias de visita"). Se lee de a páginas.
    async function syncVisitas() {
      const PAGINA = 1000;
      const map = {};
      for (let offset = 0; ; offset += PAGINA) {
        const res = await EmcalaAuth.sbRest(
          'clientes_activos?select=cliente,dias_maestro&order=cliente.asc&limit=' + PAGINA + '&offset=' + offset
        );
        const filas = await res.json();
        for (const f of filas) {
          const id = normalizarIdCliente(f.cliente);
          if (!id) continue;
          map[id] = parsearDiasVisita(f.dias_maestro);
        }
        if (filas.length < PAGINA) break;
      }
      visitasMaster = map;
      console.log('Días de visita (Supabase):', Object.keys(map).length, 'clientes');
      return Object.keys(map).length;
    }

    // ¿El cliente tenía visita el día de toma de pedido (fecha del Planificador, 'AAAA-MM-DD')?
    function tieneVisitaEseDia(clientId, plannerDate) {
      if (!visitasMaster) return false;
      const dias = visitasMaster[normalizarIdCliente(clientId)];
      if (!dias || dias.size === 0) return false;
      const p = plannerDate.split('-');
      const dow = new Date(parseInt(p[0], 10), parseInt(p[1], 10) - 1, parseInt(p[2], 10)).getDay();
      return dias.has(dow);
    }

    // Carga las tres fuentes. Devuelve null si está todo bien, o el motivo para frenar la importación.
    async function cargarDatosCV(cMonth) {
      tareasSyncedMonth = null;
      try {
        const [nSkus, nTareas, nVisitas, nMarcas, nEnlaces] = await Promise.all([syncSkus(), syncTareas(cMonth), syncVisitas(), syncMarcas(), syncSkusTarea()]);
        if (!nEnlaces) console.warn('La base de SKUs no trae tareas enlazables: se valida solo por marca.');
        if (!nTareas) return 'No hay plana de tareas cargada para ' + cMonth + ' ni para el mes anterior.\nCargala desde este mismo botón y volvé a importar las ventas.';
        if (!nSkus) return 'No hay SKUs cargados en la nube.\nCargá el maestro de SKUs y volvé a importar las ventas.';
        if (!nMarcas) return 'No se pudieron leer las marcas de los SKUs que validan.\nRevisá la función planificador_skus_marcas en Supabase y volvé a importar las ventas.';
        if (!nVisitas) return 'No hay maestro de clientes con días de visita en la nube.\nCargalo desde la página Cargas y volvé a importar las ventas.';
        return null;
      } catch (e) {
        console.error('Error leyendo datos de CV desde Supabase:', e);
        return 'No se pudieron leer los SKUs, la plana de tareas o los días de visita de la nube.\n(' + e.message + ')\n\nProbá de nuevo en un rato.';
      }
    }

    // === Datos de volumen (solo en memoria, nube como fuente única de verdad) ===

    function deletePromoterData(prom) {
      if (confirm(`¿Estás seguro de que deseas borrar SOLO la planificación de ${prom}? (Se mantendrán sus ventas)`)) {
        if (volData[prom]) {
          const planFields = ['f1-p', 'f2-p', 'k1-met', 'k1-tar', 'k1-p', 'k2-met', 'k2-tar', 'k2-p', 'bol-p'];
          planFields.forEach(f => {
            delete volData[prom][f];
          });
          renderTables();
          saveToServer(true);
        }
      }
    }

    async function saveToServer(silent) {
      const date = window.currentLoadedDate || document.getElementById('date-input').value;
      if (SCRIPT_URL === 'AQUI_VA_LA_URL_DE_TU_APPS_SCRIPT') return false;
      const payload = [];
      const planFields = ['f1-p', 'f2-p', 'k1-met', 'k1-tar', 'k1-p', 'k2-met', 'k2-tar', 'k2-p', 'bol-p'];
      // Base de comparación: última foto conocida del servidor (o el último guardado exitoso).
      // Evita reenviar TODOS los promotores en cada guardado; solo se manda lo que cambió.
      let baseline = {};
      try {
        baseline = window.currentCloudState ? JSON.parse(window.currentCloudState) : {};
      } catch (e) {
        baseline = {};
      }
      
      const cMonth = window.getCommercialMonthAndStart(date).month;
      for (const spv in SPV_DATA) {
        SPV_DATA[spv].forEach(prom => {
          if (volData[prom]) {
            const codigo = window.CODE_MAP && window.CODE_MAP[prom] ? window.CODE_MAP[prom] : prom;
            const rowPayload = { date, spv, promotor: prom, codigo, cMonth };
            let hasChanges = false;
            const baseProm = baseline[prom] || {};
            planFields.forEach(f => {
              const curVal = volData[prom][f];
              if (curVal !== undefined && curVal !== "") {
                // Solo incluir el campo si difiere de lo último sincronizado con el servidor
                if (baseProm[f] === undefined || String(baseProm[f]) !== String(curVal)) {
                  rowPayload[f] = curVal;
                  hasChanges = true;
                }
              }
            });
            if (hasChanges) {
              payload.push(rowPayload);
            }
          }
        });
      }
      if (payload.length === 0) {
        // No hay nada distinto al último estado del servidor: no queda nada por guardar.
        // Se devuelve null (ni true ni false) para que performSync no lo trate como fallo.
        if (typeof _isDirty !== 'undefined') _isDirty = false;
        return null;
      }
      const MAX_RETRIES = 5;
      for (let attempt = 0; attempt < MAX_RETRIES; attempt++) {
        try {
          const response = await fetchConTimeout(SCRIPT_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload)
          });
          
          // Si el servidor devolvió un HTTP error (404, 500, etc.), reintentar
          if (!response.ok) {
            console.warn(`saveToServer: HTTP ${response.status}. Intento ${attempt + 1}/${MAX_RETRIES}`);
            if (attempt < MAX_RETRIES - 1) {
              await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
              continue;
            }
            if (!silent) console.error('saveToServer: servidor respondió con HTTP', response.status);
            return false;
          }
          
          let result;
          try {
            result = await response.json();
          } catch (parseErr) {
            // Respuesta no-JSON (HTML de error de Google, etc.) — reintentar
            console.warn(`saveToServer: respuesta no-JSON. Intento ${attempt + 1}/${MAX_RETRIES}`);
            if (attempt < MAX_RETRIES - 1) {
              await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
              continue;
            }
            if (!silent) console.error('saveToServer: respuesta no-JSON tras agotar reintentos');
            return false;
          }
          
          if (result.status === 'error' && result.retryable) {
            if (!silent) console.log(`Servidor ocupado. Reintento ${attempt + 1}/${MAX_RETRIES} en breve...`);
            if (attempt < MAX_RETRIES - 1) {
              await new Promise(r => setTimeout(r, 1500 * (attempt + 1) + Math.random() * 1000));
              continue;
            }
            return false;
          }
          
          if (result.status === 'success') {
            window.currentCloudState = JSON.stringify(volData);
            if (typeof _isDirty !== 'undefined') _isDirty = false;
            const btnSync = document.getElementById('btn-sync');
            if (btnSync) btnSync.classList.remove('btn-needs-sync');
            return true;
          }
          
          if (!silent && result.message) {
            console.error('Error del servidor:', result.message);
          }
          return false;
          
        } catch (e) {
          // Error de red (offline, DNS, timeout, etc.) — reintentar
          console.warn(`saveToServer: error de red. Intento ${attempt + 1}/${MAX_RETRIES}`, e.message);
          if (attempt < MAX_RETRIES - 1) {
            await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
            continue;
          }
          if (!silent) console.error('saveToServer: sin conexión tras agotar reintentos');
          return false;
        }
      }
      return false;
    }

    async function performSync(isAutoSync = false) {
      const dateEl = document.getElementById('date-input');
      const date = dateEl.value;
      if (SCRIPT_URL === 'AQUI_VA_LA_URL_DE_TU_APPS_SCRIPT') { alert('Falta URL de Sheets'); return; }
      const btn = document.getElementById('btn-sync');
      btn.classList.remove('btn-needs-sync');
      
      // Guardar el estado original de forma persistente para evitar pisarlo 
      // si justo arrancamos cuando el botón dice "Conectando..."
      if (!btn.dataset.origText) {
         if (btn.innerHTML.includes('Conectando')) {
             btn.dataset.origText = '<i class="fa-solid fa-rotate"></i> Sincronizar';
         } else {
             btn.dataset.origText = btn.innerHTML;
         }
      }
      const orig = btn.dataset.origText;
      
      btn.innerHTML = '⏳ Sincronizando...'; 
      btn.disabled = true;
      dateEl.disabled = true;

      // Permitir que el navegador dibuje el texto '⏳ Sincronizando...' antes de bloquear el hilo
      await new Promise(r => setTimeout(r, 10));

      try {
        // Solo guardar planificación pendiente si fue clic manual del usuario
        if (!isAutoSync) {
          const saveOk = await saveToServer(true);
          if (saveOk === false) {
            const continuar = confirm('No se pudieron guardar los cambios pendientes.\n¿Querés continuar con la sincronización? (Se perderán los cambios no guardados)');
            if (!continuar) {
              btn.innerHTML = orig;
              btn.disabled = false;
              dateEl.disabled = false;
              return;
            }
          }
        }

        // init_bundle trae los datos del día y objetivos (SKUs y Tareas se leen de Supabase al importar ventas).
        // Se chequea en memoria (no localStorage — este sistema es cloud-first a propósito,
        // ver comentario al inicio del archivo) si ya tenemos SKUs cargados y Tareas del
        // mismo mes comercial, para no repedirlos en cada cambio de fecha.
        const cMonth = window.getCommercialMonthAndStart(date).month;
        const hasObjetivos = window._currentMonthLoaded === cMonth;
        
        const fetchUrl = await EmcalaAuth.conToken(`${SCRIPT_URL}?req=init_bundle&date=${date}&cMonth=${cMonth}&spv=ALL`)
          + '&skipSkus=1&skipTareas=1'
          // No mandar skipObj=1: el GAS tampoco devuelve el ACUMULADO con ese parámetro, y quedaba
          // en pantalla el acumulado anterior a la carga hasta recargar la página.
          + `&_t=${Date.now()}`;
        
        const SYNC_MAX_RETRIES = 6;
        let result = null;

        // Consumir resultado pre-fetched del arranque paralelo (si existe)
        if (window._prefetchedBundle) {
          try {
            const prefetched = await window._prefetchedBundle;
            if (prefetched && prefetched.status === 'success') result = prefetched;
          } catch(e) { /* prefetch falló, se hará fetch normal */ }
          delete window._prefetchedBundle;
        }

        for (let attempt = 0; attempt < SYNC_MAX_RETRIES && !result; attempt++) {
          try {
            btn.innerHTML = attempt === 0 ? '⏳ Descargando datos...' : `⏳ Reintentando (${attempt + 1}/${SYNC_MAX_RETRIES})...`;
            const response = await fetchConTimeout(fetchUrl, {}, 45000);
            
            if (!response.ok) {
              console.warn(`performSync: HTTP ${response.status}. Intento ${attempt + 1}/${SYNC_MAX_RETRIES}`);
              if (attempt < SYNC_MAX_RETRIES - 1) {
                await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
                continue;
              }
              throw new Error(`Servidor respondió con HTTP ${response.status}`);
            }
            
            try {
              result = await response.json();
            } catch (parseErr) {
              console.warn(`performSync: respuesta no-JSON. Intento ${attempt + 1}/${SYNC_MAX_RETRIES}`);
              if (attempt < SYNC_MAX_RETRIES - 1) {
                await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
                continue;
              }
              throw new Error('El servidor devolvió una respuesta inválida (no-JSON)');
            }
            
            if (EmcalaAuth.sesionRechazada(result, 'No tenés permisos para ver esta información')) {
              btn.innerHTML = orig; btn.disabled = false; dateEl.disabled = false;
              return;
            }
            if (result.status === 'success') break; // Éxito, salir del loop
            
            if (result.retryable) {
              btn.innerHTML = '⏳ Servidor ocupado, reintentando...';
              if (attempt < SYNC_MAX_RETRIES - 1) {
                await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
                continue;
              }
              throw new Error(result.message || 'Servidor ocupado tras agotar reintentos');
            }
            
            throw new Error(result.message || 'Error al sincronizar');
            
          } catch (fetchErr) {
            const esTimeout = fetchErr.name === 'AbortError' || fetchErr.message.includes('aborted');
            const tipoError = esTimeout ? 'timeout' : 'error de red';
            
            if (attempt < SYNC_MAX_RETRIES - 1 && !fetchErr.message.includes('Error al sincronizar')) {
              console.warn(`performSync: ${tipoError}. Intento ${attempt + 1}/${SYNC_MAX_RETRIES}`, fetchErr.message);
              await new Promise(r => setTimeout(r, 2000 * (attempt + 1) + Math.random() * 1000));
              continue;
            }
            throw fetchErr; // Último intento o error no-retriable, dejar que el catch exterior lo maneje
          }
        }
        if (!result || result.status !== 'success') {
          throw new Error('No se pudo sincronizar tras múltiples intentos');
        }
        
        // SKUs y Tareas ya no vienen del bundle del GAS: se leen de Supabase al importar ventas.
        
        // Procesar datos del día
        const cloudData = {};
        const fetched = result.data || {};
        for (let fetchedKey in fetched) {
          let prom = (window.NAME_MAP && window.NAME_MAP[fetchedKey]) ? window.NAME_MAP[fetchedKey] : fetchedKey;
          // Parche de seguridad para problemas de codificación de la Ñ desde Google Sheets
          if (prom.includes('RENZO') && (prom.includes('MI') || prom.includes('MINO'))) {
            prom = 'MIÑO RENZO';
          }
          // Fusionar en vez de sobreescribir: distintas claves del backend (código VEND
          // para planificación/KPIs, nombre como fallback en Acumulados) pueden resolver
          // al mismo promotor, y no queremos que una pise los campos que trajo la otra.
          cloudData[prom] = Object.assign(cloudData[prom] || {}, fetched[fetchedKey]);
        }
        
        // Inyectar objetivos mensuales si vienen en la respuesta y todavía no están en memoria
        if (!hasObjetivos && result.objectives && Object.keys(result.objectives).length > 0) {
          const objFields = ['obj-f1', 'obj-f2', 'obj-cv', 'obj-ac', 'obj-bc', 'obj-lt', 'obj-ung', 'obj-up', 'obj-rb', 'obj-ag'];
          for (const p in result.objectives) {
            if (!cloudData[p]) cloudData[p] = {};
            for (const f of objFields) {
              if (result.objectives[p][f] !== undefined) {
                cloudData[p][f] = result.objectives[p][f];
              }
            }
          }
          // Guardar este mes en el front-end como cache de objetivos local
          window._currentMonthLoaded = cMonth;
        } else if (hasObjetivos && window._currentMonthLoaded === cMonth) {
           // Si ya teníamos los objetivos del mes, los volvemos a inyectar al nuevo cloudData del día.
           // El acumulado NO se arrastra: cambia con cada carga de ventas y siempre se usa el de la nube.
           const objFields = ['obj-f1', 'obj-f2', 'obj-cv', 'obj-ac', 'obj-bc', 'obj-lt', 'obj-ung', 'obj-up', 'obj-rb', 'obj-ag'];
           for (const p in volData) {
              if (!cloudData[p]) cloudData[p] = {};
              for (const f of objFields) {
                 if (volData[p][f] !== undefined) cloudData[p][f] = volData[p][f];
              }
           }
        }
        
        // Reemplazar volData con datos de la nube (reemplazo completo)
        volData = cloudData;
        window.currentLoadedDate = date;
        if (typeof _isDirty !== 'undefined') _isDirty = false; // volData ahora refleja la nube
        renderTables();
        window.currentCloudState = JSON.stringify(volData);
        
        // Indicador visual de éxito
        btn.innerHTML = '✅ Sincronizado'; 
        btn.disabled = false;
        dateEl.disabled = false;
        setTimeout(() => { btn.innerHTML = orig; }, 2000);
        return;
      } catch (e) {
        console.warn('Error de sincronización:', e);
        // Sin localStorage fallback — mostrar error claro
        volData = {};
        window._currentMonthLoaded = null; // Fix: evitar inyectar un acumulado viejo si hay un error y luego éxito parcial
        renderTables();
        btn.innerHTML = '❌ Sin conexión';
        btn.disabled = false;
        dateEl.disabled = false;
        btn.style.borderColor = '#ef4444';
        btn.style.color = '#ef4444';
        setTimeout(() => {
          btn.innerHTML = orig;
          btn.style.borderColor = '';
          btn.style.color = '';
          btn.classList.add('btn-needs-sync');
        }, 4000);
        return;
      }
    }