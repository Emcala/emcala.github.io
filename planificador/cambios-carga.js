// ============================================================
// QUÉ CAMBIÓ CON LA CARGA DE VENTAS
// Compara la venta que había en la nube con la del CSV recién subido y lo muestra en una ventana.
// Es solo informativo: si no se puede leer la venta anterior, la carga sigue igual.
// Todo se cruza por código de vendedor (los nombres son solo para mostrar).
// ============================================================
const CambiosCarga = (() => {
  const TOLERANCIA = 0.015;   // la hoja guarda 2 decimales
  const num = v => { const n = parseFloat(v); return isNaN(n) ? 0 : n; };
  const codigoDe = prom => String((window.CODE_MAP && window.CODE_MAP[prom]) || prom);
  const f2 = n => n.toLocaleString('es-AR', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const f0 = n => Math.round(n).toLocaleString('es-AR');
  const conSigno = (n, f) => (n > 0 ? '+' : n < 0 ? '−' : '') + f(Math.abs(n));
  const fechaCorta = iso => { const p = iso.split('-'); return `${p[2]}/${p[1]}`; };
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  async function pedir(params) {
    const url = await EmcalaAuth.conToken(`${SCRIPT_URL}?${params}&_t=${Date.now()}`);
    const r = await fetchConTimeout(url, {}, 45000);
    if (!r.ok) throw new Error('HTTP ' + r.status);
    const j = await r.json();
    if (j.status !== 'success') throw new Error(j.message || 'respuesta inválida');
    return j;
  }

  // { ultimaFecha, dias: { fecha: { codigo: {cza, nabs} } }, boletas: { codigo: n } }
  async function leerVentaPrevia(payload) {
    const ultimaFecha = payload.reduce((m, r) => r.date > m ? r.date : m, '');
    const mesUltima = payload.find(r => r.date === ultimaFecha).cMonth;
    const meses = [...new Set(payload.map(r => r.cMonth))];
    // allSettled: hay que esperar TODAS las lecturas antes de subir. Si una siguiera corriendo, el GAS
    // podría guardar en su caché la venta vieja después de la carga y mostrarla por 5 minutos.
    const respuestas = await Promise.allSettled([
      pedir(`req=init_bundle&date=${ultimaFecha}&cMonth=${mesUltima}&spv=ALL&skipSkus=1&skipTareas=1`),
      ...meses.map(m => pedir(`req=dashboard&cMonth=${m}&spv=ALL`))
    ]);
    const fallo = respuestas.find(r => r.status === 'rejected');
    if (fallo) throw fallo.reason;
    const [dia, ...tableros] = respuestas.map(r => r.value);
    const dias = {};
    tableros.forEach(t => (t.rawDaily || []).forEach(x => {
      if (!dias[x.date]) dias[x.date] = {};
      dias[x.date][codigoDe(x.prom)] = { cza: num(x.f1Real), nabs: num(x.f2Real) };
    }));
    const boletas = {};
    dias[ultimaFecha] = {};
    for (const cod in (dia.data || {})) {
      const d = dia.data[cod];
      dias[ultimaFecha][cod] = { cza: num(d['f1-v']), nabs: num(d['f2-v']) };
      boletas[cod] = num(d['bol-v']);
    }
    return { ultimaFecha, dias, boletas };
  }

  function comparar(previa, payload) {
    const ultima = previa.ultimaFecha;
    const porFecha = {};
    const enCarga = new Set();
    for (const r of payload) {
      const cod = codigoDe(r.promotor);
      enCarga.add(r.date + '|' + cod);
      const ant = (previa.dias[r.date] && previa.dias[r.date][cod]) || { cza: 0, nabs: 0 };
      const t = porFecha[r.date] || (porFecha[r.date] = { czaA: 0, czaN: 0, nabsA: 0, nabsN: 0, bolA: 0, bolN: 0, filas: [] });
      const x = {
        prom: r.promotor, czaA: ant.cza, czaN: num(r['f1-v']), nabsA: ant.nabs, nabsN: num(r['f2-v']),
        bolA: r.date === ultima ? (previa.boletas[cod] || 0) : 0, bolN: num(r['bol-v'])
      };
      for (const k of ['czaA', 'czaN', 'nabsA', 'nabsN', 'bolA', 'bolN']) t[k] += x[k];
      const cambio = Math.abs(x.czaN - x.czaA) > TOLERANCIA || Math.abs(x.nabsN - x.nabsA) > TOLERANCIA ||
        (r.date === ultima && x.bolN !== x.bolA);
      if (cambio) t.filas.push(x);
    }
    // Promotores sin ventas en el CSV: la hoja conserva lo que tenían, así que suman igual antes y después.
    for (const f in porFecha) {
      for (const cod in (previa.dias[f] || {})) {
        if (enCarga.has(f + '|' + cod)) continue;
        const a = previa.dias[f][cod], t = porFecha[f], b = f === ultima ? (previa.boletas[cod] || 0) : 0;
        t.czaA += a.cza; t.czaN += a.cza; t.nabsA += a.nabs; t.nabsN += a.nabs; t.bolA += b; t.bolN += b;
      }
    }
    const peso = x => Math.abs(x.czaN - x.czaA) + Math.abs(x.nabsN - x.nabsA);
    const dia = porFecha[ultima];
    dia.filas.sort((a, b) => peso(b) - peso(a));
    const otros = Object.keys(porFecha).filter(f => f !== ultima && porFecha[f].filas.length).sort().reverse()
      .map(f => ({ fecha: f, ...porFecha[f] }));
    const primera = Math.abs(dia.czaA) < TOLERANCIA && Math.abs(dia.nabsA) < TOLERANCIA && dia.bolA === 0;
    return { ultima, dia, otros, primera };
  }

  const color = n => n > TOLERANCIA ? '#15803d' : n < -TOLERANCIA ? '#b91c1c' : '#64748b';
  const celda = (a, n, f) => `<td style="padding:6px 8px;text-align:right;white-space:nowrap">${f(a)} → <b>${f(n)}</b>` +
    `<div style="color:${color(n - a)};font-weight:700">${Math.abs(n - a) > TOLERANCIA ? conSigno(n - a, f) : 'igual'}</div></td>`;

  function html(c) {
    const th = t => `<th style="padding:6px 8px;text-align:right;background:#1B5FA8;color:#fff;position:sticky;top:0">${t}</th>`;
    const cab = (t, bol) => `<tr>${th(t).replace('text-align:right', 'text-align:left')}${th('Cerveza')}${th('NABS')}${bol ? th('Boletas') : ''}</tr>`;
    const fila = (nombre, x, bol, fondo) => `<tr style="border-bottom:1px solid #e2e8f0;background:${fondo || '#fff'}">` +
      `<td style="padding:6px 8px;font-weight:700">${esc(nombre)}</td>${celda(x.czaA, x.czaN, f2)}${celda(x.nabsA, x.nabsN, f2)}${bol ? celda(x.bolA, x.bolN, f0) : ''}</tr>`;
    const tabla = filas => `<table style="width:100%;border-collapse:collapse;font-size:13px">${filas}</table>`;
    const d = c.dia, f = fechaCorta(c.ultima);
    let h;
    if (c.primera) {
      h = `<p style="margin:0 0 12px">Primera carga del ${f}: cerveza <b>${f2(d.czaN)}</b>, NABS <b>${f2(d.nabsN)}</b>, <b>${f0(d.bolN)}</b> boletas.</p>`;
    } else if (!d.filas.length) {
      h = `<p style="margin:0 0 12px">La venta del ${f} <b>no cambió</b>: cerveza ${f2(d.czaN)}, NABS ${f2(d.nabsN)}, ${f0(d.bolN)} boletas.</p>`;
    } else {
      h = `<p style="margin:0 0 8px">Venta del <b>${f}</b>: ${d.filas.length === 1 ? 'cambió 1 promotor' : `cambiaron ${d.filas.length} promotores`}.</p>` +
        tabla(cab('Promotor', true) + fila('TOTAL', d, true, '#eff6ff') + d.filas.map(x => fila(x.prom, x, true)).join(''));
    }
    if (c.otros.length) {
      h += `<p style="margin:16px 0 8px"><b>También cambiaron días anteriores:</b></p>` +
        tabla(cab('Día', false) + c.otros.map(o => fila(fechaCorta(o.fecha), o, false)).join(''));
    }
    return h;
  }

  // Ajustes manuales que se sumaron en esta carga (hoja Ajustes de Venta Chess)
  function htmlAjustes(o) {
    const lista = o.ajustes || [], malos = o.ajustesIgnorados || [];
    if (!lista.length && !malos.length) return '';
    const fila = a => `<tr style="border-bottom:1px solid #e2e8f0"><td style="padding:6px 8px">${fechaCorta(a.dia)}</td><td style="padding:6px 8px;font-weight:700">${esc(a.promotor || a.cod)}</td>` +
      `<td style="padding:6px 8px;text-align:right">${a.cza ? conSigno(a.cza, f2) : ''}</td><td style="padding:6px 8px;text-align:right">${a.nabs ? conSigno(a.nabs, f2) : ''}</td><td style="padding:6px 8px">${esc(a.motivo || '')}</td></tr>`;
    const th = t => `<th style="padding:6px 8px;text-align:left;background:#7c3aed;color:#fff">${t}</th>`;
    let h = '';
    if (lista.length) h += `<p style="margin:16px 0 8px"><b>Ajustes manuales sumados (${lista.length}):</b> ya están incluidos en los números de arriba.</p>` +
      `<table style="width:100%;border-collapse:collapse;font-size:13px"><tr>${th('Día')}${th('Promotor')}${th('Cerveza')}${th('NABS')}${th('Motivo')}</tr>${lista.map(fila).join('')}</table>`;
    if (malos.length) h += `<p style="margin:12px 0 0;color:#b91c1c"><b>${malos.length} ajuste(s) no se sumaron</b> porque el código de promotor no está en Mesas: ${malos.map(a => esc(a.cod)).join(', ')}. Revisalos en la hoja Ajustes.</p>`;
    return h;
  }

  function mostrar(previa, payload, opciones) {
    const titulo = opciones && opciones.prueba ? 'PRUEBA: qué cambiaría (no se guardó nada)' : 'Qué cambió con esta carga';
    try {
      const viejo = document.getElementById('cambios-carga');
      if (viejo) viejo.remove();
      const cuerpo = (previa ? html(comparar(previa, payload))
        : `<p style="margin:0">${opciones && opciones.prueba ? 'No se guardó nada. No' : 'Las ventas se guardaron, pero no'} se pudo leer la venta anterior para comparar.</p>`) +
        htmlAjustes(opciones || {});
      const fondo = document.createElement('div');
      fondo.id = 'cambios-carga';
      fondo.style.cssText = 'position:fixed;inset:0;z-index:99999;background:rgba(15,23,42,.6);display:flex;align-items:center;justify-content:center;padding:16px';
      fondo.innerHTML = `<div role="dialog" aria-modal="true" aria-label="Qué cambió con esta carga" style="background:#fff;color:#0f172a;border-radius:12px;width:min(640px,100%);max-height:88vh;display:flex;flex-direction:column;font-family:Barlow,sans-serif;font-size:14px">
        <div style="padding:14px 16px;font-size:18px;font-weight:700;border-bottom:1px solid #e2e8f0">${titulo}</div>
        <div style="padding:14px 16px;overflow:auto">${cuerpo}</div>
        <div style="padding:12px 16px;border-top:1px solid #e2e8f0;text-align:right"><button type="button" style="background:#1B5FA8;color:#fff;border:0;border-radius:8px;padding:10px 22px;font-size:14px;font-weight:700;cursor:pointer">Cerrar</button></div>
      </div>`;
      const cerrar = () => { fondo.remove(); document.removeEventListener('keydown', tecla); };
      const tecla = e => { if (e.key === 'Escape') cerrar(); };
      fondo.addEventListener('click', e => { if (e.target === fondo) cerrar(); });
      fondo.querySelector('button').addEventListener('click', cerrar);
      document.addEventListener('keydown', tecla);
      document.body.appendChild(fondo);
      fondo.querySelector('button').focus();
    } catch (err) {
      console.error('No se pudo mostrar qué cambió:', err);   // nunca debe tapar una carga que salió bien
    }
  }

  return { leerVentaPrevia, comparar, mostrar };
})();
