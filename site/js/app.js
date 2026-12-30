// ==========================================================================
// Red Pluviométrica Salta – Jujuy · INTA
// Aplicación SPA modular (Leaflet + Chart.js + jsPDF + SheetJS)
// ==========================================================================

import {
  FENOMENO_GLYPH,
  FENOMENO_SHORT,
  MESES_CORTOS,
  MESES_LARGOS,
  daysBetweenISO,
  escapeHtml,
  fenLabel,
  formatDateAR,
  formatNumber,
  rainClass,
  rainHex,
  shiftDateISO,
  store,
} from "./data.js";
import {
  exportCsv,
  exportDailyPdf,
  exportExcel,
  exportKml,
  exportMonthlyPdf,
} from "./exports.js";

const $ = (id) => document.getElementById(id);

const state = {
  view: "diario",
  dailyDate: null,
  dailyRowsAll: [],
  dailyFiltered: [],
  dailySort: { key: "mm", dir: "desc" },
  monthlyYear: null,
  monthlyPivot: [],
  monthlyMonths: [],
  recYear: null,
  recMonth: null,
  histSelected: new Set(),
  histLastExport: null,
  initializedViews: new Set(),
};

let dailyMap = null;
let dailyLayer = null;
let dailyTopChart = null;
let monthlyChart = null;
let recChart = null;
let histChart = null;
let netMap = null;
let netCluster = null;
let netMarkersByCod = new Map();
let toastTimer = null;

// ---------------- Utilidades UI ----------------
function showToast(msg) {
  const el = $("toast");
  el.textContent = msg;
  el.classList.remove("hidden");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.add("hidden"), 3000);
}

function isDark() {
  return document.documentElement.getAttribute("data-theme") === "dark";
}

function chartPalette() {
  const dark = isDark();
  return {
    text: dark ? "#cbd5e1" : "#334155",
    grid: dark ? "rgba(148, 163, 184, 0.16)" : "rgba(15, 23, 42, 0.08)",
    series: ["#0284c7", "#dc2626", "#16a34a", "#d97706", "#7c3aed", "#0d9488", "#e11d48", "#2563eb"],
  };
}

function updateThemeIcon() {
  const icon = $("themeIcon");
  if (!icon) return;
  icon.innerHTML = isDark()
    ? '<circle cx="12" cy="12" r="5"></circle><line x1="12" y1="1" x2="12" y2="3"></line><line x1="12" y1="21" x2="12" y2="23"></line><line x1="4.22" y1="4.22" x2="5.64" y2="5.64"></line><line x1="18.36" y1="18.36" x2="19.78" y2="19.78"></line><line x1="1" y1="12" x2="3" y2="12"></line><line x1="21" y1="12" x2="23" y2="12"></line><line x1="4.22" y1="19.78" x2="5.64" y2="18.36"></line><line x1="18.36" y1="5.64" x2="19.78" y2="4.22"></line>'
    : '<path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"></path>';
}

function toggleTheme() {
  const next = isDark() ? "light" : "dark";
  document.documentElement.setAttribute("data-theme", next);
  try { localStorage.setItem("inta_theme", next); } catch {}
  updateThemeIcon();
  // Redibujar gráficos activos con la nueva paleta
  if (state.view === "diario") renderDailyChart();
  if (state.view === "mensual") renderMonthlyChart();
  if (state.view === "records") renderRecords();
  if (state.view === "historico" && state.histLastExport) runHistQuery();
}

function populateSelect(selectEl, values, placeholder) {
  const current = selectEl.value;
  selectEl.innerHTML = `<option value="">${escapeHtml(placeholder)}</option>` +
    values.map((v) => `<option value="${escapeHtml(v)}">${escapeHtml(v)}</option>`).join("");
  if (values.includes(current)) selectEl.value = current;
}

function createBaseLayers() {
  const argenmap = L.tileLayer(
    "https://wms.ign.gob.ar/geoserver/gwc/service/tms/1.0.0/capabaseargenmap@EPSG%3A3857@png/{z}/{x}/{-y}.png",
    { attribution: "IGN Argenmap", maxZoom: 18 }
  );
  const googleHybrid = L.tileLayer(
    "https://mt1.google.com/vt/lyrs=y&x={x}&y={y}&z={z}",
    { attribution: "Google Híbrido", maxZoom: 20 }
  );
  const googleSat = L.tileLayer(
    "https://mt1.google.com/vt/lyrs=s&x={x}&y={y}&z={z}",
    { attribution: "Google Satélite", maxZoom: 20 }
  );
  const osm = L.tileLayer(
    "https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png",
    { attribution: "OpenStreetMap", maxZoom: 19 }
  );
  return {
    layers: {
      "Argenmap (IGN)": argenmap,
      "Google Híbrido": googleHybrid,
      "Google Satélite": googleSat,
      "OpenStreetMap": osm,
    },
    defaultLayer: argenmap,
  };
}

function addRainLegend(map) {
  const legend = L.control({ position: "topright" });
  legend.onAdd = () => {
    const div = L.DomUtil.create("div", "map-legend");
    div.innerHTML = `
      <div class="map-legend-title">Lluvia diaria</div>
      <div class="legend-row"><span class="legend-dot" style="background:#64748b"></span>0 mm</div>
      <div class="legend-row"><span class="legend-dot" style="background:#1d4ed8"></span>0–20 mm</div>
      <div class="legend-row"><span class="legend-dot" style="background:#ea580c"></span>20–50 mm</div>
      <div class="legend-row"><span class="legend-dot" style="background:#dc2626"></span>+50 mm</div>
    `;
    return div;
  };
  legend.addTo(map);
}

// ---------------- Navegación ----------------
async function switchView(view) {
  state.view = view;
  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.view === view);
  });
  document.querySelectorAll(".section-view").forEach((sec) => {
    sec.classList.toggle("hidden", sec.id !== `view-${view}`);
  });

  if (view === "diario" && dailyMap) {
    setTimeout(() => dailyMap.invalidateSize(), 60);
  }
  if (view === "mensual") {
    if (!state.initializedViews.has("mensual")) {
      state.initializedViews.add("mensual");
      await loadAndRenderMonthly();
    } else {
      renderMonthlyChart();
    }
  }
  if (view === "records") {
    if (!state.initializedViews.has("records")) {
      state.initializedViews.add("records");
      await ensureYearAndRenderRecords();
    } else {
      renderRecords();
    }
  }
  if (view === "historico" && !state.initializedViews.has("historico")) {
    state.initializedViews.add("historico");
    renderHistPicker();
  }
  if (view === "red") {
    if (!state.initializedViews.has("red")) {
      state.initializedViews.add("red");
      initNetworkMap();
      renderNetwork();
    } else if (netMap) {
      setTimeout(() => netMap.invalidateSize(), 60);
    }
  }
  if (view === "info" && !state.initializedViews.has("info")) {
    state.initializedViews.add("info");
    renderInfo();
  }

  try {
    history.replaceState(null, "", `#${view}`);
  } catch {}
}

