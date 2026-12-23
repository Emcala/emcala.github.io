// ==========================================
// COBERTURA CVZA - App Logic
// Regla: todo se cruza por CÓDIGO DE RUTA (vendedor) y NÚMERO DE CLIENTE.
// El nombre del promotor se usa solo para mostrarlo.
// ==========================================

// === FUENTES ===
// Mesas (supervisor -> promotores y su código): GAS de auth.
// Avance del mes (CCC por segmento/marca y clientes con compra): GAS del Planificador.
// Cartera, CCC MA / MMAA, CNC U3M y recuperados: Supabase, RPC cobertura_historico(mes).
const MESAS_AUTH_URL = 'https://script.google.com/macros/s/AKfycbwQ_cArrrXQ8Z1e07cpTYm62TfLkMo0vbrmWRMrWcP7XUfNeE7gqLz81aSmPQfc7tm82g/exec';
const PLANIFICADOR_URL = 'https://script.google.com/macros/s/AKfycbzePqSmRPZhZJ9LPg6dWr50lf_uGvX8Tt09hbwqKiYJVOa8jt85lyGKRReZ-c_OxMcAcg/exec';

// === STATE ===
let mesasData = null;  // [ { supervisor, promotor, codigo } ]
let ventasData = null;  // { codigo: { c, n, segmentos, marcas, idsC:Set|null, idsN:Set|null, nuevosIds:Set } }
let histData = null;  // respuesta de cobertura_historico(mes)

let currentTabType = 'total'; // 'total' | 'nabs' | 'segmento' | 'marca'
let currentTabKey = 'total';

const MONTH_NAMES = [
  'Enero','Febrero','Marzo','Abril','Mayo','Junio',
  'Julio','Agosto','Septiembre','Octubre','Noviembre','Diciembre'
];

const cod = v => (v === null || v === undefined) ? '' : String(v).trim();
const fmt = n => (n === null || n === undefined) ? '' : Number(n).toLocaleString('es-AR');
const nombreMes = ym => { const p = ym.split('-'); return MONTH_NAMES[parseInt(p[1], 10) - 1] + ' ' + p[0]; };

// ==========================================
// FETCH CON REINTENTOS (Apps Script a veces devuelve HTML en cold start)
// ==========================================
async function fetchJsonRetry(url, options, maxRetries = 4) {
  let lastError = null;
  for (let attempt = 0; attempt < maxRetries; attempt++) {
    try {
      const r = await fetch(url, options);
      if (!r.ok) throw new Error('HTTP ' + r.status);
      const text = await r.text();
      if (text.trim().startsWith('<')) throw new Error('Respuesta HTML (redirect fallido)');
      try {
        return JSON.parse(text);
      } catch (parseErr) {
        throw new Error('Respuesta no-JSON: ' + text.substring(0, 100));
      }
    } catch (e) {
      lastError = e;
      if (attempt === maxRetries - 1) throw e;
      await new Promise(res => setTimeout(res, 2000 * (attempt + 1) + Math.random() * 1000));
    }
  }
  throw lastError;
}

// ==========================================
// MONTH SELECTOR
// ==========================================
const monthSelect = document.getElementById('monthSelect');

// Mes comercial actual: el mes al que pertenece la entrega de la venta de hoy.
function getCommercialMonthNow() {
  return getCommercialMonth(emcalaHoy());
}

function populateMonthSelector() {
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth();
  const commercialMonth = getCommercialMonthNow();

  monthSelect.innerHTML = '';
  for (let i = 6; i >= 0; i--) {
    let m = currentMonth - i;
    let y = currentYear;
    if (m < 0) { m += 12; y--; }
    const opt = document.createElement('option');
    opt.value = `${y}-${String(m + 1).padStart(2, '0')}`;
    opt.textContent = `${MONTH_NAMES[m]} ${y}`;
    monthSelect.appendChild(opt);
  }

  // Si el mes comercial está adelantado respecto al calendario (ej: 31-ago -> septiembre), agregarlo.
  const calendarMonth = `${currentYear}-${String(currentMonth + 1).padStart(2, '0')}`;
  if (commercialMonth > calendarMonth) {
    const opt = document.createElement('option');
    opt.value = commercialMonth;
    opt.textContent = nombreMes(commercialMonth);
    monthSelect.appendChild(opt);
  }
  monthSelect.value = commercialMonth;
}

