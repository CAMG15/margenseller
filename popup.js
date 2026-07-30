/**
 * MargenSeller — popup.js
 * Panel de configuración: comisiones por categoría, costos fijos e historial.
 * Lee y escribe directamente en chrome.storage.local (misma fuente que content.js).
 */
(() => {
  'use strict';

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
    }
  };

  const els = {
    comisionesBody: document.getElementById('ms-comisiones-body'),
    addCategoria: document.getElementById('ms-add-categoria'),
    empaque: document.getElementById('ms-empaque'),
    envioPromedio: document.getElementById('ms-envio-promedio'),
    saveConfig: document.getElementById('ms-save-config'),
    resetConfig: document.getElementById('ms-reset-config'),
    status: document.getElementById('ms-status'),
    historialList: document.getElementById('ms-historial-list'),
    exportCsv: document.getElementById('ms-export-csv')
  };

  function isValidNumber(n) {
    return typeof n === 'number' && !Number.isNaN(n) && Number.isFinite(n);
  }

  function formatMXN(n) {
    if (!isValidNumber(n)) return '--';
    return n.toLocaleString('es-MX', { style: 'currency', currency: 'MXN', maximumFractionDigits: 2 });
  }

  function showStatus(msg, isError) {
    els.status.textContent = msg;
    els.status.style.color = isError ? '#E63C3C' : '#00A650';
    setTimeout(() => { els.status.textContent = ''; }, 3000);
  }

  // ---------------------------------------------------------------------
  // Tabla de comisiones
  // ---------------------------------------------------------------------

  function renderComisionesRow(nombre, valorDecimal) {
    const tr = document.createElement('tr');
    const porcentaje = isValidNumber(valorDecimal) ? (valorDecimal * 100) : 0;

    tr.innerHTML = `
      <td><input type="text" class="ms-cat-nombre" value="${nombre}"></td>
      <td><input type="number" class="ms-cat-valor" min="0" max="100" step="0.1" value="${porcentaje}"></td>
      <td><button type="button" class="ms-icon-btn" title="Eliminar">✕</button></td>
    `;

    tr.querySelector('.ms-icon-btn').addEventListener('click', () => tr.remove());
    return tr;
  }

  function renderComisiones(comisiones) {
    els.comisionesBody.innerHTML = '';
    Object.entries(comisiones).forEach(([nombre, valor]) => {
      els.comisionesBody.appendChild(renderComisionesRow(nombre, valor));
    });
  }

  function collectComisiones() {
    const result = {};
    const rows = els.comisionesBody.querySelectorAll('tr');
    rows.forEach((row) => {
      const nombre = row.querySelector('.ms-cat-nombre').value.trim().toLowerCase();
      const valorPct = parseFloat(row.querySelector('.ms-cat-valor').value);
      if (!nombre || !isValidNumber(valorPct)) return;
      result[nombre] = valorPct / 100;
    });
    if (!('default' in result)) {
      result.default = DEFAULTS.comisiones.default;
    }
    return result;
  }

  els.addCategoria.addEventListener('click', () => {
    els.comisionesBody.appendChild(renderComisionesRow('nueva-categoria', 0.135));
  });

  // ---------------------------------------------------------------------
  // Carga inicial
  // ---------------------------------------------------------------------

  function loadConfig() {
    chrome.storage.local.get(['comisiones', 'costosFijos', 'historial'], (data) => {
      const comisiones = { ...DEFAULTS.comisiones, ...(data.comisiones || {}) };
      const costosFijos = { ...DEFAULTS.costosFijos, ...(data.costosFijos || {}) };
      const historial = Array.isArray(data.historial) ? data.historial : [];

      renderComisiones(comisiones);
      els.empaque.value = costosFijos.empaque;
      els.envioPromedio.value = costosFijos.envioPromedio;
      renderHistorial(historial);
    });
  }

  // ---------------------------------------------------------------------
  // Guardar / Restaurar
  // ---------------------------------------------------------------------

  els.saveConfig.addEventListener('click', () => {
    const comisiones = collectComisiones();
    const empaque = parseFloat(els.empaque.value);
    const envioPromedio = parseFloat(els.envioPromedio.value);

    if (!isValidNumber(empaque) || empaque < 0) {
      showStatus('El costo de empaque debe ser un número válido.', true);
      return;
    }

    const costosFijos = {
      empaque,
      envioPromedio: isValidNumber(envioPromedio) ? envioPromedio : 0
    };

    chrome.storage.local.set({ comisiones, costosFijos }, () => {
      renderComisiones(comisiones);
      showStatus('Cambios guardados ✓', false);
    });
  });

  els.resetConfig.addEventListener('click', () => {
    if (!confirm('¿Restaurar comisiones y costos fijos a los valores por defecto? El historial no se borrará.')) return;
    chrome.storage.local.set({ comisiones: DEFAULTS.comisiones, costosFijos: DEFAULTS.costosFijos }, () => {
      loadConfig();
      showStatus('Valores por defecto restaurados ✓', false);
    });
  });

  // ---------------------------------------------------------------------
  // Historial
  // ---------------------------------------------------------------------

  function renderHistorial(historial) {
    els.historialList.innerHTML = '';

    if (!historial.length) {
      els.historialList.innerHTML = '<div class="ms-empty">Aún no has guardado ningún cálculo.</div>';
      return;
    }

    // .slice(0, 10) no reordena, así que el índice dentro del slice coincide
    // con el índice real en el arreglo completo guardado en storage.
    historial.slice(0, 10).forEach((item, index) => {
      const div = document.createElement('div');
      div.className = 'ms-history-item';
      const fecha = new Date(item.fecha);
      const fechaTexto = Number.isNaN(fecha.getTime()) ? '' : fecha.toLocaleDateString('es-MX', { day: '2-digit', month: 'short', year: 'numeric' });
      const margenClass = item.margenNeto >= 0 ? 'ms-positive' : 'ms-negative';

      div.innerHTML = `
        <div class="ms-h-top">
          <div class="ms-h-title">${item.tituloProducto || 'Producto'}</div>
          <button type="button" class="ms-icon-btn ms-h-delete" data-index="${index}" title="Eliminar del historial">✕</button>
        </div>
        <div class="ms-h-meta">
          <span>${fechaTexto} · Venta ${formatMXN(item.precioVenta)}</span>
          <span class="ms-h-margin ${margenClass}">${formatMXN(item.margenNeto)} (${item.margenPorcentaje}%)</span>
        </div>
      `;

      div.querySelector('.ms-h-delete').addEventListener('click', () => deleteHistorialEntry(index));
      els.historialList.appendChild(div);
    });
  }

  function deleteHistorialEntry(index) {
    chrome.storage.local.get(['historial'], (data) => {
      const historial = Array.isArray(data.historial) ? data.historial : [];
      historial.splice(index, 1);
      chrome.storage.local.set({ historial }, () => renderHistorial(historial));
    });
  }

  // ---------------------------------------------------------------------
  // Exportar CSV
  // ---------------------------------------------------------------------

  function csvEscape(value) {
    const str = String(value ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  }

  els.exportCsv.addEventListener('click', () => {
    chrome.storage.local.get(['historial'], (data) => {
      const historial = Array.isArray(data.historial) ? data.historial : [];
      if (!historial.length) {
        showStatus('No hay historial para exportar.', true);
        return;
      }

      const headers = ['fecha', 'tituloProducto', 'precioVenta', 'costoIngresado', 'margenNeto', 'margenPorcentaje'];
      const rows = historial.map((item) => headers.map((h) => csvEscape(item[h])).join(','));
      const csv = [headers.join(','), ...rows].join('\n');

      const blob = new Blob(['﻿' + csv], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `margenseller-historial-${new Date().toISOString().slice(0, 10)}.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
    });
  });

  document.addEventListener('DOMContentLoaded', loadConfig);
  if (document.readyState !== 'loading') loadConfig();
})();
