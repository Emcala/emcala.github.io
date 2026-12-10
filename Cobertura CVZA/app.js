// ==========================================
// COBERTURA CVZA - App Logic
// ==========================================

// === STATE ===
let maestroData  = null;  // { promotorName: count }
let ventasData   = null;  // { promotorName: { total: N, segmentos: {...}, marcas: {...}, nuevos: N } }
let mesasData    = null;  // [ { promotor, supervisor, canal, codigo } ]
let historicosData = null; // { promotorName: { cccMA, cccMMAA } }

let currentTabType = 'total'; // 'total' | 'segmento' | 'marca'
let currentTabKey = 'total';  // 'total' | 'corevalue' | 'q1890' | etc.

const MAESTRO_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbwL5ivpzRjy7Q83PcHZWRjWEqyFnNzDY9OlEBUjIeGPgOTl13zkUzJ3SjKt52Jya3NgMA/exec';
const MESAS_AUTH_URL = 'https://script.google.com/macros/s/AKfycbwQ_cArrrXQ8Z1e07cpTYm62TfLkMo0vbrmWRMrWcP7XUfNeE7gqLz81aSmPQfc7tm82g/exec';
const PLANIFICADOR_URL = 'https://script.google.com/macros/s/AKfycbzePqSmRPZhZJ9LPg6dWr50lf_uGvX8Tt09hbwqKiYJVOa8jt85lyGKRReZ-c_OxMcAcg/exec';
// Feriados: referencia al archivo compartido emcala-config.js
const FERIADOS = (typeof EMCALA_HOLIDAYS !== 'undefined') ? EMCALA_HOLIDAYS : [
  '2026-01-01','2026-02-16','2026-02-17','2026-03-24',
  '2026-04-02','2026-04-03','2026-05-01','2026-05-25',
  '2026-06-15','2026-06-20','2026-07-09','2026-08-17',
  '2026-10-12','2026-11-20','2026-12-25'
];

const MONTH_NAMES = [
  'Enero','Febrero','Marzo','Abril','Mayo','Junio',
  'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
];

// ==========================================
// FETCH CON REINTENTOS
// Apps Script a veces devuelve 404/HTML en vez del JSON esperado bajo
// carga (mismo fenómeno ya visto en el planificador) — reintenta antes
// de darse por vencido, en vez de fallar al primer intento.
// ==========================================
// fetch() con reintentos. Ahora que usamos GET para los endpoints de Cobertura,
// el redirect de googleusercontent.com ya no rompe el flujo. Igual dejamos
// reintentos para cold starts y errores transitorios.
async function fetchJsonRetry(url, options, maxRetries = 4) {
  let lastError = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const r = await fetch(url, options);
      

      if (!r.ok) throw new Error('HTTP ' + r.status);
      
      // Leer texto primero — si viene HTML (redirect fallido) o texto plano, detectarlo
      const text = await r.text();
      
      if (text.trim().startsWith('<')) {
        throw new Error('Respuesta HTML (redirect fallido)');
      }
      
      try {
        return JSON.parse(text);
      } catch (parseErr) {
        throw new Error('Respuesta no-JSON: ' + text.substring(0, 100));
      }
    } catch (e) {
      lastError = e;

      if (attempt === maxRetries - 1) throw e;
      // Backoff: 2s, 4s, 6s
      await new Promise(res => setTimeout(res, 2000 * (attempt + 1) + Math.random() * 1000));
    }
  }
  throw lastError;
}

// ==========================================
// MONTH SELECTOR
// ==========================================
const monthSelect = document.getElementById('monthSelect');

// Calcula el mes comercial actual: el mes al que pertenece la entrega de
// la venta de hoy (siguiente día hábil).  Misma lógica que el Planificador.
function getCommercialMonthNow() {
  return getCommercialMonth(emcalaHoy());
}

