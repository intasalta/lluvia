#!/usr/bin/env python3
"""
ETL de sincronización KoboToolbox (INTA Territorios) -> JSON/CSV/KML estáticos.

Diseñado para ejecutarse en GitHub Actions (cada 30-60 min o manualmente).
- Realiza sincronización completa (full sync) paginada para capturar:
  1) Nuevos registros
  2) Correcciones / ediciones en Kobo
  3) Registros cargados con fechas atrasadas
  4) Registros eliminados en Kobo
- Deduplica por (cod, fecha) conservando el último _submission_time (o _id mayor).
- Solo publica campos públicos estrictamente necesarios (sin token ni metadatos privados).
- Calcula un hash SHA-256 del dataset para evitar commits vacíos si no hubo cambios.
"""

from __future__ import annotations

import csv
import hashlib
import json
import math
import os
import sys
import time
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any
from urllib.parse import parse_qsl, urlencode, urlparse, urlunparse

import requests

# ---------------------------------------------------------------------------
# Configuración
# ---------------------------------------------------------------------------

DEFAULT_URL_PRECIP = (
    "https://territorios.inta.gob.ar/assets/aYqLUVvU3EYiDa7NoJbPKF/submissions/?format=json"
)
DEFAULT_URL_ESTACIONES = (
    "https://territorios.inta.gob.ar/assets/aFwWKNGXZKppgNYKa33wC8/submissions/?format=json"
)

PRECIP_FIELDS = [
    "_id",
    "_submission_time",
    "Fecha_del_dato",
    "Mil_metros_registrados",
    "fenomeno",
    "Pluviometros",
]

FENOMENO_MAP = {
    "viento": "viento",
    "granizo": "granizo",
    "tormenta": "tormenta",
    "sinfeno": "",
    "none": "",
    "nan": "",
    "": "",
}

FENOMENO_LABEL = {
    "viento": "Vientos fuertes",
    "granizo": "Granizo",
    "tormenta": "Tormentas eléctricas",
    "": "Sin obs. de fenómenos",
}

RECENT_DAYS = 90
OUTLIER_MM = 400.0
ART_TZ = timezone(timedelta(hours=-3))

ROOT_DIR = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT_DIR / "site" / "data"
BY_YEAR_DIR = DATA_DIR / "by_year"


# ---------------------------------------------------------------------------
# Utilidades HTTP con paginación y reintentos
# ---------------------------------------------------------------------------

def _append_query_params(url: str, extra: dict[str, str]) -> str:
    parsed = urlparse(url)
    query = dict(parse_qsl(parsed.query, keep_blank_values=True))
    query.update(extra)
    return urlunparse(parsed._replace(query=urlencode(query)))