// ---------------- 1. MONITOR DIARIO ----------------
function initDailyMap() {
  const { layers, defaultLayer } = createBaseLayers();
  dailyMap = L.map("dailyMap", {
    center: [-24.6, -65.0],
    zoom: 7,
    layers: [defaultLayer],
    zoomControl: true,
  });
  L.control.layers(layers, null, { position: "bottomright" }).addTo(dailyMap);
  addRainLegend(dailyMap);
  dailyLayer = L.layerGroup().addTo(dailyMap);
}

async function loadDailyDate(isoDate) {
  state.dailyDate = isoDate;
  $("dailyDate").value = isoDate;
  state.dailyRowsAll = await store.getRowsForDate(isoDate);

  // Actualizar info strip
  const nextISO = shiftDateISO(isoDate, 1);
  const totalEst = store.meta.total_estaciones || store.estaciones.length;
  const reported = new Set(state.dailyRowsAll.map((r) => r.cod)).size;
  const pct = totalEst > 0 ? Math.min(100, Math.round((reported / totalEst) * 100)) : 0;

  $("dailyPluvText").innerHTML =
    `<strong>Día pluviométrico:</strong> 9:00 h del <strong>${formatDateAR(isoDate)}</strong> a 9:00 h del <strong>${formatDateAR(nextISO)}</strong>.`;
  $("coverageText").textContent = `${reported}/${totalEst} (${pct}%)`;
  $("coverageFill").style.width = `${pct}%`;

  applyDailyFilters();
}

