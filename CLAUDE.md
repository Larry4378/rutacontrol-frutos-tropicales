# FTP-ODOMETRO (RutaControl) — Frutos Tropicales Export. Perú

App para controlar la flota de vehículos: salidas y llegadas con foto del odómetro y GPS, seguimiento en vivo, mantenimiento, combustible (con KPI mensual de galones) y gestión de choferes. Se usa principalmente desde el celular. Toda la interfaz, los mensajes y los commits van **en español**.

- Repositorio: `Larry4378/rutacontrol-frutos-tropicales` (rama principal `main`)
- Web publicada: https://larry4378.github.io/rutacontrol-frutos-tropicales/
- El proyecto se desarrolló antes con Codex; las ramas `codex/**` todavía tienen su propio workflow de verificación.

## Stack
- **React + Vite** (`base: './'`), punto de entrada `index.html` → `src/main.jsx`.
- **Supabase** (proyecto `idwyvmhfyfsklykxmcdm`): Auth, Postgres con RLS, Storage y Edge Functions. Cliente en `src/supabase.js` con la clave *publishable* (es pública a propósito; la seguridad la da RLS).
- **Capacitor 8** para la app Android (`android/`, appId `com.frutostropicales.rutacontrol`, `webDir: dist`).
- **PWA**: `public/manifest.webmanifest` y `public/sw.js` (network-first, con caché `rutacontrol-vNNN`).
- **Leaflet** (OpenStreetMap) para mapas, **tesseract.js** para OCR local (`public/tessdata`) y **xlsx** para importar y exportar Excel.
- Gestor de paquetes: **pnpm** (`pnpm-lock.yaml`), aunque CI usa `npm install`.

## Comandos
```
pnpm install
pnpm dev          # servidor de desarrollo Vite
pnpm build        # genera dist/
pnpm test         # node --test tests/*.test.mjs
npx cap sync android   # después de build, para la app Android
```

## Estructura
- `src/main.jsx` — casi toda la app (~2350 líneas): `App`, login (admin con correo; chofer con QR + PIN), Dashboard, `RouteMap`, Trips, Maintenance, Fuel, `FuelKpi`, UsersPage y Permissions, y los modales de salida y llegada (`DepartureGpsRequired`, `ArrivalSimple`). Hay varios componentes `Legacy*` y wrappers que ya no se usan.
- `src/gps.js`, `src/native-location.js` — seguimiento GPS (web y nativo).
- `src/odometer-form.js`, `src/trip-export.js` — lógica pura que cubren las pruebas.
- CSS: `styles.css`, `mango.css` (raíz) y `src/quick.css`, `src/sidebar.css`, `src/maintenance-clean.css`.
- `tests/*.test.mjs` — pruebas con `node:test`. Varias leen el código fuente como texto para comprobar la UI, así que renombrar o mover textos o componentes puede romperlas.
- `app.js` (raíz) — versión antigua en JS puro. **No se usa**: `index.html` carga `src/main.jsx`.
- `create_summary_doc.py` y `Resumen_RutaControl_FTEX.docx` — resumen antiguo del proyecto. Está desactualizado: todavía dice que los datos están en localStorage y que Supabase está pendiente.

## Supabase
Tablas que usa la app: `vehicles`, `trips`, `evidence`, `maintenance_records`, `fuel_records`, `user_profiles` (roles `admin` y `driver`, con `access_code`, `is_active` y `qr_token`) y `trip_live_locations`.
RPC: `list_active_trip_drivers`. Bucket de Storage: `vehicle-evidence`. Funciones auxiliares de RLS en el esquema `private` (`is_rutacontrol_admin`, `can_manage_assigned_maintenance`).

Edge Functions (`supabase/functions`):
- `driver-login` — inicio de sesión del chofer con código y clave (DNI de 8 dígitos; acepta claves antiguas de 6) (crea la sesión con correo interno `@drivers.rutacontrol.local`).
- `quick-taskmanage-drivers` — solo para el admin: crear choferes, activarlos o desactivarlos y restablecer la clave. (La carpeta se llamaba `manage-drivers`; se renombró al slug real que usa la app.)
- `analyze-odometer` — lee fotos del odómetro y de comprobantes con Gemini. Secrets: `GEMINI_API_KEY`, `GEMINI_MODEL` y `GEMINI_TIMEOUT_MS`. La lógica de reintentos está en `retry.js`.
- `trip-evidence/` — carpeta vacía.

Ambas funciones de choferes se publican con `--no-verify-jwt` (así están en producción). `driver-login` y `quick-taskmanage-drivers` del repo coinciden con lo publicado desde el 2026-12-21. **`analyze-odometer` del repo NO coincide con la versión publicada**: antes de modificarla, descárgala con `npx supabase functions download analyze-odometer --use-api` y compárala.

