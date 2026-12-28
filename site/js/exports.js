// ==========================================================================
// Exportadores cliente: PDF Institucional, Excel (.xlsx), CSV y KML
// ==========================================================================

import {
  escapeXml,
  fenLabel,
  formatDateAR,
  formatDateLongAR,
  shiftDateISO,
} from "./data.js";

let _logoDataUrlPromise = null;

function getLogoDataUrl() {
  if (_logoDataUrlPromise) return _logoDataUrlPromise;
  _logoDataUrlPromise = new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = "anonymous";
    img.onload = () => {
      try {
        const canvas = document.createElement("canvas");
        canvas.width = img.naturalWidth;
        canvas.height = img.naturalHeight;
        canvas.getContext("2d").drawImage(img, 0, 0);
        resolve(canvas.toDataURL("image/png"));
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = "assets/logo_inta.png";
  });
  return _logoDataUrlPromise;
}

function triggerDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

// ---------------- CSV ----------------
export function exportCsv(filename, headers, rows) {
  const esc = (v) => {
    const s = String(v ?? "");
    return /[",\n\r;]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s;
  };
  const lines = [
    headers.map(esc).join(","),
    ...rows.map((r) => r.map(esc).join(",")),
  ];
  const blob = new Blob(["\uFEFF" + lines.join("\r\n")], {
    type: "text/csv;charset=utf-8;",
  });
  triggerDownload(blob, filename);
}

// ---------------- Excel (.xlsx) ----------------
export function exportExcel(filename, sheetName, headers, rows) {
  if (typeof window.XLSX === "undefined") {
    throw new Error("Librería de Excel (SheetJS) no disponible.");
  }
  const aoa = [headers, ...rows];
  const ws = window.XLSX.utils.aoa_to_sheet(aoa);
  // Ajuste automático básico de ancho de columna
  ws["!cols"] = headers.map((h, i) => {
    let max = String(h).length;
    for (let r = 0; r < Math.min(rows.length, 200); r++) {
      const len = String(rows[r][i] ?? "").length;
      if (len > max) max = len;
    }
    return { wch: Math.min(Math.max(max + 2, 10), 42) };
  });
  const wb = window.XLSX.utils.book_new();
  window.XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
  window.XLSX.writeFile(wb, filename);
}

// ---------------- KML ----------------
export function exportKml(filename, rowsDay) {
  const placemarks = rowsDay
    .filter((r) => r.lat !== null && r.lon !== null)
    .map((r) => {
      const name = escapeXml(`${r.nombre} (${r.mm.toFixed(1)} mm)`);
      const desc = escapeXml(
        `Pluviómetro: ${r.nombre} | Fecha: ${formatDateAR(r.fecha)} | Lluvia: ${r.mm.toFixed(1)} mm | Fenómeno: ${fenLabel(r.fen)} | ${r.depto}, ${r.prov}`
      );
      return `    <Placemark>
      <name>${name}</name>
      <description>${desc}</description>
      <Point>
        <coordinates>${r.lon},${r.lat},0</coordinates>
      </Point>
    </Placemark>`;
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2">
  <Document>
    <name>Red Pluviométrica Salta - Jujuy</name>
${placemarks}
  </Document>
</kml>`;

  triggerDownload(
    new Blob([xml], { type: "application/vnd.google-earth.kml+xml;charset=utf-8" }),
    filename
  );
}

// ---------------- PDF Helpers ----------------
function addPdfHeader(doc, logoUrl, title, subtitle) {
  const pageW = doc.internal.pageSize.getWidth();
  doc.setFillColor(15, 41, 82);
  doc.rect(0, 0, pageW, 30, "F");
  doc.setFillColor(2, 132, 199);
  doc.rect(0, 30, pageW, 1.5, "F");

  if (logoUrl) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(12, 5, 20, 20, 2, 2, "F");
      doc.addImage(logoUrl, "PNG", 13.5, 6.5, 17, 17);
    } catch {
      // ignora si falla logo
    }
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont("helvetica", "bold");
  doc.setFontSize(14);
  doc.text("INTA · CENTRO REGIONAL SALTA - JUJUY", 38, 13);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(11);
  doc.text(title, 38, 20);
  if (subtitle) {
    doc.setFontSize(8.5);
    doc.setTextColor(210, 228, 255);
    doc.text(subtitle, 38, 25.5);
  }
  doc.setTextColor(15, 23, 42);
}

function addPdfCreditsPage(doc, equipo) {
  doc.addPage();
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 14;
  let y = 20;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(15, 41, 82);
  doc.text("Equipo de trabajo – INTA", margin, y);
  y += 7;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(30, 41, 59);
  const teamText = (equipo?.equipo || [])
    .map((m) => `${m.nombre} (${m.unidad})`)
    .join(" · ");
  const teamLines = doc.splitTextToSize(teamText, pageW - margin * 2);
  doc.text(teamLines, margin, y);
  y += teamLines.length * 4.6 + 8;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(15, 41, 82);
  doc.text("Red de colaboradores territoriales", margin, y);
  y += 7;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(51, 65, 85);
  const collabText = (equipo?.colaboradores || []).join(", ") + ".";
  const collabLines = doc.splitTextToSize(collabText, pageW - margin * 2);
  doc.text(collabLines, margin, y);
  y += collabLines.length * 4 + 10;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(15, 41, 82);
  doc.text("Contacto", margin, y);
  y += 6;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(9.5);
  doc.setTextColor(30, 41, 59);
  doc.text(`Para más información: ${equipo?.contacto || "elena.hernan@inta.gob.ar"}`, margin, y);
}

function addPdfFooters(doc, updatedAtText) {
  const count = doc.internal.getNumberOfPages();
  for (let i = 1; i <= count; i++) {
    doc.setPage(i);
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `Red Pluviométrica Salta – Jujuy · INTA EEA Salta${updatedAtText ? ` · Datos: ${updatedAtText}` : ""}`,
      14,
      pageH - 8
    );
    doc.text(`Página ${i} de ${count}`, pageW - 14, pageH - 8, { align: "right" });
  }
}

// ---------------- PDF Diario ----------------
export async function exportDailyPdf({ rows, fechaISO, totalEstaciones, equipo, updatedAt }) {
  if (!window.jspdf?.jsPDF) {
    throw new Error("Librería jsPDF no disponible.");
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "portrait", unit: "mm", format: "a4" });
  const logoUrl = await getLogoDataUrl();
  const nextISO = shiftDateISO(fechaISO, 1);

  addPdfHeader(
    doc,
    logoUrl,
    "REPORTE DIARIO DE PRECIPITACIONES",
    `Fecha: ${formatDateLongAR(fechaISO)}`
  );

  // Caja día pluviométrico
  doc.setFillColor(241, 245, 249);
  doc.roundedRect(14, 38, 182, 16, 2, 2, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(15, 41, 82);
  doc.text(
    `Día pluviométrico: 9:00 h del ${formatDateAR(fechaISO)} a 9:00 h del ${formatDateAR(nextISO)}`,
    105,
    44.5,
    { align: "center" }
  );
  const maxVal = rows.length ? Math.max(...rows.map((r) => r.mm)) : 0;
  const avgVal = rows.length ? rows.reduce((s, r) => s + r.mm, 0) / rows.length : 0;
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.8);
  doc.setTextColor(51, 65, 85);
  doc.text(
    `Reportaron: ${rows.length} de ${totalEstaciones} estaciones   ·   Máxima: ${maxVal.toFixed(1)} mm   ·   Promedio: ${avgVal.toFixed(1)} mm`,
    105,
    50.5,
    { align: "center" }
  );

  const sorted = [...rows].sort((a, b) => b.mm - a.mm || a.nombre.localeCompare(b.nombre, "es"));
  doc.autoTable({
    startY: 59,
    head: [["Pluviómetro", "Región", "Departamento", "Provincia", "Lluvia (mm)", "Fenómeno"]],
    body: sorted.map((r) => [
      r.nombre,
      r.region,
      r.depto,
      r.prov,
      `${r.mm.toFixed(1)} mm`,
      r.fen ? fenLabel(r.fen) : "—",
    ]),
    styles: {
      fontSize: 8.5,
      cellPadding: 2.5,
      overflow: "linebreak",
    },
    headStyles: {
      fillColor: [30, 58, 138],
      textColor: 255,
      fontStyle: "bold",
    },
    alternateRowStyles: {
      fillColor: [248, 250, 252],
    },
    columnStyles: {
      4: { halign: "right", fontStyle: "bold" },
    },
    margin: { left: 14, right: 14, bottom: 16 },
  });

  addPdfCreditsPage(doc, equipo);
  addPdfFooters(doc, updatedAt);
  doc.save(`reporte_diario_${fechaISO}.pdf`);
}

// ---------------- PDF Mensual ----------------
export async function exportMonthlyPdf({
  pivotRows,
  monthKeys,
  monthLabels,
  title,
  periodLabel,
  equipo,
  updatedAt,
}) {
  if (!window.jspdf?.jsPDF) {
    throw new Error("Librería jsPDF no disponible.");
  }
  const { jsPDF } = window.jspdf;
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const logoUrl = await getLogoDataUrl();

  const blockSize = 6;
  const blocks = [];
  for (let i = 0; i < monthKeys.length; i += blockSize) {
    blocks.push({
      keys: monthKeys.slice(i, i + blockSize),
      labels: monthLabels.slice(i, i + blockSize),
    });
  }
  if (!blocks.length) {
    blocks.push({ keys: [], labels: [] });
  }

  blocks.forEach((blk, idx) => {
    if (idx > 0) doc.addPage();
    addPdfHeader(
      doc,
      logoUrl,
      "REPORTE MENSUAL DE PRECIPITACIONES",
      `${title} · ${periodLabel}${blocks.length > 1 ? ` · Bloque ${idx + 1}/${blocks.length}` : ""}`
    );

    const isLast = idx === blocks.length - 1;
    const head = ["Pluviómetro", "Departamento", "Provincia", ...blk.labels];
    if (isLast) head.push("TOTAL");

    const body = pivotRows.map((row) => {
      const cells = [row.nombre, row.depto, row.prov];
      for (const k of blk.keys) {
        const val = row.months[k];
        cells.push(val === null || val === undefined ? "—" : val.toFixed(1));
      }
      if (isLast) cells.push(row.total.toFixed(1));
      return cells;
    });

    const colStyles = {};
    for (let c = 3; c < head.length; c++) {
      colStyles[c] = { halign: "right" };
    }
    if (isLast) {
      colStyles[head.length - 1] = { halign: "right", fontStyle: "bold" };
    }

    doc.autoTable({
      startY: 38,
      head: [head],
      body,
      styles: { fontSize: 8, cellPadding: 2.2, overflow: "linebreak" },
      headStyles: { fillColor: [30, 58, 138], textColor: 255, fontStyle: "bold" },
      alternateRowStyles: { fillColor: [248, 250, 252] },
      columnStyles: colStyles,
      margin: { left: 12, right: 12, bottom: 18 },
    });

    const finalY = (doc.lastAutoTable?.finalY || 170) + 5;
    doc.setFont("helvetica", "italic");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      "Nota: «—» indica ausencia de registros en ese mes; «0.0» indica reportes con precipitación cero (mm).",
      12,
      Math.min(finalY, 195)
    );
  });

  addPdfCreditsPage(doc, equipo);
  addPdfFooters(doc, updatedAt);
  doc.save(`reporte_mensual_${periodLabel.replace(/[^a-zA-Z0-9_-]/g, "_")}.pdf`);
}