def fetch_kobo_submissions(
    base_url: str,
    headers: dict[str, str],
    fields: list[str] | None = None,
    page_size: int = 1000,
    timeout: int = 60,
    max_retries: int = 3,
) -> list[dict[str, Any]]:
    """Descarga todos los registros de una URL KPI v2 de Kobo manejando paginación."""
    session = requests.Session()
    session.headers.update(headers)

    def _get_json(url: str) -> Any:
        last_err: Exception | None = None
        for attempt in range(1, max_retries + 1):
            try:
                resp = session.get(url, timeout=timeout)
                # Si el servidor no soporta 'fields', propagamos para reintentar sin fields
                if resp.status_code == 400 and fields is not None and "fields=" in url:
                    raise ValueError("HTTP 400 con parámetro fields")
                resp.raise_for_status()
                return resp.json()
            except ValueError:
                raise
            except Exception as exc:
                last_err = exc
                wait = attempt * 4
                print(f"[AVISO] Intento {attempt}/{max_retries} falló ({exc}). Reintentando en {wait}s...")
                time.sleep(wait)
        raise RuntimeError(f"No se pudo conectar con Kobo tras {max_retries} intentos: {last_err}")

    params: dict[str, str] = {"limit": str(page_size), "start": "0"}
    if fields:
        params["fields"] = json.dumps(fields, separators=(",", ":"))

    url = _append_query_params(base_url, params)
    all_items: list[dict[str, Any]] = []
    seen_ids: set[Any] = set()
    start = 0
    page_num = 0
    max_pages = 300  # salvaguarda anti-bucle infinito

    while url and page_num < max_pages:
        page_num += 1
        try:
            payload = _get_json(url)
        except ValueError:
            print("[AVISO] El servidor rechazó el parámetro 'fields'; reintentando sin filtro de campos.")
            fields = None
            url = _append_query_params(base_url, {"limit": str(page_size), "start": str(start)})
            payload = _get_json(url)

        if isinstance(payload, dict) and "results" in payload:
            batch = payload.get("results") or []
            if not batch:
                break
            new_items = []
            for it in batch:
                rid = it.get("_id") if isinstance(it, dict) else None
                if rid is not None:
                    if rid in seen_ids:
                        continue
                    seen_ids.add(rid)
                new_items.append(it)
            all_items.extend(new_items)
            print(f"      · página {page_num}: +{len(new_items)} nuevos (acumulado: {len(all_items)})")
            next_url = payload.get("next")
            if next_url and len(new_items) > 0:
                url = next_url
                continue
            break

        if isinstance(payload, list):
            batch = payload
            if not batch:
                break

            has_ids = any(isinstance(it, dict) and it.get("_id") is not None for it in batch)
            if has_ids:
                new_items = []
                for it in batch:
                    rid = it.get("_id") if isinstance(it, dict) else None
                    if rid is not None:
                        if rid in seen_ids:
                            continue
                        seen_ids.add(rid)
                    new_items.append(it)
                if not new_items:
                    # Si el servidor ignoró 'start' y devolvió exactamente el tope page_size,
                    # probamos una vez sin limit/start (igual que el endpoint original de Kobo).
                    if page_num == 2 and len(batch) >= page_size:
                        print("[AVISO] El servidor ignoró 'start'; reintentando descarga directa sin 'limit'.")
                        direct_params = {}
                        if fields:
                            direct_params["fields"] = json.dumps(fields, separators=(",", ":"))
                        direct_url = _append_query_params(base_url, direct_params) if direct_params else base_url
                        direct_payload = _get_json(direct_url)
                        if isinstance(direct_payload, list):
                            for it in direct_payload:
                                rid = it.get("_id") if isinstance(it, dict) else None
                                if rid is not None:
                                    if rid in seen_ids:
                                        continue
                                    seen_ids.add(rid)
                                all_items.append(it)
                            print(f"      · descarga directa completada (acumulado: {len(all_items)})")
                    else:
                        print(f"      · página {page_num}: sin registros nuevos. Paginación completada.")
                    break
                all_items.extend(new_items)
                print(f"      · página {page_num}: +{len(new_items)} nuevos (acumulado: {len(all_items)})")
            else:
                all_items.extend(batch)
                print(f"      · página {page_num}: +{len(batch)} (acumulado: {len(all_items)})")
                if len(batch) < page_size:
                    break

            start += len(batch)
            next_params: dict[str, str] = {"limit": str(page_size), "start": str(start)}
            if fields:
                next_params["fields"] = json.dumps(fields, separators=(",", ":"))
            url = _append_query_params(base_url, next_params)
            continue

        raise RuntimeError(f"Formato inesperado de respuesta Kobo: {type(payload).__name__}")

    return all_items


# ---------------------------------------------------------------------------
# Normalización y limpieza
# ---------------------------------------------------------------------------

def clean_cod(val: Any) -> str:
    if val is None:
        return ""
    s = str(val).strip()
    if s.endswith(".0") and s[:-2].isdigit():
        s = s[:-2]
    if s.lower() in ("none", "nan", ""):
        return ""
    return s