function applyDailyFilters() {
  const prov = $("dailyProv").value;
  const region = $("dailyRegion").value;
  const fen = $("dailyFen").value;
  const onlyRain = $("dailyOnlyRain").checked;
  const q = $("dailySearch").value.trim().toLowerCase();

  const rows = state.dailyRowsAll.filter((r) => {
    if (prov && r.prov !== prov) return false;
    if (region && r.region !== region) return false;
    if (fen === "none" && r.fen !== "") return false;
    if (fen && fen !== "none" && r.fen !== fen) return false;
    if (onlyRain && r.mm <= 0) return false;
    if (q) {
      const hay = `${r.nombre} ${r.depto} ${r.prov} ${r.region}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  state.dailyFiltered = rows;
  renderDailyKpis(rows, { prov, region, fen, onlyRain, q });
  renderDailyMap(rows);
  renderDailyChart(rows);
  renderDailyRegions(rows);
  renderDailyTable(rows);
}

function renderDailyKpis(rows, filters = {}) {
  const { prov = "", region = "", fen = "", onlyRain = false, q = "" } = filters;
  const hasFilter = Boolean(prov || region || fen || onlyRain || q);

  const kpiGrid = $("dailyKpiGrid");
  const avgCard = $("kpiAvgCard");
  if (kpiGrid && avgCard) {
    avgCard.classList.toggle("hidden", !hasFilter);
    kpiGrid.classList.toggle("kpi-grid-3", !hasFilter);
    if (hasFilter) {
      $("kpiAvgLabel").textContent = region
        ? `Promedio · ${region}`
        : prov && !fen && !onlyRain && !q
          ? `Promedio · ${prov}`
          : "Promedio filtrado";
    }
  }

  const totalEst = store.meta.total_estaciones || store.estaciones.length;
  const reported = new Set(rows.map((r) => r.cod)).size;
  $("kpiReported").textContent = String(reported);
  $("kpiReportedMeta").textContent = `de ${totalEst} pluviómetros en la red`;

  if (!rows.length) {
    $("kpiMax").textContent = "—";
    $("kpiMaxMeta").textContent = "Sin registros para este filtro";
    $("kpiAvg").textContent = "—";
    $("kpiAvgMeta").textContent = "—";
    $("kpiFen").textContent = "0";
    $("kpiFenMeta").textContent = "Sin fenómenos reportados";
    return;
  }

  const maxRow = rows.reduce((best, r) => (r.mm > best.mm ? r : best), rows[0]);
  const avg = rows.reduce((s, r) => s + r.mm, 0) / rows.length;
  const withRain = rows.filter((r) => r.mm > 0).length;

  const fenCount = { tormenta: 0, granizo: 0, viento: 0 };
  for (const r of rows) {
    if (r.fen && fenCount[r.fen] !== undefined) fenCount[r.fen]++;
  }
  const totalFen = fenCount.tormenta + fenCount.granizo + fenCount.viento;

  $("kpiMax").textContent = `${formatNumber(maxRow.mm)} mm`;
  $("kpiMaxMeta").textContent = `${maxRow.nombre} (${maxRow.depto})`;
  $("kpiAvg").textContent = `${formatNumber(avg)} mm`;
  $("kpiAvgMeta").textContent = `${withRain} estaciones con lluvia > 0 mm`;
  $("kpiFen").textContent = String(totalFen);
  const parts = [];
  if (fenCount.granizo) parts.push(`${fenCount.granizo} granizo`);
  if (fenCount.tormenta) parts.push(`${fenCount.tormenta} ${fenCount.tormenta === 1 ? "tormenta" : "tormentas"}`);
  if (fenCount.viento) parts.push(`${fenCount.viento} ${fenCount.viento === 1 ? "viento fuerte" : "vientos fuertes"}`);
  $("kpiFenMeta").textContent = parts.length ? parts.join(" · ") : "Sin obs. de fenómenos";
}

function renderDailyMap(rows) {
  if (!dailyMap || !dailyLayer) return;
  dailyLayer.clearLayers();
  const bounds = [];

  for (const r of rows) {
    if (r.lat === null || r.lon === null) continue;
    const cls = rainClass(r.mm);
    const color = rainHex(r.mm);
    const glyph = FENOMENO_GLYPH[r.fen] || "";
    const badge = glyph ? `<span class="fen-badge" title="${escapeHtml(fenLabel(r.fen))}">${glyph}</span>` : "";

    const icon = L.divIcon({
      className: "rain-marker-wrap",
      iconSize: [38, 24],
      iconAnchor: [19, 12],
      html: `<div class="rain-pill ${cls}">${Math.round(r.mm)}${badge}</div>`,
    });

    const popup = `
      <div class="popup-box" style="--pop-color: ${color};">
        <div class="popup-title">${escapeHtml(r.nombre)}</div>
        <div class="popup-mm">${formatNumber(r.mm)} mm</div>
        <div class="popup-row"><strong>Fenómeno:</strong> ${escapeHtml(fenLabel(r.fen))}</div>
        <div class="popup-row"><strong>Región:</strong> ${escapeHtml(r.region)}</div>
        <div class="popup-foot">${escapeHtml(r.depto)}, ${escapeHtml(r.prov)}</div>
      </div>
    `;

    const marker = L.marker([r.lat, r.lon], { icon }).bindPopup(popup, { maxWidth: 260 });
    dailyLayer.addLayer(marker);
    bounds.push([r.lat, r.lon]);
  }

  if (bounds.length) {
    dailyMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 11 });
  }
}

function renderDailyChart(rows = state.dailyFiltered) {
  const ctx = $("dailyTopChart");
  if (!ctx) return;
  const pal = chartPalette();

  const top = [...rows]
    .sort((a, b) => b.mm - a.mm || a.nombre.localeCompare(b.nombre, "es"))
    .slice(0, 10);

  if (dailyTopChart) dailyTopChart.destroy();
  dailyTopChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels: top.map((r) => r.nombre.length > 22 ? r.nombre.slice(0, 21) + "…" : r.nombre),
      datasets: [
        {
          label: "Lluvia (mm)",
          data: top.map((r) => r.mm),
          backgroundColor: top.map((r) => rainHex(r.mm)),
          borderRadius: 6,
          barThickness: 20,
        },
      ],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: {
            label: (c) => `${formatNumber(c.raw)} mm`,
          },
        },
      },
      scales: {
        x: {
          beginAtZero: true,
          grid: { color: pal.grid },
          ticks: { color: pal.text },
        },
        y: {
          grid: { display: false },
          ticks: { color: pal.text, font: { size: 11, weight: 600 } },
        },
      },
    },
  });
}

function renderDailyRegions(rows) {
  const wrap = $("regionCards");
  if (!rows.length) {
    wrap.innerHTML = `<div class="empty-state" style="grid-column: 1 / -1; padding: 16px;">Sin registros para mostrar.</div>`;
    return;
  }

  const byReg = new Map();
  for (const r of rows) {
    if (!byReg.has(r.region)) byReg.set(r.region, { sum: 0, max: 0, count: 0 });
    const g = byReg.get(r.region);
    g.sum += r.mm;
    if (r.mm > g.max) g.max = r.mm;
    g.count++;
  }

  const sorted = [...byReg.entries()].sort((a, b) => (b[1].sum / b[1].count) - (a[1].sum / a[1].count));
  wrap.innerHTML = sorted
    .map(([reg, g]) => `
      <div class="region-card">
        <div class="region-name" title="${escapeHtml(reg)}">${escapeHtml(reg)}</div>
        <div class="region-val">${formatNumber(g.sum / g.count)} <span style="font-size:0.78rem;font-weight:600;color:var(--text-muted);">mm prom.</span></div>
        <div class="region-meta">Máx: ${formatNumber(g.max)} mm · ${g.count} est.</div>
      </div>
    `)
    .join("");
}

function renderDailyTable(rows) {
  const { key, dir } = state.dailySort;
  const mult = dir === "asc" ? 1 : -1;
  const sorted = [...rows].sort((a, b) => {
    if (key === "mm") return (a.mm - b.mm) * mult;
    return String(a[key] || "").localeCompare(String(b[key] || ""), "es") * mult;
  });

  document.querySelectorAll("#view-diario th.sortable").forEach((th) => {
    const ind = th.querySelector(".sort-indicator");
    ind.textContent = th.dataset.sort === key ? (dir === "asc" ? "▲" : "▼") : "";
  });

  $("dailyTableCount").textContent = `${sorted.length} registros mostrados`;

  const tbody = $("dailyTableBody");
  if (!sorted.length) {
    tbody.innerHTML = `<tr><td colspan="6" class="empty-state">No hay registros para la fecha o filtros seleccionados.</td></tr>`;
    return;
  }

  tbody.innerHTML = sorted
    .map((r) => {
      const cls = rainClass(r.mm);
      const fenCls = r.fen || "none";
      const fenTxt = r.fen ? `${FENOMENO_GLYPH[r.fen] || ""} ${FENOMENO_SHORT[r.fen]}` : "—";
      return `
        <tr>
          <td><strong>${escapeHtml(r.nombre)}</strong></td>
          <td>${escapeHtml(r.region)}</td>
          <td>${escapeHtml(r.depto)}</td>
          <td>${escapeHtml(r.prov)}</td>
          <td class="num"><span class="mm-badge ${cls}">${formatNumber(r.mm)} mm</span></td>
          <td><span class="fen-pill ${fenCls}">${escapeHtml(fenTxt)}</span></td>
        </tr>
      `;
    })
    .join("");
}

// ---------------- 2. ACUMULADOS MENSUALES ----------------
async function loadAndRenderMonthly() {
  const year = Number($("monthlyYear").value);
  state.monthlyYear = year;
  const rows = await store.loadYear(year);

  // Actualizar selector de deptos según provincia
  const prov = $("monthlyProv").value;
  const deptos = [...new Set(
    rows.filter((r) => !prov || r.prov === prov).map((r) => r.depto)
  )].sort((a, b) => a.localeCompare(b, "es"));
  populateSelect($("monthlyDepto"), deptos, "Todos");

  const depto = $("monthlyDepto").value;
  const q = $("monthlySearch").value.trim().toLowerCase();

  const filtered = rows.filter((r) => {
    if (prov && r.prov !== prov) return false;
    if (depto && r.depto !== depto) return false;
    if (q && !`${r.nombre} ${r.depto}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const monthsSet = new Set();
  const byStation = new Map();
  for (const r of filtered) {
    const m = Number(r.fecha.slice(5, 7));
    monthsSet.add(m);
    if (!byStation.has(r.cod)) {
      byStation.set(r.cod, {
        cod: r.cod,
        nombre: r.nombre,
        depto: r.depto,
        prov: r.prov,
        months: {},
        total: 0,
      });
    }
    const st = byStation.get(r.cod);
    st.months[m] = (st.months[m] ?? 0) + r.mm;
    st.total += r.mm;
  }

  const months = [...monthsSet].sort((a, b) => a - b);
  const pivot = [...byStation.values()].sort((a, b) => b.total - a.total || a.nombre.localeCompare(b.nombre, "es"));
  state.monthlyMonths = months;
  state.monthlyPivot = pivot;

  // Tabla con escala sutil de color
  const maxMonthVal = pivot.reduce((mx, row) => {
    for (const m of months) {
      if ((row.months[m] ?? 0) > mx) mx = row.months[m];
    }
    return mx;
  }, 1);

  $("monthlyTableHead").innerHTML = `
    <tr>
      <th>Pluviómetro</th>
      <th>Departamento</th>
      <th>Provincia</th>
      ${months.map((m) => `<th class="num">${MESES_CORTOS[m - 1]}</th>`).join("")}
      <th class="num">TOTAL</th>
    </tr>
  `;

  if (!pivot.length) {
    $("monthlyTableBody").innerHTML = `<tr><td colspan="${months.length + 4}" class="empty-state">Sin datos para el filtro seleccionado.</td></tr>`;
  } else {
    $("monthlyTableBody").innerHTML = pivot
      .map((row) => {
        const tds = months
          .map((m) => {
            const v = row.months[m];
            if (v === undefined) return `<td class="num empty-cell">—</td>`;
            const alpha = v > 0 ? Math.min(0.42, 0.06 + (v / maxMonthVal) * 0.36) : 0;
            const bg = alpha > 0 ? `style="background: rgba(2, 132, 199, ${alpha.toFixed(2)});"` : "";
            return `<td class="num" ${bg}>${formatNumber(v)}</td>`;
          })
          .join("");
        return `
          <tr>
            <td><strong>${escapeHtml(row.nombre)}</strong></td>
            <td>${escapeHtml(row.depto)}</td>
            <td>${escapeHtml(row.prov)}</td>
            ${tds}
            <td class="num"><strong>${formatNumber(row.total)}</strong></td>
          </tr>
        `;
      })
      .join("");
  }

  renderMonthlyChart();
}

function renderMonthlyChart() {
  const ctx = $("monthlyChart");
  if (!ctx) return;
  const pal = chartPalette();
  const months = state.monthlyMonths;
  const pivot = state.monthlyPivot;

  const avgByMonth = months.map((m) => {
    const vals = pivot.map((r) => r.months[m]).filter((v) => v !== undefined);
    return vals.length ? vals.reduce((s, v) => s + v, 0) / vals.length : 0;
  });

  $("monthlyChartCaption").textContent =
    `Año ${state.monthlyYear} · Promedio sobre ${pivot.length} estaciones con reporte`;

  if (monthlyChart) monthlyChart.destroy();
  monthlyChart = new Chart(ctx, {
    type: "bar",
    data: {
      labels: months.map((m) => MESES_CORTOS[m - 1]),
      datasets: [
        {
          label: "Promedio mensual (mm)",
          data: avgByMonth.map((v) => Number(v.toFixed(1))),
          backgroundColor: "rgba(2, 132, 199, 0.85)",
          hoverBackgroundColor: "#1e3a8a",
          borderRadius: 6,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: {
          callbacks: { label: (c) => `${formatNumber(c.raw)} mm promedio` },
        },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: pal.text, font: { weight: 600 } } },
        y: { beginAtZero: true, grid: { color: pal.grid }, ticks: { color: pal.text } },
      },
    },
  });
}

// ---------------- 3. RÉCORDS Y EXTREMOS ----------------
async function ensureYearAndRenderRecords() {
  const year = Number($("recYear").value);
  const rows = await store.loadYear(year);
  const monthsAvail = [...new Set(rows.map((r) => Number(r.fecha.slice(5, 7))))].sort((a, b) => b - a);
  const prevMonth = Number($("recMonth").value);

  $("recMonth").innerHTML = monthsAvail
    .map((m) => `<option value="${m}">${MESES_LARGOS[m - 1]}</option>`)
    .join("");
  if (monthsAvail.includes(prevMonth)) {
    $("recMonth").value = String(prevMonth);
  }
  renderRecords();
}

async function renderRecords() {
  const year = Number($("recYear").value);
  const month = Number($("recMonth").value);
  const prov = $("recProv").value;
  const minMm = $("recMinOne").checked ? 1.0 : 0.01;
  if (!year || !month) return;

  const rows = await store.loadYear(year);
  const monthPrefix = `${year}-${String(month).padStart(2, "0")}`;
  const filtered = rows.filter(
    (r) => r.fecha.startsWith(monthPrefix) && (!prov || r.prov === prov) && r.mm >= minMm
  );

  if (!filtered.length) {
    $("recKpiMax").textContent = "—";
    $("recKpiMaxEst").textContent = "Sin eventos";
    $("recKpiDate").textContent = "—";
    $("recKpiDepto").textContent = "—";
    $("recKpiCount").textContent = "0";
    $("recKpiCountMeta").textContent = `con lluvia ≥ ${minMm === 1 ? "1" : "0"} mm`;
    $("recTableCount").textContent = "0 estaciones";
    $("recTableBody").innerHTML = `<tr><td colspan="7" class="empty-state">No hay registros que cumplan el criterio seleccionado.</td></tr>`;
    if (recChart) { recChart.destroy(); recChart = null; }
    return;
  }

  const maxByStation = new Map();
  for (const r of filtered) {
    const prev = maxByStation.get(r.cod);
    if (!prev || r.mm > prev.mm) maxByStation.set(r.cod, r);
  }
  const ranking = [...maxByStation.values()].sort((a, b) => b.mm - a.mm);
  const top1 = ranking[0];

  $("recKpiMax").textContent = `${formatNumber(top1.mm)} mm`;
  $("recKpiMaxEst").textContent = top1.nombre;
  $("recKpiDate").textContent = formatDateAR(top1.fecha);
  $("recKpiDepto").textContent = `${top1.depto}, ${top1.prov}`;
  $("recKpiCount").textContent = String(ranking.length);
  $("recKpiCountMeta").textContent = `estaciones con eventos ≥ ${minMm === 1 ? "1" : "0"} mm`;
  $("recTableCount").textContent = `${ranking.length} estaciones`;

  const top12 = ranking.slice(0, 12);
  const pal = chartPalette();
  if (recChart) recChart.destroy();
  recChart = new Chart($("recChart"), {
    type: "bar",
    data: {
      labels: top12.map((r) => `${r.nombre} (${formatDateAR(r.fecha).slice(0, 5)})`),
      datasets: [{
        label: "Máxima diaria (mm)",
        data: top12.map((r) => r.mm),
        backgroundColor: top12.map((r) => rainHex(r.mm)),
        borderRadius: 6,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        tooltip: { callbacks: { label: (c) => `${formatNumber(c.raw)} mm` } },
      },
      scales: {
        x: { grid: { display: false }, ticks: { color: pal.text, maxRotation: 35, minRotation: 0, font: { size: 10.5 } } },
        y: { beginAtZero: true, grid: { color: pal.grid }, ticks: { color: pal.text } },
      },
    },
  });

  $("recTableBody").innerHTML = ranking
    .map((r, i) => `
      <tr>
        <td class="tabular" style="color:var(--text-muted);font-weight:700;">${i + 1}</td>
        <td><strong>${escapeHtml(r.nombre)}</strong></td>
        <td>${escapeHtml(r.depto)}</td>
        <td>${escapeHtml(r.prov)}</td>
        <td class="num"><span class="mm-badge ${rainClass(r.mm)}">${formatNumber(r.mm)} mm</span></td>
        <td class="tabular">${formatDateAR(r.fecha)}</td>
        <td><span class="fen-pill ${r.fen || "none"}">${escapeHtml(r.fen ? `${FENOMENO_GLYPH[r.fen]} ${FENOMENO_SHORT[r.fen]}` : "—")}</span></td>
      </tr>
    `)
    .join("");
}

// ---------------- 4. CONSULTA HISTÓRICA ----------------
function renderHistPicker() {
  const prov = $("histProv").value;
  const q = $("histPickerSearch").value.trim().toLowerCase();

  const chipsWrap = $("histSelectedChips");
  const selectedList = [...state.histSelected]
    .map((cod) => store.estMap.get(cod))
    .filter(Boolean);
  chipsWrap.innerHTML = selectedList
    .map((e) => `
      <span class="chip">
        ${escapeHtml(e.nombre)}
        <button type="button" data-remove-cod="${escapeHtml(e.cod)}" aria-label="Quitar">×</button>
      </span>
    `)
    .join("");

  const candidates = store.estaciones.filter((e) => {
    if (prov && e.prov !== prov) return false;
    if (q && !`${e.nombre} ${e.depto} ${e.prov}`.toLowerCase().includes(q)) return false;
    return true;
  });

  const resultsWrap = $("histPickerResults");
  resultsWrap.innerHTML = candidates
    .map((e) => {
      const sel = state.histSelected.has(e.cod) ? "selected" : "";
      return `<button type="button" class="picker-item ${sel}" data-pick-cod="${escapeHtml(e.cod)}">${escapeHtml(e.nombre)}</button>`;
    })
    .join("") || `<span style="font-size:0.8rem;color:var(--text-muted);">Sin estaciones coincidentes.</span>`;
}

async function runHistQuery() {
  if (!state.histSelected.size) {
    $("histEmpty").classList.remove("hidden");
    $("histResults").classList.add("hidden");
    $("btnHistCsv").disabled = true;
    $("btnHistXls").disabled = true;
    return;
  }

  const from = $("histFrom").value || store.meta.fecha_min;
  const to = $("histTo").value || store.meta.fecha_max;
  const mode = $("histMode").value;
  const minOne = $("histMinOne").checked;

  const raw = await store.loadRange(from, to);
  const rows = raw.filter(
    (r) => state.histSelected.has(r.cod) && (!minOne || r.mm >= 1.0)
  );

  $("histEmpty").classList.toggle("hidden", rows.length > 0);
  $("histResults").classList.toggle("hidden", rows.length === 0);
  $("btnHistCsv").disabled = rows.length === 0;
  $("btnHistXls").disabled = rows.length === 0;

  if (!rows.length) {
    $("histEmpty").innerHTML = "No se encontraron registros para el rango y filtros seleccionados.";
    return;
  }

  const pal = chartPalette();
  const selCods = [...state.histSelected];

  if (mode === "diario") {
    const sorted = [...rows].sort((a, b) => b.fecha.localeCompare(a.fecha) || b.mm - a.mm);
    $("histTableHead").innerHTML = `
      <tr>
        <th>Fecha</th>
        <th>Pluviómetro</th>
        <th>Departamento</th>
        <th>Provincia</th>
        <th class="num">Lluvia (mm)</th>
        <th>Fenómeno</th>
      </tr>
    `;
    $("histTableBody").innerHTML = sorted
      .slice(0, 500)
      .map((r) => `
        <tr>
          <td class="tabular">${formatDateAR(r.fecha)}</td>
          <td><strong>${escapeHtml(r.nombre)}</strong></td>
          <td>${escapeHtml(r.depto)}</td>
          <td>${escapeHtml(r.prov)}</td>
          <td class="num"><span class="mm-badge ${rainClass(r.mm)}">${formatNumber(r.mm)} mm</span></td>
          <td><span class="fen-pill ${r.fen || "none"}">${escapeHtml(r.fen ? fenLabel(r.fen) : "—")}</span></td>
        </tr>
      `)
      .join("");
    $("histTableCount").textContent =
      sorted.length > 500
        ? `Mostrando 500 de ${sorted.length} registros (la exportación incluye todos)`
        : `${sorted.length} registros`;

    const labels = [...new Set(rows.map((r) => r.fecha))].sort();
    const datasets = selCods.map((cod, idx) => {
      const est = store.estMap.get(cod);
      const mapDay = new Map();
      rows.filter((r) => r.cod === cod).forEach((r) => mapDay.set(r.fecha, r.mm));
      const color = pal.series[idx % pal.series.length];
      return {
        label: est ? est.nombre : cod,
        data: labels.map((d) => mapDay.get(d) ?? null),
        borderColor: color,
        backgroundColor: color,
        tension: 0.25,
        spanGaps: true,
      };
    });

    $("histChartCaption").textContent = `Serie diaria (${formatDateAR(from)} – ${formatDateAR(to)})`;
    if (histChart) histChart.destroy();
    histChart = new Chart($("histChart"), {
      type: "line",
      data: { labels: labels.map((d) => formatDateAR(d)), datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: pal.text } } },
        scales: {
          x: { grid: { display: false }, ticks: { color: pal.text, maxTicksLimit: 12 } },
          y: { beginAtZero: true, grid: { color: pal.grid }, ticks: { color: pal.text } },
        },
      },
    });

    state.histLastExport = {
      sheet: "Historico Diario",
      headers: ["Fecha", "Pluviómetro", "Departamento", "Provincia", "Lluvia (mm)", "Fenómeno"],
      rows: sorted.map((r) => [
        formatDateAR(r.fecha),
        r.nombre,
        r.depto,
        r.prov,
        Number(r.mm.toFixed(1)),
        fenLabel(r.fen),
      ]),
    };
  } else {
    // Mensual correctamente ordenado por clave YYYY-MM (sin bug alfabético!)
    const agg = new Map();
    const ymSet = new Set();
    for (const r of rows) {
      const ym = r.fecha.slice(0, 7);
      ymSet.add(ym);
      const k = `${r.cod}|${ym}`;
      if (!agg.has(k)) {
        agg.set(k, { cod: r.cod, nombre: r.nombre, depto: r.depto, prov: r.prov, ym, mm: 0 });
      }
      agg.get(k).mm += r.mm;
    }

    const sorted = [...agg.values()].sort(
      (a, b) => a.nombre.localeCompare(b.nombre, "es") || a.ym.localeCompare(b.ym)
    );
    const labelYm = (ym) => `${MESES_CORTOS[Number(ym.slice(5, 7)) - 1]} ${ym.slice(0, 4)}`;

    $("histTableHead").innerHTML = `
      <tr>
        <th>Año</th>
        <th>Mes</th>
        <th>Pluviómetro</th>
        <th>Departamento</th>
        <th>Provincia</th>
        <th class="num">Acumulado (mm)</th>
      </tr>
    `;
    $("histTableBody").innerHTML = sorted
      .map((r) => `
        <tr>
          <td class="tabular">${r.ym.slice(0, 4)}</td>
          <td>${MESES_LARGOS[Number(r.ym.slice(5, 7)) - 1]}</td>
          <td><strong>${escapeHtml(r.nombre)}</strong></td>
          <td>${escapeHtml(r.depto)}</td>
          <td>${escapeHtml(r.prov)}</td>
          <td class="num"><strong>${formatNumber(r.mm)} mm</strong></td>
        </tr>
      `)
      .join("");
    $("histTableCount").textContent = `${sorted.length} registros mensuales`;

    const yms = [...ymSet].sort();
    const datasets = selCods.map((cod, idx) => {
      const est = store.estMap.get(cod);
      const color = pal.series[idx % pal.series.length];
      return {
        label: est ? est.nombre : cod,
        data: yms.map((ym) => Number((agg.get(`${cod}|${ym}`)?.mm ?? 0).toFixed(1))),
        backgroundColor: color,
        borderRadius: 5,
      };
    });

    $("histChartCaption").textContent = `Acumulado mensual (${formatDateAR(from)} – ${formatDateAR(to)})`;
    if (histChart) histChart.destroy();
    histChart = new Chart($("histChart"), {
      type: "bar",
      data: { labels: yms.map(labelYm), datasets },
      options: {
        responsive: true,
        maintainAspectRatio: false,
        plugins: { legend: { labels: { color: pal.text } } },
        scales: {
          x: { grid: { display: false }, ticks: { color: pal.text } },
          y: { beginAtZero: true, grid: { color: pal.grid }, ticks: { color: pal.text } },
        },
      },
    });

    state.histLastExport = {
      sheet: "Historico Mensual",
      headers: ["Año", "Mes", "Pluviómetro", "Departamento", "Provincia", "Lluvia acumulada (mm)"],
      rows: sorted.map((r) => [
        Number(r.ym.slice(0, 4)),
        MESES_LARGOS[Number(r.ym.slice(5, 7)) - 1],
        r.nombre,
        r.depto,
        r.prov,
        Number(r.mm.toFixed(1)),
      ]),
    };
  }
}