function getSelectedMonth() {
  return monthSelect.value; // "YYYY-MM"
}

// ==========================================
// CARGAS
// ==========================================

// Mesas: supervisor -> promotores, con el código de ruta de cada uno.
async function loadMesas() {
  const data = await fetchJsonRetry(MESAS_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain;charset=utf-8' },
    body: JSON.stringify({ action: 'getMesas' })
  });
  if (!data.ok || !data.mesas) throw new Error('Formato inválido de Mesas');

  const lista = [];
  const sinCodigo = [];
  for (const spv in data.mesas) {
    for (const prom of data.mesas[spv]) {
      const codigo = cod(data.codigos && data.codigos[prom]);
      if (!codigo) sinCodigo.push(prom);
      lista.push({ supervisor: spv, promotor: prom, codigo });
    }
  }
  if (sinCodigo.length) {
    console.warn('Promotores sin código de ruta en Mesas:', sinCodigo);
    showToast('⚠️ Sin código de ruta en Mesas: ' + sinCodigo.join(', '));
  }
  mesasData = lista;
}

// Supabase: cartera del mes, CCC MA / MMAA, CNC U3M y recuperados, por ruta.
async function loadHistorico(cMonth) {
  const res = await EmcalaAuth.sbRest('rpc/cobertura_historico', { method: 'POST', body: { p_mes: cMonth } });
  const data = await res.json();
  if (!data || !data.rutas) throw new Error((data && data.message) || 'Respuesta inválida de cobertura_historico');
  if (data.mes !== getSelectedMonth()) return; // el usuario ya cambió de mes
  histData = data;
}

// Planificador: avance del mes por ruta. Trae los clientes con compra (cerveza y NABS)
// mientras el mes está en la hoja KPIs; para meses viejos devuelve solo el CCC del Excel.
async function loadAvance(cMonth) {
  const url = await EmcalaAuth.conToken(`${PLANIFICADOR_URL}?req=cobertura&cMonth=${cMonth}&_t=${Date.now()}`);
  const result = await fetchJsonRetry(url);
  if (EmcalaAuth.sesionRechazada(result, 'Acceso no autorizado')) throw new Error('Sesión rechazada');
  if (result.status !== 'success') throw new Error(result.message || 'Error del Planificador');
  if (cMonth !== getSelectedMonth()) return;

  const esHoy = cMonth === getCommercialMonthNow();
  const out = {};
  for (const k in (result.promotores || {})) {
    const p = result.promotores[k];
    const conIds = Array.isArray(p.clientIds) && p.clientIds.length > 0;
    const nuevosIds = new Set();
    if (esHoy && p.nuevos !== undefined && p.nuevos !== null && p.nuevos !== '') {
      String(p.nuevos).split(',').forEach(x => { const id = cod(x); if (id) nuevosIds.add(id); });
    }
    out[cod(k)] = {
      c: p.ccc || 0,
      n: p.cccNabs || 0,
      segmentos: p.segmentos || {},
      marcas: p.marcas || {},
      idsC: conIds ? new Set(p.clientIds.map(cod)) : null,
      idsN: Array.isArray(p.clientIdsNabs) && p.clientIdsNabs.length ? new Set(p.clientIdsNabs.map(cod)) : (conIds ? new Set() : null),
      nuevosIds
    };
  }
  ventasData = out;
}

