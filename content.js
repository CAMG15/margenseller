/**
 * MargenSeller — content.js
 * Se inyecta en páginas de producto (articulo.mercadolibre.com.mx) y de
 * resultados de búsqueda (listado.mercadolibre.com.mx) de MercadoLibre México.
 *
 * No hace scraping en segundo plano ni navega páginas por su cuenta:
 * únicamente lee y organiza lo que el usuario ya tiene renderizado en pantalla.
 */
(() => {
  'use strict';

  const LOG_PREFIX = '[MargenSeller]';

  const DEFAULTS = {
    comisiones: {
      default: 0.135,
      electronica: 0.15,
      hogar: 0.13,
      ropa: 0.16
    },
    costosFijos: {
      empaque: 15,
      envioPromedio: 0
    },
    historial: []
  };

  const MAX_HISTORIAL = 200;

  // ---------------------------------------------------------------------
  // Utilidades genéricas
  // ---------------------------------------------------------------------

  function debounce(fn, wait) {
    let t = null;
    return (...args) => {
      clearTimeout(t);
      t = setTimeout(() => fn(...args), wait);
    };
  }

  // Prueba selectores en cascada (2-3 alternativas por elemento). Devuelve el
  // primer elemento que exista. Si ninguno coincide, retorna null y deja
  // constancia en consola para poder detectar rápido un cambio de HTML de ML.
  // Evita repetir el mismo warning en cada tick del MutationObserver: se
  // avisa una vez por etiqueta y solo se vuelve a avisar si luego sí se
  // encontró el elemento y después se pierde de nuevo (posible cambio de DOM).
  const warnedLabels = new Set();

  function warnOnce(label, selectors) {
    if (warnedLabels.has(label)) return;
    warnedLabels.add(label);
    console.warn(`${LOG_PREFIX} Ningún selector coincidió para "${label}". Selectores probados:`, selectors);
  }

  function queryCascade(root, selectors, label) {
    for (const sel of selectors) {
      try {
        const el = root.querySelector(sel);
        if (el) {
          warnedLabels.delete(label);
          return el;
        }
      } catch (e) {
        /* selector inválido en este DOM, se ignora y se prueba el siguiente */
      }
    }
    warnOnce(label, selectors);
    return null;
  }

  function queryAllCascade(root, selectors, label) {
    for (const sel of selectors) {
      try {
        const els = root.querySelectorAll(sel);
        if (els && els.length) {
          warnedLabels.delete(label);
          return Array.from(els);
        }
      } catch (e) {
        /* ignorado */
      }
    }
    warnOnce(label, selectors);
    return [];
  }

  function parseMoney(text) {
    if (!text) return NaN;
    const cleaned = String(text).replace(/[^\d.,]/g, '').replace(/,/g, '');
    if (!cleaned) return NaN;
    return parseFloat(cleaned);
  }

  function isValidNumber(n) {
    return typeof n === 'number' && !Number.isNaN(n) && Number.isFinite(n);
  }

  function formatMXN(n) {
    if (!isValidNumber(n)) return '--';
    return n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });
  }

  // ---------------------------------------------------------------------
  // Storage (chrome.storage.local) — misma fuente de datos que usa popup.js
  // ---------------------------------------------------------------------

  function getConfig() {
    return new Promise((resolve) => {
      chrome.storage.local.get(['comisiones', 'costosFijos', 'historial'], (data) => {
        resolve({
          comisiones: { ...DEFAULTS.comisiones, ...(data.comisiones || {}) },
          costosFijos: { ...DEFAULTS.costosFijos, ...(data.costosFijos || {}) },
          historial: Array.isArray(data.historial) ? data.historial : []
        });
      });
    });
  }

  // Evita duplicar un registro cuando el usuario da doble clic en "Guardar"
  // (o guarda dos veces seguidas sin cambiar nada). Si el cálculo es idéntico
  // al último guardado, no se inserta de nuevo.
  function isSameEntry(a, b) {
    if (!a || !b) return false;
    return a.tituloProducto === b.tituloProducto
      && a.precioVenta === b.precioVenta
      && a.costoIngresado === b.costoIngresado
      && a.margenNeto === b.margenNeto;
  }

  function saveHistorialEntry(entry) {
    return new Promise((resolve) => {
      chrome.storage.local.get(['historial'], (data) => {
        const historial = Array.isArray(data.historial) ? data.historial : [];
        if (isSameEntry(historial[0], entry)) {
          resolve({ saved: false });
          return;
        }
        historial.unshift(entry);
        if (historial.length > MAX_HISTORIAL) historial.length = MAX_HISTORIAL;
        chrome.storage.local.set({ historial }, () => resolve({ saved: true }));
      });
    });
  }

  // ---------------------------------------------------------------------
  // Selectores en cascada específicos de MercadoLibre
  // ---------------------------------------------------------------------
  // NOTA DE MANTENIMIENTO: si MargenSeller deja de detectar precio/título,
  // lo más probable es que MercadoLibre haya renombrado alguna de estas
  // clases. Para actualizarlo rápido:
  //  1. Abre la página afectada y la consola de DevTools.
  //  2. Busca el warning "[MargenSeller] Ningún selector coincidió para...".
  //  3. Inspecciona el elemento visualmente (click derecho > Inspeccionar)
  //     y copia su clase/selector actual.
  //  4. Agrega esa clase como PRIMER elemento del arreglo correspondiente
  //     aquí abajo (se deja el resto como respaldo).

  const SELECTORS = {
    productPrice: [
      '.ui-pdp-price__second-line .andes-money-amount__fraction',
      '.ux-price__main-container .andes-money-amount__fraction',
      '.andes-money-amount__fraction'
    ],
    productTitle: [
      'h1.ui-pdp-title',
      '.ui-pdp-title',
      'h1[class*="title"]'
    ],
    breadcrumb: [
      '.andes-breadcrumb__list',
      'nav[class*="breadcrumb"]'
    ],
    shippingFree: [
      '.ui-pdp-color--GREEN',
      '[class*="shipping"]'
    ],
    searchResultsContainer: [
      'ol.ui-search-layout--grid__grid',
      'section.ui-search-layout--grid__container',
      '.ui-search-layout',
      'ol.ui-search-layout',
      'section.ui-search-results'
    ],
    searchResultCard: [
      'li.ui-search-layout__item',
      '.ui-search-layout__item',
      '.poly-card',
      '.ui-search-result__wrapper'
    ],
    searchResultPrice: [
      '.ui-search-price__second-line .andes-money-amount__fraction',
      '.ui-search-price .andes-money-amount__fraction',
      '.andes-money-amount__fraction'
    ],
    searchResultOriginalPriceMarker: [
      '[class*="original-value"]',
      's.andes-money-amount--previous',
      '[class*="poly-price__previous"]'
    ]
  };

  // =======================================================================
  // A) PÁGINA DE PRODUCTO — panel de calculadora de margen
  // =======================================================================

  const ProductPage = (() => {
    let panelState = null; // { costoProducto, costoEnvio, categoria }
    let config = null;
    let mounted = false;

    function extractProductData() {
      const priceEl = queryCascade(document, SELECTORS.productPrice, 'precio de producto');
      const titleEl = queryCascade(document, SELECTORS.productTitle, 'título de producto');

      const precioVenta = priceEl ? parseMoney(priceEl.textContent) : NaN;
      const tituloProducto = titleEl ? titleEl.textContent.trim() : 'Producto sin título detectado';

      return { precioVenta, tituloProducto };
    }

    function guessCategoria(comisiones) {
      const breadcrumbEl = queryCascade(document, SELECTORS.breadcrumb, 'breadcrumb (categoría)');
      if (!breadcrumbEl) return 'default';
      const text = breadcrumbEl.textContent.toLowerCase();
      const categorias = Object.keys(comisiones).filter((k) => k !== 'default');
      const match = categorias.find((cat) => text.includes(cat.toLowerCase()));
      return match || 'default';
    }

    function guessEnvio() {
      // Búsqueda best-effort de "envío gratis" en el bloque de envío.
      // Si no se detecta nada, el campo se deja en 0 y el usuario lo edita.
      const shippingEl = queryCascade(document, SELECTORS.shippingFree, 'envío (sugerencia)');
      if (shippingEl && /gratis/i.test(shippingEl.textContent || '')) return 0;
      return null; // sin sugerencia confiable
    }

    function calcular({ precioVenta, costoProducto, costoEnvio, categoria }) {
      const comision = config.comisiones[categoria] ?? config.comisiones.default;
      const empaque = config.costosFijos.empaque || 0;
      const comisionML = precioVenta * comision;
      const margenNeto = precioVenta - costoProducto - costoEnvio - comisionML - empaque;
      const margenPorcentaje = precioVenta > 0 ? (margenNeto / precioVenta) * 100 : NaN;
      return { comisionML, margenNeto, margenPorcentaje, empaque, comision };
    }

    function render(root, data) {
      const { precioVenta, tituloProducto } = data;

      if (!isValidNumber(precioVenta)) {
        root.innerHTML = `
          <div class="ms-panel-header">
            <span class="ms-title"><span class="ms-dot"></span>MargenSeller</span>
          </div>
          <div class="ms-error-msg">No se pudo detectar el precio en esta página.</div>
        `;
        return;
      }

      const categorias = Object.keys(config.comisiones);
      const categoriaSugerida = guessCategoria(config.comisiones);
      const envioSugerido = guessEnvio();

      if (!panelState) {
        panelState = {
          costoProducto: '',
          costoEnvio: envioSugerido !== null ? String(envioSugerido) : '',
          categoria: categoriaSugerida
        };
      }

      root.innerHTML = `
        <div class="ms-panel-header" data-ms-toggle>
          <span class="ms-title"><span class="ms-dot"></span>MargenSeller</span>
          <button class="ms-toggle-btn" type="button" data-ms-toggle-btn>—</button>
        </div>
        <div class="ms-panel-body">
          <div class="ms-field">
            <label>Costo del producto (MXN)</label>
            <input type="number" min="0" step="0.01" inputmode="decimal" data-ms-input="costoProducto" placeholder="0.00" value="${panelState.costoProducto}">
          </div>
          <div class="ms-field">
            <label>Costo de envío (MXN)</label>
            <input type="number" min="0" step="0.01" inputmode="decimal" data-ms-input="costoEnvio" placeholder="0.00" value="${panelState.costoEnvio}">
          </div>
          <div class="ms-field">
            <label>Categoría</label>
            <select data-ms-input="categoria">
              ${categorias.map((c) => `<option value="${c}" ${c === panelState.categoria ? 'selected' : ''}>${c}</option>`).join('')}
            </select>
          </div>
          <div class="ms-result-box" data-ms-result>
            <div class="ms-margin-pct" data-ms-pct>--</div>
            <div class="ms-margin-mxn" data-ms-mxn>Margen neto: --</div>
            <div class="ms-breakdown" data-ms-breakdown></div>
          </div>
          <button class="ms-save-btn" type="button" data-ms-save disabled>Guardar en historial</button>
          <div class="ms-saved-toast" data-ms-toast></div>
        </div>
      `;

      const els = {
        costoProducto: root.querySelector('[data-ms-input="costoProducto"]'),
        costoEnvio: root.querySelector('[data-ms-input="costoEnvio"]'),
        categoria: root.querySelector('[data-ms-input="categoria"]'),
        resultBox: root.querySelector('[data-ms-result]'),
        pct: root.querySelector('[data-ms-pct]'),
        mxn: root.querySelector('[data-ms-mxn]'),
        breakdown: root.querySelector('[data-ms-breakdown]'),
        saveBtn: root.querySelector('[data-ms-save]'),
        toast: root.querySelector('[data-ms-toast]')
      };

      function currentInputs() {
        const costoProducto = parseFloat(els.costoProducto.value);
        const costoEnvio = parseFloat(els.costoEnvio.value) || 0;
        const categoria = els.categoria.value;
        return { costoProducto, costoEnvio, categoria };
      }

      function refreshCalculo() {
        const { costoProducto, costoEnvio, categoria } = currentInputs();
        panelState = {
          costoProducto: els.costoProducto.value,
          costoEnvio: els.costoEnvio.value,
          categoria
        };

        if (!isValidNumber(costoProducto)) {
          els.pct.textContent = '--';
          els.mxn.textContent = 'Ingresa el costo del producto';
          els.breakdown.innerHTML = '';
          els.resultBox.classList.remove('ms-positive', 'ms-negative');
          els.saveBtn.disabled = true;
          return;
        }

        const { comisionML, margenNeto, margenPorcentaje, empaque, comision } = calcular({
          precioVenta,
          costoProducto,
          costoEnvio,
          categoria
        });

        els.pct.textContent = `${margenPorcentaje.toFixed(1)}%`;
        els.mxn.textContent = `Margen neto: ${formatMXN(margenNeto)}`;
        els.breakdown.innerHTML = `
          <div><span>Precio de venta</span><span>${formatMXN(precioVenta)}</span></div>
          <div><span>Comisión ML (${(comision * 100).toFixed(1)}%)</span><span>-${formatMXN(comisionML)}</span></div>
          <div><span>Envío</span><span>-${formatMXN(costoEnvio)}</span></div>
          <div><span>Empaque</span><span>-${formatMXN(empaque)}</span></div>
        `;
        els.resultBox.classList.toggle('ms-positive', margenNeto >= 0);
        els.resultBox.classList.toggle('ms-negative', margenNeto < 0);
        els.saveBtn.disabled = false;
      }

      [els.costoProducto, els.costoEnvio, els.categoria].forEach((el) => {
        el.addEventListener('input', refreshCalculo);
        el.addEventListener('change', refreshCalculo);
      });

      els.saveBtn.addEventListener('click', async () => {
        const { costoProducto, costoEnvio, categoria } = currentInputs();
        if (!isValidNumber(costoProducto)) return;

        const { margenNeto, margenPorcentaje } = calcular({ precioVenta, costoProducto, costoEnvio, categoria });
        const entry = {
          fecha: new Date().toISOString(),
          tituloProducto,
          precioVenta,
          costoIngresado: costoProducto,
          margenNeto: Number(margenNeto.toFixed(2)),
          margenPorcentaje: Number(margenPorcentaje.toFixed(2))
        };
        const { saved } = await saveHistorialEntry(entry);
        els.toast.textContent = saved ? 'Guardado en historial ✓' : 'Ya estaba guardado (sin cambios)';
        setTimeout(() => {
          if (els.toast) els.toast.textContent = '';
        }, 2500);
      });

      refreshCalculo();

      const header = root.querySelector('[data-ms-toggle]');
      const toggleBtn = root.querySelector('[data-ms-toggle-btn]');
      header.addEventListener('click', (e) => {
        root.classList.toggle('ms-collapsed');
        toggleBtn.textContent = root.classList.contains('ms-collapsed') ? '+' : '—';
      });
    }

    function ensurePanel() {
      let panel = document.getElementById('ms-panel');
      if (!panel) {
        const rootWrapper = document.createElement('div');
        rootWrapper.id = 'ms-root';
        panel = document.createElement('div');
        panel.id = 'ms-panel';
        rootWrapper.appendChild(panel);
        document.body.appendChild(rootWrapper);
      }
      return panel;
    }

    async function tick() {
      if (!config) config = await getConfig();
      const panel = ensurePanel();
      const data = extractProductData();
      render(panel, data);
    }

    function init() {
      if (mounted) return;
      mounted = true;
      tick();
    }

    return { init, tick };
  })();

  // =======================================================================
  // B) PÁGINA DE BÚSQUEDA — barra de resumen de competencia
  // =======================================================================

  const SearchPage = (() => {
    let mounted = false;
    let introDismissed = false;

    function loadIntroState() {
      return new Promise((resolve) => {
        chrome.storage.local.get(['msCompetitorIntroDismissed'], (data) => {
          introDismissed = !!data.msCompetitorIntroDismissed;
          resolve();
        });
      });
    }

    function dismissIntro() {
      introDismissed = true;
      chrome.storage.local.set({ msCompetitorIntroDismissed: true });
    }

    // Igual que queryAllCascade pero sin loggear por cada tarjeta individual
    // (evita saturar la consola cuando una tarjeta puntual no trae precio,
    // p. ej. banners publicitarios mezclados en la grilla de resultados).
    function queryAllCascadeSilent(root, selectors) {
      for (const sel of selectors) {
        try {
          const els = root.querySelectorAll(sel);
          if (els && els.length) return Array.from(els);
        } catch (e) {
          /* ignorado */
        }
      }
      return [];
    }

    function extractVisiblePrices() {
      const cards = queryAllCascade(document, SELECTORS.searchResultCard, 'tarjetas de resultado');
      const precios = [];
      let cardsSinPrecio = 0;

      cards.forEach((card) => {
        const priceEls = queryAllCascadeSilent(card, SELECTORS.searchResultPrice);
        if (!priceEls.length) {
          cardsSinPrecio += 1;
          return;
        }

        // Se descarta el precio "anterior" (tachado) si el elemento cae dentro
        // de un contenedor marcado como valor original.
        const priceEl = priceEls.find((el) => {
          return !SELECTORS.searchResultOriginalPriceMarker.some((sel) => {
            try {
              return el.closest(sel);
            } catch (e) {
              return false;
            }
          });
        }) || priceEls[0];

        const value = parseMoney(priceEl.textContent);
        if (isValidNumber(value) && value > 0) precios.push(value);
      });

      if (cards.length && cardsSinPrecio === cards.length) {
        console.warn(`${LOG_PREFIX} Ningún selector coincidió para "precio de tarjeta". Selectores probados:`, SELECTORS.searchResultPrice);
      }

      return precios;
    }

    function renderBar(container, precios) {
      let bar = document.getElementById('ms-competitor-bar');
      if (!bar) {
        bar = document.createElement('div');
        bar.id = 'ms-competitor-bar';
        container.parentElement.insertBefore(bar, container);
      }

      if (!precios.length) {
        bar.innerHTML = `
          <div class="ms-cb-header">
            <span class="ms-cb-label"><span class="ms-dot"></span>MargenSeller</span>
            <span class="ms-error-msg">No se detectaron precios de competencia en esta vista.</span>
          </div>
        `;
        return;
      }

      const min = Math.min(...precios);
      const max = Math.max(...precios);
      const avg = precios.reduce((a, b) => a + b, 0) / precios.length;

      bar.innerHTML = `
        <div class="ms-cb-header">
          <span class="ms-cb-label"><span class="ms-dot"></span>MargenSeller</span>
          <span class="ms-cb-caption-inline">Precios de la competencia en esta búsqueda</span>
        </div>
        <div class="ms-cb-stats">
          <div class="ms-cb-stat ms-cb-min" title="El precio más bajo entre las publicaciones que ya cargaron en tu pantalla.">
            <span class="ms-cb-value">${formatMXN(min)}</span>
            <span class="ms-cb-caption">Mínimo</span>
          </div>
          <div class="ms-cb-stat ms-cb-avg" title="El promedio de esos mismos precios.">
            <span class="ms-cb-value">${formatMXN(avg)}</span>
            <span class="ms-cb-caption">Promedio</span>
          </div>
          <div class="ms-cb-stat ms-cb-max" title="El precio más alto entre las publicaciones que ya cargaron en tu pantalla.">
            <span class="ms-cb-value">${formatMXN(max)}</span>
            <span class="ms-cb-caption">Máximo</span>
          </div>
          <span class="ms-cb-count" title="Solo cuenta lo ya renderizado en tu pantalla, no toda la búsqueda.">${precios.length} publicaciones visibles</span>
        </div>
        ${introDismissed ? '' : `
        <div class="ms-cb-intro">
          <span>💡 Estos números son de las publicaciones que <strong>ya ves en pantalla</strong> en esta búsqueda, no de todo el catálogo. Si haces scroll y cargan más resultados, se recalculan solos.</span>
          <button type="button" class="ms-cb-intro-close" data-ms-intro-close>Entendido</button>
        </div>`}
      `;

      const closeBtn = bar.querySelector('[data-ms-intro-close]');
      if (closeBtn) {
        closeBtn.addEventListener('click', () => {
          dismissIntro();
          const introEl = bar.querySelector('.ms-cb-intro');
          if (introEl) introEl.remove();
        });
      }
    }

    function tick() {
      const container = queryCascade(document, SELECTORS.searchResultsContainer, 'contenedor de resultados');
      if (!container) return;
      const precios = extractVisiblePrices();
      renderBar(container, precios);
    }

    async function init() {
      if (mounted) return;
      mounted = true;
      await loadIntroState();
      tick();
    }

    return { init, tick };
  })();

  // =======================================================================
  // Bootstrap: detección de tipo de página + MutationObserver robusto
  // =======================================================================

  function getPageType() {
    if (location.hostname.includes('articulo.mercadolibre.com.mx')) return 'product';
    if (location.hostname.includes('listado.mercadolibre.com.mx')) return 'search';
    // Páginas de catálogo/ofertas servidas bajo www con ruta ".../p/MLM..."
    // (ej. resultados de "ofertas" con buybox) también son de producto.
    if (location.hostname === 'www.mercadolibre.com.mx' && /\/p\/MLM/i.test(location.pathname)) return 'product';
    return null;
  }

  function boot() {
    const pageType = getPageType();
    if (!pageType) return;

    const runTick = debounce(() => {
      try {
        if (pageType === 'product') ProductPage.tick();
        if (pageType === 'search') SearchPage.tick();
      } catch (err) {
        // Fallo silencioso: nunca romper la página del vendedor.
        console.warn(`${LOG_PREFIX} Error al actualizar el panel:`, err);
      }
    }, 400);

    if (pageType === 'product') ProductPage.init();
    if (pageType === 'search') SearchPage.init();

    // MercadoLibre es una SPA: el contenido relevante puede tardar en
    // aparecer o volver a renderizarse (ej. scroll infinito en búsqueda).
    // Observamos el documento y reaccionamos con debounce para no recalcular
    // en cada micro-mutación. Se ignoran las mutaciones que provienen de
    // nuestros propios elementos inyectados para no entrar en bucle infinito
    // (re-render -> mutación -> re-render...).
    function isOwnNode(node) {
      if (!node || node.nodeType !== 1) return node && node.parentElement ? isOwnNode(node.parentElement) : false;
      return !!node.closest('#ms-root, #ms-competitor-bar');
    }

    function mutationsAreExternal(mutations) {
      return mutations.some((m) => {
        const target = m.target;
        if (target && target.nodeType === 1 && isOwnNode(target)) return false;
        const changedNodes = [...m.addedNodes, ...m.removedNodes];
        if (changedNodes.length && changedNodes.every((n) => isOwnNode(n))) return false;
        return true;
      });
    }

    const observer = new MutationObserver((mutations) => {
      if (mutationsAreExternal(mutations)) runTick();
    });
    observer.observe(document.body, { childList: true, subtree: true });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();