def parse_coords(val: Any) -> tuple[float | None, float | None]:
    lat: float | None = None
    lon: float | None = None
    if isinstance(val, str):
        parts = val.split()
        if len(parts) >= 2:
            try:
                lat, lon = float(parts[0]), float(parts[1])
            except ValueError:
                return None, None
    elif isinstance(val, (list, tuple)) and len(val) >= 2:
        try:
            lat, lon = float(val[0]), float(val[1])
        except (ValueError, TypeError):
            return None, None

    if lat is None or lon is None or math.isnan(lat) or math.isnan(lon):
        return None, None
    if not (-90 <= lat <= 90 and -180 <= lon <= 180):
        return None, None
    return round(lat, 6), round(lon, 6)


def parse_date_iso(val: Any) -> str | None:
    if not val:
        return None
    s = str(val).strip()
    # Acepta YYYY-MM-DD o ISO con hora
    candidate = s[:10]
    try:
        datetime.strptime(candidate, "%Y-%m-%d")
        return candidate
    except ValueError:
        pass
    for fmt in ("%d/%m/%Y", "%d-%m-%Y"):
        try:
            return datetime.strptime(candidate, fmt).strftime("%Y-%m-%d")
        except ValueError:
            continue
    return None


def parse_mm(val: Any) -> float | None:
    if val is None or str(val).strip() == "":
        return 0.0
    try:
        num = float(str(val).replace(",", "."))
    except ValueError:
        return None
    if math.isnan(num) or math.isinf(num):
        return None
    return round(num, 1)


def normalize_fenomeno(val: Any) -> str:
    if val is None:
        return ""
    s = str(val).strip().lower()
    if s in FENOMENO_MAP:
        return FENOMENO_MAP[s]
    # Coincidencia parcial por si Kobo usa etiquetas compuestas
    for key in ("granizo", "tormenta", "viento"):
        if key in s:
            return key
    return ""


def process_estaciones(raw_items: list[dict[str, Any]]) -> list[dict[str, Any]]:
    if not raw_items:
        return []

    sample_keys = set()
    for it in raw_items[:50]:
        sample_keys.update(it.keys())

    col_u = next((c for c in ("Ubicaci_in", "ubicaci_in", "_Ubicaci_in") if c in sample_keys), None)
    col_n = next((c for c in sorted(sample_keys) if "Nombre_del_Pluviometro" in c), None)
    col_depto = next((c for c in sorted(sample_keys) if "depto" in c.lower() or "depart" in c.lower()), None)
    col_prov = next((c for c in sorted(sample_keys) if "prov" in c.lower()), None)
    col_region = next((c for c in sorted(sample_keys) if "reg" in c.lower()), None)

    by_cod: dict[str, dict[str, Any]] = {}
    for idx, it in enumerate(raw_items):
        cod = clean_cod(it.get("Codigo_txt_del_pluviometro")) or f"EST-{idx}"
        lat, lon = parse_coords(it.get(col_u)) if col_u else (None, None)
        nombre = str(it.get(col_n) or "").strip() if col_n else ""
        depto = str(it.get(col_depto) or "").strip() if col_depto else ""
        prov = str(it.get(col_prov) or "").strip() if col_prov else ""
        region = str(it.get(col_region) or "").strip() if col_region else ""

        sub_time = str(it.get("_submission_time") or "")
        sub_id = int(it.get("_id") or 0) if str(it.get("_id") or "").isdigit() else 0

        existing = by_cod.get(cod)
        if existing and (existing["_t"], existing["_id"]) > (sub_time, sub_id):
            continue

        by_cod[cod] = {
            "cod": cod,
            "nombre": nombre or cod,
            "lat": lat,
            "lon": lon,
            "depto": depto or "S/D",
            "prov": prov or "S/D",
            "region": region or "General",
            "_t": sub_time,
            "_id": sub_id,
        }

    estaciones = []
    for st in by_cod.values():
        estaciones.append({k: v for k, v in st.items() if not k.startswith("_")})
    estaciones.sort(key=lambda x: (x["prov"], x["nombre"]))
    return estaciones