// Carga todo lo que depende del mes, en paralelo con las Mesas si hace falta, y pinta una sola vez.
let cargaId = 0;
async function cargar({ conMesas }) {
  const id = ++cargaId;
  const cMonth = getSelectedMonth();
  setCargando(true);
  histData = null;
  ventasData = null;
  idsSegMarca = null;

  const tareas = [
    conMesas ? loadMesas() : Promise.resolve(),
    loadHistorico(cMonth),
    loadAvance(cMonth)
  ];
  const nombres = ['Mesas', 'Supabase (cartera e histórico)', 'Avance del Planificador'];
  const r = await Promise.allSettled(tareas);
  if (id !== cargaId) return; // llegó una carga más nueva

  const errores = [];
  r.forEach((x, i) => { if (x.status === 'rejected') { console.error(nombres[i], x.reason); errores.push(nombres[i]); } });
  if (errores.length) showToast('❌ Error al cargar: ' + errores.join(', '));

  setCargando(false);
  render();
}

// ==========================================
// DÍAS HÁBILES RESTANTES (0 en meses cerrados)
// ==========================================
function calcDiasRestantes() {
  const cMonth = getSelectedMonth();
  const commercialMonth = getCommercialMonthNow();
  if (cMonth < commercialMonth) return 0;

  // El fin es el último día de PLANIFICACIÓN del mes comercial (la venta del último
  // día calendario se entrega el mes siguiente). Misma regla que el Planificador.
  const ancla = (cMonth === commercialMonth) ? emcalaHoy() : `${cMonth}-01`;
  const commInfo = getCommercialMonthAndStart(ancla);
  const ultimoDia = new Date(commInfo.last + 'T00:00:00');
  // Hoy cuenta: la venta de hoy se entrega mañana y sigue siendo de este mes.
  const desde = (cMonth === commercialMonth) ? new Date() : new Date(commInfo.start + 'T00:00:00');

  if (ultimoDia < desde) return 0;
  return contarDiasHabiles(desde, ultimoDia).peso;
}

function avanceStyle(pct) {
  if (pct < 50) return '#ef4444';
  if (pct < 90) return '#f59e0b';
  return '#107c41';
}

// ==========================================
// DATOS POR RUTA
// ==========================================

// Clientes con compra en el mes, de todas las rutas (un cliente cuenta como
// recuperado aunque la compra haya entrado por otra ruta).
function compradoresDelMes(un) {
  if (!ventasData) return null;
  const todos = new Set();
  let hayIds = false;
  for (const k in ventasData) {
    const ids = un === 'c' ? ventasData[k].idsC : ventasData[k].idsN;
    if (ids) { hayIds = true; ids.forEach(x => todos.add(x)); }
  }
  return hayIds ? todos : null;
}

function filaRuta(codigo, ctx) {
  const un = currentTabType === 'nabs' ? 'n' : 'c';
  const esUnidad = currentTabType === 'total' || currentTabType === 'nabs';
  const h = (histData && histData.rutas[codigo]) || null;
  const v = (ventasData && ventasData[codigo]) || null;

  const cartera = h ? (h.cartera[un] || 0) : 0;

  // CCC del mes: la venta del Planificador si trae el detalle de clientes;
  // si no (mes viejo), la base anual; y si tampoco está, el número del Planificador.
  let ccc = 0;
  if (currentTabType === 'segmento') ccc = (v && v.segmentos[currentTabKey]) || 0;
  else if (currentTabType === 'marca') ccc = (v && v.marcas[currentTabKey]) || 0;
  else if (v && v.idsC) ccc = v[un];
  else if (h && h.ccc) ccc = h.ccc[un] || 0;
  else if (v) ccc = v[un];

  const cnc = Math.max(cartera - ccc, 0);
  const avance = cartera > 0 ? (ccc / cartera * 100) : 0;

  let ma = null, mmaa = null, cncU3m = null, recup = null;
  if (esUnidad && h) {
    ma = h.ma[un] || 0;
    mmaa = h.mmaa[un] || 0;
    if (ctx.u3mOk) {
      const ids = h.cnc_ids[un] || [];
      cncU3m = ids.length;
      const compraron = un === 'c' ? ctx.compC : ctx.compN;
      if (compraron) recup = ids.reduce((s, id) => s + (compraron.has(cod(id)) ? 1 : 0), 0);
      else if (h.recup) recup = h.recup[un] || 0;
    }
  }

  return { cartera, ccc, cnc, avance, ma, mmaa, cncU3m, recup, nuevosIds: (v && v.nuevosIds) || new Set() };
}

