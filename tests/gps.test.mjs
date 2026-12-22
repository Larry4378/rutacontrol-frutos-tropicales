import test from 'node:test';
import assert from 'node:assert/strict';
import {
  GPS_TRACKING_MAX_ACCURACY_METERS,
  formatGpsCoordinates,
  formatGpsAddress,
  getPreciseGpsPosition,
  googleMapsLocationUrl,
  gpsDistanceMeters,
  gpsPointFromLiveRow,
  isGpsPointFresh,
  shouldKeepGpsPoint,
  stabilizeGpsPoint,
  stabilizeLiveGpsRow,
  reverseGeocodeGpsAddress,
} from '../src/gps.js';

const gpsPosition = (accuracy, latitude = -5.2068, longitude = -80.6339) => ({
  coords: { accuracy, latitude, longitude },
});

test('el formulario espera la muestra GPS más precisa y descarta la primera aproximada', async () => {
  let cleared = false;
  const geolocation = {
    watchPosition(success) {
      setTimeout(() => success(gpsPosition(450, -5.2066, -80.6382)), 1);
      setTimeout(() => success(gpsPosition(12)), 4);
      return 7;
    },
    clearWatch(id) { cleared = id === 7; },
  };
  const position = await getPreciseGpsPosition(geolocation, { timeoutMs: 50, targetAccuracyMeters: 20 });
  assert.equal(position.coords.accuracy, 12);
  assert.equal(position.coords.longitude, -80.6339);
  assert.equal(cleared, true);
});

test('usa la lectura inmediata de Chrome cuando el seguimiento continuo no responde', async () => {
  let currentRequested = false;
  const geolocation = {
    watchPosition() { return 11; },
    getCurrentPosition(success) {
      currentRequested = true;
      setTimeout(() => success(gpsPosition(18)), 1);
    },
    clearWatch() {},
  };
  const position = await getPreciseGpsPosition(geolocation, { timeoutMs: 50, targetAccuracyMeters: 30 });
  assert.equal(currentRequested, true);
  assert.equal(position.coords.accuracy, 18);
});

test('muestra la calle exacta sin agregar el barrio vecino', () => {
  const address = formatGpsAddress({ address: {
    road: 'Calle Andrés Avelino Cáceres',
    neighbourhood: 'Héroes del Cenepa',
    city: 'Piura',
    country: 'Perú',
  }, display_name: 'Calle Andrés Avelino Cáceres, Héroes del Cenepa, Piura, Perú' });
  assert.equal(address, 'Calle Andrés Avelino Cáceres, Piura, Perú');
});

test('consulta la dirección a nivel de calle y conserva las coordenadas exactas', async () => {
  let requestedUrl = '';
  const address = await reverseGeocodeGpsAddress(-5.2037362, -80.6344715, 'GPS: -5.203736, -80.634472', async url => {
    requestedUrl = url;
    return { ok: true, async json() { return { address: { road: 'Calle Avelino Cáceres', city: 'Piura', country: 'Perú' } }; } };
  });
  assert.match(requestedUrl, /zoom=18&addressdetails=1&accept-language=es/);
  assert.match(requestedUrl, /lat=-5\.2037362/);
  assert.match(requestedUrl, /lon=-80\.6344715/);
  assert.equal(address, 'Calle Avelino Cáceres, Piura, Perú');
  assert.equal(formatGpsCoordinates({ lat: -5.2037362, lng: -80.6344715, accuracy: 20 }), '-5.203736, -80.634472 · precisión ±20 m');
  assert.equal(googleMapsLocationUrl({ lat: -5.2037362, lng: -80.6344715 }), 'https://www.google.com/maps/search/?api=1&query=-5.2037362%2C-80.6344715');
  assert.equal(googleMapsLocationUrl(null), '');
});

test('rechaza una ubicación que continúa demasiado imprecisa', async () => {
  const geolocation = {
    watchPosition(success) {
      setTimeout(() => success(gpsPosition(320)), 1);
      return 9;
    },
    clearWatch() {},
  };
  await assert.rejects(
    getPreciseGpsPosition(geolocation, { timeoutMs: 8, maxAccuracyMeters: 80 }),
    error => error.code === 4 && error.accuracy === 320,
  );
});

const base = {
  lat: -11.033,
  lng: -77.605,
  accuracy: 6,
  timestamp: 1_000,
  at: new Date(1_000).toISOString(),
};

