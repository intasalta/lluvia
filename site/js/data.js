// ==========================================================================
// Módulo de datos, caché en memoria y utilidades de formato
// ==========================================================================

export const MESES_LARGOS = [
  "Enero", "Febrero", "Marzo", "Abril", "Mayo", "Junio",
  "Julio", "Agosto", "Septiembre", "Octubre", "Noviembre", "Diciembre",
];

export const MESES_CORTOS = [
  "Ene", "Feb", "Mar", "Abr", "May", "Jun",
  "Jul", "Ago", "Sep", "Oct", "Nov", "Dic",
];

export const FENOMENO_LABELS = {
  "": "Sin obs. de fenómenos",
  viento: "Vientos fuertes",
  granizo: "Granizo",
  tormenta: "Tormentas eléctricas",
};

export const FENOMENO_SHORT = {
  "": "—",
  viento: "Viento fuerte",
  granizo: "Granizo",
  tormenta: "Tormenta",
};

export const FENOMENO_GLYPH = {
  "": "",
  viento: "〰",
  granizo: "❄",
  tormenta: "⚡",
};

export function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export function escapeXml(str) {
  return escapeHtml(str);
}

export function formatNumber(n, decimals = 1) {
  if (n === null || n === undefined || Number.isNaN(Number(n))) return "—";
  return Number(n).toLocaleString("es-AR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  });
}

export function formatDateAR(iso) {
  if (!iso || iso.length < 10) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  return `${d}/${m}/${y}`;
}

export function formatDateLongAR(iso) {
  if (!iso || iso.length < 10) return "—";
  const [y, m, d] = iso.slice(0, 10).split("-");
  const monthName = MESES_LARGOS[Number(m) - 1] || m;
  return `${Number(d)} de ${monthName.toLowerCase()} de ${y}`;
}

export function shiftDateISO(iso, deltaDays) {
  const [y, m, d] = iso.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

export function daysBetweenISO(isoA, isoB) {
  const [ya, ma, da] = isoA.split("-").map(Number);
  const [yb, mb, db] = isoB.split("-").map(Number);
  const a = Date.UTC(ya, ma - 1, da);
  const b = Date.UTC(yb, mb - 1, db);
  return Math.round((b - a) / 86400000);
}

export function rainClass(mm) {
  if (mm > 50) return "high";
  if (mm > 20) return "med";
  if (mm > 0) return "low";
  return "none";
}

export function rainHex(mm) {
  if (mm > 50) return "#dc2626";
  if (mm > 20) return "#ea580c";
  if (mm > 0) return "#1d4ed8";
  return "#64748b";
}

export function fenLabel(code) {
  return FENOMENO_LABELS[code || ""] || FENOMENO_LABELS[""];
}

// ---------------- Data Store ----------------

class DataStore {
  constructor() {
    this.meta = null;
    this.estaciones = [];
    this.estMap = new Map();
    this.equipo = null;
    this.recentRows = [];
    this.yearCache = new Map();
    this.recentCutoff = null;
  }

  _inflate(rawRows) {
    return rawRows.map((r) => {
      const cod = r[1];
      const est = this.estMap.get(cod);
      return {
        fecha: r[0],
        cod,
        mm: Number(r[2]) || 0,
        fen: r[3] || "",
        nombre: est ? est.nombre : cod,
        depto: est ? est.depto : "S/D",
        prov: est ? est.prov : "S/D",
        region: est ? est.region : "General",
        lat: est ? est.lat : null,
        lon: est ? est.lon : null,
      };
    });
  }

  async _fetchJson(path, bust = "") {
    const url = bust ? `${path}?v=${encodeURIComponent(bust)}` : path;
    const res = await fetch(url, { cache: "no-cache" });
    if (!res.ok) {
      throw new Error(`No se pudo cargar ${path} (HTTP ${res.status})`);
    }
    return res.json();
  }

  async init() {
    // meta.json siempre sin caché fija para detectar actualizaciones horarias
    const meta = await this._fetchJson("data/meta.json", String(Date.now()));
    this.meta = meta;
    const v = meta.data_hash || meta.updated_at_utc || "1";

    const [estaciones, recent, equipo] = await Promise.all([
      this._fetchJson("data/estaciones.json", v),
      this._fetchJson("data/recent.json", v),
      this._fetchJson("data/equipo.json", v),
    ]);

    this.estaciones = estaciones;
    this.estMap = new Map(estaciones.map((e) => [e.cod, e]));
    this.equipo = equipo;
    this.recentRows = this._inflate(recent.rows || []);
    this.recentCutoff = meta.fecha_max
      ? shiftDateISO(meta.fecha_max, -(meta.recent_days || 90))
      : null;

    return this;
  }

  async loadYear(year) {
    const y = Number(year);
    if (this.yearCache.has(y)) {
      return this.yearCache.get(y);
    }
    const v = this.meta?.data_hash || "1";
    const payload = await this._fetchJson(`data/by_year/${y}.json`, v);
    const inflated = this._inflate(payload.rows || []);
    this.yearCache.set(y, inflated);
    return inflated;
  }

  async loadRange(isoFrom, isoTo) {
    // Si todo el rango cae dentro de recent.json, evita descargas extra
    if (this.recentCutoff && isoFrom >= this.recentCutoff) {
      return this.recentRows.filter((r) => r.fecha >= isoFrom && r.fecha <= isoTo);
    }
    const yFrom = Number(isoFrom.slice(0, 4));
    const yTo = Number(isoTo.slice(0, 4));
    const avail = new Set(this.meta?.years || []);
    const yearsToLoad = [];
    for (let y = yFrom; y <= yTo; y++) {
      if (avail.has(y)) yearsToLoad.push(y);
    }
    const chunks = await Promise.all(yearsToLoad.map((y) => this.loadYear(y)));
    const all = chunks.flat();
    return all.filter((r) => r.fecha >= isoFrom && r.fecha <= isoTo);
  }

  async getRowsForDate(isoDate) {
    if (this.recentCutoff && isoDate >= this.recentCutoff) {
      return this.recentRows.filter((r) => r.fecha === isoDate);
    }
    const yr = Number(isoDate.slice(0, 4));
    if (!(this.meta?.years || []).includes(yr)) return [];
    const rows = await this.loadYear(yr);
    return rows.filter((r) => r.fecha === isoDate);
  }
}

export const store = new DataStore();