// ==========================================
// RENDER
// ==========================================
function celdaAvance(pct) {
  return `<td class="progress-cell"><span>${pct.toFixed(2)}%</span><div class="progress-bar-bg"><div class="progress-bar-fill" style="width:${Math.min(pct, 100)}%; background:${avanceStyle(pct)};"></div></div></td>`;
}

function celdas(nombre, t, dias, marcar) {
  const media = dias > 0 ? Math.round(t.cnc / dias) : t.cnc;
  const okMA = marcar && t.ma > 0 && t.ccc >= t.ma ? ' class="achieved"' : '';
  const okAA = marcar && t.mmaa > 0 && t.ccc >= t.mmaa ? ' class="achieved"' : '';
  return `<td class="name-col">${nombre}</td>` +
    `<td>${fmt(t.cartera)}</td>` +
    `<td>${fmt(t.ccc)}</td>` +
    `<td>${fmt(t.cnc)}</td>` +
    celdaAvance(t.avance) +
    `<td${okMA}>${t.ma ? fmt(t.ma) : ''}</td>` +
    `<td${okAA}>${t.mmaa ? fmt(t.mmaa) : ''}</td>` +
    `<td>${t.cncU3m === null ? '' : fmt(t.cncU3m)}</td>` +
    `<td>${t.recup === null ? '' : fmt(t.recup)}</td>` +
    `<td class="col-nuevos">${t.nuevos || ''}</td>` +
    `<td>${fmt(media)}</td>`;
}

function nuevoTotal() {
  return { cartera: 0, ccc: 0, cnc: 0, ma: null, mmaa: null, cncU3m: null, recup: null, nuevosSet: new Set() };
}
function sumar(tot, r) {
  tot.cartera += r.cartera; tot.ccc += r.ccc; tot.cnc += r.cnc;
  ['ma', 'mmaa', 'cncU3m', 'recup'].forEach(k => { if (r[k] !== null) tot[k] = (tot[k] || 0) + r[k]; });
  r.nuevosIds.forEach(id => tot.nuevosSet.add(id));
}
function cerrar(tot) {
  tot.avance = tot.cartera > 0 ? (tot.ccc / tot.cartera * 100) : 0;
  tot.nuevos = tot.nuevosSet.size;
  return tot;
}

function mostrarInfo(dias, cMonth) {
  const el = document.getElementById('diasInfo');
  el.style.display = 'block';
  let html = dias > 0
    ? `Días hábiles restantes del mes: <strong>${dias}</strong>`
    : `Cierre de <strong>${nombreMes(cMonth)}</strong> (mes cerrado)`;

  const avisos = [];
  if (histData && histData.meses_faltantes && histData.meses_faltantes.length) {
    avisos.push(`Falta cargar en la base anual: <strong>${histData.meses_faltantes.map(nombreMes).join(', ')}</strong>. ` +
      `CNC U3M y recuperados no se calculan hasta que se cargue.`);
  }
  if (!histData) avisos.push('No se pudo leer la cartera y el histórico de Supabase.');
  if (avisos.length) html += `<div class="aviso">⚠️ ${avisos.join('<br>')}</div>`;
  el.innerHTML = html;
}