test('rechaza coordenadas incompletas o con precisión deficiente', () => {
  assert.equal(shouldKeepGpsPoint(null, { ...base, lat: undefined }), false);
  assert.equal(shouldKeepGpsPoint(null, { ...base, accuracy: GPS_TRACKING_MAX_ACCURACY_METERS + 1 }), false);
});

test('rechaza posiciones antiguas o demasiado seguidas', () => {
  assert.equal(shouldKeepGpsPoint(base, { ...base, timestamp: 900 }), false);
  assert.equal(shouldKeepGpsPoint(base, { ...base, timestamp: 1_500, lat: base.lat + 0.0001 }), false);
});

test('ignora el vaivén del GPS cuando el vehículo está detenido', () => {
  const jitter = { ...base, lat: base.lat + 0.00001, timestamp: 2_100 };
  assert.ok(gpsDistanceMeters(base, jitter) < 2);
  assert.equal(shouldKeepGpsPoint(base, jitter), false);
});

test('acepta un avance normal del vehículo', () => {
  const point = { ...base, lat: base.lat + 0.00009, timestamp: 2_100, speed: 9 };
  assert.ok(gpsDistanceMeters(base, point) > 9);
  assert.equal(shouldKeepGpsPoint(base, point), true);
});

test('rechaza saltos que harían aparecer el vehículo muy adelantado', () => {
  const jump = { ...base, lat: base.lat + 0.002, timestamp: 2_100, speed: 8 };
  assert.ok(gpsDistanceMeters(base, jump) > 200);
  assert.equal(shouldKeepGpsPoint(base, jump), false);
});

test('rechaza una velocidad informada imposible', () => {
  const point = { ...base, lat: base.lat + 0.00009, timestamp: 2_100, speed: 55 };
  assert.equal(shouldKeepGpsPoint(base, point), false);
});

test('el suavizado queda entre la posición anterior y la coordenada real', () => {
  const raw = { ...base, lat: base.lat + 0.0001, lng: base.lng + 0.0001, timestamp: 2_100, speed: 7 };
  const stable = stabilizeGpsPoint(base, raw);
  assert.ok(stable.lat > base.lat && stable.lat < raw.lat);
  assert.ok(stable.lng > base.lng && stable.lng < raw.lng);
});

test('tras una pausa larga usa la nueva posición real para recuperarse', () => {
  const raw = { ...base, lat: base.lat + 0.0002, timestamp: 12_500 };
  assert.deepEqual(stabilizeGpsPoint(base, raw), raw);
});

test('en un recorrido continuo el marcador nunca queda delante del GPS real', () => {
  let previous = base;
  for (let step = 1; step <= 30; step += 1) {
    const raw = {
      ...base,
      lat: base.lat + step * 0.00008,
      timestamp: base.timestamp + step * 1_100,
      at: new Date(base.timestamp + step * 1_100).toISOString(),
      speed: 8,
    };
    assert.equal(shouldKeepGpsPoint(previous, raw), true);
    const stable = stabilizeGpsPoint(previous, raw);
    assert.ok(stable.lat <= raw.lat, `el punto ${step} no debe adelantarse`);
    assert.ok(stable.lat >= previous.lat, `el punto ${step} no debe retroceder`);
    previous = stable;
  }
});

test('un salto falso intermedio no contamina las posiciones siguientes', () => {
  const validFirst = { ...base, lat: base.lat + 0.00008, timestamp: 2_100, speed: 8 };
  const stableFirst = stabilizeGpsPoint(base, validFirst);
  const falseJump = { ...base, lat: base.lat + 0.004, timestamp: 3_200, speed: 8 };
  assert.equal(shouldKeepGpsPoint(stableFirst, falseJump), false);
  const validNext = { ...base, lat: base.lat + 0.00016, timestamp: 3_200, speed: 8 };
  assert.equal(shouldKeepGpsPoint(stableFirst, validNext), true);
});

test('convierte la fila de ubicación en vivo en un punto GPS utilizable', () => {
  const capturedAt = new Date().toISOString();
  const point = gpsPointFromLiveRow({
    latitude: -11.0329,
    longitude: -77.6049,
    accuracy: 4.4,
    speed: 8,
    heading: 185,
    captured_at: capturedAt,
  });
  assert.equal(point.lat, -11.0329);
  assert.equal(point.lng, -77.6049);
  assert.equal(point.accuracy, 4);
  assert.equal(point.at, capturedAt);
});