def process_precipitaciones(
    raw_items: list[dict[str, Any]],
) -> tuple[list[list[Any]], dict[str, Any]]:
    dedup: dict[tuple[str, str], tuple[str, int, float, str]] = {}
    duplicados = 0
    invalidos = 0
    negativos = 0
    outliers: list[dict[str, Any]] = []

    for it in raw_items:
        fecha = parse_date_iso(it.get("Fecha_del_dato"))
        cod = clean_cod(it.get("Pluviometros"))
        mm = parse_mm(it.get("Mil_metros_registrados"))

        if not fecha or not cod or mm is None:
            invalidos += 1
            continue
        if mm < 0:
            negativos += 1
            continue

        fen = normalize_fenomeno(it.get("fenomeno"))
        sub_time = str(it.get("_submission_time") or "")
        raw_id = it.get("_id")
        sub_id = int(raw_id) if str(raw_id or "").isdigit() else 0

        if mm > OUTLIER_MM:
            outliers.append({"fecha": fecha, "cod": cod, "mm": mm})

        key = (fecha, cod)
        if key in dedup:
            duplicados += 1
            prev_time, prev_id, _, _ = dedup[key]
            if (sub_time, sub_id) >= (prev_time, prev_id):
                dedup[key] = (sub_time, sub_id, mm, fen)
        else:
            dedup[key] = (sub_time, sub_id, mm, fen)

    rows: list[list[Any]] = [
        [fecha, cod, mm, fen]
        for (fecha, cod), (_, _, mm, fen) in dedup.items()
    ]
    rows.sort(key=lambda r: (r[0], -r[2], r[1]))

    stats = {
        "raw_total": len(raw_items),
        "duplicados_resueltos": duplicados,
        "invalidos_omitidos": invalidos,
        "negativos_omitidos": negativos,
        "outliers_detectados": len(outliers),
        "outliers_muestra": outliers[:15],
    }
    return rows, stats


# ---------------------------------------------------------------------------
# Exportación estática (JSON, KML, CSV)
# ---------------------------------------------------------------------------

def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", encoding="utf-8") as fh:
        json.dump(data, fh, ensure_ascii=False, separators=(",", ":"))


def generate_kml(
    rows_day: list[list[Any]],
    est_map: dict[str, dict[str, Any]],
    target_path: Path,
) -> None:
    kml = ET.Element("kml", xmlns="http://www.opengis.net/kml/2.2")
    doc = ET.SubElement(kml, "Document")
    ET.SubElement(doc, "name").text = "Red Pluviométrica Salta - Jujuy"

    for fecha, cod, mm, fen in rows_day:
        est = est_map.get(cod)
        if not est or est.get("lat") is None or est.get("lon") is None:
            continue
        pm = ET.SubElement(doc, "Placemark")
        ET.SubElement(pm, "name").text = f"{est['nombre']} ({mm:.1f} mm)"
        desc = ET.SubElement(pm, "description")
        desc.text = (
            f"Pluviómetro: {est['nombre']} | "
            f"Fecha: {fecha} | "
            f"Lluvia: {mm:.1f} mm | "
            f"Fenómeno: {FENOMENO_LABEL.get(fen, 'Sin obs. de fenómenos')} | "
            f"{est['depto']}, {est['prov']}"
        )
        point = ET.SubElement(pm, "Point")
        ET.SubElement(point, "coordinates").text = f"{est['lon']},{est['lat']},0"

    target_path.parent.mkdir(parents=True, exist_ok=True)
    tree = ET.ElementTree(kml)
    ET.indent(tree, space="  ")
    tree.write(target_path, encoding="utf-8", xml_declaration=True)


