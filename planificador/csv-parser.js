    // Helper para parsear fecha del CSV (d-mmm-yy) a Objeto Date
    function parseCSVDateToObj(csvDateStr) {
      const parts = csvDateStr.split('-');
      if (parts.length !== 3) return null;
      const day = parseInt(parts[0], 10);
      const months = ['ene', 'feb', 'mar', 'abr', 'may', 'jun', 'jul', 'ago', 'sep', 'oct', 'nov', 'dic'];
      let monthStr = parts[1].toLowerCase();
      if (monthStr === 'sept') monthStr = 'sep'; // Fix for 'sept' variation
      const monthIdx = months.indexOf(monthStr);
      if (monthIdx === -1) return null;
      const year = 2000 + parseInt(parts[2], 10);
      return new Date(year, monthIdx, day);
    }

    // Obtener la fecha del Planificador en base a la fecha del CSV
    function getPlannerDateFromCSVDate(csvDateStr) {
      const date = parseCSVDateToObj(csvDateStr);
      if (!date) return null;
      // Lógica de Preventa: el CSV tiene la fecha de entrega (venta real).
      // La planificación se hizo el día hábil anterior (toma de pedido).
      date.setDate(date.getDate() - 1); // Retroceder 1 día inicial
      // Función auxiliar para saber si es feriado
      function isHoliday(d) {
        const y = d.getFullYear();
        const m = String(d.getMonth() + 1).padStart(2, '0');
        const d_day = String(d.getDate()).padStart(2, '0');
        return HOLIDAYS.includes(`${y}-${m}-${d_day}`);
      }
      // Mientras caiga en un feriado o domingo, seguimos retrocediendo (los sábados SI se trabaja)
      while (isHoliday(date) || date.getDay() === 0) {
        date.setDate(date.getDate() - 1);
      }
      const yyyy = date.getFullYear();
      const mm = String(date.getMonth() + 1).padStart(2, '0');
      const dd = String(date.getDate()).padStart(2, '0');
      return `${yyyy}-${mm}-${dd}`;
    }

    // Procesar texto CSV para MÚLTIPLES fechas a la vez
    // opciones.soloComparar: muestra qué cambiaría y no guarda nada
    // opciones.ajustes: ajustes manuales de la hoja Ajustes de Venta Chess [{dia, cod, cza, nabs, motivo}]
    function parseCSVAndApply(csvText, opciones) {
      const dateInput = document.getElementById('date-input').value;
      const lines = csvText.split('\n');
      if (lines.length < 2) {
        alert('El archivo CSV está vacío.');
        return;
      }
      // Validación estricta del formato CSV
      let validColumns = 0;
      const headerText = lines[0].toLowerCase();
      if (headerText.includes('vendedor')) validColumns++;
      if (headerText.includes('código') || headerText.includes('codigo')) validColumns++;
      if (headerText.includes('cantidades')) validColumns++;
      if (headerText.includes('cliente')) validColumns++;
      if (validColumns < 2) {
        alert('❌ Error: El archivo CSV no tiene el formato correcto.\n\nPor favor, verificá que estás subiendo el reporte de Ventas correcto y no otro archivo.');
        return;
      }
      const h = lines[0].split(';').map(s => s.trim().toLowerCase());
      const cm = {
        date: h.indexOf('descripción período') !== -1 ? h.indexOf('descripción período') : h.indexOf('descripcion periodo'),
        clientId: h.indexOf('cod. cliente'),
        promoter: h.indexOf('descripción vendedor') !== -1 ? h.indexOf('descripción vendedor') : h.indexOf('descripcion vendedor'),
        vendorCode: h.findIndex(x => x === 'vendedor' || x === 'cod. vendedor' || x === 'cód. vendedor' || x === 'cód.vendedor' || x === 'cod vendedor'), // Código VEND del vendedor
        sku: h.indexOf('código') !== -1 ? h.indexOf('código') : h.indexOf('codigo'),
        article: h.indexOf('artículos') !== -1 ? h.indexOf('artículos') + 2 : (h.indexOf('articulos') !== -1 ? h.indexOf('articulos') + 2 : 18),
        brand: h.indexOf('marca') !== -1 ? h.indexOf('marca') + 1 : 20,
        calibreDesc: h.indexOf('calibre') !== -1 ? h.indexOf('calibre') + 1 : 23,
        division: h.indexOf('división') !== -1 ? h.indexOf('división') : h.indexOf('division'),
        category: h.indexOf('unidad de negocio') !== -1 ? h.indexOf('unidad de negocio') + 1 : 35,
        volume: h.indexOf('cantidades totales') !== -1 ? h.indexOf('cantidades totales') : h.indexOf('cantidades vendidas'),
        invoices: h.indexOf('cantidad de facturas')
      };
      // Si algún índice crítico no se encontró, usar defaults históricos
      if (cm.date === -1) cm.date = 2;
      if (cm.clientId === -1) cm.clientId = 4;
      if (cm.promoter === -1) cm.promoter = 15;
      if (cm.sku === -1) cm.sku = 17;
      if (cm.division === -1) cm.division = 25;
      if (cm.category === -1) cm.category = 35;
      if (cm.volume === -1) cm.volume = 41;
      if (cm.invoices === -1) cm.invoices = 45;
      // Crear un mapa para buscar rápidamente los SKUs del maestro y sus clasificaciones
      const skuMap = {};
      if (skuMaster && skuMaster.length > 0) {
        skuMaster.forEach(item => {
          const normId = normalizeSku(item.id);
          if (normId) {
            skuMap[normId] = {
              shortDesc: item.s,
              fullDesc: item.f,
              skuId: item.id
            };
          }
        });
      }
      const cacheTareasCliente = new Map();   // tareas del cliente ya clasificadas (una vez por cliente)
      // Acumulador de ventas: { [plannerDate]: { [promoterNameUpper]: { cerveza: 0, nabs: 0 } } }
      let allDatesSales = {};
      let totalLinesProcessed = 0;
      for (let i = 1; i < lines.length; i++) {
        const line = lines[i].trim();
        if (!line) continue;
        const cols = line.split(';');
        if (cols.length < 5) continue; // Ignorar filas rotas (muy cortas)
        const csvDate = cols[cm.date] ? cols[cm.date].trim() : '';
        const plannerDate = getPlannerDateFromCSVDate(csvDate);
        if (!plannerDate) continue;
        const promoter = cols[cm.promoter] ? cols[cm.promoter].trim().toUpperCase() : '';
        const vendorCode = (cm.vendorCode !== -1 && cols[cm.vendorCode]) ? cols[cm.vendorCode].trim() : '';
        // Agrupamos por CÓDIGO de vendedor cuando está disponible (es único y no cambia),
        // y solo si no vino código caemos al nombre de texto (ambiguo si hay nombres repetidos).
        const acumKey = vendorCode || promoter;
        const category = cols[cm.category] ? cols[cm.category].trim().toUpperCase() : '';
        const rawVolume = cols[cm.volume] ? cols[cm.volume].trim().replace(',', '.') : '0';
        const volume = parseFloat(rawVolume || 0);
        const clientId = cols[cm.clientId] ? cols[cm.clientId].trim() : '';
        const rawInvoices = cols[cm.invoices] ? cols[cm.invoices].trim().replace(',', '.') : '0';
        const invoices = parseFloat(rawInvoices || 0);
        const divisionVal = cols[cm.division] ? cols[cm.division].trim() : '';
        let isGaseosa = (divisionVal === '1');
        if (!allDatesSales[plannerDate]) {
          allDatesSales[plannerDate] = {};
        }
        if (!allDatesSales[plannerDate][acumKey]) {
          allDatesSales[plannerDate][acumKey] = {
            _vendorCode: vendorCode, _csvName: promoter,
            // Volúmenes (VOL) - GENERALES (Foco I y II, suma todo)
            cerveza: 0, nabs: 0, core: 0, value: 0, aboveCore: 0, balanced: 0, latones: 0, ungTop: 0, redbull: 0, aguas: 0, totalUng: 0,
            // Clientes únicos por segmento (CCC) - GENERALES
            clientsTotalCerveza: new Set(), clientsCore: new Set(), clientsValue: new Set(), clientsAboveCore: new Set(), clientsLatones: new Set(),
            clientsBalanced: new Set(), clientsNabs: new Set(), clientsAll: new Set(),
            // CCC por Marca y Mix de Segmentos explícitos (Cobertura CVZA)
            cliBrahma: new Set(), cliBudweiser: new Set(), cliQuilmes: new Set(), cliQuilmes1890: new Set(),
            cliAndes: new Set(), cliMichelob: new Set(), cliStella: new Set(), cliCorona: new Set(), cliPatagonia: new Set(),
            cliCero: new Set(), cliStellaPureGold: new Set(),
            // INCENTIVOS (no se muestra en el Planificador): CCC Brahma FT y volumen por marca
            cliBrahmaFT: new Set(), volMichelob: 0, volStellaPG: 0, volBrahmaFT: 0,
            cliMixCoreValue: new Set(), cliMixAboveCore: new Set(), cliMixBalanced: new Set(),
            cliMixValue: new Set(), cliMixCore: new Set(), cliMixCorePlus: new Set(), cliMixPremium: new Set(), cliMixSuperPremium: new Set(),
            // Transacciones por segmento (TBD) - GENERALES (Set de 'clientId_skuCode')
            txTotalCerveza: new Set(), txCore: new Set(), txValue: new Set(), txAboveCore: new Set(), txLatones: new Set(), txBalanced: new Set(), txNabs: new Set(), txAll: new Set(),

            // Clientes únicos con venta de SKU de validación de tarea (CV)
            cvClientsCerveza: new Set(), cvClientsCore: new Set(), cvClientsValue: new Set(), cvClientsAboveCore: new Set(), cvClientsLatones: new Set(),
            cvClientsBalanced: new Set(), cvClientsNabs: new Set(), cvClientsAguas: new Set(),
            cvClientsUngTop: new Set(), cvClientsEficiencia: new Set()
          };
        }
        const pSales = allDatesSales[plannerDate][acumKey];
        const csvSkuCode = cols[cm.sku] ? cols[cm.sku].trim() : '';
        // Ignorar envases vacos que no suman volumen real
        // (marca 999 - NO APLICABLE: botellas y cajones; no depende de una lista de SKUs)
        const brandCode = cols[cm.brand - 1] ? cols[cm.brand - 1].trim() : '';
        const brandDesc = cols[cm.brand] ? cols[cm.brand].trim().toUpperCase() : '';
        if (brandCode === '999' || brandDesc === 'NO APLICABLE') {
          continue;
        }
        const normalizedCsvSku = normalizeSku(csvSkuCode);
        const skuData = skuMap[normalizedCsvSku];
        if (clientId) {
          pSales.clientsAll.add(clientId);
        }
        pSales.txAll += invoices;
        let isCerveza = false;
        let isAboveCore = false;
        let isBalanced = false;
        let isLatones = false;
        let isNabs = false;
        let isAguas = false;
        let isCore = false;
        let isValue = false;
        let isUngTop = false;
        // Calcular dinámicamente calibre para UNG TOP basado en las columnas de la fila
        const brand = cols[cm.brand] ? cols[cm.brand].trim().toUpperCase() : '';
        const articleName = cols[cm.article] ? cols[cm.article].trim().toUpperCase() : '';
        const calibreDesc = cols[cm.calibreDesc] ? cols[cm.calibreDesc].trim().toUpperCase() : '';
        const ccMatch = calibreDesc.match(/(\d+)\s*(CC|ML)/i);
        const cc = ccMatch ? parseInt(ccMatch[1], 10) : 9999;
        const isGatorade = brand.includes('GATORADE');
        const isRedBull = brand.includes('RED BULL') || brand.includes('REDBULL');
        const isRockstar = brand.includes('ROCKSTAR');
        const calcUngTop = isGatorade || isRedBull || isRockstar || cc <= 500;
        // 1) CLASIFICACIÓN USANDO SIEMPRE LAS COLUMNAS DEL CSV (Marca / Categoría / Artículo)
        if (category.includes('CERVEZA') || category.includes('ARTESANAL')) {
          isCerveza = true;
          const isQuilmes1890 = (brand === 'QUILMES 1890' || brand === '1890' || articleName.includes('1890'));
          const isBajoCero = (brand.includes('BAJO CERO') || articleName.includes('BAJO CERO'));
          const isStellaPureGold = (brand.includes('STELLA') && articleName.includes('PURE GOLD'));
          const is00 = (articleName.includes('0.0') || articleName.includes('SIN ALCOHOL'));
          isBalanced = (is00 || articleName.includes('MICHELOB') || brand.includes('MICHELOB') || isStellaPureGold);
          const isAndes = brand.includes('ANDES');
          const isFlyingFish = brand.includes('FLYING FISH');   // Core+, igual que Andes
          const isMichelob = brand.includes('MICHELOB');
          const isStella = brand.includes('STELLA');
          const isPatagonia = brand.includes('PATAGONIA');
          const isCorona = brand.includes('CORONA');
          const isGoose = brand.includes('GOOSE');
          const isTemple = brand.includes('TEMPLE');
          
          if (isAndes || isFlyingFish || isMichelob || isStella || isPatagonia || isCorona || isGoose || isTemple) {
            isAboveCore = true;
          } else {
            if (isQuilmes1890 || isBajoCero) {
              isValue = true;
            } else {
              isCore = true; // Todo lo que no sea Above Core o Value, cae en Core (incluye Quilmes, Brahma, Bud, etc.)
            }
          }
          if (calibreDesc.includes('710') || articleName.includes('LATON') || articleName.includes('710')) {
            isLatones = true;
          }

          // INCENTIVOS (no se muestra en el Planificador): volumen por marca y CCC Brahma FT
          const isBrahmaFT = brand.includes('BRAHMA FT');
          if (isMichelob) pSales.volMichelob += volume;
          if (isStellaPureGold) pSales.volStellaPG += volume;
          if (isBrahmaFT) {
            pSales.volBrahmaFT += volume;
            if (clientId) pSales.cliBrahmaFT.add(clientId);
          }

          // Carga de sets para Cobertura CVZA
          if (clientId) {
            const bBrahma = brand.includes('BRAHMA');
            const bBud = brand.includes('BUDWEISER') || brand.includes('BUD');
            const bQuilmes = brand.includes('QUILMES') && !isQuilmes1890 && !isBajoCero;
            
            if (isQuilmes1890) pSales.cliQuilmes1890.add(clientId);
            if (bBrahma) pSales.cliBrahma.add(clientId);
            if (bBud) pSales.cliBudweiser.add(clientId);
            if (bQuilmes) pSales.cliQuilmes.add(clientId);
            if (isAndes) pSales.cliAndes.add(clientId);
            if (isMichelob) pSales.cliMichelob.add(clientId);
            if (isStella && !isStellaPureGold) pSales.cliStella.add(clientId);
            if (isCorona) pSales.cliCorona.add(clientId);
            if (isPatagonia) pSales.cliPatagonia.add(clientId);
            if (is00) pSales.cliCero.add(clientId);
            if (isStellaPureGold) pSales.cliStellaPureGold.add(clientId);

            // Sub-segmentos puros
            if (isQuilmes1890) pSales.cliMixValue.add(clientId);
            if (bBrahma || bBud || bQuilmes) pSales.cliMixCore.add(clientId);
            if (isAndes || isFlyingFish || isMichelob) pSales.cliMixCorePlus.add(clientId);
            if (isStella && !isStellaPureGold) pSales.cliMixPremium.add(clientId);
            if (isCorona || isPatagonia) pSales.cliMixSuperPremium.add(clientId);

            // Segmentos agregados
            if (isQuilmes1890 || bBrahma || bBud || bQuilmes) pSales.cliMixCoreValue.add(clientId);
            if (isAndes || isFlyingFish || isMichelob || isStella || isCorona || isPatagonia) pSales.cliMixAboveCore.add(clientId);
            if (isMichelob || is00 || isStellaPureGold) pSales.cliMixBalanced.add(clientId);
          }
        } else if (category === 'UNG' || category === 'NABS') {
          isNabs = true;
          isUngTop = calcUngTop;
        } else if (category === 'AGUAS ECO' || category === 'AGUAS') {
          isAguas = true;
        }

        // 3) VALIDACIÓN CV (Creación de Valor a nivel de segmento)
        // El cliente cumple el CV de un segmento si compró un SKU de ese segmento Y ese SKU valida
        // una de sus tareas del segmento: tarea con marca -> solo SKUs de esa marca; tarea genérica ->
        // cualquier SKU del segmento. El maestro de SKUs sigue siendo la compuerta.
        // CV NABS (único): cuentan las tareas con BUSINESS = UNG.
        const normClientId = String(clientId).replace(/^0+/, '');
        let tareasCli = cacheTareasCliente.get(normClientId);
        if (tareasCli === undefined) {
          tareasCli = construirTareasCliente(clientId, normClientId);
          cacheTareasCliente.set(normClientId, tareasCli);
        }

        if (skuData && csvSkuCode) {
          let okCerveza = false, okCore = false, okAbove = false, okValue = false, okLatones = false, okBalanced = false, okNabs = false;
          for (const tk of tareasCli) {
            if (!tareaValidaSku(tk, normalizedCsvSku)) continue;
            if (tk.tCerveza) okCerveza = true;
            if (tk.tCore) okCore = true;
            if (tk.tAbove) okAbove = true;
            if (tk.tValue) okValue = true;
            if (tk.tLatones) okLatones = true;
            if (tk.tBalanced) okBalanced = true;
            if (tk.tNabs) okNabs = true;
          }
          if (isCerveza && okCerveza) pSales.cvClientsCerveza.add(clientId);
          if (isCore && okCore) pSales.cvClientsCore.add(clientId);
          if (isAboveCore && okAbove) pSales.cvClientsAboveCore.add(clientId);
          if (isValue && okValue) pSales.cvClientsValue.add(clientId);
          if (isLatones && okLatones) pSales.cvClientsLatones.add(clientId);
          if (isBalanced && okBalanced) pSales.cvClientsBalanced.add(clientId);
          if (isNabs && okNabs) pSales.cvClientsNabs.add(clientId);
          // Aguas no tiene foco de CV — no cuenta nunca
          // UngTop pertenece al segmento NABS, usa la misma tarea que NABS
          if (isUngTop && okNabs) pSales.cvClientsUngTop.add(clientId);

          // Eficiencia (Cualquier tarea cumplida)
          if ((isCerveza && okCerveza) || (isNabs && okNabs)) {
            pSales.cvClientsEficiencia.add(clientId);
          }
        }
        const tbdKeyGen = clientId + '_' + csvSkuCode;
        // Acumular volúmenes, CCC y TBD generales (tanto para maestro como para fallback)
        if (isCerveza) {
          pSales.cerveza += volume;
          if (clientId) pSales.clientsTotalCerveza.add(clientId);
          if (clientId && csvSkuCode) pSales.txTotalCerveza.add(tbdKeyGen);
        }
        if (isCore) {
          pSales.core += volume;
          if (clientId) pSales.clientsCore.add(clientId);
          if (clientId && csvSkuCode) pSales.txCore.add(tbdKeyGen);
        }
        if (isValue) {
          pSales.value += volume;
          if (clientId) pSales.clientsValue.add(clientId);
          if (clientId && csvSkuCode) pSales.txValue.add(tbdKeyGen);
        }
        if (isAboveCore) {
          pSales.aboveCore += volume;
          if (clientId) pSales.clientsAboveCore.add(clientId);
          if (clientId && csvSkuCode) pSales.txAboveCore.add(tbdKeyGen);
        }
        if (isBalanced) {
          pSales.balanced += volume;
          if (clientId) pSales.clientsBalanced.add(clientId);
          if (clientId && csvSkuCode) pSales.txBalanced.add(tbdKeyGen);
        }
        if (isLatones) {
          pSales.latones += volume;
          if (clientId) pSales.clientsLatones.add(clientId);
          if (clientId && csvSkuCode) pSales.txLatones.add(tbdKeyGen);
        }
        if (isNabs) {
          pSales.nabs += volume;
          if (clientId) pSales.clientsNabs.add(clientId);
          if (clientId && csvSkuCode) pSales.txNabs.add(tbdKeyGen);
        }
        if (isUngTop) pSales.ungTop += volume;
        if (isRedBull) pSales.redbull += volume;
        if (isAguas) {
          pSales.aguas += volume;
        }
        if (isGaseosa) {
          pSales.totalUng += volume;
        }
        totalLinesProcessed++;
      }
      if (totalLinesProcessed === 0) {
        // Collect debug info from the first line
        let debugInfo = "Debug: ";
        if (lines.length > 1) {
            const firstDataLine = lines[1].trim();
            const cols = firstDataLine.split(';');
            debugInfo += `Cols length: ${cols.length}. cm.invoices: ${cm.invoices}. `;
            if (cols.length > cm.date) {
                const csvDate = cols[cm.date] ? cols[cm.date].trim() : '';
                const plannerDate = getPlannerDateFromCSVDate(csvDate);
                debugInfo += `Raw date: ${csvDate}, parsed: ${plannerDate}. `;
            }
        }
        alert('No se encontraron transacciones de Cerveza o Nabs en el CSV.\n\n' + debugInfo);
        return;
      }
      let processedDatesCount = 0;
      let totalMatchCount = 0;
      // ENVÍO DIRECTO A LA NUBE (sin localStorage)
      const currentPlannerDate = document.getElementById('date-input').value;
      const sortedDates = Object.keys(allDatesSales).sort();
      const payload = [];

      // Funciones de normalización y pre-cálculo O(1) movidas fuera del bucle anidado
      const normalizeFlat = (n) => String(n).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9]/ig, "").toUpperCase();
      const normalizeParts = (n) => String(n).normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^A-Z0-9]/ig, " ").trim().toUpperCase().split(/\s+/);
      
      const promNorm = new Map();
      const promoterToSpv = {};
      for (const spv in SPV_DATA) {
        for (const p of SPV_DATA[spv]) {
          promNorm.set(p, { flat: normalizeFlat(p), parts: normalizeParts(p) });
          promoterToSpv[p] = spv;
        }
      }
      
      for (const pDate of sortedDates) {
        const cMonth = window.getCommercialMonthAndStart(pDate).month;
        const daySales = allDatesSales[pDate];
        let dateMatches = 0;
        
        for (const acumKey in daySales) {
          const pSales = daySales[acumKey];
          const vendorCode = pSales._vendorCode;
          const promoter = pSales._csvName; // nombre de texto tal cual vino en el CSV, para el fallback difuso
          let trackedPromoter = null;

          // 1) Match DIRECTO por código de Vendedor contra Mesas — exacto, sin ambigüedad.
          let normVendorCode = vendorCode ? parseInt(vendorCode, 10).toString() : '';
          if (normVendorCode && window.NAME_MAP && window.NAME_MAP[normVendorCode]) {
            trackedPromoter = window.NAME_MAP[normVendorCode];
          }

          // 2) Fallback: matching difuso por nombre (solo si no vino código o no está en Mesas).
          if (!trackedPromoter) {
            const csvFlat = normalizeFlat(promoter);
            if (csvFlat.length > 2) {
              const csvParts = normalizeParts(promoter);
              for (const spv in SPV_DATA) {
                const match = SPV_DATA[spv].find(p => {
                  const { flat: pFlat, parts: pParts } = promNorm.get(p);
                  const pInCsv = pParts.every(part => csvParts.includes(part));
                  const csvInP = csvParts.every(part => pParts.includes(part));
                  const isFlatMatch = pFlat === csvFlat || csvFlat.includes(pFlat) || (csvFlat.length > 5 && pFlat.includes(csvFlat));
                  return pInCsv || csvInP || isFlatMatch;
                });
                if (match) { trackedPromoter = match; break; }
              }
            }
            if (trackedPromoter && vendorCode) {
              console.warn(`⚠️ Vendedor "${promoter}" (código ${vendorCode}) no está en Mesas — se matcheó por nombre a "${trackedPromoter}". Revisar VEND en Mesas.`);
            }
          }

          if (!trackedPromoter) continue;
          // Sumas exactas sin recortar negativos ni doble redondeo
          const coreSum = pSales.core || 0;
          const valueSum = pSales.value || 0;
          const acSum = pSales.aboveCore || 0;
          const bcSum = pSales.balanced || 0;
          const ltSum = pSales.latones || 0;
          const ungSum = pSales.totalUng || 0;
          const agSum = pSales.aguas || 0;
          const upSum = pSales.ungTop || 0;
          const rbSum = pSales.redbull || 0;
          const nabsSum = pSales.nabs || 0;
          
          const coreValueSum = coreSum + valueSum;
          const f1TotalSum = coreValueSum + acSum;
          const f2TotalSum = nabsSum;

          const spvName = promoterToSpv[trackedPromoter];
          payload.push({
            date: pDate, spv: spvName, promotor: trackedPromoter, cMonth,
            'f1-v': f1TotalSum !== 0 ? parseFloat(f1TotalSum.toFixed(2)) : '', 
            'f1-cv': coreValueSum !== 0 ? parseFloat(coreValueSum.toFixed(2)) : '', 
            'f1-ac': acSum !== 0 ? parseFloat(acSum.toFixed(2)) : '', 
            'f1-bc': bcSum !== 0 ? parseFloat(bcSum.toFixed(2)) : '', 
            'f1-lt': ltSum !== 0 ? parseFloat(ltSum.toFixed(2)) : '',
            'f2-v': f2TotalSum !== 0 ? parseFloat(f2TotalSum.toFixed(2)) : '', 
            'f2-ung': ungSum !== 0 ? parseFloat(ungSum.toFixed(2)) : '', 
            'f2-up': upSum !== 0 ? parseFloat(upSum.toFixed(2)) : '', 
            'f2-rb': rbSum !== 0 ? parseFloat(rbSum.toFixed(2)) : '', 
            'f2-ag': agSum !== 0 ? parseFloat(agSum.toFixed(2)) : '',
            'bol-v': pSales.clientsAll.size || '',
            'ccc-ids-cerveza': Array.from(pSales.clientsTotalCerveza).join(','), 'ccc-ids-nabs': Array.from(pSales.clientsNabs).join(','), 'ccc-cerveza': pSales.clientsTotalCerveza.size, 'ccc-core': pSales.clientsCore.size, 'ccc-value': pSales.clientsValue.size, 'ccc-abovecore': pSales.clientsAboveCore.size, 'ccc-latones': pSales.clientsLatones.size, 'ccc-balanced': pSales.clientsBalanced.size, 'ccc-nabs': pSales.clientsNabs.size,
            'ccc-ids-corevalue': Array.from(pSales.cliMixCoreValue).join(','), 'ccc-ids-abovecore': Array.from(pSales.cliMixAboveCore).join(','), 'ccc-ids-balanced': Array.from(pSales.cliMixBalanced).join(','),
            'ccc-ids-q1890': Array.from(pSales.cliQuilmes1890).join(','), 'ccc-ids-brahma': Array.from(pSales.cliBrahma).join(','), 'ccc-ids-bud': Array.from(pSales.cliBudweiser).join(','), 'ccc-ids-quilmes': Array.from(pSales.cliQuilmes).join(','),
            'ccc-ids-andes': Array.from(pSales.cliAndes).join(','), 'ccc-ids-michelob': Array.from(pSales.cliMichelob).join(','), 'ccc-ids-stella': Array.from(pSales.cliStella).join(','), 'ccc-ids-corona': Array.from(pSales.cliCorona).join(','), 'ccc-ids-patagonia': Array.from(pSales.cliPatagonia).join(','),
            'ccc-ids-cero': Array.from(pSales.cliCero).join(','), 'ccc-ids-stellapg': Array.from(pSales.cliStellaPureGold).join(','),
            // INCENTIVOS: los guarda el GAS en columnas propias de KPIs; el Planificador no los muestra
            'ccc-ids-brahmaft': Array.from(pSales.cliBrahmaFT).join(','),
            'vol-michelob': +(pSales.volMichelob || 0).toFixed(4), 'vol-stellapg': +(pSales.volStellaPG || 0).toFixed(4),
            'vol-brahmaft': +(pSales.volBrahmaFT || 0).toFixed(4),
            'ccc-ids-value': Array.from(pSales.cliMixValue).join(','), 'ccc-ids-core': Array.from(pSales.cliMixCore).join(','), 'ccc-ids-coreplus': Array.from(pSales.cliMixCorePlus).join(','), 'ccc-ids-premium': Array.from(pSales.cliMixPremium).join(','), 'ccc-ids-superpremium': Array.from(pSales.cliMixSuperPremium).join(','),
            'tbd-cerveza': pSales.txTotalCerveza.size, 'tbd-core': pSales.txCore.size, 'tbd-value': pSales.txValue.size, 'tbd-abovecore': pSales.txAboveCore.size, 'tbd-latones': pSales.txLatones.size, 'tbd-balanced': pSales.txBalanced.size, 'tbd-nabs': pSales.txNabs.size,
            'cv-cerveza': pSales.cvClientsCerveza.size, 'cv-core': pSales.cvClientsCore.size, 'cv-value': pSales.cvClientsValue.size, 'cv-abovecore': pSales.cvClientsAboveCore.size, 'cv-latones': pSales.cvClientsLatones.size, 'cv-balanced': pSales.cvClientsBalanced.size, 'cv-nabs': pSales.cvClientsNabs.size, 'cv-aguas': pSales.cvClientsAguas.size, 'cv-ungtop': pSales.cvClientsUngTop.size, 'cv-eficiencia': pSales.cvClientsEficiencia.size
          });
          dateMatches++;
          totalMatchCount++;
        }
        if (dateMatches > 0) processedDatesCount++;
      }
      
      if (payload.length === 0) {
        alert('ATENCION: El archivo CSV fue ignorado porque no se encontraron promotores coincidentes.');
        return;
      }

      // AJUSTES MANUALES: se suman al total de cerveza (f1-v) y de NABS (f2-v) del promotor. No tocan CCC, CV ni segmentos.
      // Solo cuentan para los días que trae esta carga: como la venta se recalcula entera desde Chess, nunca se suman dos veces.
      const ajustesAplicados = [];
      const ajustesIgnorados = [];
      const diasCarga = new Set(payload.map(r => r.date));
      const codigoDe = prom => String((window.CODE_MAP && window.CODE_MAP[prom]) || '');
      const porClave = {};
      payload.forEach(r => { porClave[r.date + '|' + codigoDe(r.promotor)] = r; });
      const sumar = (v, x) => { const n = (parseFloat(v) || 0) + x; return Math.abs(n) > 0.0001 ? parseFloat(n.toFixed(2)) : ''; };
      for (const a of ((opciones && opciones.ajustes) || [])) {
        if (!diasCarga.has(a.dia)) continue;
        let r = porClave[a.dia + '|' + a.cod];
        if (!r) {   // el promotor no tuvo venta en Chess ese día: se crea su fila solo con el ajuste
          const prom = window.NAME_MAP && window.NAME_MAP[a.cod];
          if (!prom || !promoterToSpv[prom]) { ajustesIgnorados.push(a); continue; }
          r = { date: a.dia, spv: promoterToSpv[prom], promotor: prom, cMonth: window.getCommercialMonthAndStart(a.dia).month };
          Object.keys(payload[0]).forEach(k => { if (!(k in r)) r[k] = ''; });
          payload.push(r);
          porClave[a.dia + '|' + a.cod] = r;
        }
        r['f1-v'] = sumar(r['f1-v'], a.cza);
        r['f2-v'] = sumar(r['f2-v'], a.nabs);
        ajustesAplicados.push(Object.assign({ promotor: r.promotor }, a));
      }
      if (ajustesIgnorados.length) console.warn('Ajustes con un código que no está en Mesas:', ajustesIgnorados);
      const infoAjustes = { ajustes: ajustesAplicados, ajustesIgnorados };

      if (opciones && opciones.soloComparar) {
        return CambiosCarga.leerVentaPrevia(payload).then(previa => CambiosCarga.mostrar(previa, payload, Object.assign({ prueba: true }, infoAjustes)));
      }

      // Actualizar la fecha del planificador a la más reciente del CSV
      const csvDates = Object.keys(allDatesSales).sort().reverse();
      if (csvDates.length > 0) {
        document.getElementById('date-input').value = csvDates[0];
      }
      
      // Bloquear la fecha y Sincronizar mientras se suben las ventas (antes quedaban libres unos
      // segundos entre el aviso y el "Descargando datos" de performSync, y se podía cambiar de fecha).
      const dateElSubida = document.getElementById('date-input');
      const btnSyncSubida = document.getElementById('btn-sync');
      if (!btnSyncSubida.dataset.origText) btnSyncSubida.dataset.origText = btnSyncSubida.innerHTML;
      const liberarSubida = () => {
        dateElSubida.disabled = false;
        btnSyncSubida.disabled = false;
        btnSyncSubida.innerHTML = btnSyncSubida.dataset.origText;
      };
      dateElSubida.disabled = true;
      btnSyncSubida.disabled = true;
      btnSyncSubida.innerHTML = '⏳ Subiendo ventas...';

      // Venta que hay en la nube ANTES de pisarla, para mostrar qué cambió (se pide mientras se lee el aviso).
      const ventaPrevia = CambiosCarga.leerVentaPrevia(payload).catch(err => {
        console.warn('No se pudo leer la venta anterior:', err);
        return null;
      });

      alert(`Subiendo ${processedDatesCount} fechas (${payload.length} registros) a la nube, por favor esperá...`);
      
      // ENVIAR DIRECTO A LA NUBE (sin localStorage intermediario).
      // Se devuelve la promesa para que el botón de importar siga ocupado hasta terminar.
      return (async () => {
        if (SCRIPT_URL === 'AQUI_VA_LA_URL_DE_TU_APPS_SCRIPT') {
          liberarSubida();
          alert('No se pueden subir a la nube porque falta SCRIPT_URL');
          return;
        }
        try {
          const previa = await ventaPrevia;   // tiene que terminar antes de subir
          // El token va en la URL: el GAS exige sesión de auditor para guardar ventas.
          const urlVentas = await EmcalaAuth.conToken(SCRIPT_URL);
          const response = await fetch(urlVentas, {
            method: 'POST',
            headers: { 'Content-Type': 'text/plain;charset=utf-8' },
            body: JSON.stringify(payload)
          });
          const result = await response.json();
          if (EmcalaAuth.sesionRechazada(result, 'Tu usuario no tiene permiso para cargar ventas')) {
            liberarSubida();
            return;
          }
          if (result.status === 'success') {
            console.log('Ventas subidas exitosamente');
            // Sincronizar para traer los datos frescos de la nube
            await performSync();
            CambiosCarga.mostrar(previa, payload, infoAjustes);
          } else {
            liberarSubida();
            alert('Error al subir ventas a la nube: ' + result.message);
          }
        } catch (e) {
          liberarSubida();
          alert('❌ Error de conexión al intentar subir los datos a la nube.');
        }
      })();
    }