function populateMonthSelector() {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth(); // 0-based
  const commercialMonth = getCommercialMonthNow();

  monthSelect.innerHTML = '';

  // Show last 6 months + current calendar month
  for (let i = 6; i >= 0; i--) {
    let m = currentMonth - i;
    let y = currentYear;
    if (m < 0) { m += 12; y--; }
    const val = `${y}-${String(m + 1).padStart(2, '0')}`;
    const label = `${MONTH_NAMES[m]} ${y}`;
    const opt = document.createElement('option');
    opt.value = val;
    opt.textContent = label;
    monthSelect.appendChild(opt);
  }

  // Si el mes comercial está adelantado respecto al calendario
  // (ej: 31 de agosto → entrega 1 de sept → comercial = septiembre),
  // agregarlo al selector para que el usuario pueda elegirlo.
  const calendarMonth = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
  if (commercialMonth > calendarMonth) {
    const parts = commercialMonth.split('-');
    const cm = parseInt(parts[1]) - 1;
    const cy = parseInt(parts[0]);
    const opt = document.createElement('option');
    opt.value = commercialMonth;
    opt.textContent = `${MONTH_NAMES[cm]} ${cy}`;
    monthSelect.appendChild(opt);
  }

  // Seleccionar el mes comercial actual por defecto
  monthSelect.value = commercialMonth;
}

function getSelectedMonth() {
  return monthSelect.value; // "YYYY-MM"
}

function isCurrentMonth(cMonth) {
  return cMonth === getCommercialMonthNow();
}

// ==========================================
// CSV PARSER  (comillas + separador variable)
// ==========================================
function parseQuotedCSV(text) {
  const rows = [];
  let row = [], field = '', inQ = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i], nx = text[i + 1];
    if (inQ) {
      if (ch === '"' && nx === '"') { field += '"'; i++; }
      else if (ch === '"') inQ = false;
      else field += ch;
    } else {
      if (ch === '"') inQ = true;
      else if (ch === ',') { row.push(field); field = ''; }
      else if (ch === '\n' || (ch === '\r' && nx === '\n')) {
        row.push(field); field = '';
        if (row.length > 1 || row[0] !== '') rows.push(row);
        row = [];
        if (ch === '\r') i++;
      } else if (ch !== '\r') field += ch;
    }
  }
  if (field || row.length) { row.push(field); if (row.length > 1 || row[0] !== '') rows.push(row); }
  return rows;
}

// ==========================================
// NORMALIZE
// ==========================================
function norm(name) {
  return (name || '').trim().toUpperCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ');
}

function findMatch(target, keySet) {
  const nt = norm(target);
  if (!nt) return null;
  for (const k of keySet) { if (norm(k) === nt) return k; }
  
  const tp = nt.split(' ');
  const tpSorted = tp.slice().sort().join(' ');
  
  for (const k of keySet) {
    const kp = norm(k).split(' ');
    
    // Match por palabras invertidas (ej. "RENZO MIÑO" == "MIÑO RENZO")
    if (kp.slice().sort().join(' ') === tpSorted) return k;
    
    // Fallback original: match by last name + first name initial
    if (kp[0] === tp[0] && kp.length > 1 && tp.length > 1 && kp[1][0] === tp[1][0]) return k;
  }
  return null;
}

// ==========================================
// LOAD MESAS
// ==========================================
async function loadMesas() {
  updateStatus('mesas', 'loading');
  try {
    const data = await fetchJsonRetry(MESAS_AUTH_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'text/plain;charset=utf-8' },
      body: JSON.stringify({ action: 'getMesas' })
    });
    if (!data.ok || !data.mesas) throw new Error('Formato inválido');
    
    mesasData = [];
    for (const spv in data.mesas) {
      for (const prom of data.mesas[spv]) {
        const codigo = (data.codigos && data.codigos[prom]) ? data.codigos[prom] : prom;
        mesasData.push({ promotor: prom, supervisor: spv, canal: 'Ventas', codigo: codigo });
      }
    }
    updateStatus('mesas', 'loaded', Object.keys(data.mesas).length + ' SPV');
    tryRender();
  } catch (e) {
    console.error('Mesas error:', e);
    updateStatus('mesas', 'error');
    showToast('❌ Error al cargar Mesas centralizadas');
  }
}