// Clientes que compraron cada segmento y marca en el mes, con cualquier ruta. Se pide al Planificador
// recién al abrir la ventana con un segmento o marca elegido, y se guarda hasta la próxima carga.
let idsSegMarca = null; // { mes, promesa }
function compradoresSegMarca(key) {
  const mes = getSelectedMonth();
  if (!idsSegMarca || idsSegMarca.mes !== mes) {
    const promesa = (async () => {
      const url = await EmcalaAuth.conToken(`${PLANIFICADOR_URL}?req=cobertura_ids&cMonth=${mes}&_t=${Date.now()}`);
      const j = await fetchJsonRetry(url);
      if (EmcalaAuth.sesionRechazada(j, 'Acceso no autorizado')) throw new Error('sesión rechazada');
      if (j.status === 'error') throw new Error(j.message || 'error del Planificador');
      if (!j.compradores) throw new Error('falta publicar la consulta cobertura_ids en el Apps Script del Planificador');
      return j;
    })();
    const pedido = { mes, promesa };
    idsSegMarca = pedido;
    promesa.catch(() => { if (idsSegMarca === pedido) idsSegMarca = null; }); // si falla, se vuelve a pedir
  }
  return idsSegMarca.promesa.then(j => {
    if (!j.filas || !j.compradores[key]) throw new Error(`no hay detalle de clientes para ${nombreMes(mes)}`);
    return new Set(j.compradores[key].map(cod));
  });
}

// Datos de la ventana de clientes sin compra según el filtro elegido, y el CNC de la tabla para compararlo
function ctxVentana(t) {
  const un = currentTabType === 'nabs' ? 'n' : 'c';
  const filtro = currentTabType === 'segmento' || currentTabType === 'marca';
  const key = currentTabKey;
  const link = filtro && document.querySelector(`[data-type="${currentTabType}"][data-key="${key}"]`);
  return {
    un,
    producto: filtro ? link.textContent.trim() : (un === 'n' ? 'NABS' : 'Cerveza'),
    // Sin detalle por cliente (mes viejo) devuelve null y la ventana usa la base anual; en segmentos y marcas no hay base
    buscarCompradores: filtro ? () => compradoresSegMarca(key) : async () => compradoresDelMes(un),
    cncTabla: t.cnc
  };
}

