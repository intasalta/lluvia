# Red Pluviométrica Salta – Jujuy · INTA (Portal Web Moderno)

Versión moderna, ultrarrápida y adaptable a celulares del monitor de precipitaciones del **INTA Centro Regional Salta – Jujuy**, diseñada para alojarse **gratis en GitHub Pages** y actualizarse automáticamente desde **KoboToolbox (`territorios.inta.gob.ar`)** mediante **GitHub Actions**.

## Qué mejora respecto a la app Streamlit anterior

- **Carga en < 1 segundo:** los datos se publican como JSON compactos particionados (`recent.json` pesa ~30 KB; los años históricos se descargan solo bajo demanda).
- **Cero caídas si Kobo está lento:** la web sigue funcionando siempre con el último corte válido y muestra la hora exacta de actualización.
- **Correcciones, atrasados y borrados sincronizados:** `scripts/sync_kobo.py` hace **full sync paginado** pidiendo solo los campos necesarios, deduplica por `(fecha, estación)` conservando el último `_submission_time` y solo hace commit cuando los datos cambian (comparando hash SHA-256).
- **Actualización inteligente + manual:** cada **30 min en horario pico (8:00–14:00 ART)** y cada **1 hora el resto del día**, más botón manual **"Run workflow"** en GitHub para cuando corregís un error urgente en Kobo.
- **Privacidad:** `INTA_TOKEN` queda únicamente en **GitHub Secrets** y solo se publican los campos públicos necesarios.
- **Diseño moderno + Modo Oscuro + PWA:** Leaflet nativo (Argenmap IGN, Google Híbrido, Google Satélite, OpenStreetMap), gráficos interactivos Chart.js, vista previa para WhatsApp, y descargas en **PDF institucional**, **Excel (.xlsx)**, **CSV** y **KML**.
- **Correcciones incluidas:** ordenamiento cronológico correcto en Consulta Histórica mensual, distinción entre `0,0 mm` (reportado sin lluvia) y `—` (sin registro), y lista de equipo/créditos centralizada en `site/data/equipo.json` (incluyendo a todo el equipo en web y PDFs).

---

## Estructura del proyecto

```text
red-pluviometrica-web/
├── .github/workflows/
│   ├── sync.yml              # Sincroniza Kobo -> site/data/ automáticamente
│   └── pages.yml             # Publica site/ en GitHub Pages
├── scripts/
│   ├── sync_kobo.py          # ETL Python (paginación, deduplicación, validación, JSON/CSV/KML)
│   ├── generate_demo_data.py # Generador de datos de prueba para vista previa local
│   └── requirements.txt      # Solo requests
└── site/
    ├── index.html
    ├── manifest.webmanifest  # Instalable como app (PWA)
    ├── sw.js                 # Service worker (network-first para data/)
    ├── assets/
    │   ├── styles.css
    │   ├── logo_inta.png
    │   └── Logo_INTA.svg.png
    ├── js/
    │   ├── data.js           # Carga y caché de datos
    │   ├── exports.js        # PDF diario/mensual, Excel, CSV y KML en navegador
    │   └── app.js            # Interfaz, mapas Leaflet y gráficos Chart.js
    └── data/
        ├── equipo.json       # Fuente única de información institucional y créditos
        ├── meta.json         # Estado, conteos, calidad y fecha de actualización
        ├── estaciones.json
        ├── recent.json
        ├── latest_day.kml
        ├── latest_day.csv
        └── by_year/*.json
```

---

## Cómo probarlo ahora en tu PC

El proyecto ya incluye datos de demostración (`is_demo: true`) para que puedas verlo funcionando antes de subirlo a GitHub:

```powershell
cd red-pluviometrica-web\site
python -m http.server 8080
```

Abrí `http://localhost:8080` en tu navegador. *(Cuando conectes tu `INTA_TOKEN` en GitHub y corras `sync.yml`, el cartel amarillo de "demostración" desaparece automáticamente).*

---

## Cómo publicarlo en GitHub (paso a paso)

1. **Creá un repositorio nuevo en GitHub** (ej. `red-pluviometrica-inta`), **público** (para usar GitHub Pages gratis), y subí el contenido de esta carpeta a la rama `main`:
   ```powershell
   git init
   git branch -M main
   git add .
   git commit -m "feat: portal web moderno Red Pluviométrica INTA"
   git remote add origin https://github.com/TU_USUARIO/red-pluviometrica-inta.git
   git push -u origin main
   ```

2. **Cargá tu token de Kobo en GitHub Secrets:**
   - Andá a **Settings → Secrets and variables → Actions → New repository secret**.
   - Nombre: `INTA_TOKEN`
   - Valor: tu token de `territorios.inta.gob.ar`.

3. **Permití que GitHub Actions guarde los datos actualizados:**
   - Andá a **Settings → Actions → General → Workflow permissions**.
   - Seleccioná **Read and write permissions** y guardá.

4. **Activá GitHub Pages:**
   - Andá a **Settings → Pages → Build and deployment → Source**.
   - Elegí **GitHub Actions**.

5. **Ejecutá la primera sincronización real:**
   - Andá a la pestaña **Actions → "Actualizar datos desde Kobo" → Run workflow**.
   - Al terminar (~30 segundos), se reemplazan los datos de demostración por los datos oficiales de Kobo y automáticamente se publica tu sitio en `https://TU_USUARIO.github.io/red-pluviometrica-inta/`.

> **Tip:** si alguna vez corregís un registro en Kobo y no querés esperar 30–60 min, entrá a **Actions → "Actualizar datos desde Kobo" → Run workflow** (incluso desde la app móvil de GitHub) y en menos de 1 minuto queda actualizado en el portal.