// ==========================================
// LOAD MAESTRO  (Supabase: maestro de clientes de CHESS, cargado desde Cargas)
// La función cobertura_cartera() cuenta, por promotor (personal comercial),
// los clientes con "Licencia alcohol" = SI que no estén anulados.
// ==========================================
async function loadMaestro() {
  updateStatus('maestro', 'loading');
  try {
    const res = await EmcalaAuth.sbRest('rpc/cobertura_cartera', { method: 'POST', body: {} });
    const filas = await res.json();
    if (!Array.isArray(filas) || !filas.length) throw new Error('El maestro de clientes está vacío');

    // Clave por código de vendedor (la que usan las Mesas) y por nombre como respaldo.
    const cartera = {};
    let total = 0;
    for (const f of filas) {
      const n = Number(f.cartera) || 0;
      if (f.codigo) cartera[String(f.codigo).trim()] = n;
      if (f.nombre && !(f.nombre in cartera)) cartera[f.nombre] = n;
      total += n;
    }
    maestroData = cartera;

    updateStatus('maestro', 'loaded', total + ' CLI');
    showToast('✅ Maestro cargado: ' + total + ' clientes con licencia alcohol');
    tryRender();
  } catch (e) {
    console.error('Maestro error:', e);
    updateStatus('maestro', 'error');
    showToast('❌ Error al cargar el maestro de clientes (Supabase).');
  }
}

// ==========================================
// LOAD HISTÓRICOS  (Apps Script, acción getCartera)
// Del GAS solo se usan los históricos (CCC MA / MMAA); la cartera sale del maestro de Supabase.
// ==========================================
async function loadHistoricos(forceRefresh) {
  updateStatus('historicos', 'loading');
  try {
    // GET en vez de POST: evita el redirect a googleusercontent.com que
    // devolvía 404 intermitentes en cold start.
    const url = MAESTRO_SCRIPT_URL
      + '?action=getCartera'
      + (forceRefresh ? '&forceRefresh=1' : '')
      + '&_t=' + Date.now();  // Cache-buster
    const data = await fetchJsonRetry(url);
    if (!data.ok) throw new Error(data.error || 'Error desconocido');

    if (data.historicos && Object.keys(data.historicos).length > 0) {
      historicosData = data.historicos;
      updateStatus('historicos', 'loaded', Object.keys(historicosData).length + ' PR');
      tryRender();
    } else {
      updateStatus('historicos', 'error', 'Sin datos');
    }
  } catch (e) {
    console.error('Históricos error:', e);
    updateStatus('historicos', 'error');
  }
}

// ==========================================
// LOAD AVANCE CCC (Desde Planificador)
// Accepts optional cMonth parameter for month selection
// ==========================================
async function loadAvance(selectedMonth) {
  updateStatus('ventas', 'loading');
  
  // Esperar a que las mesas estén cargadas (sin polling recursivo)
  if (!mesasData) {
    console.warn('loadAvance: mesasData aún no listo. Esperando...');
    return;
  }
  
  try {
    const cMonth = selectedMonth || getSelectedMonth();
    
    // For the date parameter, use the last day of the selected month
    // If it's the current month, use today's date
    let dateStr;
    const isCurrent = isCurrentMonth(cMonth);
    if (isCurrent) {
      // Para el mes actual, queremos consultar la fecha de PLANIFICACION (hoy),
      // no la fecha de entrega (mañana).
      let date = new Date();
      const formatD = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
      // Si hoy es domingo o feriado, retrocedemos al último día hábil
      while (date.getDay() === 0 || FERIADOS.includes(formatD(date))) {
        date.setDate(date.getDate() - 1);
      }
      dateStr = formatD(date);
    } else {
      // Last day of the selected month
      const parts = cMonth.split('-');
      const y = parseInt(parts[0]);
      const m = parseInt(parts[1]);
      const lastDay = new Date(y, m, 0).getDate();
      dateStr = `${y}-${String(m).padStart(2,'0')}-${String(lastDay).padStart(2,'0')}`;
    }
    
    // Lista única de supervisores de las mesas
    const spvs = [...new Set(mesasData.map(m => m.supervisor))];
    
    ventasData = {};
    let totalCcc = 0;
    
    // Llamada unificada al backend de Cobertura
    const url = await EmcalaAuth.conToken(`${PLANIFICADOR_URL}?req=cobertura&cMonth=${cMonth}&_t=${Date.now()}`);
    const result = await fetchJsonRetry(url);
    if (EmcalaAuth.sesionRechazada(result, 'Acceso no autorizado')) return;
    
    if (result.status === 'success' && result.promotores) {
      for (const prom in result.promotores) {
        const promFlat = norm(prom);
        const pData = result.promotores[prom];
        ventasData[promFlat] = {
           total: pData.ccc || 0,
           segmentos: pData.segmentos || {},
           marcas: pData.marcas || {},
           nuevos: 0
        };
        
        if (isCurrent && pData.nuevos) {
           let nuevosIds = new Set();
           const rawNuevos = pData.nuevos;
           if (typeof rawNuevos === 'string') {
              rawNuevos.split(',').forEach(x => { const id = x.trim(); if (id) nuevosIds.add(id); });
           } else if (typeof rawNuevos === 'number') {
              nuevosIds.add(String(rawNuevos));
           }
           if (nuevosIds.size > 0) {
              ventasData[promFlat].nuevos = nuevosIds.size;
              ventasData[promFlat].nuevosIds = nuevosIds;
           }
        }
      }
    }
    
    totalCcc = Object.values(ventasData).reduce((sum, prom) => sum + (prom.total || 0), 0);
    
    updateStatus('ventas', 'loaded', totalCcc + ' CCC');
    showToast('✅ Avance CCC descargado');
    tryRender();
  } catch (e) {
    console.error('Ventas error:', e);
    updateStatus('ventas', 'error');
    showToast('❌ Error al procesar avance CCC');
  }
}