def generate_csv(
    rows_day: list[list[Any]],
    est_map: dict[str, dict[str, Any]],
    target_path: Path,
) -> None:
    target_path.parent.mkdir(parents=True, exist_ok=True)
    with target_path.open("w", encoding="utf-8-sig", newline="") as fh:
        writer = csv.writer(fh)
        writer.writerow(["Fecha", "Codigo", "Pluviometro", "Region", "Departamento", "Provincia", "Lluvia_mm", "Fenomeno", "Lat", "Lon"])
        for fecha, cod, mm, fen in rows_day:
            est = est_map.get(cod, {})
            writer.writerow([
                fecha,
                cod,
                est.get("nombre", cod),
                est.get("region", "General"),
                est.get("depto", "S/D"),
                est.get("prov", "S/D"),
                f"{mm:.1f}",
                FENOMENO_LABEL.get(fen, "Sin obs. de fenómenos"),
                est.get("lat", ""),
                est.get("lon", ""),
            ])


def build_dataset_hash(estaciones: list[dict[str, Any]], rows: list[list[Any]]) -> str:
    h = hashlib.sha256()
    h.update(json.dumps(estaciones, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    h.update(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode("utf-8"))
    return h.hexdigest()[:16]


def write_outputs(
    estaciones: list[dict[str, Any]],
    rows: list[list[Any]],
    quality_stats: dict[str, Any],
    is_demo: bool = False,
    force_rebuild: bool = False,
) -> bool:
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    BY_YEAR_DIR.mkdir(parents=True, exist_ok=True)

    new_hash = build_dataset_hash(estaciones, rows)
    meta_path = DATA_DIR / "meta.json"
    if not force_rebuild and meta_path.exists():
        try:
            old_meta = json.loads(meta_path.read_text(encoding="utf-8"))
            if old_meta.get("data_hash") == new_hash and old_meta.get("is_demo") == is_demo:
                print(f"[INFO] Sin cambios en los datos (hash={new_hash}). No se reescriben archivos.")
                return False
        except Exception:
            pass

    # Enriquecer cada estación con su último reporte
    est_map = {e["cod"]: dict(e) for e in estaciones}
    for fecha, cod, mm, fen in rows:
        if cod in est_map:
            est = est_map[cod]
            if not est.get("ultima_fecha") or fecha >= est["ultima_fecha"]:
                est["ultima_fecha"] = fecha
                est["ultimo_mm"] = mm
                est["ultimo_fen"] = fen
        else:
            # Estación presente en precipitaciones pero no en el catálogo maestro
            est_map[cod] = {
                "cod": cod,
                "nombre": cod,
                "lat": None,
                "lon": None,
                "depto": "S/D",
                "prov": "S/D",
                "region": "General",
                "ultima_fecha": fecha,
                "ultimo_mm": mm,
                "ultimo_fen": fen,
            }

    estaciones_out = sorted(est_map.values(), key=lambda x: (x["prov"], x["nombre"]))

    # Particionar por año y últimos 90 días
    by_year: dict[str, list[list[Any]]] = {}
    for r in rows:
        yr = r[0][:4]
        by_year.setdefault(yr, []).append(r)

    min_date = rows[0][0] if rows else None
    max_date = rows[-1][0] if rows else None

    if max_date:
        cutoff_dt = datetime.strptime(max_date, "%Y-%m-%d") - timedelta(days=RECENT_DAYS)
        cutoff = cutoff_dt.strftime("%Y-%m-%d")
        recent_rows = [r for r in rows if r[0] >= cutoff]
        latest_rows = [r for r in rows if r[0] == max_date]
    else:
        recent_rows = []
        latest_rows = []

    # Limpiar archivos de años obsoletos
    expected_years = set(by_year.keys())
    for old_file in BY_YEAR_DIR.glob("*.json"):
        if old_file.stem not in expected_years:
            old_file.unlink()

    # Escribir JSON compactos
    write_json(DATA_DIR / "estaciones.json", estaciones_out)
    write_json(
        DATA_DIR / "recent.json",
        {"fields": ["f", "c", "m", "n"], "rows": recent_rows},
    )
    for yr in sorted(by_year.keys()):
        write_json(
            BY_YEAR_DIR / f"{yr}.json",
            {"year": int(yr), "fields": ["f", "c", "m", "n"], "rows": by_year[yr]},
        )

    # KML y CSV del último día
    generate_kml(latest_rows, est_map, DATA_DIR / "latest_day.kml")
    generate_csv(latest_rows, est_map, DATA_DIR / "latest_day.csv")

    now_utc = datetime.now(timezone.utc)
    now_art = now_utc.astimezone(ART_TZ)

    meta = {
        "updated_at_utc": now_utc.strftime("%Y-%m-%dT%H:%M:%SZ"),
        "updated_at_art": now_art.strftime("%d/%m/%Y %H:%M h"),
        "data_hash": new_hash,
        "is_demo": is_demo,
        "total_estaciones": len(estaciones),
        "estaciones_con_coords": sum(1 for e in estaciones if e.get("lat") is not None and e.get("lon") is not None),
        "total_registros": len(rows),
        "fecha_min": min_date,
        "fecha_max": max_date,
        "years": sorted((int(y) for y in by_year.keys()), reverse=True),
        "recent_days": RECENT_DAYS,
        "ultimo_dia_reportes": len(latest_rows),
        "calidad": quality_stats,
    }
    write_json(meta_path, meta)

    print(
        f"[OK] Publicados {len(estaciones)} pluviómetros y {len(rows)} registros "
        f"({min_date} a {max_date}) | hash={new_hash} | demo={is_demo}"
    )
    return True


def load_local_env() -> None:
    """Carga variables desde .env en la raíz del proyecto si existe (sin sobrescribir el entorno)."""
    env_path = ROOT_DIR / ".env"
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def main() -> int:
    load_local_env()
    token = os.environ.get("INTA_TOKEN", "").strip()
    if not token:
        print(
            "[ERROR] Falta INTA_TOKEN. Definilo en GitHub Secrets, en un archivo .env local o como variable de entorno.",
            file=sys.stderr,
        )
        return 1

    url_est = os.environ.get("URL_MAPA", DEFAULT_URL_ESTACIONES).strip()
    url_prec = os.environ.get("URL_PRECIPITACIONES", DEFAULT_URL_PRECIP).strip()
    force = os.environ.get("FORCE_REBUILD", "").lower() in ("1", "true", "yes")
    headers = {"Authorization": f"Token {token}"}

    print("[1/4] Descargando catálogo de pluviómetros desde Kobo...")
    raw_est = fetch_kobo_submissions(url_est, headers=headers, fields=None)
    estaciones = process_estaciones(raw_est)
    if not estaciones:
        print("[ERROR] La base de estaciones devolvió vacía. Se aborta para no pisar datos buenos.", file=sys.stderr)
        return 1
    print(f"      -> {len(estaciones)} estaciones válidas.")

    print("[2/4] Descargando registros históricos de precipitaciones (full sync)...")
    raw_prec = fetch_kobo_submissions(url_prec, headers=headers, fields=PRECIP_FIELDS)
    rows, quality = process_precipitaciones(raw_prec)
    if not rows:
        print("[ERROR] La base de precipitaciones devolvió vacía. Se aborta para no pisar datos buenos.", file=sys.stderr)
        return 1
    print(
        f"      -> {len(rows)} registros únicos "
        f"(duplicados resueltos: {quality['duplicados_resueltos']}, "
        f"inválidos: {quality['invalidos_omitidos']}, "
        f"outliers >{OUTLIER_MM}mm: {quality['outliers_detectados']})."
    )

    print("[3/4] Generando JSON particionados, KML y CSV...")
    changed = write_outputs(estaciones, rows, quality, is_demo=False, force_rebuild=force)

    print(f"[4/4] Finalizado. Cambios escritos: {'SÍ' if changed else 'NO'}.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
