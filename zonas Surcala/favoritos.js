// ============================================
// FAVORITOS - Mapa Surcala
// Un favorito guarda las capas, el mes de Ventas y los filtros de día / supervisor / promotor.
// Quedan en este navegador, separados por usuario.
// ============================================
const Favoritos = {
    CAPAS: ['floating-show-clients', 'floating-color-freq', 'floating-show-promoter-zones',
        'floating-venta-cerveza', 'floating-venta-nabs', 'floating-show-heladeras', 'floating-show-noclientes'],
    lista: [],
    datosListos: false,        // lo marca app.js cuando terminó de cargar todo
    _inicialAplicado: false,

    init() {
        const s = EmcalaAuth.getSession() || {};
        this.clave = 'surcala_favoritos_' + String(s.usuario || '').toUpperCase();
        try { this.lista = JSON.parse(localStorage.getItem(this.clave) || '[]'); } catch (e) { this.lista = []; }
        if (!Array.isArray(this.lista)) this.lista = [];

        const chip = document.createElement('button');
        chip.type = 'button';
        chip.id = 'chip-favoritos';
        chip.className = 'capa-chip';
        chip.setAttribute('aria-haspopup', 'true');
        chip.innerHTML = '<i class="fas fa-star"></i><span>Favoritos</span><i class="fas fa-caret-down"></i>';
        chip.onclick = () => this.abrirMenu();
        document.getElementById('capas-chips').prepend(chip);

        document.addEventListener('pointerdown', (e) => {
            if (!e.target.closest('#menu-favoritos, #chip-favoritos')) this.abrirMenu(false);
        });
        document.getElementById('fav-form').onsubmit = (e) => { e.preventDefault(); this.guardarActual(); };
        this.actualizar();
    },

    persistir() {
        try { localStorage.setItem(this.clave, JSON.stringify(this.lista)); return true; }
        catch (e) { alert('No se pudo guardar: el navegador tiene bloqueado el almacenamiento.'); return false; }
    },

    // ── Lo que se está viendo ahora ──
    estadoActual() {
        const capas = {};
        this.CAPAS.forEach(id => { capas[id] = document.getElementById(id).checked; });
        capas['floating-show-venta'] = document.getElementById('floating-show-venta').checked;
        const mes = document.getElementById('venta-month').value;
        // null = el mes en curso, así el favorito no queda clavado en el mes en que se guardó
        return { capas, mes: mes === MapManager.getDefaultVentaMonth() ? null : mes, filtros: this.filtrosActuales() };
    },

    // null = todo tildado. Si no, reglas de la más general a la más chica, para que sigan
    // valiendo cuando entran clientes nuevos o cambia la mesa:
    //   D|día    S|día|supervisor    V|día|código de vendedor    C|cliente
    filtrosActuales() {
        const activo = (c) => UI.activeClients.has(c.ID);
        const clientes = DataService.data.clientes;
        if (clientes.every(activo)) return null;
        const reglas = [];
        const agrupar = (lista, claveDe) => {
            const g = new Map();
            lista.forEach(c => { const k = claveDe(c); if (!g.has(k)) g.set(k, []); g.get(k).push(c); });
            return g;
        };
        const bajar = (lista, nivel) => {
            if (nivel === this.NIVELES.length) { lista.filter(activo).forEach(c => reglas.push('C|' + c.ID)); return; }
            agrupar(lista, this.NIVELES[nivel]).forEach((cs, k) => {
                if (cs.every(activo)) reglas.push(k);
                else if (cs.some(activo)) bajar(cs, nivel + 1);
            });
        };
        bajar(clientes, 0);
        return reglas.sort();
    },

    NIVELES: [
        c => 'D|' + (c.FrecuenciaGrupo || 'Sin Frecuencia'),
        c => 'S|' + (c.FrecuenciaGrupo || 'Sin Frecuencia') + '|' + c.Supervisor,
        c => 'V|' + (c.FrecuenciaGrupo || 'Sin Frecuencia') + '|' + (c.Vendedor || c.Promotor)
    ],

    // ── Aplicar ──
    aplicar(fav) {
        const e = fav.estado;
        // Filtros
        if (!e.filtros) {
            UI.cascadeActivos = null;
        } else {
            const reglas = new Set(e.filtros);
            UI.cascadeActivos = new Set();
            DataService.data.clientes.forEach(c => {
                if (reglas.has('C|' + c.ID) || this.NIVELES.some(n => reglas.has(n(c)))) {
                    UI.cascadeActivos.add(UI.cascadeClave(c.FrecuenciaGrupo || 'Sin Frecuencia', c.SupervisorID, c.PromotorID, c.ID));
                }
            });
        }
        UI.renderCascadeFilters();
        UI.applyCascadeFilters();

        // Capas: se tocan los mismos interruptores del panel, solo los que cambian
        const poner = (id) => {
            const cb = document.getElementById(id);
            if (id in e.capas && cb.checked !== e.capas[id]) cb.click();
        };
        this.CAPAS.forEach(poner);
        const mes = document.getElementById('venta-month');
        const antes = mes.value;
        mes.value = e.mes || MapManager.getDefaultVentaMonth();
        if (!mes.value) mes.value = MapManager.getDefaultVentaMonth();   // mes que ya salió de la lista
        const ventaPrendida = document.getElementById('floating-show-venta').checked;
        poner('floating-show-venta');
        // Si Ventas ya estaba prendida, cambiar el mes tiene que volver a pedir los datos
        if (mes.value !== antes && ventaPrendida) mes.dispatchEvent(new Event('change', { bubbles: true }));

        this.actualizar();
        if (e.filtros && UI.activeClients.size === 0) {
            MapManager.aviso('Este favorito quedó sin clientes. Elegí los filtros de nuevo y guardalo con el mismo nombre.');
        }
    },

    // Al abrir el mapa: el que tiene prendido "Usar al abrir"
    aplicarInicial() {
        if (this._inicialAplicado || !this.datosListos || !document.getElementById('chip-favoritos')) return;
        this._inicialAplicado = true;
        const fav = this.lista.find(f => f.alAbrir);
        if (fav) this.aplicar(fav); else this.actualizar();
    },

    // ── Menú ──
    abrirMenu(forzar) {
        const menu = document.getElementById('menu-favoritos');
        const abrir = typeof forzar === 'boolean' ? forzar : menu.hidden;
        if (abrir === !menu.hidden) return;
        menu.hidden = !abrir;
        document.getElementById('chip-favoritos').setAttribute('aria-expanded', String(abrir));
        if (abrir) { document.getElementById('fav-nombre').value = ''; this.pintarMenu(); }
    },

    guardarActual() {
        const input = document.getElementById('fav-nombre');
        const nombre = input.value.trim();
        if (!nombre) { input.focus(); return; }
        if (!this.datosListos) { MapManager.aviso('Esperá a que terminen de cargar los clientes.'); return; }
        const igual = this.lista.find(f => f.nombre.toUpperCase() === nombre.toUpperCase());
        if (igual) igual.estado = this.estadoActual();
        else this.lista.push({ nombre, estado: this.estadoActual(), alAbrir: false });
        if (!this.persistir()) return;
        input.value = '';
        input.blur();
        this.actualizar();
        MapManager.aviso(igual ? `Se actualizó "${igual.nombre}".` : `Se guardó "${nombre}".`);
    },

    pintarMenu() {
        const cont = document.getElementById('fav-lista');
        cont.innerHTML = this.lista.length ? '' : '<p class="fav-vacio">Elegí las capas y los filtros que usás siempre, ponele un nombre y guardalo.</p>';
        this.lista.forEach((f, i) => {
            const fila = document.createElement('div');
            fila.className = 'fav-fila' + (f === this.enUso ? ' en-uso' : '');
            fila.innerHTML = `<button type="button" class="fav-usar">${esc(f.nombre)}</button>
                <button type="button" class="fav-abrir${f.alAbrir ? ' prendido' : ''}" aria-pressed="${!!f.alAbrir}">Usar al abrir</button>
                <button type="button" class="hdr-icono fav-borrar" aria-label="Borrar ${esc(f.nombre)}"><i class="fas fa-trash"></i></button>`;
            fila.querySelector('.fav-usar').onclick = () => { this.abrirMenu(false); this.aplicar(f); };
            fila.querySelector('.fav-abrir').onclick = () => {
                const prender = !f.alAbrir;
                this.lista.forEach(x => { x.alAbrir = false; });
                f.alAbrir = prender;
                this.persistir();
                this.pintarMenu();
            };
            fila.querySelector('.fav-borrar').onclick = () => {
                if (!confirm(`¿Borrar el favorito "${f.nombre}"?`)) return;
                this.lista.splice(i, 1);
                this.persistir();
                this.actualizar();
            };
            cont.appendChild(fila);
        });
    },

    // El botón muestra el nombre del favorito mientras lo que se ve coincide con él
    actualizar() {
        const chip = document.getElementById('chip-favoritos');
        if (!chip) return;
        this.enUso = null;
        if (this.datosListos && this.lista.length && UI.activeClients) {
            const ahora = JSON.stringify(this.estadoActual());
            this.enUso = this.lista.find(f => JSON.stringify(f.estado) === ahora) || null;
        }
        chip.classList.toggle('activo', !!this.enUso);
        chip.querySelector('span').textContent = this.enUso ? this.enUso.nombre : 'Favoritos';
        if (!document.getElementById('menu-favoritos').hidden) this.pintarMenu();
    }
};

window.Favoritos = Favoritos;