// ==========================================
// BUSINESS DAYS REMAINING
// Parameterized: for past months returns 0
// ==========================================
function calcDiasRestantes() {
  const cMonth = getSelectedMonth();
  const commercialMonth = getCommercialMonthNow();
  
  // Meses pasados (ya cerrados): sin días restantes
  if (cMonth < commercialMonth) return 0;
  
  // OJO: el fin del rango NO es el último día del calendario.
  // La venta del último día del mes se entrega y factura el mes siguiente,
  // así que ese día pertenece al PRÓXIMO mes comercial. El fin correcto es
  // el último día de PLANIFICACIÓN del mes comercial (commInfo.last),
  // la misma regla que ya usa el Planificador.
  const ancla = (cMonth === commercialMonth) ? emcalaHoy() : `${cMonth}-01`;
  const commInfo = getCommercialMonthAndStart(ancla);
  const ultimoDia = new Date(commInfo.last + 'T00:00:00');

  let desde;
  if (cMonth === commercialMonth) {
    // El día de HOY cuenta: la venta de hoy se entrega y factura MAÑANA,
    // así que hoy sigue siendo un día de trabajo de este mes comercial.
    desde = new Date();
  } else {
    // Mes futuro: todos sus días de planificación
    desde = new Date(commInfo.start + 'T00:00:00');
  }

  if (ultimoDia < desde) return 0;
  return contarDiasHabiles(desde, ultimoDia).peso;
}

// ==========================================
// AVANCE COLOR  (Igual que Efectividad)
// ==========================================
function avanceStyle(pct) {
  if (pct < 50) return '#ef4444'; // Rojo
  if (pct < 90) return '#f59e0b'; // Naranja/Ambar
  return '#107c41'; // Verde Excel
}

