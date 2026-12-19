// ============================================================
// TRAER LA VENTA DE CHESS
// La planilla "Venta Chess" baja la venta sola; acá se pide el mes ya cargado y se pasa por el MISMO
// cálculo que la carga manual (parseCSVAndApply). Cargar el CSV a mano sigue disponible.
// Modo prueba (?chess=prueba): muestra qué cambiaría y no guarda nada.
// ============================================================
const VentaChess = (() => {
  const URL_PLANILLA = (typeof VENTA_CHESS_URL !== 'undefined') ? VENTA_CHESS_URL : '';
  const modo = new URLSearchParams(location.search).get('chess');

  async function pedir(accion, ms) {
    const token = await EmcalaAuth.getAccessToken();
    let r;
    try {
      const res = await fetchConTimeout(URL_PLANILLA, {
        method: 'POST',
        headers: { 'Content-Type': 'text/plain;charset=utf-8' },
        body: JSON.stringify({ accion, token })
      }, ms);
      r = await res.json();
    } catch (e) {
      console.error(e);
      throw new Error('La planilla de Chess no respondió. Probá de nuevo en un minuto.');
    }
    if (!r.ok) throw new Error(r.error || 'La planilla de Chess respondió con un error.');
    return r;
  }

  const COLUMNAS = ['Cod. Período', 'Descripción Período', 'Cod. Cliente', 'Vendedor', 'Descripción Vendedor', 'Artículos', 'Código',
    'Descripción', 'Marca', 'Descripción', 'Calibre', 'Descripción', 'División', 'Unidad de Negocio', 'Descripción',
    'Cantidades Totales', 'Cantidad de Facturas'];

  // Rearma el archivo con las columnas que espera el lector de ventas
  function aCsv(d) {
    const filas = d.filas ? d.filas.split('\n') : [];
    if (!filas.length || filas.length !== d.renglones) throw new Error('La venta llegó incompleta. Probá de nuevo.');
    const out = [COLUMNAS.join(';')];
    for (const f of filas) {
      const [dia, vend, cliente, cod, hl] = f.split(';');
      const a = d.arts[cod];
      if (!a || d.dias[dia] === undefined) throw new Error('La venta llegó con datos incompletos. Probá de nuevo.');
      out.push([+dia + 1, d.dias[dia], cliente, vend, d.vend[vend] || '', '', cod, a[0], a[1], a[2], '', a[3], a[4], '', a[5], String(hl).replace('.', ','), ''].join(';'));
    }
    return out.join('\n');
  }

  const fecha = iso => iso.split('-').reverse().join('/');

  async function cargar(btn) {
    const prueba = modo === 'prueba', original = btn.innerHTML;
    btn.disabled = true;
    try {
      btn.innerHTML = '⏳ Consultando...';
      const e = await pedir('estado', 60000);
      const aviso = `Venta de Chess, entrega ${fecha(e.entrega)}\n${e.venta} · ${Number(e.hl).toLocaleString('es-AR', { maximumFractionDigits: 2 })} HL · ${e.clientes} clientes\n${e.estado}\n\n` +
        (prueba ? 'MODO PRUEBA: te muestro qué cambiaría, sin guardar nada. ¿Seguimos?' : '¿Cargar el mes completo en el Planificador?');
      if (!confirm(aviso)) return;

      btn.innerHTML = '⏳ Leyendo SKUs, tareas y días de visita...';
      const { month } = window.getCommercialMonthAndStart(document.getElementById('date-input').value);
      const errorCV = await cargarDatosCV(month);
      if (errorCV) { alert('❌ No se importaron las ventas.\n\n' + errorCV); return; }

      btn.innerHTML = '⏳ Trayendo la venta...';
      const csv = aCsv(await pedir('venta', 180000));
      btn.innerHTML = '⏳ Procesando ventas...';
      await new Promise(r => setTimeout(r, 50));
      await parseCSVAndApply(csv, { soloComparar: prueba });
    } catch (err) {
      console.error('Traer de Chess:', err);
      alert('❌ No se cargó la venta.\n\n' + err.message);
    } finally {
      btn.innerHTML = original;
      btn.disabled = false;
    }
  }

  // Por ahora el botón aparece solo para auditores que entran con ?chess=1 o ?chess=prueba
  const btn = document.getElementById('btn-traer-chess');
  if (btn && isAuditor && URL_PLANILLA && (modo === '1' || modo === 'prueba')) {
    if (modo === 'prueba') btn.querySelector('span').textContent = 'Traer de Chess (prueba)';
    btn.style.display = '';
    btn.addEventListener('click', () => cargar(btn));
  }

  return { aCsv, cargar };
})();