⚠️ Las migraciones de `supabase/migrations` **no crean** las tablas base (`vehicles`, `trips`, `evidence`, `maintenance_records`, `fuel_records`, `profiles`): solo las modifican y les añaden políticas. Esas tablas se crearon fuera del repo.
**El esquema real está en `supabase/schema.sql`**: tablas, índices, funciones, políticas RLS (incluidas las de storage) y buckets. Se generó el 2026-12-21 y es solo una referencia, no una migración. Revísalo antes de tocar la base de datos.

Además de las tablas que usa la app, existen:
- `profiles` (id, email, full_name, role): tabla antigua. `trips.driver_id`, `evidence`, `fuel_records` y `maintenance_records.created_by` todavía apuntan a `profiles`, aunque la app usa `user_profiles`.
- `driver_vehicle_assignments` (driver_id → profiles, vehicle_id).
- `user_profiles.permissions` (jsonb): permisos del chofer por módulo (`departure`, `arrival`, `trips`, `fuel`, `maintenance`).

La CLI ya está enlazada al proyecto (`npx supabase link`, archivos en `supabase/.temp/`, ignorados por git). `npx supabase db dump` necesita Docker, que no está instalado. Para consultar sin Docker usa `npx supabase db query --remote --read-only "..."` (o `-f archivo.sql`). **Nunca ejecutes consultas que modifiquen la base de producción sin la confirmación del usuario.**

Cualquier cambio de base de datos debe ir como nueva migración `supabase/migrations/AAAAMMDDHHMMSS_descripcion.sql`, con políticas RLS.

## Despliegue
- Cada push a `main` dispara `.github/workflows/deploy-pages.yml`: instala, ejecuta las pruebas, compila y publica en GitHub Pages.
- **Al cambiar la app, incrementa `CACHE_NAME` en `public/sw.js`** (`rutacontrol-vNNN`) para que los celulares descarguen la versión nueva. Varios commits ("Forzar actualización…") existen solo para esto.

## App Android (APK)
- La app carga la web publicada (`server.url` en `capacitor.config.json`): **los cambios de pantallas llegan solos**, sin reinstalar. Sin internet muestra `public/offline.html`.
- Lo nativo (ícono, permisos, `LocationTrackingService`, plugins Java) sí requiere un APK nuevo. Para publicarlo:
  1. Sube `versionCode` y `versionName` en `android/app/build.gradle` y en `public/app-version.json` (una prueba verifica que coincidan).
  2. `pnpm build`, `npx cap sync android` y `.tools\\build-android.ps1` (usa JDK 21 y el SDK de `.tools/android-sdk`; fija una carpeta temporal sin espacios porque si no Gradle falla con "Unable to establish loopback connection").
  3. Crea un release de GitHub con el APK llamado `FTP-ODOMETRO.apk` y publica `main`. Al abrir la app, el plugin `AppUpdate` compara versiones y muestra el aviso "Hay una nueva versión".
- Ícono: el diseño está en `resources/icon-gauge-3d.svg` (se combina en `icon-source.svg` e `icon-foreground.svg`). No dejes PNG en `mipmap-anydpi-v26`: ahí tienen prioridad y Android mostraría ese.

## Convenciones
- Interfaz en español, pensada primero para el celular y con flujos cortos para choferes.
- El administrador ve y gestiona todo; el chofer solo ve sus vehículos asignados y sus propios registros (lo controla RLS, no solo la interfaz).
- Mensajes de commit cortos y en español, en imperativo ("Permitir…", "Mostrar…", "Quitar…").

## Entorno local (Windows)
- El proyecto está en `C:\Proyectos\ODOMETRO`, fuera de OneDrive. Se movió el 2026-12-21 porque OneDrive llenaba la papelera con archivos de `node_modules` y `dist`. La copia antigua en OneDrive (`PROYECTOS-FTP\ODOMETRO`) ya no se usa.
- `.tools/` (ignorada por git) contiene los JDK 17/21 y `build-android.ps1` que usaba Codex para compilar el APK.
- Git está instalado en `C:\Program Files\Git`, Node.js 26 en `C:\Program Files\nodejs` y pnpm 12 de forma global con npm. Si una terminal abierta antes de la instalación no los encuentra, hay que abrir una nueva.
- `pnpm install` termina con `ERR_PNPM_IGNORED_BUILDS` (sharp y tesseract.js) porque `pnpm-workspace.yaml` todavía tiene `allowBuilds` sin definir. Igual instala las dependencias, y las pruebas y el build funcionan. sharp solo lo usa `@capacitor/assets` para generar íconos.
- La CLI de Supabase (v3) se usa con `npx supabase` (no está instalada de forma global). La sesión ya está iniciada en esta PC (`npx supabase login`).