// ==========================================
// RENDER TABLE
// ==========================================
function tryRender() {
  if (!mesasData || !maestroData || !ventasData) return;

  const dias = calcDiasRestantes();
  const cMonth = getSelectedMonth();

  // Show dias info
  const diasEl = document.getElementById('diasInfo');
  diasEl.style.display = 'block';
  if (dias > 0) {
    diasEl.innerHTML = `Días hábiles restantes del mes: <strong>${dias}</strong>`;
  } else {
    const parts = cMonth.split('-');
    diasEl.innerHTML = `Cierre de <strong>${MONTH_NAMES[parseInt(parts[1]) - 1]} ${parts[0]}</strong> (mes cerrado)`;
  }

  const tbody = document.getElementById('tableBody');
  tbody.innerHTML = '';

  const maestroKeys = new Set(Object.keys(maestroData));
  const ventasKeys  = new Set(Object.keys(ventasData));
  const histKeys    = historicosData ? new Set(Object.keys(historicosData)) : null;

  // Get selected month and year for MA / MMAA dynamic calculation
  const selParts = getSelectedMonth().split('-');
  const selYear = parseInt(selParts[0], 10);
  const selMonthIdx = parseInt(selParts[1], 10) - 1; // 0-based

  const maMonthIdx = selMonthIdx === 0 ? 11 : selMonthIdx - 1;
  const maYear = selMonthIdx === 0 ? selYear - 1 : selYear;
  const aaMonthIdx = selMonthIdx;
  const aaYear = selYear - 1;

  // Group by supervisor (preserve mesas.csv order)
  const spvOrder = [];
  const spvMap   = {};
  for (const m of mesasData) {
    if (!spvMap[m.supervisor]) {
      spvMap[m.supervisor] = [];
      spvOrder.push(m.supervisor);
    }
    spvMap[m.supervisor].push(m);
  }

  // JDV totals
  let jCartera = 0, jCCC = 0, jCNC = 0, jMA = 0, jAA = 0, jNuevos = 0;
  let jNuevosSet = new Set();

  for (const spv of spvOrder) {
    const proms = spvMap[spv];
    let sCartera = 0, sCCC = 0, sCNC = 0, sMA = 0, sAA = 0, sNuevos = 0;
    let sNuevosSet = new Set();

    const promRows = [];

    for (const m of proms) {
      const pn = norm(m.promotor);
      const pc = norm(m.codigo);

      // Buscar por código VEND primero. Si no encuentra, intentar por nombre (para datos viejos no migrados)
      let mKey = findMatch(pc, maestroKeys);
      if (!mKey && pc !== pn) {
        mKey = findMatch(pn, maestroKeys);
      }
      const cartera = mKey ? maestroData[mKey] : 0;

      // Buscar por código VEND primero. Si no encuentra, intentar por nombre (para datos viejos no migrados)
      let vKey = findMatch(pc, ventasKeys);
      if (!vKey && pc !== pn) {
        vKey = findMatch(pn, ventasKeys);
      }

      let ccc = 0;
      let nuevos = 0;
      if (vKey) {
        const vd = ventasData[vKey];
        nuevos = vd.nuevos || 0;
        if (currentTabType === 'total') {
           ccc = vd.total || 0;
        } else if (currentTabType === 'segmento') {
           ccc = vd.segmentos[currentTabKey] || 0;
        } else if (currentTabType === 'marca') {
           ccc = vd.marcas[currentTabKey] || 0;
        }
      }
      
      if (vKey && ventasData[vKey].nuevosIds) {
        ventasData[vKey].nuevosIds.forEach(id => {
          sNuevosSet.add(id);
          jNuevosSet.add(id);
        });
      }

      const cnc = Math.max(cartera - ccc, 0);
      const avance = cartera > 0 ? (ccc / cartera * 100) : 0;

      let cccMA = 0, cccMMAA = 0;
      // Ocultar históricos si el filtro no es "Todos", temporalmente hasta soportarlo
      if (histKeys && currentTabType === 'total') {
        let hKey = findMatch(pc, histKeys);
        if (!hKey && pc !== pn) {
          hKey = findMatch(pn, histKeys);
        }
        if (hKey) {
          const hd = historicosData[hKey];
          // Backward compatibility check for old cache
          if (hd.cccMA !== undefined) {
            cccMA = hd.cccMA;
            cccMMAA = hd.cccMMAA;
          } else {
            if (hd[maYear] && hd[maYear][maMonthIdx] !== undefined) cccMA = hd[maYear][maMonthIdx];
            if (hd[aaYear] && hd[aaYear][aaMonthIdx] !== undefined) cccMMAA = hd[aaYear][aaMonthIdx];
          }
        }
      }

      const media = dias > 0 ? Math.round(cnc / dias) : cnc;

      sCartera += cartera; sCCC += ccc; sCNC += cnc;
      sMA += cccMA; sAA += cccMMAA;

      promRows.push({ canal: m.canal, promotor: m.promotor, codigo: m.codigo || '', cartera, ccc, cnc, avance, cccMA, cccMMAA, nuevos, media });
    }

    // Ordenar los promotores alfabéticamente por nombre (dentro de su supervisor)
    promRows.sort((a, b) => String(a.promotor).localeCompare(String(b.promotor), 'es', { sensitivity: 'base' }));

    // Supervisor totals
    const sAvance = sCartera > 0 ? (sCCC / sCartera * 100) : 0;
    const sMedia  = dias > 0 ? Math.round(sCNC / dias) : sCNC;
    sNuevos = sNuevosSet.size;

    // --- Supervisor header row ---
    const sRow = document.createElement('tr');
    sRow.className = 'sdv-row';
    sRow.style.cursor = 'pointer';
    
    const createdPromRows = []; // Keep references to toggle later
    
    sRow.onclick = function() {
      createdPromRows.forEach(r => {
        r.style.display = (r.style.display === 'none') ? '' : 'none';
      });
    };
    
    sRow.innerHTML =
      `<td class="name-col">${spv}</td>` +
      `<td>${sCartera.toLocaleString('es-AR')}</td>` +
      `<td>${sCCC.toLocaleString('es-AR')}</td>` +
      `<td>${sCNC.toLocaleString('es-AR')}</td>` +
      `<td class="progress-cell"><span>${sAvance.toFixed(2)}%</span><div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${Math.min(sAvance,100)}%; background:${avanceStyle(sAvance)};"></div></div></td>` +
      `<td>${sMA || ''}</td>` +
      `<td>${sAA || ''}</td>` +
      `<td class="col-nuevos">${sNuevos || ''}</td>` +
      `<td>${sMedia.toLocaleString('es-AR')}</td>`;
    tbody.appendChild(sRow);

    // --- Promotor rows ---
    for (const p of promRows) {
      const pRow = document.createElement('tr');
      pRow.className = 'prom-row';
      pRow.style.display = 'none'; // Hidden by default, like dashboard de ventas
      createdPromRows.push(pRow);
      
      const classMA = (p.cccMA > 0 && p.ccc >= p.cccMA) ? ' class="achieved"' : '';
      const classAA = (p.cccMMAA > 0 && p.ccc >= p.cccMMAA) ? ' class="achieved"' : '';

      // Format: MELA GONZALO
      const displayName = p.promotor;

      pRow.innerHTML =
        `<td class="name-col">${displayName}</td>` +
        `<td>${p.cartera.toLocaleString('es-AR')}</td>` +
        `<td>${p.ccc.toLocaleString('es-AR')}</td>` +
        `<td>${p.cnc.toLocaleString('es-AR')}</td>` +
        `<td class="progress-cell"><span>${p.avance.toFixed(2)}%</span><div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${Math.min(p.avance,100)}%; background:${avanceStyle(p.avance)};"></div></div></td>` +
        `<td${classMA}>${p.cccMA || ''}</td>` +
        `<td${classAA}>${p.cccMMAA || ''}</td>` +
        `<td class="col-nuevos">${p.nuevos || ''}</td>` +
        `<td>${p.media.toLocaleString('es-AR')}</td>`;
      tbody.appendChild(pRow);
    }

    jCartera += sCartera; jCCC += sCCC; jCNC += sCNC;
    jMA += sMA; jAA += sAA;
  }

  // --- JDV total row ---
  const jAvance = jCartera > 0 ? (jCCC / jCartera * 100) : 0;
  const jMedia  = dias > 0 ? Math.round(jCNC / dias) : jCNC;
  jNuevos = jNuevosSet.size;

  const jRow = document.createElement('tr');
  jRow.className = 'grand-row';
  jRow.innerHTML =
    `<td class="name-col">JDV</td>` +
    `<td>${jCartera.toLocaleString('es-AR')}</td>` +
    `<td>${jCCC.toLocaleString('es-AR')}</td>` +
    `<td>${jCNC.toLocaleString('es-AR')}</td>` +
    `<td class="progress-cell"><span>${jAvance.toFixed(2)}%</span><div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${Math.min(jAvance,100)}%; background:${avanceStyle(jAvance)};"></div></div></td>` +
    `<td>${jMA || ''}</td>` +
    `<td>${jAA || ''}</td>` +
    `<td class="col-nuevos">${jNuevos || ''}</td>` +
    `<td>${jMedia.toLocaleString('es-AR')}</td>`;
  tbody.appendChild(jRow);

  // Show table and filters, hide loading indicators
  document.getElementById('emptyState').style.display = 'none';
  document.getElementById('tableWrap').style.display = 'flex';
  
  const toast = document.getElementById('mainLoadingToast');
  if (toast) toast.classList.remove('show');
  
  const navFilters = document.getElementById('nav-filters');
  if (navFilters) navFilters.style.display = 'flex';
}

