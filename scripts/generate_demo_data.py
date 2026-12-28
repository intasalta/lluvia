#!/usr/bin/env python3
"""
Genera datos realistas de DEMOSTRACIÓN (Salta y Jujuy) usando el mismo formato
que produce scripts/sync_kobo.py, para previsualizar el portal localmente antes
de conectar el INTA_TOKEN real en GitHub Secrets.

Cuando GitHub Actions ejecute sync_kobo.py, estos archivos se reemplazarán
automáticamente por los datos oficiales de Kobo (con is_demo=false).
"""

from __future__ import annotations

import random
import sys
from datetime import date, timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import sync_kobo  # noqa: E402

STATIONS = [
    # Valle de Lerma (Salta)
    ("101", "EEA Salta (Cerrillos)", -24.8965, -65.4750, "Cerrillos", "Salta", "Valle de Lerma"),
    ("102", "Coronel Moldes", -25.2768, -65.4744, "La Viña", "Salta", "Valle de Lerma"),
    ("103", "Rosario de Lerma", -24.9806, -65.5797, "Rosario de Lerma", "Salta", "Valle de Lerma"),
    ("104", "Chicoana", -25.1056, -65.5342, "Chicoana", "Salta", "Valle de Lerma"),
    ("105", "La Merced", -24.9711, -65.4858, "Cerrillos", "Salta", "Valle de Lerma"),
    ("106", "Campo Quijano", -24.9094, -65.6400, "Rosario de Lerma", "Salta", "Valle de Lerma"),
    ("107", "El Carril", -25.0725, -65.4922, "Chicoana", "Salta", "Valle de Lerma"),
    # Valle de Siancas / Güemes
    ("201", "General Güemes", -24.6667, -65.0500, "General Güemes", "Salta", "Valle de Siancas"),
    ("202", "El Bordo", -24.6683, -64.9383, "General Güemes", "Salta", "Valle de Siancas"),
    ("203", "Campo Santo", -24.6961, -65.0933, "General Güemes", "Salta", "Valle de Siancas"),
    # Valles Calchaquíes
    ("301", "Cafayate", -26.0731, -65.9761, "Cafayate", "Salta", "Valles Calchaquíes"),
    ("302", "San Carlos", -25.8933, -65.9325, "San Carlos", "Salta", "Valles Calchaquíes"),
    ("303", "Cachi", -25.1203, -66.1653, "Cachi", "Salta", "Valles Calchaquíes"),
    ("304", "Animaná", -25.9250, -65.9500, "San Carlos", "Salta", "Valles Calchaquíes"),
    # Anta / Sur
    ("401", "J. V. González", -25.0833, -64.1167, "Anta", "Salta", "Anta"),
    ("402", "Las Lajitas", -24.7267, -64.1917, "Anta", "Salta", "Anta"),
    ("403", "Apolinario Saravia", -24.4333, -63.9833, "Anta", "Salta", "Anta"),
    ("404", "Metán", -25.4967, -64.9722, "Metán", "Salta", "Sur de Salta"),
    ("405", "Rosario de la Frontera", -25.7969, -64.9675, "Rosario de la Frontera", "Salta", "Sur de Salta"),
    # Norte / Chaco Salteño
    ("501", "Orán", -23.1333, -64.3333, "Orán", "Salta", "Norte"),
    ("502", "Tartagal", -22.5167, -63.8000, "General San Martín", "Salta", "Norte"),
    ("503", "Embarcación", -23.2100, -64.1000, "General San Martín", "Salta", "Norte"),
    ("504", "Santa Victoria Este", -22.2750, -62.7083, "Rivadavia", "Salta", "Chaco Salteño"),
    ("505", "Rivadavia Banda Sur", -24.1833, -62.8833, "Rivadavia", "Salta", "Chaco Salteño"),
    ("506", "Pichanal", -23.3183, -64.2225, "Orán", "Salta", "Norte"),
    # Jujuy - Valles y Yungas
    ("601", "Perico", -24.3833, -65.1167, "El Carmen", "Jujuy", "Valles Templados"),
    ("602", "Monterrico", -24.4383, -65.1617, "El Carmen", "Jujuy", "Valles Templados"),
    ("603", "San Salvador de Jujuy", -24.1858, -65.2995, "Dr. Manuel Belgrano", "Jujuy", "Valles Templados"),
    ("604", "Palpalá", -24.2564, -65.2116, "Palpalá", "Jujuy", "Valles Templados"),
    ("605", "Yuto (EECT)", -23.6439, -64.4717, "Ledesma", "Jujuy", "Yungas"),
    ("606", "L. G. San Martín", -23.8167, -64.7833, "Ledesma", "Jujuy", "Yungas"),
    ("607", "San Pedro de Jujuy", -24.2314, -64.8667, "San Pedro", "Jujuy", "Yungas"),
    ("608", "Palma Sola", -23.9708, -64.3042, "Santa Bárbara", "Jujuy", "Yungas"),
    ("609", "Humahuaca", -23.2044, -65.3497, "Humahuaca", "Jujuy", "Quebrada"),
    ("610", "Tilcara", -23.5778, -65.3939, "Tilcara", "Jujuy", "Quebrada"),
]