// ---------------- 5. RED DE PLUVIÓMETROS ----------------
function initNetworkMap() {
  const { layers, defaultLayer } = createBaseLayers();
  netMap = L.map("netMap", {
    center: [-24.6, -65.0],
    zoom: 7,
    layers: [defaultLayer],
  });
  L.control.layers(layers, null, { position: "bottomright" }).addTo(netMap);
  netCluster = L.markerClusterGroup({ maxClusterRadius: 42 });
  netMap.addLayer(netCluster);
}

function stationStatus(est) {
  if (!est.ultima_fecha || !store.meta.fecha_max) return { cls: "inactive", label: "Sin reportes" };
  const diff = daysBetweenISO(est.ultima_fecha, store.meta.fecha_max);
  if (diff <= 7) return { cls: "active", label: "Activa" };
  if (diff <= 30) return { cls: "stale", label: `Hace ${diff}d` };
  return { cls: "inactive", label: `Hace ${diff}d` };
}

function renderNetwork() {
  const prov = $("netProv").value;
  const q = $("netSearch").value.trim().toLowerCase();
  const list = store.estaciones.filter((e) => {
    if (prov && e.prov !== prov) return false;
    if (q && !`${e.nombre} ${e.depto} ${e.prov} ${e.region}`.toLowerCase().includes(q)) return false;
    return true;
  });

  $("netCount").textContent = `${list.length} pluviómetros`;

  if (netCluster) {
    netCluster.clearLayers();
    netMarkersByCod.clear();
    const bounds = [];

    for (const e of list) {
      if (e.lat === null || e.lon === null) continue;
      const st = stationStatus(e);
      const color = st.cls === "active" ? "#16a34a" : st.cls === "stale" ? "#d97706" : "#64748b";
      const marker = L.circleMarker([e.lat, e.lon], {
        radius: 8,
        color: "#ffffff",
        weight: 2,
        fillColor: color,
        fillOpacity: 0.92,
      }).bindPopup(`
        <div class="popup-box" style="--pop-color:${color};">
          <div class="popup-title">${escapeHtml(e.nombre)}</div>
          <div class="popup-row"><strong>Estado:</strong> ${escapeHtml(st.label)}</div>
          <div class="popup-row"><strong>Último reporte:</strong> ${e.ultima_fecha ? `${formatDateAR(e.ultima_fecha)} (${formatNumber(e.ultimo_mm)} mm)` : "Sin datos"}</div>
          <div class="popup-row"><strong>Región:</strong> ${escapeHtml(e.region)}</div>
          <div class="popup-foot">${escapeHtml(e.depto)}, ${escapeHtml(e.prov)}</div>
        </div>
      `);
      netCluster.addLayer(marker);
      netMarkersByCod.set(e.cod, marker);
      bounds.push([e.lat, e.lon]);
    }
    if (bounds.length) netMap.fitBounds(bounds, { padding: [36, 36], maxZoom: 11 });
  }

  $("netTableBody").innerHTML = list
    .map((e) => {
      const st = stationStatus(e);
      return `
        <tr>
          <td><strong>${escapeHtml(e.nombre)}</strong></td>
          <td>${escapeHtml(e.region)}</td>
          <td>${escapeHtml(e.depto)}</td>
          <td>${escapeHtml(e.prov)}</td>
          <td class="tabular">${e.ultima_fecha ? formatDateAR(e.ultima_fecha) : "—"}</td>
          <td class="num tabular">${e.ultimo_mm !== undefined ? `${formatNumber(e.ultimo_mm)} mm` : "—"}</td>
          <td><span class="status-chip ${st.cls}">${escapeHtml(st.label)}</span></td>
          <td style="text-align:right;white-space:nowrap;">
            ${e.lat !== null ? `<button class="btn btn-sm" type="button" data-zoom-cod="${escapeHtml(e.cod)}">Mapa</button>` : ""}
            <button class="btn btn-sm" type="button" data-hist-cod="${escapeHtml(e.cod)}">Historial</button>
          </td>
        </tr>
      `;
    })
    .join("");
}