// ==========================================
// UI HELPERS
// ==========================================
function updateStatus(src, state, detail) {
  const dot  = document.getElementById('status' + cap(src));
  const text = document.getElementById('status' + cap(src) + 'Text');
  if (!dot || !text) return;

  dot.className = 'status-dot ' + state;
  const labels = { maestro: 'MAESTRO', mesas: 'MESAS', ventas: 'AVANCE', historicos: 'HISTÓRICOS' };
  const icons  = { pending: '', loading: '⏳', loaded: '✓', error: '✗' };
  text.textContent = (labels[src] || src) + ' ' + (icons[state] || '') + (detail ? ' · ' + detail : '');
}

function cap(s) { return s.charAt(0).toUpperCase() + s.slice(1); }

function showLoading(msg) {
  document.getElementById('loadingText').textContent = msg || 'Procesando...';
  document.getElementById('loadingOverlay').classList.add('active');
}

function hideLoading() { document.getElementById('loadingOverlay').classList.remove('active'); }

let _toastTimer;
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), 3800);
}

// ==========================================
// MONTH CHANGE HANDLER
// ==========================================
monthSelect.addEventListener('change', async () => {
  // Reset ventas data to re-fetch for the selected month
  ventasData = null;
  document.getElementById('tableWrap').style.display = 'none';
  document.getElementById('emptyState').style.display = 'flex';
  
  const toast = document.getElementById('mainLoadingToast');
  if (toast) toast.classList.add('show');
  const navFilters = document.getElementById('nav-filters');
  if (navFilters) navFilters.style.display = 'none';

  updateStatus('ventas', 'pending');
  
  await loadAvance(getSelectedMonth());
});