MONTH_RAIN_FACTOR = {
    1: 1.00, 2: 0.92, 3: 0.72, 4: 0.30, 5: 0.12, 6: 0.06,
    7: 0.05, 8: 0.06, 9: 0.12, 10: 0.36, 11: 0.62, 12: 0.95,
}

REGION_SCALE = {
    "Yungas": 1.35,
    "Norte": 1.25,
    "Valle de Lerma": 1.00,
    "Valles Templados": 1.05,
    "Valle de Siancas": 0.95,
    "Anta": 0.85,
    "Sur de Salta": 0.90,
    "Chaco Salteño": 0.75,
    "Valles Calchaquíes": 0.35,
    "Quebrada": 0.32,
}


def main() -> int:
    rng = random.Random(20261227)
    estaciones = [
        {
            "cod": cod,
            "nombre": nombre,
            "lat": lat,
            "lon": lon,
            "depto": depto,
            "prov": prov,
            "region": region,
        }
        for cod, nombre, lat, lon, depto, prov, region in STATIONS
    ]

    start = date(2024, 10, 1)
    end = date(2026, 12, 27)
    rows: list[list[object]] = []

    cur = start
    while cur <= end:
        mf = MONTH_RAIN_FACTOR[cur.month]
        # Probabilidad regional de evento de lluvia ese día
        storm_day = rng.random() < (0.15 + 0.55 * mf)
        is_latest = cur == end
        date_str = cur.isoformat()

        for cod, _nombre, _lat, _lon, _depto, _prov, region in STATIONS:
            # En el último día casi todas reportan para una demo vistosa
            report_prob = 0.88 if is_latest else (0.16 + 0.28 * mf)
            if rng.random() > report_prob:
                continue

            scale = REGION_SCALE.get(region, 1.0)
            if storm_day and rng.random() < (0.72 if is_latest else 0.58):
                mm = round(rng.gammavariate(1.9, 13.5 * scale * (0.45 + 0.75 * mf)), 1)
                if mm > 135:
                    mm = round(rng.uniform(70, 128), 1)
                if mm >= 45 and rng.random() < 0.25:
                    fen = "granizo"
                elif mm >= 22 and rng.random() < 0.45:
                    fen = "tormenta"
                elif mm >= 10 and rng.random() < 0.18:
                    fen = "viento"
                else:
                    fen = ""
            else:
                mm = 0.0 if rng.random() < 0.78 else round(rng.uniform(0.5, 4.5), 1)
                fen = "viento" if (mm == 0 and rng.random() < 0.04) else ""

            rows.append([date_str, cod, mm, fen])

        cur += timedelta(days=1)

    rows.sort(key=lambda r: (r[0], -float(r[2]), r[1]))
    quality = {
        "raw_total": len(rows) + 4,
        "duplicados_resueltos": 4,
        "invalidos_omitidos": 0,
        "negativos_omitidos": 0,
        "outliers_detectados": 0,
        "outliers_muestra": [],
    }
    sync_kobo.write_outputs(estaciones, rows, quality, is_demo=True, force_rebuild=True)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
