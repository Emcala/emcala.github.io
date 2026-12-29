// ============================================
// APP INIT - Zonas Surcala
// ============================================
document.addEventListener('DOMContentLoaded', () => {
    // ── Auth check ──
    if (!EmcalaAuth.requireLogin()) return;

    // Preventa consulta el mapa: sin cargar bases, simular ni bajar la cartera a Excel
    document.body.classList.toggle('solo-consulta', EmcalaAuth.hasRole(['preventa']));

    let config = {};
    try {
        config = JSON.parse(localStorage.getItem('surcala_config') || '{}');
    } catch (e) {
        console.warn('No se pudo acceder a localStorage', e);
    }
    
    const lat = config.lat || -34.455;
    const lng = config.lng || -58.818;
    const zoom = config.zoom || 13;

    // Retrasar unos milisegundos la inicialización pesada 
    // para permitir que el navegador pinte la interfaz de "Cargando"
    setTimeout(async () => {
        // Init map
        MapManager.init(lat, lng, zoom);

        // Init UI
        UI.init();

        // Cargar clientes desde la base de Supabase
        try {
            await DataService.loadData();
        } catch (e) {
            console.error('[Zonas Surcala] No se pudieron cargar los clientes:', e);
            alert('No se pudieron cargar los clientes.\n' + (e && e.message ? e.message : '') + '\nRecargá la página; si sigue, revisá la sesión o subí la base desde el botón de carga.');
            return;
        }

        // Base de heladeras (EDF) desde Supabase; nunca bloquea el mapa
        await DataService.loadHeladeras();

        // Potenciales (no clientes) desde Supabase; nunca bloquea el mapa
        await DataService.loadNoClientes();

        // Zonas de promotores dibujadas en Axum; nunca bloquea el mapa
        await DataService.loadPromoterZones();

        // Render UI
        UI.renderUI();
        Favoritos.datosListos = true;

        // Si el mapa ya terminó de cargar antes que los datos, dibujamos ahora.
        // Si no, lo hará el handler map.on('load') de map.js (isLoaded ya es true).
        if (MapManager.isLoaded) {
            MapManager.renderAll();
            UI.applyClientFilters();
            Favoritos.aplicarInicial();
        }
    }, 50);
});