// ==========================================
// TABS & FILTERING (Premium Navigation)
// ==========================================
document.querySelectorAll('.nav-btn, .dropdown-menu a').forEach(btn => {
  btn.addEventListener('click', (e) => {
    const target = e.currentTarget;
    if (target.tagName === 'A') e.preventDefault();
    
    // Ignore dropdown toggle buttons that have no data-type
    const dType = target.getAttribute('data-type');
    const dKey = target.getAttribute('data-key');
    if (!dType || !dKey) return;
    
    document.querySelectorAll('.nav-btn, .dropdown-menu a').forEach(b => b.classList.remove('active'));
    target.classList.add('active');
    
    // Also highlight the parent dropdown button
    const parentDropdown = target.closest('.dropdown');
    if (parentDropdown) {
      const mainBtn = parentDropdown.querySelector('.nav-btn');
      if (mainBtn) mainBtn.classList.add('active');
    }
    
    currentTabType = dType;
    currentTabKey = dKey;
    
    tryRender();
  });
});

// ==========================================
// REFRESH MANUAL  (fuerza datos frescos, ignora caché)
// ==========================================
async function refreshAll() {
  const btn = document.getElementById('btnRefresh');
  if (btn) {
    btn.disabled = true;
    btn.classList.add('spinning');
  }

  // Reset de estado para que tryRender() no pinte con datos viejos mezclados
  maestroData = null;
  ventasData = null;
  mesasData = null;
  historicosData = null;
  document.getElementById('tableWrap').style.display = 'none';
  document.getElementById('emptyState').style.display = 'flex';
  
  const toast = document.getElementById('mainLoadingToast');
  if (toast) toast.classList.add('show');
  const navFilters = document.getElementById('nav-filters');
  if (navFilters) navFilters.style.display = 'none';

  updateStatus('maestro', 'pending');
  updateStatus('mesas', 'pending');
  updateStatus('ventas', 'pending');
  updateStatus('historicos', 'pending');

  try {
    // Mesas primero (loadAvance depende de mesasData), luego maestro+avance en paralelo
    await loadMesas();
    await Promise.all([
      loadMaestro(),          // maestro de clientes en Supabase (siempre en vivo)
      loadAvance(),           // ya trae datos en vivo (sin caché) desde el Planificador
      loadHistoricos(true)    // forceRefresh=true → saltea el caché de 2hs del GAS
    ]);
    showToast('✅ Datos actualizados al instante');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.classList.remove('spinning');
    }
  }
}