// ---------------- 6. INFORMACIÓN ----------------
function renderInfo() {
  const eq = store.equipo;
  const meta = store.meta;
  $("infoDesc").innerHTML = (eq.descripcion || []).map((p) => `<p style="margin:0;">${escapeHtml(p)}</p>`).join("");
  $("infoContactBtn").href = `mailto:${eq.contacto}`;
  $("infoContactBtn").textContent = `Contacto: ${eq.contacto}`;

  const q = meta.calidad || {};
  $("infoDataStats").innerHTML = [
    ["Última sincronización", meta.updated_at_art || "—"],
    ["Rango disponible", `${formatDateAR(meta.fecha_min)} – ${formatDateAR(meta.fecha_max)}`],
    ["Pluviómetros activos", `${meta.total_estaciones} (${meta.estaciones_con_coords} georref.)`],
    ["Registros publicados", Number(meta.total_registros || 0).toLocaleString("es-AR")],
    ["Duplicados resueltos", String(q.duplicados_resueltos ?? 0)],
    ["Anomalías (>400 mm)", String(q.outliers_detectados ?? 0)],
  ]
    .map(([lbl, val]) => `
      <div class="region-card">
        <div class="region-name">${escapeHtml(lbl)}</div>
        <div style="font-size:0.95rem;font-weight:700;margin-top:2px;">${escapeHtml(val)}</div>
      </div>
    `)
    .join("");

  $("teamGrid").innerHTML = (eq.equipo || [])
    .map((m) => `
      <div class="team-card">
        <div class="team-name">${escapeHtml(m.nombre)}</div>
        <div class="team-unit">${escapeHtml(m.unidad)}</div>
      </div>
    `)
    .join("");

  renderCollabs("");
}

