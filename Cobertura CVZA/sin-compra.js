// ==========================================
// COBERTURA CVZA - Clientes sin compra (click en un promotor)
// Misma ventana que INCENTIVOS: filtros por columna, foto y Excel.
// En la solapa NABS lista los no compradores de NABS; en el resto, los de cerveza.
// Usa de app.js: getSelectedMonth, nombreMes, cod, fmt, compradoresDelMes, showToast.
// ==========================================
const SinCompra = (() => {
  const norm = s => String(s ?? '').trim().toUpperCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ');
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));

  // Orden: primer día de visita y después razón social; sin día, al final
  const DIAS_SEMANA = ['LUN', 'MAR', 'MIE', 'JUE', 'VIE', 'SAB', 'DOM'];
  function ordenDia(dias) {
    const pos = norm(dias).split(',').map(d => DIAS_SEMANA.indexOf(d.trim().slice(0, 3))).filter(i => i >= 0);
    return pos.length ? Math.min(...pos) : 99;
  }
  const direccion = c => [c.domicilio, c.localidad].map(x => String(x || '').trim()).filter(Boolean).join(', ');

  // vals = valores para filtrar: un cliente con "LUN,JUE" entra por LUN y por JUE
  const COLS = [
    {label: 'Código', vals: c => [cod(c.cliente)]},
    {label: 'Razón social', vals: c => [String(c.razon || '').trim()]},
    {label: 'Dirección', vals: c => [direccion(c)]},
    {label: 'Día de visita', vals: c => { const d = norm(c.dias).split(',').map(x => x.trim()).filter(Boolean); return d.length ? d : ['']; }}
  ];
  const COL_DIA = 3;

  // filtros: Map índice de columna -> Set de valores elegidos. salvo = columna que no se aplica
  const pasa = (c, filtros, salvo) =>
    [...filtros].every(([i, el]) => i === salvo || COLS[i].vals(c).some(v => el.has(v)));
  const textoFiltros = filtros => [...filtros].sort((a, b) => a[0] - b[0]).map(([i, el]) =>
    `${COLS[i].label}: ${el.size > 3 ? el.size + ' elegidos' : [...el].map(v => v || '(vacío)').join(', ')}`).join(' · ');
  const titulo = l => `No compradores de ${l.unidad}: ${fmt(l.sin.length)} de ${fmt(l.total)}` +
    (l.ver.length < l.sin.length ? ` · filtrados: ${fmt(l.ver.length)}` : '');

  function opciones(l, filtros, col) {
    const set = new Set();
    for (const c of l.sin) if (pasa(c, filtros, col)) COLS[col].vals(c).forEach(v => set.add(v));
    return [...set].sort((a, b) => (a === '') - (b === '') ||
      (col === COL_DIA ? ordenDia(a) - ordenDia(b) : 0) || a.localeCompare(b, 'es', {numeric: true, sensitivity: 'base'}));
  }

  // Cartera de la ruta (misma regla que la columna Cartera) y quiénes no compraron en el mes.
  // Compradores: los del Planificador, con cualquier vendedor; si el mes ya no tiene ese detalle, la base anual.
  async function cargarLista(codigo, un, mes, compradores) {
    const res = await EmcalaAuth.sbRest('rpc/cobertura_clientes_ruta', { method: 'POST', body: { p_mes: mes, p_ruta: codigo, p_un: un === 'n' ? 'N' : 'C' } });
    const clientes = await res.json();
    if (!Array.isArray(clientes)) throw new Error('respuesta inválida de Supabase');
    if (!compradores && clientes.some(c => c.compro === null)) {
      throw new Error(`no hay detalle de compras por cliente para ${nombreMes(mes)}`);
    }
    const compro = c => compradores ? compradores.has(cod(c.cliente)) : c.compro;
    const sin = clientes.filter(c => !compro(c)).sort((a, b) => ordenDia(a.dias) - ordenDia(b.dias) ||
      String(a.razon || '').localeCompare(String(b.razon || ''), 'es', {sensitivity: 'base'}));
    return { unidad: un === 'n' ? 'NABS' : 'CERVEZA', total: clientes.length, sin, ver: sin };
  }

  // filtros: solo en la ventana, agrega el botón de filtro en cada encabezado (la foto va sin botones)
  function tabla(clientes, filtros) {
    return '<table><thead><tr>' + COLS.map((c, i) => !filtros ? `<th>${c.label}</th>`
      : `<th class="sc-th${filtros.has(i) ? ' activo' : ''}"><button type="button" data-col="${i}" title="Filtrar por ${c.label.toLowerCase()}">${c.label}<i>▼</i></button></th>`).join('') +
      '</tr></thead><tbody>' + (clientes.length ? '' : '<tr><td colspan="4">Ningún cliente con ese filtro.</td></tr>') +
      clientes.map(c => `<tr><td class="fijo">${esc(c.cliente)}</td><td>${esc(c.razon)}</td><td>${esc(direccion(c))}</td>` +
        `<td class="fijo">${esc(String(c.dias || '').trim() || '—')}</td></tr>`).join('') + '</tbody></table>';
  }

  function cerrarFiltro() { const p = document.querySelector('.sc-pop'); if (p) p.remove(); }
  function cerrar() {
    const v = document.getElementById('sinCompra');
    if (v) v.remove();
    document.removeEventListener('keydown', alEscape);
  }
  function alEscape(e) {
    if (e.key !== 'Escape') return;
    if (document.querySelector('.sc-pop')) cerrarFiltro(); else cerrar();
  }

  // Menú de filtro de una columna: buscador, casillas y Aceptar, como el de Excel
  function abrirFiltro(btn, l, filtros, alCambiar) {
    const col = Number(btn.dataset.col);
    const ops = opciones(l, filtros, col), elegidos = filtros.get(col);
    const p = document.createElement('div');
    p.className = 'sc-pop';
    p.innerHTML = `<input type="search" placeholder="Buscar…" aria-label="Buscar en ${COLS[col].label}">
      <div class="sc-ops"><label><input type="checkbox" data-todo> (Seleccionar todo)</label>` +
      ops.map((v, i) => `<label class="op"><input type="checkbox" data-i="${i}"${!elegidos || elegidos.has(v) ? ' checked' : ''}> <span>${esc(v || '(vacío)')}</span></label>`).join('') +
      `</div><div class="sc-pie"><button type="button" class="borrar"${elegidos ? '' : ' disabled'}>Borrar filtro</button><button type="button" class="ok">Aceptar</button></div>`;
    document.getElementById('sinCompra').appendChild(p);
    const q = btn.getBoundingClientRect();
    p.style.left = Math.max(8, Math.min(q.left, innerWidth - p.offsetWidth - 8)) + 'px';
    p.style.top = Math.max(8, Math.min(q.bottom + 2, innerHeight - p.offsetHeight - 8)) + 'px';

    const busca = p.querySelector('input[type=search]'), todo = p.querySelector('[data-todo]'), ok = p.querySelector('.ok');
    const visibles = () => [...p.querySelectorAll('.op:not([hidden]) input')];
    const estado = () => {
      const vis = visibles(), n = vis.filter(x => x.checked).length;
      todo.checked = n > 0 && n === vis.length;
      todo.indeterminate = n > 0 && n < vis.length;
      ok.disabled = n === 0;
    };
    busca.oninput = () => {
      const t = norm(busca.value);
      p.querySelectorAll('.op').forEach(o => {
        o.hidden = !norm(o.textContent).includes(t);
        if (t) o.querySelector('input').checked = !o.hidden; // al buscar quedan marcados los que coinciden
      });
      estado();
    };
    p.querySelector('.sc-ops').onchange = e => {
      if (e.target === todo) visibles().forEach(x => { x.checked = todo.checked; });
      estado();
    };
    ok.onclick = () => {
      const marcados = visibles().filter(x => x.checked).map(x => ops[x.dataset.i]);
      if (marcados.length === ops.length) filtros.delete(col); else filtros.set(col, new Set(marcados));
      cerrarFiltro();
      alCambiar();
    };
    p.querySelector('.borrar').onclick = () => { filtros.delete(col); cerrarFiltro(); alCambiar(); };
    busca.onkeydown = e => { if (e.key === 'Enter' && !ok.disabled) ok.click(); };
    estado();
  }

  // Ejecuta la acción de un botón mostrando el progreso en el mismo botón
  async function conBoton(btn, texto, accion) {
    const orig = btn.textContent;
    btn.disabled = true;
    btn.textContent = texto;
    let final = orig;
    try { final = (await accion()) || orig; }
    catch (e) { console.error(e); final = '❌ No se pudo, probá de nuevo'; }
    btn.disabled = false;
    btn.textContent = final;
    if (final !== orig) setTimeout(() => { btn.textContent = orig; }, 4000);
  }

  // Foto de la lista completa (con los filtros puestos), en columnas si es larga para que se lea en WhatsApp
  async function copiarFoto(l, filtros, nombre, sub) {
    const lado = n => Math.max(740 * n, 200 + 25 * Math.ceil(l.ver.length / n));
    const nCols = [1, 2, 3, 4].reduce((mejor, n) => lado(n) < lado(mejor) ? n : mejor, 1);
    const porCol = Math.ceil(l.ver.length / nCols);
    let cols = '';
    for (let i = 0; i < l.ver.length; i += porCol) cols += tabla(l.ver.slice(i, i + porCol));
    const el = document.createElement('div');
    el.className = 'sc-foto';
    el.innerHTML = `<div class="sc-foto-cab">${esc(nombre)}<div>${esc(sub)}${filtros.size ? ' · ' + esc(textoFiltros(filtros)) : ''}</div></div>` +
      `<h3>${titulo(l)}</h3><div class="sc-cols">${cols || (l.sin.length ? 'Ningún cliente con ese filtro.' : 'Toda la cartera ya compró.')}</div>`;
    document.body.appendChild(el);
    // La imagen se pasa como promesa: así Safari (iPhone) también acepta copiarla
    const foto = html2canvas(el, {backgroundColor: '#ffffff', scale: 2})
      .then(canvas => new Promise((res, rej) => canvas.toBlob(b => b ? res(b) : rej(new Error('no se generó la imagen')), 'image/png')));
    try {
      try {
        if (typeof ClipboardItem === 'undefined' || !navigator.clipboard || !navigator.clipboard.write) throw new Error('este navegador no copia imágenes');
        await navigator.clipboard.write([new ClipboardItem({'image/png': foto})]);
        return '✅ ¡Foto copiada!';
      } catch (e) {
        const url = URL.createObjectURL(await foto);
        const a = document.createElement('a');
        a.href = url;
        a.download = `Sin compra ${l.unidad} - ${nombre}.png`;
        a.click();
        setTimeout(() => URL.revokeObjectURL(url), 10000);
        return '⬇️ Se descargó la foto';
      }
    } finally { el.remove(); }
  }

  // SheetJS se carga solo cuando se pide el Excel
  async function cargarSheetJS() {
    for (const url of ['https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js', 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js']) {
      if (typeof XLSX !== 'undefined') return;
      await new Promise(res => {
        const s = document.createElement('script');
        s.src = url; s.onload = res; s.onerror = res;
        document.head.appendChild(s);
      });
    }
    if (typeof XLSX === 'undefined') throw new Error('no se pudo cargar la librería de Excel');
  }

  async function descargarExcel(l, filtros, nombre, sub, mes) {
    await cargarSheetJS();
    const filas = [[nombre], [sub]];
    if (filtros.size) filas.push(['Filtro: ' + textoFiltros(filtros)]);
    filas.push([], [titulo(l)], COLS.map(c => c.label));
    for (const c of l.ver) {
      const id = cod(c.cliente);
      filas.push([/^\d+$/.test(id) ? Number(id) : id, String(c.razon || '').trim(), direccion(c), String(c.dias || '').trim()]);
    }
    const ws = XLSX.utils.aoa_to_sheet(filas);
    ws['!cols'] = [{wch: 10}, {wch: 40}, {wch: 50}, {wch: 16}];
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Sin compra');
    XLSX.writeFile(wb, `Sin compra ${l.unidad} - ${nombre} ${mes}.xlsx`);
  }

  // cncTabla: CNC que muestra la tabla para ese promotor (null si la solapa es de segmento o marca)
  async function abrir({ codigo, nombre, un, cncTabla }) {
    cerrar();
    const mes = getSelectedMonth();
    const compradores = compradoresDelMes(un);
    const sub = `Clientes sin compra de ${un === 'n' ? 'NABS' : 'cerveza'} · ${nombreMes(mes)}`;
    const v = document.createElement('div');
    v.id = 'sinCompra';
    v.className = 'sc-fondo';
    v.innerHTML = `<div class="sc-caja" role="dialog" aria-modal="true" aria-labelledby="scTitulo">
      <div class="sc-cab"><h2 id="scTitulo">${esc(nombre)}<small>${esc(sub)}</small></h2><button type="button" class="sc-acc sc-btn-foto" hidden>📷 Copiar foto</button><button type="button" class="sc-acc sc-btn-excel" hidden>📥 Descargar Excel</button><button type="button" class="sc-cerrar" aria-label="Cerrar">✕</button></div>
      <div class="sc-cuerpo"><div class="sc-msg">Cargando clientes…</div></div></div>`;
    document.body.appendChild(v);
    // Un click afuera cierra primero el menú de filtro y después la ventana
    v.onclick = e => {
      if (e.target.closest('.sc-pop, [data-col]')) return;
      if (v.querySelector('.sc-pop')) cerrarFiltro(); else if (e.target === v) cerrar();
    };
    v.querySelector('.sc-cerrar').onclick = cerrar;
    v.querySelector('.sc-cerrar').focus();
    document.addEventListener('keydown', alEscape);

    const cuerpo = v.querySelector('.sc-cuerpo');
    try {
      const l = await cargarLista(codigo, un, mes, compradores);
      if (!l.total) { cuerpo.innerHTML = `<div class="sc-msg">No hay clientes en la cartera del código ${esc(codigo)}.</div>`; return; }
      const filtros = new Map();
      let posFiltro = '';
      const nota = cncTabla !== null && cncTabla !== l.sin.length
        ? `<div class="sc-nota">La tabla muestra ${fmt(cncTabla)} CNC: cuenta las compras cargadas en esta ruta. La lista mira cliente por cliente, con compras de cualquier ruta.</div>` : '';
      const pintar = () => {
        l.ver = l.sin.filter(c => pasa(c, filtros));
        cuerpo.innerHTML = (filtros.size ? `<div class="sc-filtro-aviso"><span>${esc(textoFiltros(filtros))}</span><button type="button" data-quitar>Quitar filtros</button></div>` : '') +
          `<h3>${titulo(l)}</h3>${nota}` + (l.sin.length ? tabla(l.ver, filtros) : '<div class="sc-msg">Toda la cartera ya compró.</div>');
      };
      cuerpo.onclick = e => {
        const b = e.target.closest('[data-col]');
        if (b) { cerrarFiltro(); posFiltro = cuerpo.scrollTop + ',' + cuerpo.scrollLeft; abrirFiltro(b, l, filtros, pintar); }
        else if (e.target.closest('[data-quitar]')) { filtros.clear(); pintar(); }
      };
      // El menú queda fijo en pantalla: si la lista se mueve después de abrirlo, se cierra
      cuerpo.onscroll = () => { if (cuerpo.scrollTop + ',' + cuerpo.scrollLeft !== posFiltro) cerrarFiltro(); };
      pintar();
      const bFoto = v.querySelector('.sc-btn-foto'), bExcel = v.querySelector('.sc-btn-excel');
      bFoto.hidden = bExcel.hidden = false;
      bFoto.onclick = () => conBoton(bFoto, '⏳ Capturando…', () => copiarFoto(l, filtros, nombre, sub));
      bExcel.onclick = () => conBoton(bExcel, '⏳ Generando…', () => descargarExcel(l, filtros, nombre, sub, mes));
    } catch (e) {
      cuerpo.innerHTML = `<div class="sc-msg">No pude cargar los clientes (${esc(e.message)}). Cerrá la ventana y probá de nuevo.</div>`;
    }
  }

  return { abrir };
})();