function render() {
  if (!mesasData) return;

  const cMonth = getSelectedMonth();
  const dias = calcDiasRestantes();
  mostrarInfo(dias, cMonth);

  const ctx = {
    u3mOk: !!(histData && (!histData.meses_faltantes || histData.meses_faltantes.length === 0)),
    compC: compradoresDelMes('c'),
    compN: compradoresDelMes('n')
  };

  // Agrupar por supervisor, en el orden de Mesas
  const spvOrder = [];
  const spvMap = {};
  for (const m of mesasData) {
    if (!spvMap[m.supervisor]) { spvMap[m.supervisor] = []; spvOrder.push(m.supervisor); }
    spvMap[m.supervisor].push(m);
  }

  const frag = document.createDocumentFragment();
  const jdv = nuevoTotal();

  for (const spv of spvOrder) {
    const sup = nuevoTotal();
    const filas = spvMap[spv].map(m => {
      const r = filaRuta(m.codigo, ctx);
      sumar(sup, r);
      r.nuevos = r.nuevosIds.size;
      return { m, r };
    });
    filas.sort((a, b) => String(a.m.promotor).localeCompare(String(b.m.promotor), 'es', { sensitivity: 'base' }));
    sumar(jdv, { ...sup, nuevosIds: sup.nuevosSet });

    const sRow = document.createElement('tr');
    sRow.className = 'sdv-row';
    sRow.style.cursor = 'pointer';
    sRow.title = 'Ver clientes sin compra de toda la mesa';
    sRow.innerHTML = celdas(`<button type="button" class="flecha" aria-expanded="false" aria-label="Ver promotores" title="Ver promotores"><i class="fa-solid fa-chevron-right"></i></button>${spv}`, cerrar(sup), dias, false);
    frag.appendChild(sRow);

    const promRows = filas.map(({ m, r }) => {
      const tr = document.createElement('tr');
      tr.className = 'prom-row';
      tr.style.display = 'none';
      const etiqueta = m.codigo ? m.promotor : `${m.promotor} <small>(sin código)</small>`;
      tr.innerHTML = celdas(etiqueta, r, dias, true);
      if (m.codigo) {
        tr.title = 'Ver clientes sin compra';
        tr.style.cursor = 'pointer';
        tr.onclick = () => SinCompra.abrir({
          rutas: [{ codigo: m.codigo, promotor: m.promotor }],
          nombre: m.promotor,
          ...ctxVentana(r)
        });
      }
      frag.appendChild(tr);
      return tr;
    });
    // La flechita abre y cierra los promotores; el resto de la fila abre los clientes sin compra de la mesa
    const flecha = sRow.querySelector('.flecha');
    flecha.onclick = e => {
      e.stopPropagation();
      const abrir = flecha.getAttribute('aria-expanded') !== 'true';
      flecha.setAttribute('aria-expanded', abrir);
      promRows.forEach(tr => { tr.style.display = abrir ? '' : 'none'; });
    };
    sRow.onclick = () => SinCompra.abrir({
      rutas: spvMap[spv].filter(m => m.codigo).map(m => ({ codigo: m.codigo, promotor: m.promotor })),
      nombre: spv,
      grupo: true,
      ...ctxVentana(sup)
    });
  }

  const jRow = document.createElement('tr');
  jRow.className = 'grand-row';
  jRow.innerHTML = celdas('JDV', cerrar(jdv), dias, false);
  frag.appendChild(jRow);

  const tbody = document.getElementById('tableBody');
  tbody.innerHTML = '';
  tbody.appendChild(frag);

  document.getElementById('emptyState').style.display = 'none';
  document.getElementById('tableWrap').style.display = 'flex';
  const navFilters = document.getElementById('nav-filters');
  if (navFilters) navFilters.style.display = 'flex';
}

// ==========================================
// UI HELPERS
// ==========================================
function setCargando(si) {
  const toast = document.getElementById('mainLoadingToast');
  if (toast) toast.classList.toggle('show', si);
  const btn = document.getElementById('btnRefresh');
  if (btn) { btn.disabled = si; btn.classList.toggle('spinning', si); }
}

let _toastTimer;
function showToast(msg) {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(_toastTimer);
  _toastTimer = setTimeout(() => t.classList.remove('show'), 3800);
}

// ==========================================
// EVENTOS
// ==========================================
monthSelect.addEventListener('change', () => cargar({ conMesas: !mesasData }));

document.querySelectorAll('.nav-btn, .dropdown-menu a').forEach(btn => {
  btn.addEventListener('click', (e) => {
    const target = e.currentTarget;
    if (target.tagName === 'A') e.preventDefault();
    const dType = target.getAttribute('data-type');
    const dKey = target.getAttribute('data-key');
    if (!dType || !dKey) return; // botón que solo abre un menú

    document.querySelectorAll('.nav-btn, .dropdown-menu a').forEach(b => b.classList.remove('active'));
    target.classList.add('active');
    const parentDropdown = target.closest('.dropdown');
    if (parentDropdown) {
      const mainBtn = parentDropdown.querySelector('.nav-btn');
      if (mainBtn) mainBtn.classList.add('active');
    }
    currentTabType = dType;
    currentTabKey = dKey;
    render();
  });
});

// ==========================================
// INIT
// ==========================================
document.addEventListener('DOMContentLoaded', () => {
  populateMonthSelector();
  const navFilters = document.getElementById('nav-filters');
  if (navFilters) navFilters.style.display = 'none';

  cargar({ conMesas: true });

  const btn = document.getElementById('btnRefresh');
  if (btn) btn.addEventListener('click', () => cargar({ conMesas: true }));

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