function renderCollabs(query) {
  const q = query.trim().toLowerCase();
  const list = (store.equipo?.colaboradores || []).filter((n) => !q || n.toLowerCase().includes(q));
  $("collabCloud").innerHTML = list
    .map((n) => `<span class="collab-tag">${escapeHtml(n)}</span>`)
    .join("") || `<span class="card-caption">Sin coincidencias.</span>`;
}

// ---------------- Eventos ----------------
function bindEvents() {
  $("themeToggle").addEventListener("click", toggleTheme);

  document.querySelectorAll(".nav-tab").forEach((btn) => {
    btn.addEventListener("click", () => switchView(btn.dataset.view));
  });

  // Monitor Diario
  $("dailyDate").addEventListener("change", (e) => {
    if (e.target.value) loadDailyDate(e.target.value);
  });
  $("prevDayBtn").addEventListener("click", () => {
    const next = shiftDateISO(state.dailyDate, -1);
    if (!store.meta.fecha_min || next >= store.meta.fecha_min) loadDailyDate(next);
  });
  $("nextDayBtn").addEventListener("click", () => {
    const next = shiftDateISO(state.dailyDate, 1);
    if (!store.meta.fecha_max || next <= store.meta.fecha_max) loadDailyDate(next);
  });
  $("latestDayBtn").addEventListener("click", () => loadDailyDate(store.meta.fecha_max));

  ["dailyProv", "dailyRegion", "dailyFen", "dailyOnlyRain"].forEach((id) => {
    $(id).addEventListener("change", applyDailyFilters);
  });
  $("dailySearch").addEventListener("input", applyDailyFilters);
  $("fitDailyMapBtn").addEventListener("click", () => renderDailyMap(state.dailyFiltered));

  document.querySelectorAll("#view-diario th.sortable").forEach((th) => {
    th.addEventListener("click", () => {
      const k = th.dataset.sort;
      if (state.dailySort.key === k) {
        state.dailySort.dir = state.dailySort.dir === "asc" ? "desc" : "asc";
      } else {
        state.dailySort = { key: k, dir: k === "mm" ? "desc" : "asc" };
      }
      renderDailyTable(state.dailyFiltered);
    });
  });

  // Descargas Diarias
  $("btnDailyPdf").addEventListener("click", async () => {
    try {
      showToast("Generando PDF diario...");
      await exportDailyPdf({
        rows: state.dailyFiltered,
        fechaISO: state.dailyDate,
        totalEstaciones: store.meta.total_estaciones,
        equipo: store.equipo,
        updatedAt: store.meta.updated_at_art,
      });
    } catch (err) {
      showToast(`Error al generar PDF: ${err.message}`);
    }
  });
  $("btnDailyKml").addEventListener("click", () => {
    exportKml(`lluvia_${state.dailyDate}.kml`, state.dailyFiltered);
    showToast("KML descargado.");
  });
  $("btnDailyCsv").addEventListener("click", () => {
    exportCsv(
      `lluvia_${state.dailyDate}.csv`,
      ["Fecha", "Pluviómetro", "Región", "Departamento", "Provincia", "Lluvia (mm)", "Fenómeno"],
      state.dailyFiltered.map((r) => [
        formatDateAR(r.fecha), r.nombre, r.region, r.depto, r.prov, r.mm.toFixed(1), fenLabel(r.fen),
      ])
    );
  });
  $("btnDailyXls").addEventListener("click", () => {
    try {
      exportExcel(
        `lluvia_${state.dailyDate}.xlsx`,
        `Diario ${state.dailyDate}`,
        ["Fecha", "Pluviómetro", "Región", "Departamento", "Provincia", "Lluvia (mm)", "Fenómeno"],
        state.dailyFiltered.map((r) => [
          formatDateAR(r.fecha), r.nombre, r.region, r.depto, r.prov, Number(r.mm.toFixed(1)), fenLabel(r.fen),
        ])
      );
    } catch (err) {
      showToast(`Error Excel: ${err.message}`);
    }
  });

  // Acumulados Mensuales
  ["monthlyYear", "monthlyProv", "monthlyDepto"].forEach((id) => {
    $(id).addEventListener("change", loadAndRenderMonthly);
  });
  $("monthlySearch").addEventListener("input", loadAndRenderMonthly);
  $("btnMonthlyPdf").addEventListener("click", async () => {
    try {
      showToast("Generando PDF mensual...");
      await exportMonthlyPdf({
        pivotRows: state.monthlyPivot,
        monthKeys: state.monthlyMonths,
        monthLabels: state.monthlyMonths.map((m) => `${MESES_CORTOS[m - 1]}/${String(state.monthlyYear).slice(2)}`),
        title: `Provincia: ${$("monthlyProv").value || "Todas"} · Depto: ${$("monthlyDepto").value || "Todos"}`,
        periodLabel: String(state.monthlyYear),
        equipo: store.equipo,
        updatedAt: store.meta.updated_at_art,
      });
    } catch (err) {
      showToast(`Error PDF: ${err.message}`);
    }
  });
  $("btnMonthlyCsv").addEventListener("click", () => {
    const mLabels = state.monthlyMonths.map((m) => MESES_CORTOS[m - 1]);
    exportCsv(
      `acumulados_${state.monthlyYear}.csv`,
      ["Pluviómetro", "Departamento", "Provincia", ...mLabels, "TOTAL"],
      state.monthlyPivot.map((r) => [
        r.nombre, r.depto, r.prov,
        ...state.monthlyMonths.map((m) => r.months[m] === undefined ? "" : r.months[m].toFixed(1)),
        r.total.toFixed(1),
      ])
    );
  });
  $("btnMonthlyXls").addEventListener("click", () => {
    try {
      const mLabels = state.monthlyMonths.map((m) => MESES_CORTOS[m - 1]);
      exportExcel(
        `acumulados_${state.monthlyYear}.xlsx`,
        `Mensual ${state.monthlyYear}`,
        ["Pluviómetro", "Departamento", "Provincia", ...mLabels, "TOTAL"],
        state.monthlyPivot.map((r) => [
          r.nombre, r.depto, r.prov,
          ...state.monthlyMonths.map((m) => r.months[m] === undefined ? null : Number(r.months[m].toFixed(1))),
          Number(r.total.toFixed(1)),
        ])
      );
    } catch (err) {
      showToast(`Error Excel: ${err.message}`);
    }
  });

  // Récords y Extremos
  $("recYear").addEventListener("change", ensureYearAndRenderRecords);
  ["recMonth", "recProv", "recMinOne"].forEach((id) => {
    $(id).addEventListener("change", renderRecords);
  });

  // Consulta Histórica
  $("histProv").addEventListener("change", renderHistPicker);
  $("histPickerSearch").addEventListener("input", renderHistPicker);
  $("histClearBtn").addEventListener("click", () => {
    state.histSelected.clear();
    renderHistPicker();
    runHistQuery();
  });
  $("histPickerResults").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-pick-cod]");
    if (!btn) return;
    const cod = btn.dataset.pickCod;
    if (state.histSelected.has(cod)) state.histSelected.delete(cod);
    else state.histSelected.add(cod);
    renderHistPicker();
  });
  $("histSelectedChips").addEventListener("click", (e) => {
    const btn = e.target.closest("[data-remove-cod]");
    if (!btn) return;
    state.histSelected.delete(btn.dataset.removeCod);
    renderHistPicker();
  });
  $("histApplyBtn").addEventListener("click", runHistQuery);
  $("histMode").addEventListener("change", () => { if (state.histSelected.size) runHistQuery(); });
  $("histMinOne").addEventListener("change", () => { if (state.histSelected.size) runHistQuery(); });
  $("btnHistCsv").addEventListener("click", () => {
    if (!state.histLastExport) return;
    exportCsv("historico_precipitaciones.csv", state.histLastExport.headers, state.histLastExport.rows);
  });
  $("btnHistXls").addEventListener("click", () => {
    if (!state.histLastExport) return;
    try {
      exportExcel(
        "historico_precipitaciones.xlsx",
        state.histLastExport.sheet,
        state.histLastExport.headers,
        state.histLastExport.rows
      );
    } catch (err) {
      showToast(`Error Excel: ${err.message}`);
    }
  });

  // Red de Pluviómetros
  $("netProv").addEventListener("change", renderNetwork);
  $("netSearch").addEventListener("input", renderNetwork);
  $("netFitBtn").addEventListener("click", renderNetwork);
  $("netTableBody").addEventListener("click", (e) => {
    const zoomBtn = e.target.closest("[data-zoom-cod]");
    if (zoomBtn) {
      const m = netMarkersByCod.get(zoomBtn.dataset.zoomCod);
      if (m && netMap) {
        netCluster.zoomToShowLayer(m, () => {
          netMap.setView(m.getLatLng(), 12);
          m.openPopup();
        });
        window.scrollTo({ top: 0, behavior: "smooth" });
      }
      return;
    }
    const histBtn = e.target.closest("[data-hist-cod]");
    if (histBtn) {
      state.histSelected = new Set([histBtn.dataset.histCod]);
      switchView("historico");
      renderHistPicker();
      runHistQuery();
    }
  });

  // Info
  $("collabSearch").addEventListener("input", (e) => renderCollabs(e.target.value));
}

