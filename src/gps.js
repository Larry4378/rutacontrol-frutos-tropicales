export const GPS_TRACKING_MAX_ACCURACY_METERS = 18;
export const GPS_TRACKING_MIN_INTERVAL_MS = 1000;
export const GPS_TRACKING_MAX_SPEED_MPS = 45;
export const GPS_LIVE_STALE_AFTER_MS = 15_000;
export const GPS_FORM_TARGET_ACCURACY_METERS = 30;
export const GPS_FORM_MAX_ACCURACY_METERS = 80;

// El texto completo de Nominatim suele incluir barrios colindantes aunque la
// coordenada esté sobre otra calle. Para la interfaz priorizamos la vía exacta
// y dejamos solo la ciudad/región como referencia, sin cambiar las coordenadas
// GPS que se guardan para el recorrido.
export const formatGpsAddress = (place, fallback = '') => {
  const address = place?.address || {};
  const road = address.road || address.pedestrian || address.residential || address.footway || address.cycleway;
  const roadWithNumber = road && address.house_number ? `${road} ${address.house_number}` : road;
  // Caserío, centro poblado o pueblo: OpenStreetMap lo devuelve junto con la
  // ciudad (p. ej. "San Juan de Curumuy" dentro de "Piura") y antes se perdía.
  const settlement = address.hamlet || address.village || address.town || address.isolated_dwelling;
  // Sin calle con nombre, el barrio o un lugar conocido es la mejor referencia.
  const nearby = road ? '' : (place?.name || address.neighbourhood || address.suburb || address.quarter || address.city_district);
  const locality = address.city || address.town || address.village || address.municipality || address.county;
  const region = address.state || address.region;
  const country = address.country || '';
  const parts = [roadWithNumber, nearby, settlement, locality, region, country].filter(Boolean).map(value => String(value).trim());
  const unique = parts.filter((value, index) => parts.findIndex(item => item.toLowerCase() === value.toLowerCase()) === index);
  return unique.length ? unique.join(', ') : place?.display_name || fallback;
};

// Convierte las coordenadas reales en una referencia de calle. El texto de
// una geocodificación inversa es orientativo (el mapa puede tener una vía
// cercana registrada como principal), por eso el formulario conserva siempre
// las coordenadas como la fuente exacta de la ubicación.
export const reverseGeocodeGpsAddress = async (latitude, longitude, fallback = '', fetchImpl = globalThis.fetch, { retries = 2, retryDelayMs = 1500 } = {}) => {
  if (typeof fetchImpl !== 'function') return fallback;
  const url = `https://nominatim.openstreetmap.org/reverse?format=jsonv2&zoom=18&addressdetails=1&accept-language=es&lat=${encodeURIComponent(latitude)}&lon=${encodeURIComponent(longitude)}`;
  // El servicio gratuito a veces responde lento o con error por exceso de
  // consultas: se reintenta antes de dejar solo las coordenadas.
  let lastError = null;
  for (let attempt = 0; attempt <= retries; attempt += 1) {
    if (attempt > 0) await new Promise(resolve => globalThis.setTimeout(resolve, retryDelayMs * attempt));
    try {
      const response = await fetchImpl(url, { headers: { Accept: 'application/json' } });
      if (!response?.ok) throw new Error(`No se pudo consultar la dirección (${response?.status || 'sin respuesta'}).`);
      const place = await response.json();
      return formatGpsAddress(place, fallback);
    } catch (error) {
      lastError = error;
    }
  }
  throw lastError;
};

export const formatGpsCoordinates = ({ lat, lng, accuracy } = {}) => {
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
  const precision = Number.isFinite(Number(accuracy)) ? ` · precisión ±${Math.round(Number(accuracy))} m` : '';
  return `${latitude.toFixed(6)}, ${longitude.toFixed(6)}${precision}`;
};