// ==========================================
// INIT
// ==========================================
document.addEventListener('DOMContentLoaded', async () => {
  populateMonthSelector();
  
  const toast = document.getElementById('mainLoadingToast');
  if (toast) toast.classList.add('show');
  const navFilters = document.getElementById('nav-filters');
  if (navFilters) navFilters.style.display = 'none';
  
  // PING INICIAL: despertar el GAS de históricos mientras cargamos las mesas.
  // Es un GET liviano que devuelve {pong:true} y fuerza el cold start.
  // No bloquea el flujo principal.
  if (MAESTRO_SCRIPT_URL !== 'PEGAR_AQUI_LA_URL_DEL_SCRIPT') {
    fetch(MAESTRO_SCRIPT_URL + '?action=ping&_t=' + Date.now()).catch(() => {});
  }
  
  // Carga secuencial correcta: mesas primero (loadAvance depende de mesasData),
  // luego maestro, avance e históricos en paralelo.
  await loadMesas();
  await Promise.all([loadMaestro(), loadAvance(), loadHistoricos()]);

  const btn = document.getElementById('btnRefresh');
  if (btn) btn.addEventListener('click', refreshAll);

  const btnCopy = document.getElementById('btn-copy-img');
  if (btnCopy) {
    btnCopy.addEventListener('click', async () => {
      const orig = btnCopy.innerHTML;
      btnCopy.innerHTML = '⏳ Capturando...';
      btnCopy.disabled = true;
      try {
        const toolbar = document.querySelector('.hdr');
        let toolbarWasVisible = false;
        if (toolbar) {
          toolbarWasVisible = toolbar.style.display !== 'none';
          toolbar.style.display = 'none';
        }
        await new Promise(r => setTimeout(r, 80));

        const captureEl = document.querySelector('.table-wrap');
        const origOverflow = captureEl.style.overflow;
        const origMaxHeight = captureEl.style.maxHeight;
        captureEl.style.overflow = 'visible';
        captureEl.style.maxHeight = 'none';

        const canvas = await html2canvas(captureEl, {
          backgroundColor: null,
          scale: 2,
          logging: false,
          useCORS: true
        });

        captureEl.style.overflow = origOverflow;
        captureEl.style.maxHeight = origMaxHeight;

        if (toolbar && toolbarWasVisible) {
          toolbar.style.display = '';
        }

        canvas.toBlob(async (blob) => {
          try {
            const dateStr = new Date().toLocaleDateString('es-AR');
            const timeStr = new Date().toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit' });
            const titleText = `COBERTURA CVZA · ${dateStr} · ${timeStr}`;
            const textBlob = new Blob([titleText], { type: 'text/plain' });
            
            await navigator.clipboard.write([
              new ClipboardItem({
                [blob.type]: blob,
                'text/plain': textBlob
              })
            ]);
            btnCopy.innerHTML = '<i class="fa-solid fa-check"></i> ¡Copiado!';
          } catch (err) {
            const link = document.createElement('a');
            link.download = `Cobertura_CVZA.png`;
            link.href = canvas.toDataURL();
            link.click();
            btnCopy.innerHTML = '<i class="fa-solid fa-download"></i> ¡Descargado!';
          }
          
          setTimeout(() => {
            btnCopy.innerHTML = orig;
            btnCopy.disabled = false;
          }, 2000);
        }, "image/png");
      } catch (e) {
        console.error(e);
        btnCopy.innerHTML = '<i class="fa-solid fa-xmark"></i> Error';
        setTimeout(() => {
          btnCopy.innerHTML = orig;
          btnCopy.disabled = false;
        }, 2000);
      }
    });
  }
});