// ---------------- Inicialización ----------------
async function bootstrap() {
  updateThemeIcon();
  try {
    await store.init();
  } catch (err) {
    $("loadingOverlay").innerHTML = `
      <div style="max-width:420px;text-align:center;padding:24px;">
        <div style="font-size:1.1rem;font-weight:800;margin-bottom:8px;">No se pudieron cargar los datos</div>
        <div style="font-size:0.86rem;color:var(--text-muted);margin-bottom:16px;">${escapeHtml(err.message)}</div>
        <div style="font-size:0.8rem;color:var(--text-muted);">Si estás abriendo el archivo directamente con doble clic, iniciá un servidor local (ej: <code>python -m http.server</code> dentro de <code>site/</code>).</div>
      </div>
    `;
    return;
  }

  const meta = store.meta;

  // Estado en header & footer
  $("statusText").textContent = meta.is_demo
    ? `Demo · ${meta.updated_at_art}`
    : `Actualizado: ${meta.updated_at_art}`;
  $("statusDot").classList.toggle("demo", Boolean(meta.is_demo));
  $("demoBanner").classList.toggle("hidden", !meta.is_demo);
  $("footerMeta").textContent =
    `${meta.total_estaciones} estaciones · ${Number(meta.total_registros || 0).toLocaleString("es-AR")} registros · Corte: ${meta.updated_at_art}`;

  // Poblar filtros globales
  const provs = [...new Set(store.estaciones.map((e) => e.prov))].sort((a, b) => a.localeCompare(b, "es"));
  const regs = [...new Set(store.estaciones.map((e) => e.region))].sort((a, b) => a.localeCompare(b, "es"));
  populateSelect($("dailyProv"), provs, "Todas");
  populateSelect($("dailyRegion"), regs, "Todas");
  populateSelect($("monthlyProv"), provs, "Todas");
  populateSelect($("recProv"), provs, "Todas");
  populateSelect($("histProv"), provs, "Todas");
  populateSelect($("netProv"), provs, "Todas");

  const yearsOpts = (meta.years || []).map((y) => `<option value="${y}">${y}</option>`).join("");
  $("monthlyYear").innerHTML = yearsOpts;
  $("recYear").innerHTML = yearsOpts;

  // Límites de fechas
  $("dailyDate").min = meta.fecha_min || "";
  $("dailyDate").max = meta.fecha_max || "";
  $("histFrom").min = meta.fecha_min || "";
  $("histFrom").max = meta.fecha_max || "";
  $("histTo").min = meta.fecha_min || "";
  $("histTo").max = meta.fecha_max || "";
  $("histFrom").value = meta.fecha_max ? shiftDateISO(meta.fecha_max, -180) : meta.fecha_min;
  if ($("histFrom").value < meta.fecha_min) $("histFrom").value = meta.fecha_min;
  $("histTo").value = meta.fecha_max || "";

  // Inicializar Monitor Diario
  initDailyMap();
  bindEvents();
  await loadDailyDate(meta.fecha_max);
  state.initializedViews.add("diario");

  // Ocultar loader
  $("loadingOverlay").classList.add("hidden");

  // Navegar por hash si corresponde
  const hash = location.hash.replace("#", "");
  if (["mensual", "records", "historico", "red", "info"].includes(hash)) {
    switchView(hash);
  }

  // Registrar Service Worker (PWA) solo en http/https
  if ("serviceWorker" in navigator && location.protocol.startsWith("http")) {
    navigator.serviceWorker.register("sw.js").catch(() => {});
  }
}

bootstrap();