export const googleMapsLocationUrl = (point = {}) => {
  const { lat, lng } = point || {};
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
  return `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${latitude},${longitude}`)}`;
};

const finite = value => Number.isFinite(Number(value));
const clamp = (value, minimum, maximum) => Math.min(maximum, Math.max(minimum, value));

// La primera lectura del navegador suele venir de la red y puede ubicar al
// usuario en otro sector. Conservamos varias muestras durante unos segundos y
// usamos la más precisa que entregue el equipo.
export const getPreciseGpsPosition = (geolocation, {
  timeoutMs = 8_000,
  targetAccuracyMeters = GPS_FORM_TARGET_ACCURACY_METERS,
  maxAccuracyMeters = GPS_FORM_MAX_ACCURACY_METERS,
} = {}) => new Promise((resolve, reject) => {
  if (!geolocation?.watchPosition || !geolocation?.clearWatch) {
    const error = new Error('Este navegador no permite GPS.');
    error.code = 0;
    reject(error);
    return;
  }

  let bestPosition = null;
  let lastError = null;
  let watchId = null;
  let finished = false;
  const cleanup = () => {
    globalThis.clearTimeout(timerId);
    if (watchId !== null) geolocation.clearWatch(watchId);
  };
  const finish = (callback, value) => {
    if (finished) return;
    finished = true;
    cleanup();
    callback(value);
  };
  const keepPosition = position => {
    if (finished) return;
    const accuracy = Number(position?.coords?.accuracy);
    if (!Number.isFinite(accuracy)) return;
    if (!bestPosition || accuracy < Number(bestPosition.coords.accuracy)) bestPosition = position;
    if (accuracy <= targetAccuracyMeters) finish(resolve, position);
  };
  const keepError = error => {
    if (finished) return;
    lastError = error;
    if (error?.code === 1) finish(reject, error);
  };
  const timerId = globalThis.setTimeout(() => {
    const accuracy = Number(bestPosition?.coords?.accuracy);
    if (bestPosition && Number.isFinite(accuracy) && accuracy <= maxAccuracyMeters) {
      finish(resolve, bestPosition);
      return;
    }
    const error = new Error(lastError?.message || 'El GPS no alcanzó una precisión suficiente.');
    error.code = lastError?.code || 4;
    error.accuracy = Number.isFinite(accuracy) ? Math.round(accuracy) : null;
    finish(reject, error);
  }, timeoutMs);

  const gpsOptions = { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 };
  watchId = geolocation.watchPosition(keepPosition, keepError, gpsOptions);
  // Algunos Chrome entregan la primera coordenada con getCurrentPosition pero
  // demoran o fallan al iniciar watchPosition. Ejecutamos ambos y conservamos
  // la muestra más precisa, sin volver a aceptar ubicaciones lejanas.
  geolocation.getCurrentPosition?.(keepPosition, keepError, gpsOptions);
});

export const gpsDistanceMeters = (previous, point) => {
  const rad = value => value * Math.PI / 180;
  const lat = rad(Number(point.lat) - Number(previous.lat));
  const lng = rad(Number(point.lng) - Number(previous.lng));
  const a = Math.sin(lat / 2) ** 2
    + Math.cos(rad(Number(previous.lat))) * Math.cos(rad(Number(point.lat))) * Math.sin(lng / 2) ** 2;
  return 6371000 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
};

// Conserva únicamente lecturas recientes, precisas y físicamente posibles.
// El filtro no intenta adivinar una posición futura: siempre trabaja con la
// coordenada que realmente entregó el teléfono.
export const shouldKeepGpsPoint = (previous, point) => {
  if (!finite(point?.lat) || !finite(point?.lng) || !finite(point?.accuracy)) return false;
  if (Number(point.accuracy) > GPS_TRACKING_MAX_ACCURACY_METERS) return false;
  if (!previous) return true;

  const previousTimestamp = Number(previous.timestamp || Date.parse(previous.at || ''));
  const timestamp = Number(point.timestamp || Date.parse(point.at || ''));
  if (!Number.isFinite(timestamp)) return false;
  if (Number.isFinite(previousTimestamp) && timestamp <= previousTimestamp) return false;

  const seconds = Number.isFinite(previousTimestamp) ? (timestamp - previousTimestamp) / 1000 : 0;
  if (seconds * 1000 < GPS_TRACKING_MIN_INTERVAL_MS) return false;

  const distance = gpsDistanceMeters(previous, point);
  const reportedSpeed = Number(point.speed);
  if (Number.isFinite(reportedSpeed) && reportedSpeed >= 0 && reportedSpeed > GPS_TRACKING_MAX_SPEED_MPS) return false;

  // Ignora el pequeño vaivén que produce un GPS detenido. Se mantiene bajo
  // para no esconder el avance real de una moto o automóvil a baja velocidad.
  const minimumMovement = clamp(Math.min(Number(previous.accuracy || 0), Number(point.accuracy)) * 0.3, 2.5, 5);
  if (distance < minimumMovement) return false;

  // Tolera el margen de error informado por el teléfono, pero rechaza saltos
  // incompatibles con el tiempo transcurrido (aprox. 162 km/h como máximo).
  const uncertainty = Math.max(Number(previous.accuracy || 0), Number(point.accuracy));
  const maximumDistance = Math.max(20, seconds * GPS_TRACKING_MAX_SPEED_MPS + uncertainty);
  return distance <= maximumDistance;
};

// Suaviza una lectura válida entre la última posición mostrada y la nueva.
// Al ser una interpolación (nunca una extrapolación), el ícono no se adelanta
// artificialmente al vehículo físico.
export const stabilizeGpsPoint = (previous, point) => {
  if (!previous) return { ...point };
  const previousTimestamp = Number(previous.timestamp || Date.parse(previous.at || ''));
  const timestamp = Number(point.timestamp || Date.parse(point.at || ''));
  const seconds = Number.isFinite(previousTimestamp) && Number.isFinite(timestamp)
    ? Math.max(0, (timestamp - previousTimestamp) / 1000)
    : 0;
  if (seconds > 10) return { ...point };

  const previousAccuracy = Math.max(1, Number(previous.accuracy || GPS_TRACKING_MAX_ACCURACY_METERS));
  const accuracy = Math.max(1, Number(point.accuracy || GPS_TRACKING_MAX_ACCURACY_METERS));
  const accuracyWeight = previousAccuracy / (previousAccuracy + accuracy);
  const reportedSpeed = Number(point.speed);
  // Cuando el vehículo realmente está avanzando nos acercamos casi por
  // completo a la lectura nueva. Así se elimina el retraso artificial sin
  // sacrificar el filtrado de saltos que se hizo antes.
  const speedWeight = Number.isFinite(reportedSpeed) && reportedSpeed >= 2 ? 0.28 : 0;
  const preciseWeight = accuracy <= 8 ? 0.12 : 0;
  const alpha = clamp(0.5 + accuracyWeight * 0.26 + speedWeight + preciseWeight, 0.62, 0.95);

  return {
    ...point,
    lat: Number(previous.lat) + (Number(point.lat) - Number(previous.lat)) * alpha,
    lng: Number(previous.lng) + (Number(point.lng) - Number(previous.lng)) * alpha,
    accuracy: Math.round(accuracy),
  };
};

export const gpsPointFromLiveRow = row => {
  if (!row) return null;
  const timestamp = Date.parse(row.captured_at || row.updated_at || '');
  const point = {
    lat: Number(row.latitude),
    lng: Number(row.longitude),
    accuracy: Math.round(Number(row.accuracy)),
    speed: row.speed === null || row.speed === undefined ? -1 : Number(row.speed),
    heading: row.heading === null || row.heading === undefined ? -1 : Number(row.heading),
    timestamp,
    at: row.captured_at || row.updated_at,
    source: 'supabase-realtime',
  };
  return finite(point.lat) && finite(point.lng) && finite(point.accuracy) && Number.isFinite(timestamp)
    ? point
    : null;
};

// El mapa remoto debe aplicar las mismas reglas que el teléfono. Realtime
// transporta la lectura cruda para no inventar coordenadas en el servidor;
// aquí se descartan saltos falsos y se interpola únicamente hacia el punto
// real más reciente.
export const stabilizeLiveGpsRow = (previous, row) => {
  const point = gpsPointFromLiveRow(row);
  if (!point || !shouldKeepGpsPoint(previous, point)) return null;
  return stabilizeGpsPoint(previous, point);
};

export const isGpsPointFresh = (point, now = Date.now()) => {
  const timestamp = Number(point?.timestamp || Date.parse(point?.at || ''));
  return Number.isFinite(timestamp) && now - timestamp >= 0 && now - timestamp <= GPS_LIVE_STALE_AFTER_MS;
};

// Plus Code (Open Location Code): el código abierto que Google Maps muestra en
// lugares sin dirección, p. ej. "67Q2XQ9C+XR". Se calcula aquí sin internet ni
// cuenta; pegado en Google Maps lleva al mismo punto (celda de unos 14 m).
const PLUS_CODE_ALPHABET = '23456789CFGHJMPQRVWX';
export const encodePlusCode = (lat, lng) => {
  const latitude = Number(lat);
  const longitude = Number(lng);
  if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return '';
  // 5 pares de dígitos en base 20: la celda final mide 1/8000 de grado.
  const scale = 8000;
  const clampedLat = Math.min(Math.max(latitude, -90), 90);
  const normalizedLng = ((longitude + 180) % 360 + 360) % 360;
  let latValue = Math.floor(Math.round((clampedLat + 90) * scale * 1e6) / 1e6);
  let lngValue = Math.floor(Math.round(normalizedLng * scale * 1e6) / 1e6);
  latValue = Math.min(latValue, 180 * scale - 1);
  let code = '';
  for (let pair = 0; pair < 5; pair += 1) {
    code = PLUS_CODE_ALPHABET[latValue % 20] + PLUS_CODE_ALPHABET[lngValue % 20] + code;
    latValue = Math.floor(latValue / 20);
    lngValue = Math.floor(lngValue / 20);
  }
  return `${code.slice(0, 8)}+${code.slice(8)}`;
};

// Agrega el Plus Code a la dirección para ubicar el punto aunque no tenga nombre.
export const withPlusCode = (address, lat, lng) => {
  const code = encodePlusCode(lat, lng);
  if (!code) return address || '';
  const text = String(address || '').trim();
  if (text.includes(code)) return text;
  return text ? `${text} · ${code}` : code;
};
