// ============================================
// MAP MANAGER - Zonas Surcala (MapLibre GL JS / WebGL)
// Supervisor zones, Promotor zones, and Client markers rendered natively with GPU
// ============================================

const MapManager = {
    map: null,
    isLoaded: false,
    _hasAutoCentered: false,
    _lastCenter: [-58.818, -34.455], // [lng, lat]
    _lastZoom: 13,
    _currentBaseMap: 'carto-light',

    baseMaps: {
        'osm': {
            "version": 8,
            "sources": {
                "osm": {
                    "type": "raster",
                    "tiles": ["https://a.tile.openstreetmap.org/{z}/{x}/{y}.png"],
                    "tileSize": 256,
                    "attribution": "&copy; OpenStreetMap contributors"
                }
            },
            "layers": [{
                "id": "osm",
                "type": "raster",
                "source": "osm",
                "minzoom": 0,
                "maxzoom": 19
            }]
        },
        'carto-voyager': {
            "version": 8,
            "sources": {
                "carto": {
                    "type": "raster",
                    "tiles": ["https://basemaps.cartocdn.com/rastertiles/voyager/{z}/{x}/{y}.png"],
                    "tileSize": 256,
                    "attribution": "&copy; OpenStreetMap contributors &copy; CARTO"
                }
            },
            "layers": [{
                "id": "carto",
                "type": "raster",
                "source": "carto",
                "minzoom": 0,
                "maxzoom": 19
            }]
        },
        'carto-light': {
            "version": 8,
            "sources": {
                "carto-light": {
                    "type": "raster",
                    "tiles": ["https://basemaps.cartocdn.com/light_all/{z}/{x}/{y}.png"],
                    "tileSize": 256,
                    "attribution": "&copy; OpenStreetMap contributors &copy; CARTO"
                }
            },
            "layers": [{
                "id": "carto-light",
                "type": "raster",
                "source": "carto-light",
                "minzoom": 0,
                "maxzoom": 19
            }]
        },
        'carto-dark': {
            "version": 8,
            "sources": {
                "carto-dark": {
                    "type": "raster",
                    "tiles": ["https://basemaps.cartocdn.com/dark_all/{z}/{x}/{y}.png"],
                    "tileSize": 256,
                    "attribution": "&copy; OpenStreetMap contributors &copy; CARTO"
                }
            },
            "layers": [{
                "id": "carto-dark",
                "type": "raster",
                "source": "carto-dark",
                "minzoom": 0,
                "maxzoom": 19
            }]
        }
    },

    tileLayerNames: {
        'osm': 'OpenStreetMap',
        'carto-voyager': 'Voyager',
        'carto-light': 'Claro',
        'carto-dark': 'Oscuro'
    },

    init(lat, lng, zoom) {
        document.getElementById('map-loading').classList.remove('hidden');

        // Capa Venta (CVZA / NABS del mes desde el Planificador): estado persistido
        this.ventaVisible = localStorage.getItem('surcala_venta_visible') === '1';
        this._ventaReq = 0;
        // Sub-capas: ambas encendidas por defecto (verde = compró CVZA o NABS)
        let ventaUnidades = null;
        try { ventaUnidades = JSON.parse(localStorage.getItem('surcala_venta_unidades') || 'null'); } catch (e) { ventaUnidades = null; }
        this.ventaUnidades = {
            cerveza: !ventaUnidades || ventaUnidades.cerveza !== false,
            nabs: !ventaUnidades || ventaUnidades.nabs !== false
        };

        // Restore config if available, safely handling NaN values
        let pLat = parseFloat(localStorage.getItem('surcala_map_lat'));
        let pLng = parseFloat(localStorage.getItem('surcala_map_lng'));
        let pZoom = parseFloat(localStorage.getItem('surcala_map_zoom'));

        if (!isNaN(pLat) && !isNaN(pLng)) {
            this._lastCenter = [pLng, pLat];
        } else {
            this._lastCenter = [lng, lat];
        }

        if (!isNaN(pZoom)) {
            this._lastZoom = pZoom;
        } else {
            this._lastZoom = zoom;
        }

        // Solo OpenStreetMap: sin selector de estilo y sin cambio por tema
        this._currentBaseMap = 'osm';

        this.map = new maplibregl.Map({
            container: 'map',
            style: this.baseMaps[this._currentBaseMap],
            center: this._lastCenter,
            zoom: this._lastZoom,
            maxZoom: 19,
            attributionControl: false
        });

        this.map.addControl(new maplibregl.AttributionControl({ compact: true }), 'bottom-right');
        this.map.addControl(new maplibregl.NavigationControl({ showCompass: false }), 'bottom-right');

        // Mi ubicación: el punto azul de MapLibre es un elemento HTML que queda encima de todo
        // y tapa el cliente cuando el supervisor está parado en el local. Lo dibujamos nosotros
        // como capa del mapa, debajo de los clientes (ver drawMiUbicacion).
        const geolocate = new maplibregl.GeolocateControl({
            positionOptions: { enableHighAccuracy: true },
            trackUserLocation: true,
            showUserLocation: false
        });
        this.map.addControl(geolocate, 'bottom-right');
        geolocate.on('geolocate', (pos) => {
            if (!pos || !pos.coords) return;
            this._miUbicacion = {
                lng: pos.coords.longitude,
                lat: pos.coords.latitude,
                precision: pos.coords.accuracy || 0
            };
            this.drawMiUbicacion();
        });
        this.map.on('zoom', () => this.updateMiUbicacionPrecision());

        this.map.on('load', () => {
            this.isLoaded = true;
            this.addCustomControls();
            this.addLayerControlPanel();
            document.getElementById('map-loading').classList.add('hidden');
            if (this.ventaVisible) this.reloadVentas(false);

            // Wait slightly for UI to sync filters
            setTimeout(() => {
                if (DataService.isLoaded) {
                    this.renderAll();
                    if (window.UI) UI.applyClientFilters();
                    if (window.Favoritos) Favoritos.aplicarInicial();
                }
            }, 100);
        });

        // Initialize Mapbox Draw
        this.draw = new MapboxDraw({
            displayControlsDefault: false
        });
        this.map.addControl(this.draw);

        this.map.on('draw.create', this.onDrawUpdate.bind(this));
        this.map.on('draw.update', this.onDrawUpdate.bind(this));
        this.map.on('draw.delete', this.onDrawDelete.bind(this));

        // Cancelar dibujo/selección con la tecla Escape
        document.addEventListener('keydown', (e) => {
            if (e.key === 'Escape' && this.draw) {
                this.draw.changeMode('simple_select');
                this.draw.deleteAll();
                if (window.UI) UI.clearMapSelection();
            }
        });

        this.map.on('moveend', () => {
            const center = this.map.getCenter();
            localStorage.setItem('surcala_map_lat', center.lat);
            localStorage.setItem('surcala_map_lng', center.lng);
            localStorage.setItem('surcala_map_zoom', this.map.getZoom());
        });

        // Popup hover
        this.hoverPopup = new maplibregl.Popup({
            closeButton: false,
            closeOnClick: false,
            className: 'hover-tooltip',
            offset: 15
        });

        // Computadora: click normal. Celular: mantener apretado (ver abajo), así no se abre nada al mover el mapa
        const isTouch = ('ontouchstart' in window) || (navigator.maxTouchPoints > 0);
        this.map.on('click', (e) => {
            if (isTouch) return;
            this.openClientAt(e.point);
        });

        const canvas = this.map.getCanvas();
        canvas.style.webkitTouchCallout = 'none';
        canvas.style.userSelect = 'none';
        canvas.addEventListener('contextmenu', (ev) => ev.preventDefault());

        let pressTimer = null;
        let pressStart = null;
        const cancelPress = () => {
            if (pressTimer) { clearTimeout(pressTimer); pressTimer = null; }
        };
        canvas.addEventListener('touchstart', (ev) => {
            cancelPress();
            if (!ev.touches || ev.touches.length !== 1) return;
            const rect = canvas.getBoundingClientRect();
            const tp = ev.touches[0];
            pressStart = { x: tp.clientX - rect.left, y: tp.clientY - rect.top };
            pressTimer = setTimeout(() => {
                pressTimer = null;
                this.openClientAt(pressStart, true);
            }, 500);
        }, { passive: true });
        canvas.addEventListener('touchmove', (ev) => {
            if (!pressTimer || !ev.touches || ev.touches.length !== 1) { cancelPress(); return; }
            const rect = canvas.getBoundingClientRect();
            const tp = ev.touches[0];
            const dx = (tp.clientX - rect.left) - pressStart.x;
            const dy = (tp.clientY - rect.top) - pressStart.y;
            if (Math.sqrt(dx * dx + dy * dy) > 10) cancelPress();
        }, { passive: true });
        canvas.addEventListener('touchend', cancelPress, { passive: true });
        canvas.addEventListener('touchcancel', cancelPress, { passive: true });
        this.map.on('movestart', cancelPress);
        this.map.on('zoomstart', cancelPress);
        this.map.on('rotatestart', cancelPress);

        this.map.on('mousemove', 'clients-heladeras', () => {
            this.map.getCanvas().style.cursor = 'pointer';
        });
        this.map.on('mouseleave', 'clients-heladeras', () => {
            this.map.getCanvas().style.cursor = '';
        });

        this.map.on('mousemove', 'clients-points', (e) => {
            this.map.getCanvas().style.cursor = 'pointer';
            if (!e.features || e.features.length === 0) return;

            const feature = e.features[0];
            const c = feature.properties;

            // Hover Tooltip Promotor
            const html = `<div style="font-weight:600; font-size:12px; color:var(--text-primary); text-align:center;">${esc(c.PromotorName || 'Sin Promotor')}</div>`;
            this.hoverPopup.setLngLat(feature.geometry.coordinates)
                .setHTML(html)
                .addTo(this.map);
        });

        this.map.on('mouseleave', 'clients-points', () => {
            this.map.getCanvas().style.cursor = '';
            this.hoverPopup.remove();
        });

    },

    setTheme(theme) {
        // Automatically switch base map to dark/light variants if using default
        if (!this.map || !this.isLoaded) return;
        this.switchTileLayer('osm');
    },

    switchTileLayer(key) {
        if (!this.baseMaps[key] || this._currentBaseMap === key) return;
        this._currentBaseMap = key;

        // Changing style in MapLibre removes custom sources/layers
        // So we must wait for the new style to load, then re-add our data.
        this.map.setStyle(this.baseMaps[this._currentBaseMap]);
        this.map.once('idle', () => {
            if (!this.map.isStyleLoaded()) {
                // Red de seguridad: reintentar en el próximo idle
                this.map.once('idle', () => {
                    if (DataService.isLoaded) {
                        this.renderAll();
                        if (window.UI) UI.applyClientFilters();
                    }
                });
                return;
            }
            if (DataService.isLoaded) {
                this.renderAll();
                if (window.UI) UI.applyClientFilters();
            }
        });

        const selector = document.getElementById('map-style-selector');
        if (selector) selector.value = key;
    },

    addCustomControls() {
        const container = document.createElement('div');
        container.className = 'map-custom-control maplibregl-ctrl';
        const boton = (id, titulo, icono, alTocar) => {
            const b = document.createElement('button');
            b.type = 'button';
            b.id = id;
            b.className = 'map-control-btn';
            b.title = titulo;
            b.setAttribute('aria-label', titulo);
            b.innerHTML = `<i class="fas ${icono}"></i>`;
            b.onclick = alTocar;
            container.appendChild(b);
        };

        boton('btn-capas', 'Capas', 'fa-layer-group', () => this.togglePanelCapas());
        boton('btn-seleccionar-area', 'Seleccionar área', 'fa-draw-polygon', () => {
            this.draw.changeMode('draw_polygon');
            this.avisoDibujo();
        });
        boton('btn-base', 'Ir a Base Suralnor', 'fa-warehouse', () => {
            this.map.flyTo({ center: [-58.7779553, -34.4253947], zoom: 16 });
        });

        // Arriba de los botones propios de MapLibre (mi ubicación y zoom)
        this.map.getContainer().querySelector('.maplibregl-ctrl-bottom-right').prepend(container);
        this.initSearchWidget();
    },

    avisoDibujo() {
        this.aviso('Marcá los puntos del área en el mapa. Para cerrarla, tocá de nuevo el último punto.');
    },

    aviso(texto) {
        document.querySelectorAll('.map-toast').forEach(t => t.remove());
        const toast = document.createElement('div');
        toast.className = 'map-toast';
        toast.textContent = texto;
        document.getElementById('map-container').appendChild(toast);
        setTimeout(() => toast.remove(), 5000);
    },

    // Panel "Capas": mes y unidades de Ventas, y el detalle de cada capa
    togglePanelCapas(forzar) {
        const panel = document.getElementById('panel-capas');
        if (!panel) return;
        const abrir = typeof forzar === 'boolean' ? forzar : panel.hidden;
        panel.hidden = !abrir;
        document.getElementById('btn-capas').classList.toggle('active', abrir);
    },

    // Los botones redondeados prenden y apagan los mismos interruptores del panel Capas
    addCapasChips(body) {
        const cont = document.getElementById('capas-chips');
        const capas = [
            ['floating-show-clients', 'fa-store', 'Clientes'],
            ['floating-show-venta', 'fa-beer-mug-empty', 'Ventas'],
            ['floating-color-freq', 'fa-palette', 'Días de visita'],
            ['floating-show-promoter-zones', 'fa-draw-polygon', 'Zonas'],
            ['floating-show-heladeras', 'fa-snowflake', 'EDF'],
            ['floating-show-noclientes', 'fa-user-plus', 'Potenciales']
        ];
        const pintar = [];
        capas.forEach(([id, icono, texto]) => {
            const cb = document.getElementById(id);
            const chip = document.createElement('button');
            chip.type = 'button';
            chip.className = 'capa-chip';
            chip.innerHTML = `<i class="fas ${icono}"></i><span></span>`;
            chip.onclick = () => cb.click();
            cont.appendChild(chip);
            pintar.push(() => {
                chip.classList.toggle('activo', cb.checked);
                chip.setAttribute('aria-pressed', String(cb.checked));
                const mes = document.getElementById('venta-month');
                chip.lastChild.textContent = id === 'floating-show-venta' && cb.checked && mes.selectedOptions[0]
                    ? texto + ' ' + mes.selectedOptions[0].textContent : texto;
            });
        });
        const actualizar = () => {
            pintar.forEach(f => f());
            document.getElementById('ccc-cnc-legend').hidden = !document.getElementById('floating-show-venta').checked;
        };
        body.addEventListener('change', () => { actualizar(); Favoritos.actualizar(); });
        actualizar();
        Favoritos.init();
    },

    // Hasta dónde llegan, desde arriba del mapa, el buscador y los botones de capas
    bordeSuperior() {
        const chips = document.getElementById('capas-chips').getBoundingClientRect();
        return chips.bottom - this.map.getContainer().getBoundingClientRect().top + 8;
    },

    // Cuánto bajar el punto respecto del centro para que su cuadro entre debajo de los botones
    bajadaParaPopup(popup) {
        const alto = this.map.getContainer().clientHeight;
        const falta = this.bordeSuperior() + popup.getElement().offsetHeight + 45 - alto / 2;
        return [0, Math.round(Math.max(0, Math.min(alto / 2 - 40, falta)))];
    },

    // Si el cuadro quedó tapado por el buscador o los botones, corre el mapa lo justo
    destaparPopup(popup) {
        const arriba = popup.getElement().getBoundingClientRect().top - this.map.getContainer().getBoundingClientRect().top;
        const falta = this.bordeSuperior() - arriba;
        if (falta > 0) this.map.panBy([0, -falta], { duration: 250 });
    },

    initSearchWidget() {
        if (this._searchInited) return;
        this._searchInited = true;

        const input = document.getElementById('map-search-input');
        const clearBtn = document.getElementById('map-search-clear');
        const resultsDiv = document.getElementById('map-search-results');

        let turno = 0;      // descarta respuestas de búsquedas viejas
        let espera = null;

        clearBtn.onclick = () => {
            turno++;
            clearTimeout(espera);
            this.quitarPinDireccion();
            input.value = '';
            resultsDiv.innerHTML = '';
            clearBtn.classList.remove('visible');
            input.focus();
        };

        const cerrar = () => {
            turno++;
            clearTimeout(espera);
            resultsDiv.innerHTML = '';
            input.blur();
        };
        input.onfocus = () => {
            if (window.UI) UI.cerrarPanelEnCelular();
            if (input.value.trim().length >= 2) input.oninput();
        };
        input.onkeydown = (e) => {
            if (e.key === 'Escape') cerrar();
            if (e.key === 'Enter') {
                const primero = resultsDiv.querySelector('[data-dir], [data-id]');
                if (primero) primero.click();
            }
        };
        // Tocar el mapa u otro lugar cierra la lista de resultados
        document.addEventListener('pointerdown', (e) => {
            if (!document.getElementById('map-search-widget').contains(e.target)) resultsDiv.innerHTML = '';
        });

        // direcciones: null = no aplica, 'buscando', o la lista de lugares encontrados
        const pintar = (clientes, direcciones) => {
            let html = '';
            if (direcciones !== null) {
                html += '<div class="map-search-section">Dirección en el mapa</div>';
                if (direcciones === 'buscando') {
                    html += '<div class="map-search-result-item"><div class="item-sub">Buscando dirección...</div></div>';
                } else if (direcciones.length === 0) {
                    html += '<div class="map-search-result-item"><div class="item-sub">No se encontró esa calle y altura en la zona</div></div>';
                } else {
                    html += direcciones.map((d, i) => `
                        <div class="map-search-result-item" data-dir="${i}">
                            <div class="item-title"><i class="fas fa-map-pin"></i> ${esc(d.titulo)}</div>
                            <div class="item-sub">${esc([d.localidad, d.partido].filter((x, j, l) => x && l.findIndex(y => y.toUpperCase() === x.toUpperCase()) === j).join(' - '))}${d.aproximada ? ' (aproximada)' : ''}</div>
                        </div>`).join('');
                }
                if (clientes.length) html += '<div class="map-search-section">Clientes</div>';
            } else if (clientes.length === 0) {
                html += '<div class="map-search-result-item"><div class="item-sub">No se encontraron clientes. Para ubicar una dirección, escribí calle y altura.</div></div>';
            }
            html += clientes.map(c => `
                <div class="map-search-result-item" data-id="${esc(c.ID)}">
                    <div class="item-title">#${esc(c.Codigo || c.ID)} - ${esc(c.Nombre)}</div>
                    <div class="item-sub"><i class="fas fa-map-marker-alt"></i> ${esc(c.Direccion || 'Sin dirección')}</div>
                </div>
            `).join('');
            resultsDiv.innerHTML = html;

            resultsDiv.querySelectorAll('.map-search-result-item[data-id]').forEach(item => {
                item.onclick = () => {
                    const c = DataService.byId ? DataService.byId.get(item.dataset.id) : null;
                    if (c && !isNaN(c.Latitud) && !isNaN(c.Longitud)) {
                        input.value = c.Nombre;
                        this.flyToClient(c);
                    }
                    cerrar();
                };
            });
            resultsDiv.querySelectorAll('.map-search-result-item[data-dir]').forEach(item => {
                item.onclick = () => {
                    input.value = direcciones[+item.dataset.dir].titulo;
                    this.mostrarDireccion(direcciones[+item.dataset.dir]);
                    cerrar();
                };
            });
        };

        input.oninput = () => {
            const query = input.value.trim();
            clearBtn.classList.toggle('visible', input.value.length > 0);
            const miTurno = ++turno;
            clearTimeout(espera);
            if (query.length < 2) {
                resultsDiv.innerHTML = '';
                return;
            }

            const clientes = DataService.searchClients(query).slice(0, 15);
            if (!DataService.interpretarDireccion(query)) {
                pintar(clientes, null);
                return;
            }
            pintar(clientes, 'buscando');
            // Espera a que termine de escribir para no consultar por cada letra
            espera = setTimeout(async () => {
                const direcciones = await DataService.ubicarDireccion(query);
                if (miTurno === turno) pintar(clientes, direcciones);
            }, 600);
        };
    },

    quitarPinDireccion() {
        if (this._pinDireccion) { this._pinDireccion.remove(); this._pinDireccion = null; }
        if (this._popupDireccion) { const p = this._popupDireccion; this._popupDireccion = null; p.remove(); }
    },

    // Pin en la dirección buscada, con el promotor que atiende alrededor
    mostrarDireccion(d) {
        if (!this.map) return;
        this.quitarPinDireccion();
        const r = DataService.promotorDelPunto(d.lat, d.lng);
        const fila = (icono, texto) => `<div class="popup-row"><i class="fas ${icono}"></i> ${texto}</div>`;
        const mts = m => m < 1000 ? Math.round(m) + ' m' : (m / 1000).toFixed(1).replace('.', ',') + ' km';

        let html = `<div class="popup-content"><h3>${esc(d.titulo)}</h3>`;
        if (d.localidad) html += fila('fa-map-marker-alt', esc(d.localidad));
        if (d.aproximada) html += fila('fa-info-circle', 'Ubicación aproximada, tomada de ' + esc(d.referencia));
        const p = r.candidatos[0];
        if (p) {
            html += fila('fa-user', `<strong>Sería de: ${esc(p.promotor)}</strong>`);
            html += fila('fa-user-tie', esc(p.supervisor));
            if (p.dias) html += fila('fa-calendar', 'Visita por esta zona: ' + esc(p.dias));
            const otros = r.candidatos.slice(1);
            if (otros.length) html += fila('fa-users', (p.parte < 0.8 ? '<strong>Zona compartida, revisar.</strong> ' : '') + 'También cerca: ' + esc(otros.map(o => o.promotor).join(', ')));
            html += '<div class="popup-row" style="margin-top:6px"><strong>Clientes más cercanos</strong></div>';
            html += r.cercanos.slice(0, 3).map(x => fila('fa-store', `${esc(x.c.Nombre)} (${mts(x.metros)}) - ${esc(x.c.Promotor)}`)).join('');
        } else {
            html += fila('fa-user', 'No hay clientes a menos de 1,5 km para saber el promotor');
        }
        html += fila('fa-draw-polygon', 'Zona Axum: ' + (r.zonas.length ? esc(r.zonas.join(', ')) : 'ninguna'));
        html += '</div>';

        this._pinDireccion = new maplibregl.Marker({ color: '#ef4444' }).setLngLat([d.lng, d.lat]).addTo(this.map);
        this._popupDireccion = new maplibregl.Popup({ offset: 38, anchor: 'bottom', maxWidth: '300px', className: 'client-popup', closeOnClick: false, focusAfterOpen: false })
            .setLngLat([d.lng, d.lat]).setHTML(html).addTo(this.map);
        // El pin queda debajo del centro para que la ficha entre completa arriba
        this.map.flyTo({ center: [d.lng, d.lat], zoom: 16, duration: 800, offset: this.bajadaParaPopup(this._popupDireccion) });
        this._popupDireccion.on('close', () => { if (this._popupDireccion) this.quitarPinDireccion(); });
    },

    onDrawUpdate(e) {
        const data = this.draw.getAll();
        if (data.features.length === 0) return;

        const lastFeature = data.features[data.features.length - 1];

        // Si estamos en modo de dibujar zona personalizada
        if (this.isDrawingCustomZone) {
            this.pendingCustomZoneFeature = lastFeature;
            this.draw.delete(lastFeature.id); // Remove from draw tools immediately
            this.isDrawingCustomZone = false;

            // Trigger UI modal
            if (window.UI) {
                UI.showCustomZoneModal();
            }
            return;
        }

        // --- MODO SELECCIÓN NORMAL (Imprimir) ---
        // Si hay más de un polígono, quedarnos sólo con el último
        if (data.features.length > 1) {
            this.draw.deleteAll();
            this.draw.add(lastFeature);
        }

        const polygon = this.draw.getAll().features[0];

        // Usar Turf.js para cruzar con los clientes
        const selectedIds = [];
        DataService.data.clientes.forEach(c => {
            if (!isNaN(c.Latitud) && !isNaN(c.Longitud)) {
                const pt = turf.point([c.Longitud, c.Latitud]);
                if (turf.booleanPointInPolygon(pt, polygon)) {
                    selectedIds.push(c.ID);
                }
            }
        });

        if (window.UI && selectedIds.length > 0) {
            UI.handleMapSelection(selectedIds);
        } else if (selectedIds.length === 0) {
            alert('No se encontraron clientes dentro del área dibujada.');
            this.draw.deleteAll();
            if (window.UI) UI.clearMapSelection();
        }
    },

    onDrawDelete() {
        if (window.UI) UI.clearMapSelection();
    },

    clearDrawSelection() {
        if (this.draw) {
            this.draw.deleteAll();
        }
    },

    addLayerControlPanel() {
        // Create an absolute positioned panel for MapLibre since it doesn't use L.Control
        const container = document.createElement('div');
        container.className = 'map-layer-panel';
        container.id = 'panel-capas';
        container.hidden = true;
        container.innerHTML = '<div class="layer-panel-header"><span>Capas</span><button type="button" class="hdr-icono" aria-label="Cerrar capas"><i class="fas fa-times"></i></button></div>';
        container.querySelector('button').onclick = () => this.togglePanelCapas(false);

        const body = document.createElement('div');
        body.className = 'layer-panel-body';
        container.appendChild(body);

        // Toggle rows
        const toggles = [
            { id: 'show-clients', icon: 'fa-store', label: 'Clientes', default: true },
            { id: 'color-freq', icon: 'fa-palette', label: 'Color por día de visita', default: false },
            { id: 'show-promoter-zones', icon: 'fa-draw-polygon', label: 'Zonas de Promotores', default: false }
        ];

        toggles.forEach(t => {
            const row = document.createElement('label');
            row.className = 'layer-panel-row layer-panel-toggle';

            const icon = document.createElement('i');
            icon.className = `fas ${t.icon} layer-panel-icon`;
            row.appendChild(icon);

            const label = document.createElement('span');
            label.className = 'layer-panel-label';
            label.textContent = t.label;
            row.appendChild(label);

            const switchWrap = document.createElement('span');
            switchWrap.className = 'layer-panel-switch';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = `floating-${t.id}`;
            cb.checked = t.default;
            const slider = document.createElement('span');
            slider.className = 'layer-panel-slider';
            switchWrap.appendChild(cb);
            switchWrap.appendChild(slider);
            row.appendChild(switchWrap);

            cb.onchange = () => {
                if (t.id === 'show-clients') {
                    if (window.UI) UI.applyClientFilters();
                } else if (t.id === 'color-freq') {
                    this.applyClientPaint();
                    if (this.map && this.map.getLayer('promoter-zones-fill')) {
                        const zoneColorProp = cb.checked ? 'FrecuenciaColor' : 'PromotorColor';
                        this.map.setPaintProperty('promoter-zones-fill', 'fill-color', ['get', zoneColorProp]);
                        this.map.setPaintProperty('promoter-zones-line', 'line-color', ['get', zoneColorProp]);
                    }
                } else if (t.id === 'show-promoter-zones') {
                    if (this.map && this.map.getLayer('promoter-zones-fill')) {
                        const visibility = cb.checked ? 'visible' : 'none';
                        this.map.setLayoutProperty('promoter-zones-fill', 'visibility', visibility);
                        this.map.setLayoutProperty('promoter-zones-line', 'visibility', visibility);
                    }
                }
            };

            body.appendChild(row);
        });

        // ── Capa Venta: toggle + mes + estado ──
        const ventaWrap = document.createElement('div');
        ventaWrap.className = 'layer-panel-venta';

        const ventaRow = document.createElement('label');
        ventaRow.className = 'layer-panel-row layer-panel-toggle';
        const ventaIcon = document.createElement('i');
        ventaIcon.className = 'fas fa-beer-mug-empty layer-panel-icon';
        const ventaLabel = document.createElement('span');
        ventaLabel.className = 'layer-panel-label';
        ventaLabel.id = 'venta-label';
        ventaLabel.textContent = 'Ventas';
        const ventaSwitch = document.createElement('span');
        ventaSwitch.className = 'layer-panel-switch';
        const ventaCb = document.createElement('input');
        ventaCb.type = 'checkbox';
        ventaCb.id = 'floating-show-venta';
        ventaCb.checked = this.ventaVisible;
        const ventaSlider = document.createElement('span');
        ventaSlider.className = 'layer-panel-slider';
        ventaSwitch.appendChild(ventaCb);
        ventaSwitch.appendChild(ventaSlider);
        ventaRow.appendChild(ventaIcon);
        ventaRow.appendChild(ventaLabel);
        ventaRow.appendChild(ventaSwitch);
        ventaCb.onchange = () => this.setVentaVisible(ventaCb.checked);
        ventaWrap.appendChild(ventaRow);

        // Sub-switches: qué unidades se pintan (CVZA, NABS o ambas)
        const crearVentaUnitRow = (unidad, texto, icono) => {
            const row = document.createElement('label');
            row.className = 'layer-panel-row layer-panel-toggle layer-panel-sub';

            const icon = document.createElement('i');
            icon.className = `fas ${icono} layer-panel-icon`;
            row.appendChild(icon);

            const lbl = document.createElement('span');
            lbl.className = 'layer-panel-label';
            lbl.textContent = texto;
            row.appendChild(lbl);

            const wrap = document.createElement('span');
            wrap.className = 'layer-panel-switch';
            const cb = document.createElement('input');
            cb.type = 'checkbox';
            cb.id = `floating-venta-${unidad}`;
            cb.checked = !!this.getVentaUnidades()[unidad];
            const slider = document.createElement('span');
            slider.className = 'layer-panel-slider';
            wrap.appendChild(cb);
            wrap.appendChild(slider);
            row.appendChild(wrap);

            cb.onchange = () => this.setVentaUnidades({ [unidad]: cb.checked });
            return row;
        };
        ventaWrap.appendChild(crearVentaUnitRow('cerveza', 'CVZA', 'fa-beer-mug-empty'));
        ventaWrap.appendChild(crearVentaUnitRow('nabs', 'NABS', 'fa-bottle-water'));

        // Mes (debajo de los switches de unidad): muestra solo mes abreviado (ENE..DIC)
        const monthRow = document.createElement('div');
        monthRow.className = 'layer-panel-row layer-panel-style-row';
        const monthLabel = document.createElement('span');
        monthLabel.className = 'layer-panel-label';
        monthLabel.textContent = 'Mes';
        const monthSelect = document.createElement('select');
        monthSelect.id = 'venta-month';
        monthSelect.className = 'layer-panel-select';
        const MESES_CORTOS = ['ENE', 'FEB', 'MAR', 'ABR', 'MAY', 'JUN', 'JUL', 'AGO', 'SEP', 'OCT', 'NOV', 'DIC'];
        const defMonth = this.getDefaultVentaMonth();
        const [defY, defM] = defMonth.split('-').map(Number);
        for (let offset = 11; offset >= 0; offset--) {
            const d = new Date(defY, defM - 1 - offset, 1);
            const val = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
            const opt = document.createElement('option');
            opt.value = val;
            opt.textContent = MESES_CORTOS[d.getMonth()];
            if (val === defMonth) opt.selected = true;
            monthSelect.appendChild(opt);
        }
        monthSelect.onchange = () => {
            if (this.ventaVisible) this.reloadVentas(false);
        };
        monthRow.appendChild(monthLabel);
        monthRow.appendChild(monthSelect);
        ventaWrap.appendChild(monthRow);

        const status = document.createElement('div');
        status.id = 'venta-status';
        status.className = 'layer-panel-status';
        ventaWrap.appendChild(status);

        body.appendChild(ventaWrap);
        this.updateVentaStatus();

        // ── Capa EDF: toggle + estado ──
        const heladerasWrap = document.createElement('div');
        heladerasWrap.className = 'layer-panel-venta';

        const hRow = document.createElement('label');
        hRow.className = 'layer-panel-row layer-panel-toggle';
        const hIcon = document.createElement('i');
        hIcon.className = 'fas fa-snowflake layer-panel-icon';
        const hLabel = document.createElement('span');
        hLabel.className = 'layer-panel-label';
        hLabel.textContent = 'EDF';
        const hSwitch = document.createElement('span');
        hSwitch.className = 'layer-panel-switch';
        const hCb = document.createElement('input');
        hCb.type = 'checkbox';
        hCb.id = 'floating-show-heladeras';
        hCb.checked = localStorage.getItem('surcala_heladeras_visible') === '1';
        const hSlider = document.createElement('span');
        hSlider.className = 'layer-panel-slider';
        hSwitch.appendChild(hCb);
        hSwitch.appendChild(hSlider);
        hRow.appendChild(hIcon);
        hRow.appendChild(hLabel);
        hRow.appendChild(hSwitch);
        hCb.onchange = () => this.setHeladerasVisible(hCb.checked);
        heladerasWrap.appendChild(hRow);

        const hStatus = document.createElement('div');
        hStatus.id = 'heladeras-status';
        hStatus.className = 'layer-panel-status';
        heladerasWrap.appendChild(hStatus);

        body.appendChild(heladerasWrap);
        this.updateHeladerasStatus();

        // Capa Potenciales (negocios que no compran): toggle + estado
        const noCliWrap = document.createElement('div');
        noCliWrap.className = 'layer-panel-venta';

        const nRow = document.createElement('label');
        nRow.className = 'layer-panel-row layer-panel-toggle';
        nRow.title = 'Negocios que no compran, potenciales clientes';
        const nIcon = document.createElement('i');
        nIcon.className = 'fas fa-user-plus layer-panel-icon';
        const nLabel = document.createElement('span');
        nLabel.className = 'layer-panel-label';
        nLabel.textContent = 'Potenciales';
        const nSwitch = document.createElement('span');
        nSwitch.className = 'layer-panel-switch';
        const nCb = document.createElement('input');
        nCb.type = 'checkbox';
        nCb.id = 'floating-show-noclientes';
        nCb.checked = localStorage.getItem('surcala_noclientes_visible') === '1';
        const nSlider = document.createElement('span');
        nSlider.className = 'layer-panel-slider';
        nSwitch.appendChild(nCb);
        nSwitch.appendChild(nSlider);
        nRow.appendChild(nIcon);
        nRow.appendChild(nLabel);
        nRow.appendChild(nSwitch);
        nCb.onchange = () => this.setNoClientesVisible(nCb.checked);
        noCliWrap.appendChild(nRow);

        const nStatus = document.createElement('div');
        nStatus.id = 'noclientes-status';
        nStatus.className = 'layer-panel-status';
        noCliWrap.appendChild(nStatus);

        body.appendChild(noCliWrap);

        // Leyenda sobre el mapa: ■ CCC (verde) · ■ CNC (rojo)
        const legend = document.createElement('div');
        legend.id = 'ccc-cnc-legend';
        legend.className = 'layer-panel-legend';
        [['ccc', 'CCC', 'Cliente con compra'], ['cnc', 'CNC', 'Cliente sin compra']].forEach(([cls, txt, tip]) => {
            const item = document.createElement('span');
            item.className = 'layer-panel-legend-item';
            item.title = tip;
            const dot = document.createElement('span');
            dot.className = 'layer-panel-legend-dot ' + cls;
            const label = document.createElement('span');
            label.textContent = txt;
            item.appendChild(dot);
            item.appendChild(label);
            legend.appendChild(item);
        });
        this.map.getContainer().appendChild(legend);

        this.map.getContainer().appendChild(container);
        this.addCapasChips(body);
    },

    // Dibuja la posición del usuario como capas del mapa, siempre debajo de los clientes,
    // para que el punto del cliente quede arriba y se pueda tocar.
    drawMiUbicacion() {
        if (!this.map || !this.isLoaded || !this._miUbicacion) return;
        const u = this._miUbicacion;
        const data = {
            type: 'FeatureCollection',
            features: [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [u.lng, u.lat] } }]
        };
        const src = this.map.getSource('mi-ubicacion');
        if (src) {
            src.setData(data);
        } else {
            this.map.addSource('mi-ubicacion', { type: 'geojson', data });
        }
        if (!this.map.getLayer('mi-ubicacion-precision')) {
            this.map.addLayer({
                id: 'mi-ubicacion-precision',
                type: 'circle',
                source: 'mi-ubicacion',
                paint: {
                    'circle-radius': 0,
                    'circle-color': '#1da1f2',
                    'circle-opacity': 0.15,
                    'circle-stroke-color': '#1da1f2',
                    'circle-stroke-width': 1,
                    'circle-stroke-opacity': 0.4
                }
            });
        }
        if (!this.map.getLayer('mi-ubicacion-punto')) {
            this.map.addLayer({
                id: 'mi-ubicacion-punto',
                type: 'circle',
                source: 'mi-ubicacion',
                paint: {
                    'circle-radius': 7,
                    'circle-color': '#1da1f2',
                    'circle-stroke-color': '#ffffff',
                    'circle-stroke-width': 2
                }
            });
        }
        this.bajarMiUbicacion();
        this.updateMiUbicacionPrecision();
    },

    // Deja las capas de mi ubicación debajo de todas las capas propias (zonas, clientes, potenciales)
    bajarMiUbicacion() {
        if (!this.map || !this.map.getLayer('mi-ubicacion-punto')) return;
        const propias = ['promoter-zones-fill', 'promoter-zones-line', 'custom-zones-fill', 'custom-zones-line',
            'clients-points', 'clients-heladeras', 'noclientes-points', 'noclientes-alerta'];
        const capas = this.map.getStyle().layers.map(l => l.id);
        const primera = capas.find(id => propias.indexOf(id) > -1);
        if (!primera) return;
        this.map.moveLayer('mi-ubicacion-punto', primera);
        this.map.moveLayer('mi-ubicacion-precision', 'mi-ubicacion-punto');
    },

    // Radio del círculo de precisión en píxeles según el zoom (la precisión viene en metros)
    updateMiUbicacionPrecision() {
        if (!this.map || !this._miUbicacion || !this.map.getLayer('mi-ubicacion-precision')) return;
        const u = this._miUbicacion;
        const metrosPorPixel = 78271.517 * Math.cos(u.lat * Math.PI / 180) / Math.pow(2, this.map.getZoom());
        const radio = Math.min(u.precision / metrosPorPixel, 400);
        this.map.setPaintProperty('mi-ubicacion-precision', 'circle-radius', radio > 7 ? radio : 0);
    },

    clearAll() {
        if (!this.map || !this.isLoaded) return;
        const layers = ['clients-heladeras', 'clients-points', 'noclientes-alerta', 'noclientes-points', 'promoter-zones-line', 'promoter-zones-fill', 'custom-zones-line', 'custom-zones-fill'];
        layers.forEach(l => { if (this.map.getLayer(l)) this.map.removeLayer(l); });

        const sources = ['clients', 'promoter-zones', 'custom-zones', 'noclientes'];
        sources.forEach(s => { if (this.map.getSource(s)) this.map.removeSource(s); });
    },

    renderAll() {
        if (!this.map || !this.isLoaded) return;
        this.clearAll();

        const clientes = DataService.data.clientes;

        // --- 1. Prepare GeoJSON for Clients ---
        const clientFeatures = this.buildClientFeatures();

        // --- Add Source & Layer for Clients ---
        this.map.addSource('clients', { type: 'geojson', data: { type: 'FeatureCollection', features: clientFeatures } });

        // --- Zonas de promotores: polígonos dibujados en Axum (zonas_promotores.json) ---
        // Ya no se calculan a partir de los clientes. Se unen al promotor por nombre.
        const ZONA_COLOR = { 'LU-JU': '#818cf8', 'MA-VI': '#34d399', 'MI-SA': '#fbbf24' };
        const normNombre = s => (s || '').toString().trim().toUpperCase().replace(/\s+/g, ' ');
        const promoterFeatures = [];
        (DataService.promoterZones || []).forEach(z => {
            const prom = DataService.data.promotores.find(p => normNombre(p.Nombre) === normNombre(z.promotor));
            if (!prom) {
                console.warn('[Zonas Surcala] Zona de Axum sin promotor en la base: "' + z.promotor + '" (' + z.grupo + ')');
                return;
            }
            promoterFeatures.push({
                type: 'Feature',
                geometry: z.geometry,
                properties: {
                    PromotorID: prom.ID,
                    PromotorName: prom.Nombre,
                    PromotorColor: prom.Color,
                    FrecuenciaGrupo: z.grupo,
                    FrecuenciaColor: ZONA_COLOR[z.grupo] || '#e2e8f0',
                    PromFreqID: prom.ID + '_' + z.grupo
                }
            });
        });

        // --- Add Source & Layers for Promoter Zones ---
        this.map.addSource('promoter-zones', { type: 'geojson', data: { type: 'FeatureCollection', features: promoterFeatures } });

        const showZonesInput = document.getElementById('floating-show-promoter-zones');
        const showZones = showZonesInput ? showZonesInput.checked : false;
        const initialVisibility = showZones ? 'visible' : 'none';
        const zoneColorProp = document.getElementById('floating-color-freq')?.checked ? 'FrecuenciaColor' : 'PromotorColor';

        this.map.addLayer({
            id: 'promoter-zones-fill',
            type: 'fill',
            source: 'promoter-zones',
            layout: { visibility: initialVisibility },
            paint: {
                'fill-color': ['get', zoneColorProp],
                'fill-opacity': 0.2
            }
        });

        this.map.addLayer({
            id: 'promoter-zones-line',
            type: 'line',
            source: 'promoter-zones',
            layout: { visibility: initialVisibility },
            paint: {
                'line-color': ['get', zoneColorProp],
                'line-width': 2,
                'line-dasharray': [2, 2],
                'line-opacity': 0.8
            }
        });

        this.map.addLayer({
            id: 'clients-points',
            type: 'circle',
            source: 'clients',
            // Los clientes con EDF no muestran punto: los reemplaza el copo (clients-heladeras)
            filter: ['==', 'Heladeras', 0],
            layout: { visibility: 'visible' },
            paint: {
                'circle-radius': 6,
                'circle-color': this.getClientColorExpression(),
                'circle-opacity': 1.0
            }
        });
        this.applyClientPaint();

        // Capa de heladeras (estrella) sobre el mismo source de clientes
        this.addHeladerasLayer();

        // Capa Potenciales (no clientes): puntos propios, encima de los clientes
        this.addNoClientesLayer();


        if (clientFeatures.length > 0 && !this._hasAutoCentered) {
            const bounds = new maplibregl.LngLatBounds();
            clientFeatures.forEach(f => bounds.extend(f.geometry.coordinates));
            this.map.fitBounds(bounds, { padding: { top: 120, bottom: 50, left: 50, right: 70 }, duration: 1000 });
            this._hasAutoCentered = true;
        }

        // Capa Venta: el color de los puntos ya refleja verde/rojo; solo actualizamos el estado
        this.updateVentaStatus();

        // Render custom zones
        this.renderCustomZones();

        // renderAll recrea las capas sin filtro: reaplicar el filtro del panel izquierdo
        // para que nunca aparezca el total de clientes tras un re-render
        if (window.UI) UI.applyClientFilters();

        // Mi ubicación vuelve a quedar debajo de las capas recién creadas
        this.drawMiUbicacion();
    },

    // ── Capa Venta ─────────────────────────────────────────────
    getDefaultVentaMonth() {
        if (typeof getCommercialMonth === 'function' && typeof emcalaHoy === 'function') {
            return getCommercialMonth(emcalaHoy());
        }
        const now = new Date();
        return now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0');
    },

    getVentaMonth() {
        const el = document.getElementById('venta-month');
        return (el && el.value) ? el.value : this.getDefaultVentaMonth();
    },

    setVentaStatus(text, kind) {
        const el = document.getElementById('venta-status');
        if (!el) return;
        el.textContent = text;
        el.className = 'layer-panel-status' + (kind ? ' ' + kind : '');
    },

    // Unidades activas de la capa Venta (por defecto: CVZA + NABS)
    getVentaUnidades() {
        if (!this.ventaUnidades) this.ventaUnidades = { cerveza: true, nabs: true };
        return this.ventaUnidades;
    },

    // ¿Hay al menos una unidad activa?
    hasVentaUnits() {
        const u = this.getVentaUnidades();
        return !!(u.cerveza || u.nabs);
    },

    // Etiqueta de las unidades activas: "CVZA", "NABS" o "CVZA + NABS"
    getVentaUnitsLabel() {
        const u = this.getVentaUnidades();
        const activas = [];
        if (u.cerveza) activas.push('CVZA');
        if (u.nabs) activas.push('NABS');
        return activas.length ? activas.join(' + ') : 'sin unidades';
    },

    // Cambia las unidades que se pintan (no vuelve a consultar al Planificador)
    setVentaUnidades(cambios) {
        const u = this.getVentaUnidades();
        if (typeof cambios.cerveza === 'boolean') u.cerveza = cambios.cerveza;
        if (typeof cambios.nabs === 'boolean') u.nabs = cambios.nabs;
        try { localStorage.setItem('surcala_venta_unidades', JSON.stringify(u)); } catch (e) { }
        this.refreshClientsVenta();
    },

    updateVentaStatus() {
        if (!this.ventaVisible) {
            this.setVentaStatus('Capa desactivada.', '');
            return;
        }
        const month = this.getVentaMonth();
        const unitsLabel = this.getVentaUnitsLabel();
        const v = DataService.ventas;
        if (!v || v.cMonth !== month) {
            this.setVentaStatus('Activá la capa para cargar la venta de ' + month + '.', '');
            return;
        }
        const s = DataService.getVentasStatsUnidades(v, this.getVentaUnidades());
        if (!s || s.total === 0) {
            const cccTot = s ? (s.cccTotal || 0) : 0;
            if (cccTot > 0) {
                this.setVentaStatus(month + ': el Planificador informa ' + cccTot + ' clientes con compra de ' + unitsLabel + ', pero sin códigos para geolocalizar (datos históricos).', '');
            } else {
                this.setVentaStatus('Sin clientes con compra de ' + unitsLabel + ' en ' + month + '.', '');
            }
            return;
        }
        const sinCoords = s.enBase - s.conCoords;
        let txt = month + ': ' + s.total + ' clientes con compra de ' + unitsLabel + ' · ' + s.conCoords + ' en el mapa';
        if (sinCoords > 0) txt += ' · ' + sinCoords + ' sin coordenadas';
        if (s.sinMatch > 0) txt += ' · ' + s.sinMatch + ' sin match en la base';
        const u = this.getVentaUnidades();
        if (u.cerveza && u.nabs && (!v.codesNabs || v.codesNabs.size === 0) && (v.cccNabsTotal || 0) > 0) {
            txt += ' · NABS sin códigos en este mes';
        }
        this.setVentaStatus(txt, '');
    },

    // Construye los features de clientes con Venta / VentaCvza / VentaNabs (1 = compró, 0 = no compró)
    buildClientFeatures() {
        const features = [];
        DataService.data.clientes.forEach(c => {
            if (isNaN(c.Latitud) || isNaN(c.Longitud)) return;
            const sup = DataService.getSupervisor(c.SupervisorID);
            const prom = DataService.getPromotor(c.PromotorID);
            const comproCvza = DataService.isVentaCliente(c.Codigo, 'cerveza');
            const comproNabs = DataService.isVentaCliente(c.Codigo, 'nabs');
            // Verde = compró CVZA o NABS (o ambas). Rojo = no compró ninguna. No depende de los sub-switches.
            const compro = comproCvza || comproNabs;
            const hel = DataService.getHeladerasCliente(c.Codigo);
            const ventaActiva = this.isVentaActive();
            features.push({
                type: 'Feature',
                geometry: { type: 'Point', coordinates: [c.Longitud, c.Latitud] },
                properties: {
                    ID: c.ID,
                    Codigo: c.Codigo,
                    Nombre: c.Nombre,
                    Direccion: c.Direccion,
                    Localidad: c.Localidad,
                    Zona: c.Zona,
                    Vendedor: c.Vendedor,
                    SupervisorID: c.SupervisorID,
                    SupervisorName: sup ? sup.Nombre : '',
                    SupervisorColor: sup ? sup.Color : '#666',
                    PromotorID: c.PromotorID,
                    PromotorName: prom ? prom.Nombre : '',
                    PromotorColor: prom ? prom.Color : '#666',
                    FrecuenciaColor: c.FrecuenciaColor,
                    FrecuenciaGrupo: c.FrecuenciaGrupo,
                    Venta: compro ? 1 : 0,
                    VentaCvza: comproCvza ? 1 : 0,
                    VentaNabs: comproNabs ? 1 : 0,
                    VentaEstado: ventaActiva ? (compro ? 1 : 0) : -1,
                    Heladeras: hel ? hel.total : 0
                }
            });
        });
        return features;
    },

    // ── Capa EDF: copo de nieve junto al punto del cliente ──
    HELADERA_STAR_COLORS: { ccc: '#16a34a', cnc: '#dc2626', neutro: '#94a3b8' },
    // Id único de la imagen del copo: lo usan el registro (addImage) y la capa (icon-image)
    HELADERA_ICON_ID: 'heladera-edf-icon',

    // Carácter del glifo fa-snowflake tal como lo calcula Font Awesome en la página (el mismo que ve la ficha)
    getSnowflakeChar() {
        const el = document.createElement('i');
        el.className = 'fas fa-snowflake';
        el.style.position = 'absolute';
        el.style.visibility = 'hidden';
        document.body.appendChild(el);
        const content = getComputedStyle(el, '::before').content;
        el.remove();
        const ch = (content || '').replace(/^["']|["']$/g, '');
        return (ch && ch !== 'none' && ch !== 'normal') ? ch : '\uf2dc';
    },

    // Registra el copo EDF como imagen SDF (se tiñe con icon-color).
    // Usa el glifo real de Font Awesome, así el mapa y la ficha muestran el mismo icono.
    // Devuelve false si la fuente todavía no cargó; en ese caso vuelve a crear la capa cuando esté lista.
    addHeladerasIcons() {
        const imgId = this.HELADERA_ICON_ID;
        if (this.map.hasImage(imgId)) return true;
        const fontSpec = '900 100px "Font Awesome 6 Free"';
        if (!document.fonts.check(fontSpec)) {
            document.fonts.load(fontSpec).then(() => {
                if (this.map && this.isLoaded) this.addHeladerasLayer();
            }).catch(() => {});
            return false;
        }
        const ch = this.getSnowflakeChar();
        const size = 128; // canvas 128 con pixelRatio 2 → 64 px lógicos, nítido en pantalla
        const target = 120; // el glifo ocupa 120 px del canvas
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d');
        ctx.fillStyle = '#ffffff';
        ctx.textAlign = 'left';
        ctx.textBaseline = 'alphabetic';
        // Medimos a 100 px y escalamos para centrar el glifo exacto en el canvas
        ctx.font = fontSpec;
        const m = ctx.measureText(ch);
        const aL = m.actualBoundingBoxLeft, aR = m.actualBoundingBoxRight;
        const aA = m.actualBoundingBoxAscent, aD = m.actualBoundingBoxDescent;
        const k = target / Math.max(aL + aR, aA + aD);
        ctx.font = '900 ' + (100 * k).toFixed(2) + 'px "Font Awesome 6 Free"';
        const x = (size - (aL + aR) * k) / 2 + aL * k;
        const y = (size - (aA + aD) * k) / 2 + aA * k;
        ctx.fillText(ch, x, y);
        this.map.addImage(imgId, ctx.getImageData(0, 0, size, size), { pixelRatio: 2, sdf: true });
        return true;
    },

    // Copo EDF: CCC/CNC si Venta está activa; si no, el color por defecto del cliente (promotor/frecuencia)
    addHeladerasLayer() {
        if (!this.map || !this.isLoaded || !this.map.getSource('clients')) return;
        if (!this.addHeladerasIcons()) return;
        if (this.map.getLayer('clients-heladeras')) this.map.removeLayer('clients-heladeras');
        this.map.addLayer({
            id: 'clients-heladeras',
            type: 'symbol',
            source: 'clients',
            filter: ['>', 'Heladeras', 0],
            layout: {
                'icon-image': this.HELADERA_ICON_ID,
                'icon-size': 0.26,
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'icon-offset': [0, 0],
                'visibility': this.isHeladerasVisible() ? 'visible' : 'none'
            },
            paint: {
                'icon-color': this.getClientColorExpression()
            }
        });
        this.refreshHeladerasFilter();
        // Reaplicar el filtro de Filtros/selección activo sobre la capa recién creada
        if (window.UI && UI.activeClients) this.updateClientVisibility(UI.activeClients, true);
    },

    isHeladerasVisible() {
        const cb = document.getElementById('floating-show-heladeras');
        return cb ? cb.checked : (localStorage.getItem('surcala_heladeras_visible') === '1');
    },

    // Switch "Clientes": si está apagado, también se ocultan los copos EDF
    isClientesVisible() {
        const cb = document.getElementById('floating-show-clients');
        return cb ? cb.checked : true;
    },

    refreshHeladerasFilter() {
        if (!this.map || !this.map.getLayer('clients-heladeras')) return;
        this.map.setPaintProperty('clients-heladeras', 'icon-color', this.getClientColorExpression());
        // Los copos EDF se ven aunque el switch de Clientes esté apagado
        const visible = this.isHeladerasVisible();
        this.map.setLayoutProperty('clients-heladeras', 'visibility', visible ? 'visible' : 'none');
        this.updateHeladerasStatus();
    },

    setHeladerasVisible(on) {
        localStorage.setItem('surcala_heladeras_visible', on ? '1' : '0');
        this.refreshHeladerasFilter();
        // Cambiar EDF cambia qué cliente se dibuja como punto y cuál como copo
        if (window.UI) UI.applyClientFilters();
    },

    updateHeladerasStatus() {
        const el = document.getElementById('heladeras-status');
        if (!el) return;
        if (!this.isHeladerasVisible()) { el.textContent = 'Capa EDF desactivada.'; return; }
        const s = DataService.getHeladerasStats();
        if (!s) { el.textContent = 'Sin base EDF cargada (Configuración).'; return; }
        const enMapa = DataService.data.clientes.filter(c => DataService.getHeladerasCliente(c.Codigo) && !isNaN(c.Latitud) && !isNaN(c.Longitud)).length;
        let txt = s.equipos + ' equipos en ' + s.clientes + ' clientes · ' + enMapa + ' en el mapa';
        if (s.sinMatch > 0) txt += ' · ' + s.sinMatch + ' sin match en la base';
        el.textContent = txt;
    },

    // La capa Venta está activa si el toggle está encendido y los datos son del mes seleccionado
    isVentaActive() {
        const v = DataService.ventas;
        return !!(this.ventaVisible && v && v.cMonth === this.getVentaMonth());
    },

    // Expresión de color del punto: verde/rojo con Venta activa, si no el color de promotor o de frecuencia
    getClientColorExpression() {
        if (this.isVentaActive()) {
            return ['case', ['==', ['get', 'Venta'], 1], '#16a34a', '#dc2626'];
        }
        const colorProp = document.getElementById('floating-color-freq')?.checked ? 'FrecuenciaColor' : 'PromotorColor';
        return ['get', colorProp];
    },

    // Aplica el color de los puntos de clientes según el estado actual
    applyClientPaint() {
        if (!this.map || !this.map.getLayer('clients-points')) return;
        const colorExpr = this.getClientColorExpression();
        this.map.setPaintProperty('clients-points', 'circle-color', colorExpr);
        this.map.setPaintProperty('clients-points', 'circle-stroke-width', 0);
        if (this.map.getLayer('clients-heladeras')) {
            this.map.setPaintProperty('clients-heladeras', 'icon-color', colorExpr);
        }
    },

    // Cambia el estado de la capa Venta y carga los datos si hace falta
    async setVentaVisible(on) {
        this.ventaVisible = !!on;
        localStorage.setItem('surcala_venta_visible', on ? '1' : '0');
        if (on) {
            await this.reloadVentas(false);
        } else {
            this._ventaReq = (this._ventaReq || 0) + 1; // invalida cargas en vuelo
            this.refreshClientsVenta();
        }
    },

    // Consulta el Planificador para el mes seleccionado y refresca los colores
    async reloadVentas(force) {
        if (!this.ventaVisible) return;
        const month = this.getVentaMonth();
        const reqId = (this._ventaReq = (this._ventaReq || 0) + 1);
        this.setVentaStatus('Cargando venta de ' + month + '…', 'loading');
        let venta;
        try {
            venta = await DataService.loadVentas(month, force);
        } catch (e) {
            if (reqId !== this._ventaReq) return;
            console.error('[Zonas Surcala] No se pudo cargar la venta:', e);
            DataService.ventas = null;
            this.refreshClientsVenta();
            this.setVentaStatus('No se pudo cargar la venta: ' + e.message, 'error');
            return;
        }
        if (reqId !== this._ventaReq) return;
        DataService.ventas = venta;
        this.refreshClientsVenta();
    },

    // Reescribe los features de clientes (campo Venta) y el color; mantiene los filtros activos
    refreshClientsVenta() {
        if (!this.map || !this.isLoaded) return;
        const src = this.map.getSource('clients');
        if (src) {
            src.setData({ type: 'FeatureCollection', features: this.buildClientFeatures() });
        }
        this.applyClientPaint();
        this.updateVentaStatus();
        this.refreshHeladerasFilter();
    },

    startDrawingCustomZone() {
        this.isDrawingCustomZone = true;
        this.draw.changeMode('draw_polygon');
        this.avisoDibujo();
    },

    savePendingCustomZone(name, color) {
        if (!this.pendingCustomZoneFeature) return;

        const zone = {
            name: name,
            color: color,
            geometry: this.pendingCustomZoneFeature.geometry
        };

        const saved = DataService.saveCustomZone(zone);
        this.pendingCustomZoneFeature = null;
        this.renderCustomZones();
        return saved;
    },

    cancelPendingCustomZone() {
        this.pendingCustomZoneFeature = null;
    },

    renderCustomZones() {
        if (!this.map) return;

        const zones = DataService.getCustomZones();
        const features = zones.filter(z => z.visible !== false).map(z => ({
            type: 'Feature',
            geometry: z.geometry,
            properties: {
                id: z.id,
                name: z.name,
                color: z.color
            }
        }));

        const geojsonData = {
            type: 'FeatureCollection',
            features: features
        };

        if (this.map.getSource('custom-zones')) {
            this.map.getSource('custom-zones').setData(geojsonData);
        } else {
            this.map.addSource('custom-zones', {
                type: 'geojson',
                data: geojsonData
            });

            this.map.addLayer({
                id: 'custom-zones-fill',
                type: 'fill',
                source: 'custom-zones',
                layout: {},
                paint: {
                    'fill-color': ['get', 'color'],
                    'fill-opacity': 0.3
                }
            }, 'clients-points');

            this.map.addLayer({
                id: 'custom-zones-line',
                type: 'line',
                source: 'custom-zones',
                layout: {},
                paint: {
                    'line-color': ['get', 'color'],
                    'line-width': 2
                }
            }, 'clients-points');
        }

        // Handlers de custom-zones: registrar una sola vez
        if (!this._customZoneHandlersBound) {
            this._customZoneHandlersBound = true;

            this.map.on('click', 'custom-zones-fill', (e) => {
                const props = e.features[0].properties;
                // Buscar la geometría por id (no confiar en que el evento la incluya)
                const zona = DataService.getCustomZones().find(z => z.id === props.id);
                const stats = DataService.getZoneStats(
                    zona ? zona.geometry : null,
                    (window.UI && window.UI.activeClients) || null
                );
                new maplibregl.Popup({ className: 'custom-popup' })
                    .setLngLat(e.lngLat)
                    .setHTML(`
                        <div style="padding:6px; min-width:160px;">
                            <h3 style="margin:0 0 8px 0; font-size:14px; color:var(--accent-primary);">${esc(props.name)}</h3>
                            <div style="display:flex; flex-direction:column; gap:4px; font-size:12px; color:var(--text-primary);">
                                <span><i class="fas fa-user-shield" style="display:inline-block; width:16px; color:var(--text-muted);"></i> SPV: <strong>${stats.supervisores}</strong></span>
${stats.especiales.map(e => `                                <span><i class="fas fa-user-shield" style="display:inline-block; width:16px; color:var(--text-muted);"></i> ${esc(e)}: <strong>1</strong></span>`).join('\n')}
                                <span><i class="fas fa-user-tie" style="display:inline-block; width:16px; color:var(--text-muted);"></i> Promotores: <strong>${stats.promotores}</strong></span>
                                <span><i class="fas fa-store" style="display:inline-block; width:16px; color:var(--text-muted);"></i> Clientes: <strong>${stats.clientes}</strong></span>
                            </div>
                        </div>
                    `)
                    .addTo(this.map);
            });

            this.map.on('mouseenter', 'custom-zones-fill', () => {
                if (this.draw && this.draw.getMode() !== 'draw_polygon') {
                    this.map.getCanvas().style.cursor = 'pointer';
                }
            });
            this.map.on('mouseleave', 'custom-zones-fill', () => {
                this.map.getCanvas().style.cursor = '';
            });
        }
    },



    updateClientVisibility(visibleClientIds, globalShowClients) {
        if (!this.map || !this.map.getLayer('clients-points')) return;

        if (!globalShowClients) {
            this.map.setLayoutProperty('clients-points', 'visibility', 'none');
        } else {
            this.map.setLayoutProperty('clients-points', 'visibility', 'visible');
        }

        const idsArray = Array.from(visibleClientIds);
        const activePromFreqIDs = new Set();
        idsArray.forEach(id => {
            const c = DataService.byId && DataService.byId.get(id);
            if (c) activePromFreqIDs.add(c.PromotorID + '_' + (c.FrecuenciaGrupo || 'Sin Frecuencia'));
        });

        // Puntos: clientes del filtro izquierdo. Con EDF encendido, los que tienen heladeras
        // los dibuja el copo; con EDF apagado, todos los clientes filtrados se ven como punto normal.
        const edfOn = this.isHeladerasVisible();
        const inFilter = idsArray.length === 0
            ? ['==', 'ID', 'NONE']
            : ['in', 'ID', ...idsArray];
        const sinEdf = ['==', 'Heladeras', 0];
        this.map.setFilter('clients-points', edfOn ? ['all', sinEdf, inFilter] : inFilter);

        // Copos EDF: solo clientes filtrados con heladeras
        if (this.map.getLayer('clients-heladeras')) {
            this.map.setFilter('clients-heladeras', ['all', ['>', 'Heladeras', 0], inFilter]);
        }
        this.refreshHeladerasFilter();


        if (this.map.getLayer('promoter-zones-fill')) {
            if (activePromFreqIDs.size === 0) {
                this.map.setFilter('promoter-zones-fill', ['==', 'PromFreqID', 'NONE']);
                this.map.setFilter('promoter-zones-line', ['==', 'PromFreqID', 'NONE']);
            } else {
                const promFilter = ['in', 'PromFreqID', ...Array.from(activePromFreqIDs)];
                this.map.setFilter('promoter-zones-fill', promFilter);
                this.map.setFilter('promoter-zones-line', promFilter);
            }
        }
    },



    generatePopupHtml(c) {
        let popupHtml = `<div class="popup-content">`;
        popupHtml += `<div class="popup-client-code">#${esc(c.Codigo || c.ID)}</div>`;
        popupHtml += `<h3>${esc(c.Nombre)}</h3>`;
        if (c.Direccion) popupHtml += `<div class="popup-row"><i class="fas fa-map-marker-alt"></i> ${esc(c.Direccion)}</div>`;
        if (c.Localidad) popupHtml += `<div class="popup-row"><i class="fas fa-map-pin"></i> ${esc(c.Localidad)}</div>`;
        if (c.Zona) popupHtml += `<div class="popup-row"><i class="fas fa-th-large"></i> Zona ${esc(c.Zona)}</div>`;
        if (c.Vendedor) popupHtml += `<div class="popup-row"><i class="fas fa-user"></i> Vendedor: ${esc(c.Vendedor)}</div>`;
        popupHtml += `<div class="popup-divider"></div>`;
        if (c.SupervisorName) popupHtml += `<span class="popup-tag" style="background:${c.SupervisorColor}">${esc(c.SupervisorName)}</span>`;
        if (c.PromotorName) popupHtml += `<span class="popup-tag" style="background:${c.PromotorColor}">${esc(c.PromotorName)}</span>`;
        if (c.FrecuenciaGrupo) popupHtml += `<span class="popup-tag" style="background:${c.FrecuenciaColor}; text-shadow: 0px 1px 2px rgba(0,0,0,0.4);">${esc(c.FrecuenciaGrupo)}</span>`;
        // Solo se listan las unidades compradas (CCC). Si no compró ninguna no se agrega nada:
        // el punto del cliente ya está pintado de rojo (CNC).
        if (this.isVentaActive()) {
            if (Number(c.VentaCvza) === 1) {
                popupHtml += `<span class="popup-tag" style="background:#16a34a">CCC CVZA</span>`;
            }
            if (Number(c.VentaNabs) === 1) {
                popupHtml += `<span class="popup-tag" style="background:#16a34a">CCC NABS</span>`;
            }
        }
        popupHtml += this.generateHeladerasPopupHtml(c);
        popupHtml += `</div>`;
        return popupHtml;
    },

    // Sección de heladeras (EDF) de la ficha: total, modelos, código y series
    generateHeladerasPopupHtml(c) {
        const hel = DataService.getHeladerasCliente(c.Codigo);
        if (!hel || !hel.total) return '';
        const color = this.getStarColorFor(c);
        let html = `<div class="popup-divider"></div>`;
        html += `<div class="popup-edf-head"><span class="popup-star" style="color:${color}"><i class="fas fa-snowflake"></i></span> EDF: <strong>${esc(hel.total)}</strong></div>`;
        hel.grupos.forEach(g => {
            const series = g.series.length ? g.series.map(s => esc(s)).join(', ') : 'sin serie';
            html += `<div class="popup-edf-item">
                <div><strong>${esc(g.cantidad)} x</strong> ${esc(g.producto)} <span class="popup-edf-cod">(Cod. ${esc(g.codProducto || '-')})</span></div>
                <div class="popup-edf-series">Serie: ${series}</div>
            </div>`;
        });
        return html;
    },

    // Color de la estrella de un cliente: verde CCC, rojo CNC, gris sin dato de venta
    getStarColorFor(c) {
        let estado = (c.VentaEstado !== undefined) ? Number(c.VentaEstado) : NaN;
        if (isNaN(estado)) {
            // Cliente crudo (flyToClient): calcular el estado con la venta cargada
            const compro = DataService.isVentaCliente(c.Codigo, 'cerveza')
                || DataService.isVentaCliente(c.Codigo, 'nabs');
            estado = this.isVentaActive() ? (compro ? 1 : 0) : -1;
        }
        if (estado === 1) return this.HELADERA_STAR_COLORS.ccc;
        if (estado === 0) return this.HELADERA_STAR_COLORS.cnc;
        return c.PromotorColor || (DataService.getPromotorById && DataService.getPromotorById(c.PromotorID)?.Color) || this.HELADERA_STAR_COLORS.neutro;
    },

    // Abre el popup del cliente más cercano al punto tocado (p = {x, y} en píxeles del mapa)
    openClientAt(p, recenter = true) {
        if (!this.map) return;
        // Un potencial (no cliente) tiene prioridad si el toque cae sobre su punto
        if (this.isNoClientesVisible() && this.map.getLayer('noclientes-points')) {
            const nf = this.map.queryRenderedFeatures(
                [[p.x - 10, p.y - 10], [p.x + 10, p.y + 10]],
                { layers: ['noclientes-points'] }
            );
            if (nf && nf.length) { this.openNoClientePopup(nf[0], recenter); return; }
        }
        if (!this.map.getLayer('clients-points')) return;
        const r = 16;
        const capas = ['clients-points'];
        if (this.map.getLayer('clients-heladeras')) capas.push('clients-heladeras');
        const feats = this.map.queryRenderedFeatures(
            [[p.x - r, p.y - r], [p.x + r, p.y + r]],
            { layers: capas }
        );
        if (!feats || feats.length === 0) return;
        let best = feats[0];
        let bestD = Infinity;
        feats.forEach(f => {
            const sp = this.map.project(f.geometry.coordinates);
            const d = Math.pow(sp.x - p.x, 2) + Math.pow(sp.y - p.y, 2);
            if (d < bestD) { bestD = d; best = f; }
        });
        const isMobile = window.matchMedia('(max-width: 768px)').matches;
        const popupW = Math.min(340, window.innerWidth - 24) + 'px';
        if (this.hoverPopup) this.hoverPopup.remove();
        if (this._clientPopup) this._clientPopup.remove();
        this._clientPopup = new maplibregl.Popup({
            offset: 15,
            className: 'client-popup',
            maxWidth: popupW,
            closeOnClick: false,
            closeButton: true
        })
            .setLngLat(best.geometry.coordinates)
            .setHTML(this.generatePopupHtml(best.properties))
            .addTo(this.map);
        if (isMobile && recenter) {
            this.map.easeTo({
                center: best.geometry.coordinates,
                duration: 300,
                offset: this.bajadaParaPopup(this._clientPopup)
            });
        } else {
            this.destaparPopup(this._clientPopup);
        }
    },

    // ── Potenciales (no clientes) ──
    addNoClientesLayer() {
        if (!this.map) return;
        const promotores = (DataService.data && DataService.data.promotores) || [];
        const colorDe = (nombre) => {
            const p = promotores.find(x => x.Nombre === nombre);
            return p && p.Color ? p.Color : null;
        };
        const features = DataService.noClientes
            .filter(n => Number.isFinite(n.lat) && Number.isFinite(n.lng))
            .map(n => {
                const color = colorDe(n.promotor);
                const sup = (DataService.data.supervisores || []).find(x => x.Nombre === n.supervisor);
                const pro = promotores.find(x => x.Nombre === n.promotor);
                const par = sup && pro ? sup.ID + '|' + pro.ID : 'SIN';
                return {
                    type: 'Feature',
                    geometry: { type: 'Point', coordinates: [n.lng, n.lat] },
                    properties: {
                        Id: n.id,
                        Local: n.local || '',
                        Direccion: n.direccion || '',
                        Encargado: n.encargado || '',
                        Canal: n.canal || '',
                        Motivo: n.motivo || '',
                        Observaciones: n.observaciones || '',
                        Promotor: n.promotor || '',
                        Supervisor: n.supervisor || '',
                        VisitadoMes: n.visitado_mes || '',
                        Color: color || '#94a3b8',
                        Par: par,
                        // 1 = el promotor no figura entre los activos del mapa
                        Alerta: color ? 0 : 1
                    }
                };
            });
        if (this.map.getLayer('noclientes-alerta')) this.map.removeLayer('noclientes-alerta');
        if (this.map.getLayer('noclientes-points')) this.map.removeLayer('noclientes-points');
        if (this.map.getSource('noclientes')) this.map.removeSource('noclientes');
        this._noClientesFeatures = features;
        this.map.addSource('noclientes', { type: 'geojson', data: { type: 'FeatureCollection', features } });
        const visibility = this.isNoClientesVisible() ? 'visible' : 'none';
        const filtro = this._noClientesFiltro || ['all'];
        this.map.addLayer({
            id: 'noclientes-points',
            type: 'circle',
            source: 'noclientes',
            filter: filtro,
            layout: { 'visibility': visibility },
            paint: {
                'circle-radius': 6,
                'circle-color': ['get', 'Color'],
                'circle-stroke-width': 1.5,
                'circle-stroke-color': '#ffffff',
                'circle-opacity': 0.95
            }
        });
        // Cartel de atención encima del punto cuando el promotor no está activo
        this.addNoClientesAlertIcon();
        this.map.addLayer({
            id: 'noclientes-alerta',
            type: 'symbol',
            source: 'noclientes',
            filter: ['all', ['==', ['get', 'Alerta'], 1], filtro],
            layout: {
                'visibility': visibility,
                'icon-image': this.NOCLIENTES_ALERT_ICON_ID,
                'icon-size': 0.6,
                'icon-allow-overlap': true,
                'icon-ignore-placement': true,
                'icon-offset': [0, -14]
            }
        });
        this.updateNoClientesStatus();
    },

    // Triángulo amarillo con "!" dibujado en canvas (no depende de fuentes del mapa)
    NOCLIENTES_ALERT_ICON_ID: 'noclientes-alerta-icon',
    addNoClientesAlertIcon() {
        if (this.map.hasImage(this.NOCLIENTES_ALERT_ICON_ID)) return;
        const size = 48;
        const c = document.createElement('canvas');
        c.width = size;
        c.height = size;
        const g = c.getContext('2d');
        g.beginPath();
        g.moveTo(size / 2, 4);
        g.lineTo(size - 3, size - 5);
        g.lineTo(3, size - 5);
        g.closePath();
        g.fillStyle = '#f59e0b';
        g.fill();
        g.lineWidth = 3;
        g.strokeStyle = '#ffffff';
        g.stroke();
        g.fillStyle = '#1f2937';
        g.font = 'bold 26px sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'alphabetic';
        g.fillText('!', size / 2, size - 14);
        this.map.addImage(this.NOCLIENTES_ALERT_ICON_ID, g.getImageData(0, 0, size, size));
    },

    // Pares supervisor|promotor (IDs) activos en la cascada de la derecha.
    // restringido = hay algún filtro aplicado; si no, también se ven los potenciales sin promotor conocido.
    updateNoClientesFilter(pares, restringido) {
        const lista = Array.from(pares);
        if (!restringido) lista.push('SIN');
        this._noClientesFiltro = lista.length
            ? ['in', ['get', 'Par'], ['literal', lista]]
            : ['==', ['get', 'Par'], 'NONE'];
        const set = new Set(lista);
        this._noClientesVisibles = (this._noClientesFeatures || []).filter(f => set.has(f.properties.Par)).length;
        if (!this.map) return;
        if (this.map.getLayer('noclientes-points')) this.map.setFilter('noclientes-points', this._noClientesFiltro);
        if (this.map.getLayer('noclientes-alerta')) {
            this.map.setFilter('noclientes-alerta', ['all', ['==', ['get', 'Alerta'], 1], this._noClientesFiltro]);
        }
        this.updateNoClientesStatus();
    },

    isNoClientesVisible() {
        const cb = document.getElementById('floating-show-noclientes');
        return cb ? cb.checked : (localStorage.getItem('surcala_noclientes_visible') === '1');
    },

    setNoClientesVisible(on) {
        try { localStorage.setItem('surcala_noclientes_visible', on ? '1' : '0'); } catch (e) { /* sin storage: solo cambia en esta sesión */ }
        ['noclientes-points', 'noclientes-alerta'].forEach(l => {
            if (this.map && this.map.getLayer(l)) {
                this.map.setLayoutProperty(l, 'visibility', on ? 'visible' : 'none');
            }
        });
        this.updateNoClientesStatus();
    },

    updateNoClientesStatus() {
        const el = document.getElementById('noclientes-status');
        if (!el) return;
        if (!this.isNoClientesVisible()) { el.textContent = 'Capa Potenciales desactivada.'; return; }
        const total = DataService.noClientes.length;
        if (total === 0) { el.textContent = 'Sin potenciales cargados.'; return; }
        const sinActivo = DataService.noClientes.filter(n => Number.isFinite(n.lat) && Number.isFinite(n.lng)
            && !((DataService.data.promotores || []).some(p => p.Nombre === n.promotor))).length;
        const visibles = this._noClientesVisibles !== undefined ? this._noClientesVisibles : total;
        el.textContent = visibles + ' de ' + total + ' potenciales (negocios que no compran)'
            + (sinActivo ? ' · ' + sinActivo + ' con promotor no activo' : '');
    },

    openNoClientePopup(feature, recenter) {
        const p = feature.properties;
        const row = (icon, txt) => txt ? `<div class="popup-row"><i class="fas ${icon}"></i> ${esc(txt)}</div>` : '';
        let html = `<div class="popup-content">`;
        html += `<div class="popup-client-code">Potencial (no cliente)</div>`;
        html += `<h3>${esc(p.Local || 'Sin nombre')}</h3>`;
        html += row('fa-map-marker-alt', p.Direccion);
        html += row('fa-user', p.Encargado ? 'Encargado/a: ' + p.Encargado : '');
        html += row('fa-store', p.Canal ? 'Canal: ' + p.Canal : '');
        html += `<div class="popup-divider"></div>`;
        if (p.Motivo) html += `<div class="popup-row"><i class="fas fa-circle-info"></i> Motivo de no compra: ${esc(p.Motivo)}</div>`;
        if (p.Observaciones) html += `<div class="popup-row"><i class="fas fa-comment"></i> ${esc(p.Observaciones)}</div>`;
        if (p.Promotor) html += `<span class="popup-tag" style="background:#8b5cf6">${esc(p.Promotor)}</span>`;
        if (p.Supervisor) html += `<span class="popup-tag" style="background:#6d28d9">${esc(p.Supervisor)}</span>`;
        if (p.Alerta === 1) html += `<div class="popup-row" style="color:#b45309"><i class="fas fa-triangle-exclamation"></i> El promotor no figura como activo: conviene reasignarlo</div>`;
        if (p.VisitadoMes) html += `<div class="popup-row"><i class="fas fa-calendar"></i> Visitado: ${esc(p.VisitadoMes)}</div>`;
        html += `</div>`;

        const isMobile = window.matchMedia('(max-width: 768px)').matches;
        const popupW = Math.min(340, window.innerWidth - 24) + 'px';
        if (this.hoverPopup) this.hoverPopup.remove();
        if (this._clientPopup) this._clientPopup.remove();
        this._clientPopup = new maplibregl.Popup({
            offset: 15,
            className: 'client-popup',
            maxWidth: popupW,
            closeOnClick: false,
            closeButton: true
        })
            .setLngLat(feature.geometry.coordinates)
            .setHTML(html)
            .addTo(this.map);
        if (isMobile && recenter) {
            this.map.easeTo({ center: feature.geometry.coordinates, duration: 300, offset: this.bajadaParaPopup(this._clientPopup) });
        } else {
            this.destaparPopup(this._clientPopup);
        }
    },

    flyToClient(c) {
        if (!this.map || isNaN(c.Latitud) || isNaN(c.Longitud)) return;
        if (this._clientPopup) this._clientPopup.remove();
        this._clientPopup = new maplibregl.Popup({ offset: 15, anchor: 'bottom', className: 'client-popup', focusAfterOpen: false })
            .setLngLat([c.Longitud, c.Latitud])
            .setHTML(this.generatePopupHtml(c))
            .addTo(this.map);
        this.map.flyTo({ center: [c.Longitud, c.Latitud], zoom: 17, duration: 800, offset: this.bajadaParaPopup(this._clientPopup) });
    }
};

window.MapManager = MapManager;