test('el mapa remoto rechaza un salto falso recibido por Realtime', () => {
  const capturedAt = new Date(base.timestamp + 1_100).toISOString();
  const point = stabilizeLiveGpsRow(base, {
    latitude: base.lat + 0.004,
    longitude: base.lng,
    accuracy: 5,
    speed: 8,
    captured_at: capturedAt,
  });
  assert.equal(point, null);
});

test('el mapa remoto suaviza una lectura válida sin adelantar el vehículo', () => {
  const capturedAt = new Date(base.timestamp + 1_100).toISOString();
  const latitude = base.lat + 0.00009;
  const point = stabilizeLiveGpsRow(base, {
    latitude,
    longitude: base.lng,
    accuracy: 5,
    speed: 8,
    captured_at: capturedAt,
  });
  assert.ok(point.lat > base.lat);
  assert.ok(point.lat <= latitude);
});

test('distingue una ubicación en vivo de una posición atrasada', () => {
  const now = Date.now();
  assert.equal(isGpsPointFresh({ timestamp: now - 3_000 }, now), true);
  assert.equal(isGpsPointFresh({ timestamp: now - 30_000 }, now), false);
});

test('muestra el caserío o centro poblado cuando no hay calle con nombre', () => {
  // Respuesta real de OpenStreetMap para -5.031406, -80.640965 (llegada en Piura).
  const address = formatGpsAddress({
    category: 'highway', type: 'unclassified', name: '',
    address: { village: 'San Juan de Curumuy', city: 'Piura', region: 'Piura', state: 'Piura', country: 'Perú' },
    display_name: 'San Juan de Curumuy, Piura, Perú',
  });
  assert.equal(address, 'San Juan de Curumuy, Piura, Perú');
});

test('sin calle usa el barrio o el lugar conocido como referencia', () => {
  assert.equal(formatGpsAddress({ address: { neighbourhood: 'Los Algarrobos', city: 'Piura', country: 'Perú' } }), 'Los Algarrobos, Piura, Perú');
  assert.equal(formatGpsAddress({ name: 'Grifo Primax', address: { suburb: 'Castilla', city: 'Piura', country: 'Perú' } }), 'Grifo Primax, Piura, Perú');
  assert.equal(formatGpsAddress({ address: { road: 'Carretera Piura-Chulucanas', village: 'Tambogrande', city: 'Piura', country: 'Perú' } }), 'Carretera Piura-Chulucanas, Tambogrande, Piura, Perú');
});

test('reintenta la dirección si el servicio falla la primera vez', async () => {
  let calls = 0;
  const address = await reverseGeocodeGpsAddress(-5.03, -80.64, 'GPS: -5.03, -80.64', async () => {
    calls += 1;
    if (calls === 1) return { ok: false, status: 429 };
    return { ok: true, async json() { return { address: { village: 'San Juan de Curumuy', city: 'Piura', country: 'Perú' } }; } };
  }, { retryDelayMs: 1 });
  assert.equal(calls, 2);
  assert.equal(address, 'San Juan de Curumuy, Piura, Perú');
});

test('si el servicio sigue fallando se conserva el error y quedan las coordenadas', async () => {
  let calls = 0;
  await assert.rejects(reverseGeocodeGpsAddress(-5.03, -80.64, '', async () => { calls += 1; return { ok: false, status: 503 }; }, { retries: 2, retryDelayMs: 1 }));
  assert.equal(calls, 3);
});

test('calcula el Plus Code igual que Google Maps', async () => {
  const { encodePlusCode, withPlusCode } = await import('../src/gps.js');
  // Vectores de prueba oficiales de Open Location Code.
  assert.equal(encodePlusCode(20.3700625, 2.7821875), '7FG49QCJ+2V');
  assert.equal(encodePlusCode(47.0000625, 8.0000625), '8FVC2222+22');
  assert.equal(encodePlusCode(-41.2730625, 174.7859375), '4VCPPQGP+Q9');
  assert.equal(encodePlusCode('x', 1), '');
  // Punto de llegada reportado en Piura.
  const code = encodePlusCode(-5.031406, -80.640965);
  assert.equal(code, '666XX995+CJ');
  assert.match(code, /^[23456789CFGHJMPQRVWX]{8}\+[23456789CFGHJMPQRVWX]{2}$/);
  assert.equal(withPlusCode('San Juan de Curumuy, Piura, Perú', -5.031406, -80.640965), `San Juan de Curumuy, Piura, Perú · ${code}`);
  assert.equal(withPlusCode(`Piura · ${code}`, -5.031406, -80.640965), `Piura · ${code}`);
  assert.equal(withPlusCode('', -5.031406, -80.640965), code);
});
