import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { createWorker } from 'tesseract.js';
import L from 'leaflet';
import { supabase, SUPABASE_PUBLISHABLE_KEY, SUPABASE_URL } from './supabase';
import { GPS_TRACKING_MAX_ACCURACY_METERS, gpsPointFromLiveRow, formatGpsCoordinates, getPreciseGpsPosition, googleMapsLocationUrl, gpsDistanceMeters, isGpsPointFresh, encodePlusCode, reverseGeocodeGpsAddress, shouldKeepGpsPoint, withPlusCode, stabilizeGpsPoint, stabilizeLiveGpsRow } from './gps.js';
import { addNativeLocationListener, getNativeLocationStatus, isNativeAndroidLocation, startNativeLocationTracking, stopNativeLocationTracking } from './native-location.js';
import { arrivalSubmissionError, isPositiveKilometer, normalizeKilometerInput } from './odometer-form.js';
import { buildKpiWeeklyExportXlsx, buildTripExportRows, buildTripExportXlsx } from './trip-export.js';
import * as XLSX from 'xlsx';
import 'leaflet/dist/leaflet.css';
import '../styles.css';
import '../mango.css';
import './quick.css';
import './sidebar.css';
import './maintenance-clean.css';
import './theme-3d.css';
import { checkForAppUpdate, openAppUpdate } from './app-update.js';

const empty = { vehicles: [], trips: [], maintenance: [], fuels: [], expenses: [] };
const read = () => JSON.parse(localStorage.getItem('rutacontrol-react') || localStorage.getItem('rutacontrol-v2') || 'null') || empty;
const id = () => crypto.randomUUID();
const date = value => value ? new Intl.DateTimeFormat('es-PE', { dateStyle: 'medium' }).format(new Date(`${value}T12:00:00`)) : '—';
const dateValue = value => String(value || '').match(/^\d{4}-\d{2}-\d{2}$/) ? new Date(`${value}T12:00:00`) : null;
const weekNumber = value => { const parsed = dateValue(value); if (!parsed) return '—'; const utcDate = new Date(Date.UTC(parsed.getFullYear(), parsed.getMonth(), parsed.getDate())); const day = utcDate.getUTCDay() || 7; utcDate.setUTCDate(utcDate.getUTCDate() + 4 - day); const yearStart = new Date(Date.UTC(utcDate.getUTCFullYear(), 0, 1)); return Math.ceil((((utcDate - yearStart) / 86400000) + 1) / 7); };
const monthYear = value => { const parsed = dateValue(value); return parsed ? `${String(parsed.getMonth() + 1).padStart(2, '0')}/${parsed.getFullYear()}` : '—'; };
const weekday = value => { const parsed = dateValue(value); return parsed ? new Intl.DateTimeFormat('es-PE', { weekday: 'long' }).format(parsed) : '—'; };
const gpsCoordinates = point => Number.isFinite(Number(point?.lat)) && Number.isFinite(Number(point?.lng)) ? `${Number(point.lat).toFixed(6)}, ${Number(point.lng).toFixed(6)}` : '';
const tripOriginGps = trip => trip?.routePoints?.[0] || null;
const tripDestinationGps = trip => trip?.endKm !== null && trip?.endKm !== undefined && trip?.endKm !== '' ? trip?.routePoints?.at(-1) || null : null;
const money = value => `S/ ${Number(value || 0).toFixed(2)}`;
const currentKm = (data, vehicle) => Math.max(Number(vehicle.km || 0), ...data.trips.filter(t => t.vehicleId === vehicle.id).map(t => Number(t.endKm || t.startKm || 0)));
const gpsRouteKm = points => (points || []).slice(1).reduce((total, point, index) => {
  return total + gpsDistanceMeters(points[index], point) / 1000;
}, 0);
// Un recorrido se considera pendiente solo mientras no tenga kilometraje final
// ni haya sido confirmado como finalizado en Supabase.
const isTripOpen = trip => (trip?.endKm === null || trip?.endKm === undefined || trip?.endKm === '') && trip?.status !== 'Finalizado';
const today = () => { const local = new Date(); local.setMinutes(local.getMinutes() - local.getTimezoneOffset()); return local.toISOString().slice(0, 10); };
const dateDaysAgo = days => { const local = new Date(); local.setDate(local.getDate() - days); local.setMinutes(local.getMinutes() - local.getTimezoneOffset()); return local.toISOString().slice(0, 10); };
const isRecentTripDate = value => Boolean(value && value >= dateDaysAgo(2) && value <= today());
// Marca y modelo son opcionales: si faltan, el vehículo se identifica solo por la placa.
const vehicleLabel = vehicle => vehicle?.brand ? `${vehicle.plate} · ${vehicle.brand}` : (vehicle?.plate || '');
const vehicleBrandModel = vehicle => { const text = [vehicle?.brand, vehicle?.model].filter(Boolean).join(' '); return text ? ` · ${text}` : ''; };
const vehicleFullLabel = vehicle => `${vehicle?.plate || ''}${vehicleBrandModel(vehicle)}`;
const now = () => new Date().toTimeString().slice(0, 8);
const monthKey = value => {
  const match = String(value || '').match(/^(\d{4})-(\d{2})/);
  return match ? `${match[1]}-${match[2]}` : '';
};
const monthLabel = key => {
  const match = String(key || '').match(/^(\d{4})-(\d{2})$/);
  if (!match) return 'Mes sin fecha';
  return new Intl.DateTimeFormat('es-PE', { month: 'long', year: 'numeric' }).format(new Date(`${key}-01T12:00:00`));
};
const normalizePlace = value => String(value || '')
  .toLocaleLowerCase('es-PE')
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
  .replace(/[^a-z0-9]/g, '');
const receiptNumber = value => {
  const raw = String(value || '').replace(/[^\d.,]/g, '');
  if (!raw) return NaN;
  const separators = raw.match(/[.,]/g) || [];
  if (!separators.length) return Number(raw);
  const lastSeparator = Math.max(raw.lastIndexOf('.'), raw.lastIndexOf(','));
  const decimals = raw.length - lastSeparator - 1;
  return Number(separators.length === 1 && decimals <= 2 ? raw.replace(',', '.') : raw.replace(/[.,]/g, ''));
};
const receiptQuantity = value => {
  const raw = String(value || '').replace(/[^\d.,]/g, '');
  if (!raw) return NaN;
  const separators = raw.match(/[.,]/g) || [];
  return Number(separators.length === 1 ? raw.replace(',', '.') : raw.replace(/[.,]/g, ''));
};
const completePeruvianRuc = value => {
  const digits = String(value || '').replace(/\D/g, '');
  if (digits.length === 11) return digits;
  if (digits.length !== 10) return '';
  const weights = [5, 4, 3, 2, 7, 6, 5, 4, 3, 2];
  const remainder = digits.split('').reduce((sum, digit, index) => sum + Number(digit) * weights[index], 0) % 11;
  const verifier = 11 - remainder;
  return `${digits}${verifier === 10 ? 0 : verifier === 11 ? 1 : verifier}`;
};
// En las placas impresas es frecuente que el OCR confunda caracteres similares
// (por ejemplo, «B» por «8»). La normalización solo corrige posiciones que
// claramente forman parte de una matrícula, sin modificar el texto del recibo.
const plateDigitFromOcr = character => ({
  O: '0', Q: '0', D: '0',
  I: '1', L: '1',
  Z: '2',
  E: '3',
  S: '5',
  G: '6',
  T: '7',
  B: '8'
}[String(character || '').toUpperCase()] || character);
const normalizeReceiptPlate = value => {
  const compact = String(value || '').replace(/[^A-Za-z0-9]/g, '');
  if (compact.length < 5 || compact.length > 8) return compact.toUpperCase();
  const characters = [...compact];
  // Las tres últimas posiciones de una placa de seis caracteres suelen ser
  // numéricas. Ahí sí es seguro corregir B → 8, S → 5, O → 0, etc.
  if (characters.length === 6) {
    [3, 4, 5].forEach(index => {
      characters[index] = plateDigitFromOcr(characters[index]);
    });
    // Tesseract puede leer el «5» impreso como una «a» minúscula. En una
    // matrícula del patrón P5H827, el contexto deja claro que es un dígito.
    if (/^[A-Z]$/.test(characters[0]) && /^[a-z]$/.test(characters[1]) && /^[A-Z]$/.test(characters[2]) && characters.slice(3).every(character => /\d/.test(character))) {
      const secondCharacter = { a: '5', s: '5', b: '8', g: '6', z: '2', o: '0', i: '1', l: '1' }[characters[1].toLowerCase()];
      if (secondCharacter) characters[1] = secondCharacter;
    }
  }
  return characters.join('').toUpperCase();
};
const receiptInfo = text => {
  const lines = text.split(/\r?\n/).map(line => line.trim().replace(/\s+/g, ' ')).filter(Boolean);
  const allText = lines.join(' ');
  const findLine = expression => lines.find(line => expression.test(line)) || '';
  const valueAfterLabel = expression => {
    const index = lines.findIndex(line => expression.test(line));
    if (index < 0) return '';
    const value = lines[index].replace(expression, '').replace(/^\s*[:.-]\s*/, '').trim();
    return value || lines[index + 1] || '';
  };
  const totalIndex = lines.findIndex(line => /(monto\s*final|costo\s*total|importe\s*total|total\s*(a\s*pagar|venta)?)/i.test(line));
  const totalCandidates = (totalIndex >= 0 ? lines.slice(totalIndex, totalIndex + 3) : lines).join(' ').match(/\d{1,5}[.,]\d{2}\b/g) || [];
  const totals = totalCandidates.map(value => Number(value.replace(',', '.'))).filter(value => value > 0);
  const total = totals.length ? Math.max(...totals) : NaN;
  const company = findLine(/(coesti|primax|repsol|petroperu|puma|pecsa|full|elizabeth|huertas|corporaci[oó]n|abastecedor|grifo|estaci[oó]n)/i);
  const providerName = company.match(/\b(?:coesti(?:\s+s\.?a\.?)?|corporaci[oó]n(?:\s+hermanos\s+huertas)?(?:\s+s\.?c\.?r\.?l\.?)?|primax|repsol|petroper[uú]|puma|pecsa|grifo\s+elizabeth)\b/i)?.[0] || company;
  const station = findLine(/\b(e\/?s|eess|estaci[oó]n de servicio|grifo)\b/i);
  const provider = providerName.replace(/\s*[-–]?\s*r\.?u\.?c\.?\s*[:+]?\s*\d{8,11}.*/i, '').replace(/^(grifo|estaci[oó]n(?: de servicio)?)\s*[:.-]?\s*/i, '').replace(/^coesti\s+s\.?a\.?$/i, 'COESTI S.A.');
  const productLine = findLine(/(g-?premium|max-?d|diesel|gasohol|gasolina|biodiesel|gnv|glp)/i);
  const productRaw = productLine.match(/(?:g-?premium|max-?d\s+diesel(?:\s+b\d+)?(?:\s+s\d+)?(?:\s+uv)?|gasohol(?:\s+(?:regular|premium|super))?|gasolina(?:\s+\w+)?|diesel(?:\s+\w+)?|biodiesel|gnv|glp)/i)?.[0] || productLine;
  const product = productRaw.replace(/\bdiesel\s+6([0-9])\b/i, 'DIESEL B$1');
  const gallonLine = findLine(/\b(gal(?:ones)?|gals?|gll|ugl|gl)\b/i);
  const gallonsBeforeUnit = gallonLine.match(/(\d{1,4}(?:[.,]\d{1,3})?)\s*(?:gal(?:ones)?|gals?|gll|ugl|gl)\b/i)?.[1];
  const gallonsAfterUnit = gallonLine.match(/(?:gal(?:ones)?|gals?|gll|ugl|gl)\s*[:.]?\s*(\d{1,4}(?:[.,]\d{1,3})?)/i)?.[1];
  const productNumbers = productLine.match(/\d{1,4}(?:[.,]\d{1,3})?/g) || [];
  // Sin unidad visible solo confiamos en una cantidad decimal: evita convertir 1.168 mal leído en 168 galones.
  const productQuantity = productNumbers.find(value => /[.,]/.test(value) && receiptQuantity(value) > 0 && receiptQuantity(value) < 100) || '';
  // Algunos tickets muestran «12.500 GLL» y otros «GLL 14.641».
  // Se descartan números de tarjeta, vale o lote que suelen quedar junto a la unidad.
  const gallons = [gallonsBeforeUnit, gallonsAfterUnit, productQuantity]
    .map(receiptQuantity)
    .find(value => Number.isFinite(value) && value > 0 && value < 1000);
  const price = receiptNumber(productNumbers.length >= 3 && productNumbers.some(value => /[.,]/.test(value)) ? productNumbers.at(-2) : '');
  const odometerLine = findLine(/(kilo[a-z]{0,12}|od[oó]metro|\bodo\b|\bkm\s*:)/i);
  const odometer = receiptNumber(odometerLine.match(/[\d.,]{3,}/)?.[0]);
  const documentTypeLine = findLine(/\b(factura(?: de venta)?|boleta|nota de despacho|ticket|vale)\b/i);
  const documentType = documentTypeLine.match(/factura(?: de venta)?|boleta|nota de despacho|ticket|vale/i)?.[0] || '';
  const numberLine = findLine(/\b(?:n(?:[e°ºo]|ro|[úu]mero|umero)?)\s*[:.-]\s*[a-z0-9]/i);
  const documentNumber = lines.join(' ').match(/\b([A-Z]{1,4}\d{1,5}\s*-\s*\d{5,})\b/i)?.[1]?.replace(/\s/g, '')
    || numberLine.match(/([A-Z]{0,4}\d{1,5}\s*-?\s*\d{5,})/i)?.[1]?.replace(/\s/g, '')
    || numberLine.match(/\b\d{6,}\b/)?.[0] || '';
  const issuedAt = allText.match(/\b\d{2}[\/-]\d{2}[\/-]\d{2,4}\s+(?:hora\s*)?\d{1,2}:\d{2}(?::\d{2})?\b/i)?.[0]
    || allText.match(/\b\d{1,2}\s+de\s+(?:enero|febrero|marzo|abril|mayo|junio|julio|agosto|septiembre|octubre|noviembre|diciembre)\s+de\s+\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\b/i)?.[0]
    || allText.match(/\b\d{1,2}\s+de\s+\S+\s+de\s+\d{4}(?:\s+\d{1,2}:\d{2}(?::\d{2})?)?\b/i)?.[0] || '';
  const numericDate = issuedAt.match(/(\d{2})[\/-](\d{2})[\/-](\d{4})/);
  const monthNames = { enero: '01', febrero: '02', marzo: '03', abril: '04', mayo: '05', junio: '06', julio: '07', agosto: '08', septiembre: '09', octubre: '10', noviembre: '11', diciembre: '12' };
  const writtenDate = issuedAt.match(/(\d{1,2})\s+de\s+([a-záéíóú]+)\s+de\s+(\d{4})/i);
  const documentDate = numericDate ? `${numericDate[3]}-${numericDate[2]}-${numericDate[1]}` : writtenDate && monthNames[writtenDate[2].toLowerCase()] ? `${writtenDate[3]}-${monthNames[writtenDate[2].toLowerCase()]}-${writtenDate[1].padStart(2, '0')}` : '';
  const rucLine = findLine(/\br\.?u\.?c\.?\b/i);
  const rucRead = rucLine.match(/\b\d{10,11}\b/)?.[0] || '';
  const ruc = completePeruvianRuc(rucRead);
  const plateLine = findLine(/\bplaca\b/i);
  const plateRaw = plateLine.match(/placa\s*:?\s*([A-Z0-9-]{5,12})/i)?.[1] || '';
  const plate = normalizeReceiptPlate(plateRaw);
  const driverLine = findLine(/\b(chofer|conductor)\b/i);
  const driver = driverLine.replace(/^.*?(?:chofer|conductor)\s*:?\s*/i, '');
  const cardLine = findLine(/\b(?:tar\s*jeta|ar\s*jeta|card)\b/i);
  const cardNumber = cardLine.match(/(?:(?:tar|ar)\s*jeta|card)\s*:?\s*([0-9]{8,})/i)?.[1] || '';
  const siteRaw = station || findLine(/(?:car\.?|av\.?|km\.?|sede|casma|piura|sullana|tambogrande)/i);
  const site = /e\s*\/?\s*s\s+(?:lasha|casha|casma)/i.test(siteRaw) ? 'E/S Casma' : siteRaw;
  const customer = valueAfterLabel(/.*?(?:raz[óo]n\s+social|raz\.?\s*soc\.?)/i);
  const address = valueAfterLabel(/.*?(?:direcc(?:i[oó]n)?|domicilio)/i);
  const payment = valueAfterLabel(/.*?(?:forma\s+de\s+pago|pago)/i);
  const shiftLine = findLine(/(?:turno|cara|cajero)/i);
  const sideLine = findLine(/(?:lado|isla)\s*:/i);
  const terminalLine = findLine(/\bterminal\b/i);
  const details = [
    ['receiptDocumentType', 'Tipo de comprobante', documentType],
    ['receiptSite', 'Lugar / sede', site],
    ['receiptNumber', 'Número de vale', documentNumber],
    ['receiptIssuedAt', 'Fecha de emisión', issuedAt],
    ['receiptRuc', rucRead.length === 10 ? 'RUC del proveedor (completado)' : 'RUC del proveedor', ruc],
    ['receiptPlate', 'Placa indicada', plate],
    ['receiptDriver', 'Chofer indicado', driver],
    ['cardNumber', 'Número de tarjeta', cardNumber],
    ['unitPrice', 'Precio por galón S/', Number.isFinite(price) && price > 0 && price < 100 ? String(price) : ''],
    ['receiptCustomer', 'Razón social / cliente', customer],
    ['receiptAddress', 'Dirección indicada', address],
    ['receiptPayment', 'Forma de pago', payment],
    ['receiptShift', 'Turno / cara / cajero', shiftLine],
    ['receiptSide', 'Lado / isla', sideLine],
    ['receiptTerminal', 'Terminal', terminalLine]
  ].filter(([, , value]) => value).map(([key, label, value]) => ({ key, label, value }));
  return { total, provider, product, gallons, odometer, plate, documentDate, details, hasUsefulData: Boolean(provider || product || Number.isFinite(gallons) || Number.isFinite(odometer) || Number.isFinite(total) || details.length) };
};

const mergeReceiptInfo = readings => {
  const candidates = readings.map(receiptInfo);
  const firstText = key => candidates.map(candidate => candidate[key]).find(value => typeof value === 'string' && value.trim());
  const firstNumber = key => candidates.map(candidate => candidate[key]).find(value => Number.isFinite(value) && value > 0);
  const details = new Map();
  candidates.forEach(candidate => candidate.details.forEach(detail => {
    const current = details.get(detail.key);
    if (!current || String(detail.value).length > String(current.value).length) details.set(detail.key, detail);
  }));
  const provider = firstText('provider') || '';
  const product = firstText('product') || '';
  const plate = firstText('plate') || '';
  const gallons = firstNumber('gallons');
  const odometer = firstNumber('odometer');
  const total = firstNumber('total');
  const documentDate = firstText('documentDate') || '';
  return { provider, product, plate, gallons, odometer, total, documentDate, details: [...details.values()], hasUsefulData: Boolean(provider || product || plate || Number.isFinite(gallons) || Number.isFinite(odometer) || Number.isFinite(total) || details.size) };
};

const prepareReceiptImage = async (file, mode = 'wide') => {
  if (!window.createImageBitmap) return file;
  const image = await createImageBitmap(file);
  try {
    const crop = mode === 'plate'
      ? { x: 0.28, y: 0.66, width: 0.44, height: 0.18 }
      : mode === 'focus'
        ? { x: 0.14, y: 0.10, width: 0.72, height: 0.86 }
        : { x: 0.08, y: 0.06, width: 0.84, height: 0.90 };
    const sourceX = Math.round(image.width * crop.x);
    const sourceY = Math.round(image.height * crop.y);
    const sourceWidth = Math.round(image.width * crop.width);
    const sourceHeight = Math.round(image.height * crop.height);
    const scale = Math.min(3, 2200 / sourceWidth);
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(sourceWidth * scale);
    canvas.height = Math.round(sourceHeight * scale);
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.filter = 'grayscale(1) contrast(1.85) brightness(1.12)';
    context.drawImage(image, sourceX, sourceY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.96);
  } finally {
    image.close?.();
  }
};

const readReceiptWithOcr = async file => {
  const enhanced = await prepareReceiptImage(file, 'wide').catch(() => file);
  const focused = await prepareReceiptImage(file, 'focus').catch(() => file);
  const plateImage = await prepareReceiptImage(file, 'plate').catch(() => file);
  const worker = await createWorker('eng');
  try {
    const original = await worker.recognize(file);
    const improved = enhanced === file ? { data: { text: '' } } : await worker.recognize(enhanced);
    await worker.setParameters({ tessedit_pageseg_mode: '11' });
    const focusedResult = focused === file ? { data: { text: '' } } : await worker.recognize(focused);
    await worker.setParameters({ tessedit_pageseg_mode: '6' });
    const plateResult = plateImage === file ? { data: { text: '' } } : await worker.recognize(plateImage);
    return [original.data.text, improved.data.text, focusedResult.data.text, plateResult.data.text].filter(Boolean);
  } finally {
    await worker.terminate();
  }
};

const plateKey = value => String(value || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
const isPlateLookalike = (left, right) => ['0O', '1I', '1L', '5S', '2Z', '8B', '6G'].includes([left, right].sort().join(''));
const findVehicleFromPlateOcr = (text, vehicles) => {
  const scanned = plateKey(text);
  const scoresByVehicle = new Map();
  for (const vehicle of vehicles) {
    const target = plateKey(vehicle.plate);
    if (!target || scanned.length < target.length) continue;
    for (let index = 0; index <= scanned.length - target.length; index += 1) {
      const candidate = scanned.slice(index, index + target.length);
      const score = [...target].reduce((total, character, position) => total + (character === candidate[position] ? 0 : isPlateLookalike(character, candidate[position]) ? 0.25 : 1), 0);
      const previous = scoresByVehicle.get(vehicle.id);
      if (!previous || score < previous.score) scoresByVehicle.set(vehicle.id, { vehicle, score });
    }
  }
  const matches = [...scoresByVehicle.values()].sort((left, right) => left.score - right.score);
  const [best, next] = matches;
  return best && best.score <= 2 && (!next || next.score - best.score >= 0.5) ? { ...best, approximate: best.score > 0.25 } : null;
};
const withOcrTimeout = (promise, milliseconds = 15000) => Promise.race([
  promise,
  new Promise((_, reject) => setTimeout(() => reject(new Error('OCR_TIMEOUT')), milliseconds)),
]);
const preparePlateImage = async file => {
  if (!window.createImageBitmap) return file;
  const image = await createImageBitmap(file);
  try {
    const cropWidth = Math.round(image.width * 0.34);
    const cropHeight = Math.round(image.height * 0.24);
    const cropX = Math.round((image.width - cropWidth) / 2);
    const cropY = Math.round(image.height * 0.33);
    const canvas = document.createElement('canvas');
    canvas.width = 1600;
    canvas.height = 620;
    const context = canvas.getContext('2d');
    context.imageSmoothingEnabled = true;
    context.drawImage(image, cropX, cropY, cropWidth, cropHeight, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.95);
  } finally {
    image.close?.();
  }
};
const readPlateWithOcr = async file => {
  let worker;
  try {
    const plateImage = await withOcrTimeout(preparePlateImage(file), 5000);
    worker = await withOcrTimeout(createWorker('eng', undefined, { langPath: new URL('./tessdata', window.location.href).href }));
    await withOcrTimeout(worker.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-' }));
    const result = await withOcrTimeout(worker.recognize(plateImage));
    return result.data;
  } finally {
    if (worker) await worker.terminate();
  }
};
function LegacyPhotoSource({onChange,accept='image/*',withCamera=true}) { const [fileName,setFileName]=useState('');const select=e=>{const file=e.target.files?.[0];setFileName(file?.name||'');onChange(e);};return <div className="photo-source">{withCamera&&<label>◉ Tomar foto<input type="file" accept={accept} capture="environment" onChange={select}/></label>}<label>▣ Elegir de galería<input type="file" accept={accept} onChange={select}/></label>{fileName&&<small className="photo-loaded">✓ Foto cargada: {fileName}</small>}</div>; }

function App() {
  const [data, setData] = useState(read);
  const [session, setSession] = useState(null);
  const [authReady, setAuthReady] = useState(false);
  const [view, setView] = useState('dashboard');
  const [modal, setModal] = useState(null);
  const [error, setError] = useState('');
  const [successMessage, setSuccessMessage] = useState('');
  const [profile, setProfile] = useState(null);
  const [profileReady, setProfileReady] = useState(false);
  const [vehiclesReady, setVehiclesReady] = useState(false);
  const [drivers, setDrivers] = useState([]);
  const [tripDrivers, setTripDrivers] = useState([]);
  const [driverPreview, setDriverPreview] = useState(false);
  const [showSplash, setShowSplash] = useState(true);
  const [installPrompt, setInstallPrompt] = useState(null);
  const sessionUserId = useRef(null);
  const [webAppInstalled, setWebAppInstalled] = useState(() => window.matchMedia?.('(display-mode: standalone)').matches || Boolean(window.navigator.standalone));
  const tripHistoryDrivers = useMemo(() => {
    const unique = new Map([...drivers, ...tripDrivers].map(driver => [String(driver.id), driver]));
    return [...unique.values()];
  }, [drivers, tripDrivers]);

  useEffect(() => localStorage.setItem('rutacontrol-react', JSON.stringify(data)), [data]);
  useEffect(() => { const timer = setTimeout(() => setShowSplash(false), 1900); return () => clearTimeout(timer); }, []);
  useEffect(() => {
    const captureInstallPrompt = event => {
      event.preventDefault();
      setInstallPrompt(event);
    };
    const markInstalled = () => {
      setWebAppInstalled(true);
      setInstallPrompt(null);
    };
    window.addEventListener('beforeinstallprompt', captureInstallPrompt);
    window.addEventListener('appinstalled', markInstalled);
    return () => {
      window.removeEventListener('beforeinstallprompt', captureInstallPrompt);
      window.removeEventListener('appinstalled', markInstalled);
    };
  }, []);
  const installWebApp = async () => {
    if (installPrompt) {
      const prompt = installPrompt;
      setInstallPrompt(null);
      await prompt.prompt();
      const choice = await prompt.userChoice;
      if (choice.outcome === 'accepted') setWebAppInstalled(true);
      return;
    }
    const appleDevice = /iphone|ipad|ipod/i.test(navigator.userAgent);
    alert(appleDevice
      ? 'En Safari pulsa Compartir y luego “Agregar a pantalla de inicio”.'
      : 'En Chrome abre el menú ⋮ y selecciona “Instalar aplicación” o “Agregar a pantalla principal”.');
  };
  useEffect(() => {
    const changeSession = nextSession => {
      const nextUserId = nextSession?.user?.id || null;
      // Supabase renueva el token periódicamente. Si continúa siendo la misma
      // persona, no vaciamos su perfil ni su vehículo durante la renovación.
      if (sessionUserId.current === nextUserId) return;
      sessionUserId.current = nextUserId;
      // Nunca reutilizamos el historial local de una persona en la sesión de otra.
      setData(empty);
      setProfile(null);
      setDrivers([]);
      setProfileReady(false);
      setVehiclesReady(false);
      setModal(null);
      setSession(nextSession);
    };
    supabase.auth.getSession().then(({ data: { session } }) => { changeSession(session); setAuthReady(true); });
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, nextSession) => changeSession(nextSession));
    return () => subscription.unsubscribe();
  }, []);
  useEffect(() => {
    if (!session) return;
    let active = true;
    setVehiclesReady(false);
    supabase.from('vehicles').select('id, plate, brand, model, vehicle_type, current_km, ownership, status').order('plate')
      .then(({ data: vehicles, error: loadError }) => {
        if (!active) return;
        if (loadError) {
          setVehiclesReady(false);
          return setError(`No se pudieron cargar los vehículos: ${loadError.message}`);
        }
        setData(previous => ({ ...previous, vehicles: vehicles.map(vehicle => ({ ...vehicle, km: vehicle.current_km })) }));
        setVehiclesReady(true);
      });
    return () => { active = false; };
  }, [session]);
  useEffect(() => {
    // Espera a conocer el rol antes de pedir datos: así un chofer nunca hace
    // una consulta general de recorridos mientras se inicializa la aplicación.
    if (!session || !profileReady || !profile) return;
    let active = true;
    const loadTrips = async () => {
      // El historial no necesita descargar miles de puntos GPS antiguos.
      // Cargar solo las rutas que siguen abiertas hace que la aplicación
      // vuelva a estar lista mucho más rápido al regresar desde el celular.
      const ownId = profile.id || session.user.id;
      const ownTripsOnly = profile.role === 'driver';
      let tripsRequest = supabase
        .from('trips')
        .select('id,vehicle_id,driver_id,driver_profile_id,departure_at,return_at,origin,destination,start_km,end_km,status,notes')
        .order('departure_at', { ascending: false });
      if (ownTripsOnly) tripsRequest = tripsRequest.or(`driver_profile_id.eq.${ownId},driver_id.eq.${ownId}`);
      const { data: trips, error: loadError } = await tripsRequest;
      if (!active) return;
      if (loadError) return setError(`No se pudieron cargar los recorridos: ${loadError.message}`);
      let routesRequest = supabase
        .from('trips')
        .select('id,route_points')
        .is('end_km', null);
      if (ownTripsOnly) routesRequest = routesRequest.or(`driver_profile_id.eq.${ownId},driver_id.eq.${ownId}`);
      const { data: openRoutes, error: routeLoadError } = await routesRequest;
      if (!active) return;
      if (routeLoadError) return setError(`No se pudieron cargar las rutas activas: ${routeLoadError.message}`);
      const routesByTrip = new Map((openRoutes || []).map(trip => [trip.id, trip.route_points || []]));
      setData(previous => ({ ...previous, trips: (trips || []).map(trip => ({
          id: trip.id, vehicleId: trip.vehicle_id, driver: trip.driver_id, driverProfileId: trip.driver_profile_id || trip.driver_id, departureDate: trip.departure_at?.slice(0, 10), departureTime: trip.departure_at?.slice(11, 19),
          returnDate: trip.return_at?.slice(0, 10), returnTime: trip.return_at?.slice(11, 19), origin: trip.origin, destination: trip.destination,
          startKm: trip.start_km, endKm: trip.end_km, status: trip.status, routePoints: routesByTrip.get(trip.id) || [], notes: trip.notes, _saved: true,
      })) }));
    };
    const refreshWhenReturning = () => {
      if (document.visibilityState === 'visible') loadTrips();
    };
    loadTrips();
    window.addEventListener('focus', loadTrips);
    document.addEventListener('visibilitychange', refreshWhenReturning);
    // Respaldo de sincronización para los teléfonos que no tengan Realtime activo:
    // muestra en pocos segundos las posiciones que envía el celular del chofer.
    const syncTimer = window.setInterval(loadTrips, 5000);
    return () => {
      active = false;
      window.removeEventListener('focus', loadTrips);
      document.removeEventListener('visibilitychange', refreshWhenReturning);
      window.clearInterval(syncTimer);
    };
  }, [session, profileReady, profile?.id, profile?.role]);
  useEffect(() => {
    if (!session || !profileReady || !profile) return;
    let active = true;
    const loadFuel = async () => {
      let request = supabase
        .from('fuel_records')
        .select('id,vehicle_id,created_by,provider,amount,odometer_km,registered_at,fuel_product,gallons,review_status,receipt_path,receipt_details')
        .order('registered_at', { ascending: false });
      if (profile.role === 'driver') request = request.eq('created_by', profile.id || session.user.id);
      const { data: rows, error: loadError } = await request;
      if (!active) return;
      if (loadError) return setError(`No se pudieron cargar los comprobantes: ${loadError.message}`);
      setData(previous => ({ ...previous, fuels: (rows || []).map(row => ({
        id: row.id, vehicleId: row.vehicle_id, createdBy: row.created_by,
        provider: row.provider, product: row.fuel_product, gallons: row.gallons,
        cost: row.amount, km: row.odometer_km, reviewStatus: row.review_status,
        receiptPath: row.receipt_path, documentDetails: row.receipt_details || [],
        date: row.registered_at?.slice(0, 10), time: row.registered_at?.slice(11, 19), _saved: true,
      })) }));
    };
    loadFuel();
    window.addEventListener('focus', loadFuel);
    return () => { active = false; window.removeEventListener('focus', loadFuel); };
  }, [session, profileReady, profile?.id, profile?.role]);
  const loadUsers = async () => {
    if (!session) {
      setProfile(null);
      setDrivers([]);
      setTripDrivers([]);
      setProfileReady(false);
      return;
    }
    setProfileReady(false);
    const { data: own, error: profileError } = await supabase.from('user_profiles').select('id,full_name,role,is_active,permissions').eq('id', session.user.id).maybeSingle();
    if (profileError || !own) {
      setProfile(null);
      setProfileReady(false);
      setError(profileError ? `No se pudo cargar tu asignación: ${profileError.message}` : 'Tu usuario no tiene un perfil activo asignado.');
      return;
    }
    setProfile(own || null);
    let adminDrivers = [];
    if (own?.role === 'admin') {
      const { data: rows } = await supabase.from('user_profiles').select('id,full_name,role,access_code,is_active,permissions,qr_token,created_at').eq('role','driver').order('created_at',{ascending:false});
      adminDrivers = rows || [];
      setDrivers(adminDrivers);
    } else setDrivers([]);
    const { data: directory } = await supabase.rpc('list_active_trip_drivers');
    const fallbackDirectory = own?.role === 'driver' && own?.is_active
      ? [{ id: own.id, full_name: own.full_name }]
      : adminDrivers.filter(driver => driver.is_active).map(driver => ({ id: driver.id, full_name: driver.full_name }));
    setTripDrivers(directory?.length ? directory : fallbackDirectory);
    setProfileReady(true);
  };
  useEffect(() => { loadUsers(); }, [session]);
  useEffect(() => {
    if (profile?.role !== 'admin' || !drivers.length || !data.vehicles.length) return;
    const pending = drivers.filter(driver => {
      const vehicle = data.vehicles.find(item => item.id === driver.permissions?.assignedVehicleId);
      return vehicle && driver.permissions?.assignedVehicleLabel !== vehicleLabel(vehicle);
    });
    if (!pending.length) return;
    Promise.all(pending.map(driver => {
      const vehicle = data.vehicles.find(item => item.id === driver.permissions?.assignedVehicleId);
      return supabase.from('user_profiles').update({ permissions: { ...driver.permissions, assignedVehicleLabel: vehicleLabel(vehicle) } }).eq('id', driver.id);
    })).then(loadUsers);
  }, [profile?.role, drivers, data.vehicles]);
  const update = async (collection, record) => {
    if (collection === 'trips') {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { alert('Debes iniciar sesión para guardar el recorrido.'); return false; }
      // El GPS en vivo solo puede añadir puntos mientras el viaje siga abierto.
      // Nunca debe volver a escribir los campos de salida/llegada: de lo
      // contrario, un punto GPS que llegue unos milisegundos tarde podría
      // reabrir un recorrido que ya fue finalizado.
      if (record._routeTracking) {
        const { data: saved, error: routeError } = await supabase
          .from('trips')
          .update({ route_points: record.routePoints || [] })
          .eq('id', record.id)
          .is('end_km', null)
          .select('id,route_points,status,end_km')
          .maybeSingle();
        if (routeError) {
          console.warn('No se pudo guardar el punto GPS:', routeError.message);
          return false;
        }
        // Si no devuelve fila, la llegada se guardó antes que este punto GPS.
        // Es correcto: no hacemos nada para no reabrir el recorrido.
        if (!saved) return false;
        setData(previous => ({ ...previous, trips: previous.trips.map(trip => trip.id === saved.id ? { ...trip, routePoints: saved.route_points || [] } : trip) }));
        return true;
      }
      const isArrival = record.endKm !== null && record.endKm !== undefined && record.endKm !== '';
      if (isArrival && Number(record.endKm) <= Number(record.startKm)) {
        alert('El kilometraje final debe ser mayor al kilometraje de salida.');
        return false;
      }
      // El nombre visible del conductor nunca se envía a una columna UUID.
      // Para llegadas se conserva el ID que se registró al iniciar la salida.
      const tripDriverId = user.id;
      const tripDriverProfileId = record.driverProfileId || user.id;
      const payload = {
        id: record.id, vehicle_id: record.vehicleId, driver_id: tripDriverId, driver_profile_id: tripDriverProfileId,
        departure_at: `${record.departureDate}T${record.departureTime}`, return_at: isArrival ? `${record.returnDate}T${record.returnTime}` : null,
        origin: record.origin, destination: record.destination || null, start_km: Number(record.startKm), end_km: isArrival ? Number(record.endKm) : null,
        status: isArrival ? 'Finalizado' : 'En ruta', route_points: record.routePoints || [], notes: record.departureNotes || record.notes || null,
      };
      const exists = data.trips.some(trip => trip.id === record.id && trip._saved);
      const request = exists ? supabase.from('trips').update(payload).eq('id', record.id).select().single() : supabase.from('trips').insert(payload).select().single();
      const { data: saved, error: saveError } = await request;
      if (saveError) { alert(`No se pudo guardar el recorrido: ${saveError.message}`); return false; }
      if (isArrival && (saved.status !== 'Finalizado' || saved.end_km === null)) {
        alert('Supabase no confirmó el cierre del recorrido. Inténtalo nuevamente.');
        return false;
      }
      // Reflejamos la respuesta confirmada por Supabase, no solo el formulario.
      // Así la salida pendiente desaparece inmediatamente al guardar la llegada.
      const savedRecord = {
        ...record,
        vehicleId: saved.vehicle_id,
        driver: saved.driver_id,
        driverProfileId: saved.driver_profile_id,
        departureDate: saved.departure_at?.slice(0, 10),
        departureTime: saved.departure_at?.slice(11, 19),
        returnDate: saved.return_at?.slice(0, 10),
        returnTime: saved.return_at?.slice(11, 19),
        origin: saved.origin,
        destination: saved.destination,
        startKm: saved.start_km,
        endKm: saved.end_km,
        status: saved.status,
        routePoints: saved.route_points || [],
        notes: saved.notes,
        _saved: true,
      };
      setData(previous => ({ ...previous, trips: previous.trips.some(trip => trip.id === record.id) ? previous.trips.map(trip => trip.id === record.id ? savedRecord : trip) : [...previous.trips, savedRecord] }));
      const photoPath = isArrival ? record.endPhoto : record.startPhoto;
      const stage = isArrival ? 'return' : 'departure';
      if (photoPath?.startsWith('odometer/')) {
        const { error: evidenceError } = await supabase.from('evidence').insert({ trip_id: saved.id, vehicle_id: record.vehicleId, created_by: user.id, storage_path: photoPath, media_type: 'image', stage });
        if (evidenceError) console.warn('No se pudo enlazar la evidencia:', evidenceError.message);
      }
      return true;
    }
    if (collection === 'maintenance') {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { alert('Debes iniciar sesión para guardar el mantenimiento.'); return false; }
      const payload = {
        id: record.id,
        vehicle_id: record.vehicleId,
        created_by: user.id,
        service_type: record.type || 'Afinamiento general',
        service_date: record.date || today(),
        service_km: Number(record.serviceKm),
        next_date: record.nextDate || null,
        next_km: record.nextKm === '' || record.nextKm === undefined ? null : Number(record.nextKm),
        notes: record.notes || null,
      };
      const request = record._saved
        ? supabase.from('maintenance_records').update(payload).eq('id', record.id).select().single()
        : supabase.from('maintenance_records').insert(payload).select().single();
      const { data: saved, error: saveError } = await request;
      if (saveError) { alert(`No se pudo guardar el mantenimiento: ${saveError.message}`); return false; }
      const savedRecord = {
        id: saved.id, vehicleId: saved.vehicle_id, type: saved.service_type, date: saved.service_date,
        serviceKm: saved.service_km, nextDate: saved.next_date, nextKm: saved.next_km,
        notes: saved.notes, createdBy: saved.created_by, createdAt: saved.created_at, _saved: true,
      };
      setData(previous => ({ ...previous, maintenance: previous.maintenance.some(item => item.id === saved.id) ? previous.maintenance.map(item => item.id === saved.id ? savedRecord : item) : [...previous.maintenance, savedRecord] }));
      return true;
    }
    if (collection === 'fuels') {
      const { data: { user } } = await supabase.auth.getUser();
      if (!user) { alert('Debes iniciar sesión para enviar el comprobante.'); return false; }
      if (!record.vehicleId) { alert('No se pudo identificar el vehículo del comprobante.'); return false; }
      const recordId = record.id || id();
      let receiptPath = record.receiptPath || null;
      if (record.receiptFile) {
        let receiptFile;
        try {
          receiptFile = await prepareImageForUpload(record.receiptFile);
        } catch (error) {
          alert(`No se pudo preparar la foto del comprobante: ${error.message}`);
          return false;
        }
        const extension = (receiptFile.name?.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '') || 'jpg';
        receiptPath = `fuel/${user.id}/${recordId}/${crypto.randomUUID()}.${extension}`;
        const { error: uploadError } = await supabase.storage.from('vehicle-evidence').upload(receiptPath, receiptFile, {
          contentType: receiptFile.type || 'image/jpeg', upsert: false,
        });
        if (uploadError) { alert(`No se pudo guardar la foto del comprobante: ${uploadError.message}`); return false; }
      }
      const toNumberOrNull = value => value === '' || value === null || value === undefined || !Number.isFinite(Number(value)) ? null : Number(value);
      const payload = {
        id: recordId, vehicle_id: record.vehicleId, created_by: record.createdBy || user.id,
        registered_at: record.date ? `${record.date}T12:00:00` : undefined,
        provider: record.provider || null, amount: toNumberOrNull(record.cost), odometer_km: toNumberOrNull(record.km),
        fuel_product: record.product || null, gallons: toNumberOrNull(record.gallons ?? record.liters),
        review_status: record.reviewStatus || 'Pendiente de revisión', receipt_path: receiptPath,
        receipt_details: record.documentDetails || [],
      };
      const request = record._saved
        ? supabase.from('fuel_records').update(payload).eq('id', recordId).select()
        : supabase.from('fuel_records').insert(payload).select();
      let { data: savedRows, error: saveError } = await request;
      let saved = Array.isArray(savedRows) ? savedRows[0] : savedRows;
      // Los choferes pueden insertar sus registros manuales, pero la política
      // de revisión puede impedir actualizar el registro anterior. En ese caso
      // guardamos una nueva versión; el KPI toma solo la última versión.
      if (!saved && record._saved && record.provider === 'Excel proveedor') {
        const fallback = await supabase.from('fuel_records').insert({ ...payload, id: id() }).select();
        savedRows = fallback.data;
        saveError = fallback.error;
        saved = Array.isArray(savedRows) ? savedRows[0] : savedRows;
      }
      if (saveError) { alert(`No se pudo guardar el comprobante: ${saveError.message}`); return false; }
      if (!saved) { alert('No se pudo encontrar el registro para actualizar.'); return false; }
      const savedRecord = {
        id: saved.id, vehicleId: saved.vehicle_id, createdBy: saved.created_by, provider: saved.provider,
        product: saved.fuel_product, gallons: saved.gallons, cost: saved.amount, km: saved.odometer_km,
        reviewStatus: saved.review_status, receiptPath: saved.receipt_path, documentDetails: saved.receipt_details || [],
        date: saved.registered_at?.slice(0, 10) || today(), time: saved.registered_at?.slice(11, 19) || now(), _saved: true,
      };
      setData(previous => ({ ...previous, fuels: previous.fuels.some(item => item.id === saved.id)
        ? previous.fuels.map(item => item.id === saved.id ? savedRecord : item)
        : [savedRecord, ...previous.fuels] }));
      return true;
    }
    if (collection !== 'vehicles') {
      setData(previous => ({ ...previous, [collection]: previous[collection].some(x => x.id === record.id) ? previous[collection].map(x => x.id === record.id ? record : x) : [...previous[collection], { ...record, id: record.id || id() }] }));
      return true;
    }
    const vehicle = { plate: record.plate.trim().toUpperCase(), brand: record.brand || '', model: record.model || '', vehicle_type: record.vehicle_type || 'Carro', ownership: record.ownership, current_km: Number(record.km || 0), status: record.status || 'Disponible' };
    // select() devuelve una lista; usar single() generaba un error si Supabase no devolvía una fila.
    const request = record.id ? supabase.from('vehicles').update(vehicle).eq('id', record.id).select() : supabase.from('vehicles').insert(vehicle).select();
    const { data: savedRows, error: saveError } = await request;
    if (saveError) { alert(`No se pudo guardar el vehículo: ${saveError.message}`); return false; }
    const saved = savedRows?.[0];
    if (!saved) { alert('El vehículo no pudo confirmarse en Supabase. Verifica que hayas iniciado sesión como administrador.'); return false; }
    setData(previous => ({ ...previous, vehicles: previous.vehicles.some(item => item.id === saved.id) ? previous.vehicles.map(item => item.id === saved.id ? { ...saved, km: saved.current_km } : item) : [...previous.vehicles, { ...saved, km: saved.current_km }] }));
    return true;
  };
  const remove = async (collection, recordOrId) => {
    const recordId = typeof recordOrId === 'object' ? recordOrId.id : recordOrId;
    if (collection !== 'vehicles' && !confirm('¿Eliminar este registro?')) return;
    if (collection === 'vehicles') { const { error: deleteError } = await supabase.from('vehicles').delete().eq('id', recordId); if (deleteError) return alert(`No se pudo eliminar el vehículo: ${deleteError.message}`); }
    if (collection === 'maintenance') { const { error: deleteError } = await supabase.from('maintenance_records').delete().eq('id', recordId); if (deleteError) return alert(`No se pudo eliminar el mantenimiento: ${deleteError.message}`); }
    if (collection === 'fuels') { const { error: deleteError } = await supabase.from('fuel_records').delete().eq('id', recordId); if (deleteError) return alert(`No se pudo eliminar el comprobante: ${deleteError.message}`); }
    setData(previous => ({ ...previous, [collection]: previous[collection].filter(x => x.id !== recordId) }));
  };
  const tripsKm = data.trips.reduce((total, trip) => total + (trip.endKm ? Math.max(0, Number(trip.endKm) - Number(trip.startKm)) : 0), 0);
  const adminNav=[['dashboard','▦','Inicio'],['trips','↗','Recorridos'],['kpi','◉','Rendimiento Km/Gl · KPI'],['vehicles','▣','Vehículos'],['users','◉','Usuarios']];
  const driverPermissions={departure:false,arrival:false,trips:false,fuel:false,kpi:false,...(profile?.permissions||{})};
  const driverNav=[['dashboard','▦','Inicio'],...(driverPermissions.trips?[['trips','↗','Mis recorridos']]:[]),...(driverPermissions.kpi?[['kpi','◉','Rendimiento Km/Gl · KPI']]:[])];
  const nav = profile?.role === 'admin' && !driverPreview ? adminNav : driverNav;
  const title = { dashboard:'Inicio',trips:'Historial de recorridos',fuel:'Control de combustible',kpi:'Rendimiento Km/Gl · KPI',expenses:'Gastos y reparaciones',vehicles:'Vehículos',users:'Usuarios y accesos' }[view];
  const logout = async () => {
    if (isNativeAndroidLocation()) await stopNativeLocationTracking().catch(() => {});
    await supabase.auth.signOut();
  };
  const saveKpiGallons = async (row, gallons) => {
    const manualRecord = data.fuels.find(record => record.provider === 'Excel proveedor' && monthKey(record.date) === row.month && String(record.vehicleId) === String(row.vehicleId));
    const saved = await update('fuels', {
      ...(manualRecord || {}),
      id: manualRecord?.id || id(),
      _saved: Boolean(manualRecord),
      vehicleId: row.vehicleId,
      date: manualRecord?.date || `${row.month}-01`,
      provider: 'Excel proveedor',
      gallons,
      reviewStatus: 'Datos detectados',
    });
    if (saved) setSuccessMessage('Galones mensuales guardados correctamente.');
    return saved;
  };
  const importFuelExcel = async file => {
    if (!file) return false;
    try {
      const workbook = XLSX.read(await file.arrayBuffer(), { type: 'array', cellDates: true });
      const sheet = workbook.Sheets[workbook.SheetNames[0]];
      const matrix = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: null, raw: true });
      const headerIndex = matrix.findIndex(row => row.some(cell => /^(placa|volumen|fecha|galones?)$/i.test(String(cell || '').trim())) && row.some(cell => /volumen|galones?/i.test(String(cell || ''))));
      if (headerIndex < 0) throw new Error('No encontré las columnas Placa, Fecha y Volumen en el Excel.');
      const headers = matrix[headerIndex].map(cell => String(cell || '').trim().toLocaleLowerCase('es-PE'));
      const column = expression => headers.findIndex(header => expression.test(header));
      const plateIndex = column(/placa|matricula|matrícula/);
      const dateIndex = column(/^fecha|fecha de/);
      const timeIndex = column(/^hora/);
      const volumeIndex = column(/volumen|galones?|cantidad|gln/);
      const driverIndex = column(/conductor|chofer|usuario/);
      if ([plateIndex, dateIndex, volumeIndex].some(index => index < 0)) throw new Error('El Excel no contiene placa, fecha y volumen de combustible.');
      const normalizePlate = value => String(value || '').replace(/[^a-z0-9]/gi, '').toUpperCase();
      const parseDate = value => {
        if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString().slice(0, 10);
        if (typeof value === 'number') {
          const parsed = XLSX.SSF.parse_date_code(value);
          if (parsed?.y && parsed?.m && parsed?.d) return `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
        }
        const text = String(value || '').trim();
        const match = text.match(/^(\d{1,2})[\/-](\d{1,2})[\/-](\d{2,4})/);
        if (match) return `${match[3].length === 2 ? `20${match[3]}` : match[3]}-${String(match[2]).padStart(2, '0')}-${String(match[1]).padStart(2, '0')}`;
        const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
        return iso ? iso[0] : '';
      };
      const parseNumber = value => {
        if (typeof value === 'number') return value;
        const text = String(value || '').replace(/\s/g, '').replace(/\.(?=\d{3}(?:\D|$))/g, '').replace(',', '.');
        return Number(text);
      };
      const weekOfMonth = value => Math.min(5, Math.floor((Number(value.slice(8, 10)) - 1) / 7) + 1);
      const vehiclesByPlate = new Map(data.vehicles.map(vehicle => [normalizePlate(vehicle.plate), vehicle]));
      const groups = new Map();
      let skipped = 0;
      matrix.slice(headerIndex + 1).forEach(row => {
        const dateValue = parseDate(row[dateIndex]);
        const plate = normalizePlate(row[plateIndex]);
        const gallons = parseNumber(row[volumeIndex]);
        const vehicle = vehiclesByPlate.get(plate);
        if (!dateValue || !plate || !(gallons > 0) || !vehicle) { skipped += 1; return; }
        const key = `${vehicle.id}|${dateValue.slice(0, 7)}|${weekOfMonth(dateValue)}`;
        const current = groups.get(key) || { vehicleId: vehicle.id, date: dateValue, gallons: 0, cost: 0, rows: 0, driver: driverIndex >= 0 ? String(row[driverIndex] || '') : '' };
        current.gallons += gallons;
        current.cost += Math.max(0, parseNumber(row[headers.findIndex(header => /total|importe|monto/.test(header))]));
        current.rows += 1;
        groups.set(key, current);
      });
      if (!groups.size) throw new Error('No encontré consumos válidos vinculables a las placas del sistema.');
      const imported = [];
      for (const group of groups.values()) {
        const existing = data.fuels.find(record => record.provider === 'Excel proveedor' && record.vehicleId === group.vehicleId && record.date === group.date && record.documentDetails?.some(item => item.key === 'importSource' && item.value === file.name));
        const saved = await update('fuels', {
          ...(existing || {}), id: existing?.id || id(), _saved: Boolean(existing), vehicleId: group.vehicleId,
          date: group.date, provider: 'Excel proveedor', gallons: Number(group.gallons.toFixed(3)), cost: Number(group.cost.toFixed(2)),
          reviewStatus: 'Datos detectados', documentDetails: [{ key: 'importSource', label: 'Origen', value: file.name }, { key: 'importRows', label: 'Filas agrupadas', value: String(group.rows) }],
        });
        if (saved) imported.push(saved);
      }
      if (imported.length) setSuccessMessage(`Excel importado: ${imported.length} consumos agrupados. ${skipped ? `${skipped} filas no se pudieron vincular.` : ''}`);
      return Boolean(imported.length);
    } catch (error) {
      alert(`No se pudo importar el Excel: ${error.message}`);
      return false;
    }
  };
  const deleteImportedFuelExcel = async () => {
    const importedRecords = data.fuels.filter(record => record.provider === 'Excel proveedor' && record.documentDetails?.some(item => item.key === 'importSource'));
    if (!importedRecords.length) return alert('No hay datos importados desde un Excel del grifo para eliminar.');
    if (!confirm(`Se eliminarán ${importedRecords.length} registros importados desde Excel. Los recorridos no se modificarán. ¿Deseas continuar?`)) return false;
    const ids = importedRecords.map(record => record.id);
    const { error } = await supabase.from('fuel_records').delete().in('id', ids);
    if (error) { alert(`No se pudieron eliminar los datos importados: ${error.message}`); return false; }
    setData(previous => ({ ...previous, fuels: previous.fuels.filter(record => !ids.includes(record.id)) }));
    setSuccessMessage('Datos importados del Excel eliminados. Ya puedes importar otro archivo.');
    return true;
  };

  if (showSplash) return <SplashScreen/>;
  if (!authReady) return <section className="login-screen"><div className="login-card"><p>Conectando con FTP - ODOMETRO…</p></div></section>;
  if (!session) return <Login error={error} webAppInstalled={webAppInstalled} onInstall={installWebApp} onLogin={async (email, password) => { setError(''); const { error } = await supabase.auth.signInWithPassword({ email, password }); if (error) setError(error.message); }} onDriverLogin={async (accessCode, pin) => { setError(''); try { const response=await fetch('https://idwyvmhfyfsklykxmcdm.supabase.co/functions/v1/driver-login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({accessCode,pin})}); const result=await response.json().catch(()=>({})); if(!response.ok||result?.error) return setError(result?.error||'No se pudo iniciar sesión.'); const {error: sessionError}=await supabase.auth.setSession(result.session); if(sessionError)setError(sessionError.message); } catch { setError('No se pudo conectar con el acceso de chofer.'); } }} onRegister={async (name, email, password) => { setError(''); const { data: result, error } = await supabase.auth.signUp({ email, password, options: { data: { full_name: name } } }); if (error) setError(error.message); else if (!result.session) setError('Revisa tu correo para confirmar la cuenta y luego ingresa.'); }} />;
  return <>
    <DriverVehicleAssignment profile={profile} driverPreview={driverPreview} modal={modal}/>
    <KilometerInputGuard />
    <aside className="sidebar"><div className="company-name">FRUTOS TROPICALES<br/><span>EXPORT. PERÚ</span></div><div className="brand"><span className="brand-mark">F</span><span>FTP - ODOMETRO</span></div><nav>{nav.map(([key, icon, label]) => <button key={key} className={`nav-link ${view === key ? 'active' : ''}`} onClick={() => { setView(key); setModal(null); }}>{icon}<span>{label}</span></button>)}</nav><div className="sidebar-note">{session.user.email}<br/><small>{driverPreview?'Vista de chofer · Administración conservada':'Sesión segura · Administrador'}</small>{profile?.role==='admin'&&<button className="sidebar-preview" onClick={()=>{setDriverPreview(value=>!value);setView('dashboard');setModal(null);}}>{driverPreview?'↩ Volver a administrador':'◉ Vista de chofer'}</button>}<button className="sidebar-logout" onClick={logout}>↪ Salir</button></div></aside>
    <main className={modal ? 'modal-open' : ''}>{error && <p className="sync-error">{error}</p>}<header><div><p className="eyebrow">FRUTOS TROPICALES EXPORT. PERÚ · CONTROL VEHICULAR</p><h1>{title}</h1></div><div className="header-actions"><PwaInstallButton installed={webAppInstalled} onInstall={installWebApp}/><button className="mobile-logout" onClick={logout}>↪ Cerrar sesión</button></div></header>
      {view === 'dashboard' && <Dashboard data={data} profile={profile} driverPreview={driverPreview} km={tripsKm} permissions={profile?.role === 'driver' && !driverPreview ? driverPermissions : {departure:true,arrival:true}} assignmentReady={profileReady && vehiclesReady} driverName={profile?.role === 'driver' ? profile.full_name : ''} onGo={setView} onDeparture={() => setModal({type:'quickDeparture'})} onReturn={() => setModal({type:'quickReturn'})} onTripUpdate={record => update('trips',record)} tripForm={modal?.type === 'quickDeparture' ? <DepartureGpsRequired data={data} drivers={tripDrivers} driverName={profile?.role === 'driver' ? profile.full_name : ''} driverId={profile?.role === 'driver' && !driverPreview ? profile.id : ''} assignedVehicleId={profile?.role === 'driver' && !driverPreview ? profile.permissions?.assignedVehicleId : ''} assignedVehicleLabel={profile?.role === 'driver' && !driverPreview ? profile.permissions?.assignedVehicleLabel : ''} onClose={() => setModal(null)} onSave={async record => { const saved={...record,...(window.departureEvidence||{}),departureTime:now()}; const registered=await update('trips',saved); if(registered){setModal(null);setSuccessMessage('Salida registrada correctamente.');} return registered; }} /> : modal?.type === 'quickReturn' ? <ArrivalSimple data={data} driverName={profile?.role === 'driver' && !driverPreview ? profile.full_name : ''} driverId={profile?.role === 'driver' && !driverPreview ? profile.id : ''} onClose={() => setModal(null)} onSave={async record => { const registered=await update('trips',{...record,returnTime:now()}); if(registered){setModal(null);setSuccessMessage('Llegada registrada correctamente.');} return registered; }} /> : null} />}
      {view === 'trips' && <List title="Historial de recorridos" text="Consulta, filtra y edita las salidas y llegadas registradas." hideAdd><Trips data={data} drivers={tripHistoryDrivers} profile={profile} onEdit={record => setModal({type:'trip',record})} onDelete={record => remove('trips',record.id)} /></List>}
      {view === 'kpi' && ((profile?.role === 'admin' && !driverPreview) || (profile?.role === 'driver' && driverPermissions.kpi)) && <FuelKpi data={data} drivers={drivers} onSaveGallons={saveKpiGallons} onImportExcel={importFuelExcel} onDeleteImportedExcel={deleteImportedFuelExcel} />}
      {view === 'vehicles' && <List title="Vehículos" text="Administra placa, odómetro y estado." onAdd={() => setModal({type:'vehicle'})}><Vehicles data={data} onEdit={record => setModal({type:'vehicle',record})} onDelete={record => remove('vehicles',record)} /></List>}
      {view === 'users' && <UsersPage drivers={drivers} vehicles={data.vehicles} onChanged={loadUsers}/>}
    </main>
    {modal?.type === 'vehicle' && <VehicleModal record={modal.record} onClose={() => setModal(null)} onSave={async record => { if (await update('vehicles', record)) setModal(null); }} />}
    {modal?.type === 'fuel' && <FuelModalReceipt record={modal.record} data={data} assignedVehicleId={profile?.role === 'driver' && !driverPreview ? profile.permissions?.assignedVehicleId : ''} isAdmin={profile?.role === 'admin' && !driverPreview} onClose={() => setModal(null)} onSave={async record => { const saved = await update('fuels', record); if (saved) { setModal(null); setSuccessMessage('Comprobante enviado correctamente.'); } return saved; }} />}
    {modal && !['quickDeparture','quickReturn','maintenance','vehicle','fuel'].includes(modal.type) && <RecordModal type={modal.type} record={modal.record} data={data} onClose={() => setModal(null)} onSave={(collection, record) => { update(collection,record); setModal(null); }} />}
    {successMessage && <dialog open className="success-dialog" aria-label="Registro confirmado"><div className="success-dialog-content"><span className="success-check" aria-hidden="true">✓</span><h2>Registro confirmado</h2><p>{successMessage}</p><button type="button" className="primary" onClick={() => setSuccessMessage('')}>Entendido</button></div></dialog>}
  </>;
}

function SplashScreen() { return <section className="splash-screen" aria-label="Bienvenida a FTP - ODOMETRO"><span className="splash-ftp" aria-hidden="true">FTP</span><div className="splash-orbit orbit-one"/><div className="splash-orbit orbit-two"/><div className="splash-logo"><span className="splash-leaf"/><span className="splash-mango">●</span></div><p className="splash-company">FRUTOS TROPICALES</p><h1>FTP - ODOMETRO</h1><p className="splash-subtitle">Control vehicular inteligente</p><span className="splash-loader"><i/></span></section>; }

function PwaInstallButton({ installed, onInstall }) {
  if (installed) return null;
  return <button type="button" className="secondary pwa-install-button" onClick={onInstall}>▣ Instalar aplicación</button>;
}

function Login({ onLogin, onDriverLogin, error, webAppInstalled, onInstall }) {
  const adminAccess = new URLSearchParams(window.location.search).get('admin') === '1';
  const [driverMode] = useState(() => !adminAccess);
  const [rememberDriver, setRememberDriver] = useState(() => localStorage.getItem('rutacontrol_remember_driver') === 'true');
  const submit = event => {
    event.preventDefault();
    const values = event.target;
    if(driverMode) {
      const accessCode = values.accessCode.value.trim().toUpperCase();
      if (rememberDriver) localStorage.setItem('rutacontrol_driver_code', accessCode);
      else localStorage.removeItem('rutacontrol_driver_code');
      localStorage.setItem('rutacontrol_remember_driver', String(rememberDriver));
      return onDriverLogin(accessCode, values.pin.value);
    }
    return onLogin(values.email.value, values.password.value);
  };
  const savedDriverCode = localStorage.getItem('rutacontrol_driver_code') || '';
  return <section className="login-screen"><form className="login-card" onSubmit={submit}><div className="login-fruit">●</div><p className="eyebrow">FRUTOS TROPICALES EXPORT. PERÚ</p><h1>{driverMode?'Acceso de conductor':'Acceso administrativo'}</h1><p>{driverMode?'Ingresa el código y la clave entregados por el administrador.':'Ingresa con tu correo y contraseña de administrador.'}</p>{driverMode?<><label>Código de acceso</label><input name="accessCode" required autoFocus defaultValue={savedDriverCode} placeholder="Ejemplo: RGARCIA" pattern="[A-Za-z0-9_-]{4,20}"/><label>Clave (DNI de 8 números)</label><input name="pin" required type="password" inputMode="numeric" pattern="\d{8}|\d{6}" maxLength="8" placeholder="••••••••" title="Ingresa tu DNI de 8 números"/><label className="remember-driver"><input type="checkbox" checked={rememberDriver} onChange={event=>setRememberDriver(event.target.checked)}/> Recordar mi código en este equipo</label></>:<><label>Correo electrónico</label><input name="email" type="email" required autoFocus placeholder="correo@empresa.com"/><label>Contraseña</label><input name="password" type="password" required minLength="6" placeholder="Mínimo 6 caracteres"/></>}<p className="login-error">{error}</p><button className="primary">{driverMode?'Ingresar como conductor':'Ingresar como administrador'}</button><PwaInstallButton installed={webAppInstalled} onInstall={onInstall}/>{!driverMode&&<button type="button" className="secondary" onClick={()=>window.location.assign(window.location.pathname)}>Volver al acceso de conductor</button>}<small>Acceso protegido por Supabase.</small></form></section>;
}
function Dashboard({ data, profile, driverPreview, permissions, assignmentReady, onDeparture, onReturn, onTripUpdate, tripForm }) { return <>{(permissions.departure||permissions.arrival)&&<MangoQuickActions permissions={permissions} ready={assignmentReady} onDeparture={onDeparture} onReturn={onReturn}/>} {assignmentReady ? tripForm : null}<GpsLocationCard data={data} profile={profile} driverPreview={driverPreview} onUpdate={onTripUpdate}/></>; }

// El mapa superior es ahora el único mapa del inicio. Reutiliza el mismo
// seguimiento que publica y recibe las ubicaciones del recorrido, evitando
// dos mapas con posiciones distintas para el mismo vehículo.
function GpsLocationCard({ data, profile, driverPreview, onUpdate }) {
  // El administrador ve toda la flota en ruta; el chofer (y la vista de chofer) solo su recorrido.
  if (profile?.role === 'admin' && !driverPreview) return <FleetMap data={data} />;
  return <RouteMap data={data} profile={profile} driverPreview={driverPreview} onUpdate={onUpdate} gpsPresentation />;
}

// Mapa de flota del administrador: un marcador por cada vehículo en ruta,
// actualizado por Realtime con una consulta de respaldo cada 5 s.
function FleetMap({ data }) {
  const openTrips = data.trips.filter(isTripOpen);
  const tripIds = openTrips.map(trip => trip.id).sort().join(',');
  const mapNode = useRef(null);
  const map = useRef(null);
  const markers = useRef(new Map());
  const manualMapView = useRef(false);
  const automaticMapMove = useRef(false);
  const fittedIds = useRef('');
  const [livePoints, setLivePoints] = useState({});
  const [, setClock] = useState(0);

  const acceptRow = row => {
    if (!row?.trip_id) return;
    setLivePoints(previous => {
      const point = gpsPointFromLiveRow(row);
      if (!point) return previous;
      const current = previous[row.trip_id];
      if (current && Number(current.timestamp) >= Number(point.timestamp)) return previous;
      return { ...previous, [row.trip_id]: point };
    });
  };

  useEffect(() => {
    if (!mapNode.current || map.current) return;
    map.current = L.map(mapNode.current, { zoomControl: false, attributionControl: false }).setView([-5.1945, -80.6328], 11);
    const markManualView = () => { if (!automaticMapMove.current) manualMapView.current = true; };
    const refreshMapSize = () => map.current?.invalidateSize({ pan: false });
    map.current.on('dragstart', markManualView);
    map.current.on('zoomstart', markManualView);
    L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { maxNativeZoom: 19, maxZoom: 20 }).on('load', refreshMapSize).addTo(map.current);
    L.control.zoom({ position: 'bottomright' }).addTo(map.current);
    L.control.attribution({ position: 'bottomleft', prefix: '© OpenStreetMap' }).addTo(map.current);
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(refreshMapSize) : null;
    resizeObserver?.observe(mapNode.current);
    const timers = [80, 250, 600].map(delay => window.setTimeout(refreshMapSize, delay));
    return () => {
      resizeObserver?.disconnect();
      timers.forEach(timer => window.clearTimeout(timer));
      markers.current.forEach(marker => marker.remove());
      markers.current.clear();
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    if (!tripIds) return;
    let mounted = true;
    const ids = tripIds.split(',');
    const loadLatest = async () => {
      const { data: rows, error: liveError } = await supabase
        .from('trip_live_locations')
        .select('trip_id,latitude,longitude,accuracy,speed,heading,captured_at,updated_at')
        .in('trip_id', ids);
      if (!liveError && mounted) (rows || []).forEach(acceptRow);
    };
    loadLatest();
    const channel = supabase
      .channel(`fleet-live-${ids.length}-${ids[0]}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trip_live_locations' }, payload => { if (mounted && ids.includes(payload.new?.trip_id)) acceptRow(payload.new); })
      .subscribe();
    const fallback = window.setInterval(loadLatest, 5000);
    return () => { mounted = false; window.clearInterval(fallback); supabase.removeChannel(channel); };
  }, [tripIds]);

  useEffect(() => {
    const timer = window.setInterval(() => setClock(value => value + 1), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const positionOf = trip => livePoints[trip.id] || trip.routePoints?.at(-1) || null;

  const fitAll = () => {
    const points = openTrips.map(positionOf).filter(Boolean).map(point => [Number(point.lat), Number(point.lng)]);
    if (!map.current || !points.length) return;
    // El mapa puede medir 0 px al montarse: recalcula su tamaño antes de encuadrar.
    map.current.invalidateSize({ pan: false });
    manualMapView.current = false;
    automaticMapMove.current = true;
    if (points.length === 1) map.current.setView(points[0], 16, { animate: true });
    else map.current.fitBounds(points, { paddingTopLeft: [50, 70], paddingBottomRight: [50, 40], maxZoom: 16, animate: true });
    window.setTimeout(() => { automaticMapMove.current = false; }, 900);
  };

  const focusTrip = trip => {
    const point = positionOf(trip);
    if (!point || !map.current) return;
    manualMapView.current = true;
    map.current.flyTo([Number(point.lat), Number(point.lng)], 17, { animate: true, duration: .6 });
    markers.current.get(trip.id)?.openTooltip();
  };

  useEffect(() => {
    if (!map.current) return;
    const visible = new Set();
    openTrips.forEach(trip => {
      const point = positionOf(trip);
      if (!point) return;
      visible.add(trip.id);
      const vehicle = data.vehicles.find(item => item.id === trip.vehicleId);
      const symbol = String(vehicle?.vehicle_type || '').toLowerCase().includes('moto') ? '🏍️' : '🚗';
      const stale = !isGpsPointFresh(point);
      const icon = L.divIcon({ className: 'moving-vehicle-icon', html: `<span class="vehicle-map-pin${stale ? ' stale' : ''}" title="${vehicleName(data, trip.vehicleId)}"><i>${symbol}</i></span>`, iconSize: [48, 48], iconAnchor: [24, 24] });
      const position = [Number(point.lat), Number(point.lng)];
      const existing = markers.current.get(trip.id);
      if (existing) { existing.setLatLng(position); existing.setIcon(icon); }
      else markers.current.set(trip.id, L.marker(position, { icon }).bindTooltip(vehicleName(data, trip.vehicleId), { permanent: true, direction: 'top', offset: [0, -26], className: 'fleet-plate-label' }).addTo(map.current));
    });
    markers.current.forEach((marker, id) => { if (!visible.has(id)) { marker.remove(); markers.current.delete(id); } });
    const idsWithPosition = [...visible].sort().join(',');
    if (idsWithPosition && idsWithPosition !== fittedIds.current && !manualMapView.current) {
      fittedIds.current = idsWithPosition;
      fitAll();
      window.setTimeout(() => { if (!manualMapView.current) fitAll(); }, 400);
    }
  }, [livePoints, tripIds, data.trips, data.vehicles]);

  const secondsAgo = point => Math.max(0, Math.round((Date.now() - Number(point?.timestamp || Date.parse(point?.at || ''))) / 1000));
  const ageText = point => {
    if (!point) return 'Sin señal GPS todavía';
    const seconds = secondsAgo(point);
    if (!Number.isFinite(seconds)) return 'Sin señal GPS todavía';
    if (seconds < 60) return `Hace ${seconds} s`;
    if (seconds < 3600) return `Hace ${Math.floor(seconds / 60)} min`;
    return `Hace ${Math.floor(seconds / 3600)} h`;
  };

  return <section className={`route-section route-navigation gps-location-card gps-live-map-card fleet-map ${openTrips.length ? 'has-active-trip' : 'no-active-trip'}`}>
    <div className="section-head route-section-title gps-location-head">
      <div><p className="eyebrow">SEGUIMIENTO DE FLOTA</p><h2>⌖ Vehículos en ruta</h2><p>{openTrips.length ? `${openTrips.length} ${openTrips.length === 1 ? 'vehículo en ruta' : 'vehículos en ruta'} · se actualiza en tiempo real.` : 'No hay vehículos en ruta en este momento.'}</p></div>
      <div className="gps-map-actions">{openTrips.length > 0 && <span className="tracking-badge">● {openTrips.filter(trip => { const point = positionOf(trip); return point && isGpsPointFresh(point); }).length} de {openTrips.length} en vivo</span>}<button type="button" className="gps-refresh-button" onClick={fitAll}>⤢ Ver todos</button></div>
    </div>
    <div className="route-map-shell gps-location-map"><div ref={mapNode} className="route-map" aria-label="Mapa de vehículos en ruta" /></div>
    {openTrips.length > 0 && <ul className="fleet-list">{openTrips.map(trip => {
      const point = positionOf(trip);
      const fresh = point && isGpsPointFresh(point);
      const mapsUrl = googleMapsLocationUrl(point);
      return <li key={trip.id} className={`fleet-item ${fresh ? 'live' : 'stale'}`}>
        <button type="button" className="fleet-focus" onClick={() => focusTrip(trip)} disabled={!point}>
          <span className="fleet-dot" aria-hidden="true" />
          <span className="fleet-text"><b>{vehicleName(data, trip.vehicleId)}</b><small>{fresh ? `En vivo · ${ageText(point)}` : ageText(point)}{point?.accuracy ? ` · ±${point.accuracy} m` : ''}</small></span>
        </button>
        {mapsUrl && <a href={mapsUrl} target="_blank" rel="noreferrer">Maps ↗</a>}
      </li>;
    })}</ul>}
    {!openTrips.length && <p className="route-note">Cuando un chofer registre una salida, su vehículo aparecerá aquí.</p>}
  </section>;
}

function MaintenanceAlerts({data, profile, driverPreview, onGo}) {
  const alerts = useMemo(() => {
    const assignedVehicleId = profile?.role === 'driver' && !driverPreview ? profile?.permissions?.assignedVehicleId : '';
    const latestByVehicle = new Map();
    for (const maintenance of data.maintenance || []) {
      if (!maintenance.vehicleId) continue;
      const previous = latestByVehicle.get(maintenance.vehicleId);
      if (!previous || String(maintenance.date || '') > String(previous.date || '')) latestByVehicle.set(maintenance.vehicleId, maintenance);
    }
    const alertsForDashboard = [];
    for (const [vehicleId, maintenance] of latestByVehicle) {
      if (assignedVehicleId && String(assignedVehicleId) !== String(vehicleId)) continue;
      const vehicle = data.vehicles.find(item => String(item.id) === String(vehicleId));
      if (!vehicle) continue;
      const nextKm = Number(maintenance.nextKm);
      const kmNow = Number(currentKm(data, vehicle) || 0);
      const kmRemaining = Number.isFinite(nextKm) && nextKm > 0 ? nextKm - kmNow : null;
      // La programación de mantenimiento de la flota se controla por odómetro.
      // La fecha se conserva como referencia en el registro, pero no genera alertas.
      const due = kmRemaining !== null && kmRemaining <= 0;
      const soon = !due && kmRemaining !== null && kmRemaining <= 500;
      if (due || soon) alertsForDashboard.push({vehicle, maintenance, kmNow, kmRemaining, due});
    }
    return alertsForDashboard.sort((left, right) => Number(right.due) - Number(left.due));
  }, [data, driverPreview, profile?.permissions?.assignedVehicleId, profile?.role]);

  if (!alerts.length) return null;
  const kmText = value => Number(value).toLocaleString('es-PE', {maximumFractionDigits: 1});
  return <section className="panel maintenance-alerts"><div className="section-head"><div><p className="eyebrow">MANTENIMIENTO</p><h2>Alertas de mantenimiento</h2><p>Se activan únicamente por el próximo kilometraje programado.</p></div><button className="text-button" onClick={() => onGo('maintenance')}>Ver mantenimiento</button></div><div className="maintenance-alert-list">{alerts.map(alert => { const detail=alert.kmRemaining <= 0 ? `Kilometraje alcanzado: ${kmText(alert.kmNow)} km de ${kmText(alert.maintenance.nextKm)} km` : `Faltan ${kmText(alert.kmRemaining)} km: ${kmText(alert.kmNow)} de ${kmText(alert.maintenance.nextKm)} km`; return <article key={alert.vehicle.id} className={`maintenance-alert ${alert.due ? 'due' : 'soon'}`}><span className="maintenance-alert-icon">{alert.due ? '!' : '◷'}</span><div><b>{vehicleFullLabel(alert.vehicle)}</b><p>{alert.due ? 'Mantenimiento pendiente.' : 'Mantenimiento próximo.'} {detail}</p></div></article>; })}</div></section>;
}
function MangoQuickActions({permissions,ready,onDeparture,onReturn}) { return <section className="mango-actions"><div><p className="eyebrow">ACCESO RÁPIDO</p><h2>¿El vehículo sale o llega?</h2><p>{ready?'Registra el movimiento con un toque.':'Cargando tu conductor y vehículo asignado…'}</p></div><div className="mango-buttons">{permissions.departure&&<button className="mango-button departure" disabled={!ready} onClick={onDeparture}><i className="mango-fruit"/><span>Registrar<br/><b>Salida</b></span></button>}{permissions.arrival&&<button className="mango-button arrival" disabled={!ready} onClick={onReturn}><i className="mango-fruit"/><span>Registrar<br/><b>Llegada</b></span></button>}</div></section>; }
function RouteMap({ data, profile, driverPreview, onUpdate, gpsPresentation = false }) {
  const active = data.trips.find(isTripOpen);
  // El usuario que abrió el viaje es responsable de transmitir el GPS, aunque
  // haya seleccionado a otro conductor como responsable visible del recorrido.
  const isTripDriver = Boolean(profile?.role === 'driver' && !driverPreview && String(active?.driver || '') === String(profile?.id || ''));
  const nativeGps = isNativeAndroidLocation();
  const mapNode = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const watcher = useRef(null);
  const browserPoller = useRef(null);
  const nativeListener = useRef(null);
  const record = useRef(active);
  const livePointRef = useRef(null);
  const manualMapView = useRef(false);
  const automaticMapMove = useRef(false);
  const markerAnimation = useRef(null);
  const saveInFlight = useRef(false);
  const pendingRouteSave = useRef(null);
  const liveSaveInFlight = useRef(false);
  const pendingLiveSave = useRef(null);
  const lastRoutePersistAt = useRef(0);
  const [tracking, setTracking] = useState(false);
  const [resumeCycle, setResumeCycle] = useState(0);
  const [livePoint, setLivePoint] = useState(null);
  const [message, setMessage] = useState(active ? 'GPS activándose para seguir el vehículo.' : 'No hay un vehículo en ruta. Registra una salida primero.');

  const showLivePoint = point => {
    if (!point) return;
    const current = livePointRef.current || record.current?.routePoints?.at(-1);
    const currentTimestamp = Number(current?.timestamp || Date.parse(current?.at || ''));
    const nextTimestamp = Number(point.timestamp || Date.parse(point.at || ''));
    if (Number.isFinite(currentTimestamp) && Number.isFinite(nextTimestamp) && nextTimestamp < currentTimestamp) return;
    livePointRef.current = point;
    setLivePoint(point);
  };

  useEffect(() => {
    if (!active) {
      record.current = null;
      return;
    }
    const current = record.current;
    // Una respuesta más antigua nunca reemplaza puntos que el teléfono todavía
    // tiene pendientes de guardar.
    if (!current || current.id !== active.id || (active.routePoints?.length || 0) >= (current.routePoints?.length || 0)) record.current = active;
  }, [active]);

  useEffect(() => {
    manualMapView.current = false;
    livePointRef.current = null;
    setLivePoint(null);
    pendingRouteSave.current = null;
    pendingLiveSave.current = null;
    lastRoutePersistAt.current = 0;
  }, [active?.id]);

  useEffect(() => {
    const restartGpsWhenReturning = () => {
      if (document.visibilityState !== 'visible') return;
      setResumeCycle(previous => previous + 1);
    };
    document.addEventListener('visibilitychange', restartGpsWhenReturning);
    window.addEventListener('focus', restartGpsWhenReturning);
    return () => {
      document.removeEventListener('visibilitychange', restartGpsWhenReturning);
      window.removeEventListener('focus', restartGpsWhenReturning);
    };
  }, []);

  useEffect(() => {
    if (!mapNode.current || map.current) return;
    map.current = L.map(mapNode.current, { zoomControl: false, attributionControl: false }).setView([-5.1945, -80.6328], 11);
    const markManualView = () => { if (!automaticMapMove.current) manualMapView.current = true; };
    const refreshMapSize = () => map.current?.invalidateSize({ pan: false });
    map.current.on('dragstart', markManualView);
    map.current.on('zoomstart', markManualView);
    const tiles = L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap contributors', maxNativeZoom: 19, maxZoom: 20 });
    tiles.on('load', refreshMapSize).addTo(map.current);
    L.control.zoom({ position: 'bottomright' }).addTo(map.current);
    L.control.attribution({ position: 'bottomleft', prefix: '© OpenStreetMap' }).addTo(map.current);
    const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(refreshMapSize) : null;
    resizeObserver?.observe(mapNode.current);
    window.addEventListener('resize', refreshMapSize);
    window.addEventListener('orientationchange', refreshMapSize);
    document.addEventListener('visibilitychange', refreshMapSize);
    const refreshFrame = requestAnimationFrame(refreshMapSize);
    const refreshTimers = [80, 250, 600].map(delay => window.setTimeout(refreshMapSize, delay));
    return () => {
      map.current?.off('dragstart', markManualView);
      map.current?.off('zoomstart', markManualView);
      tiles.off('load', refreshMapSize);
      resizeObserver?.disconnect();
      window.removeEventListener('resize', refreshMapSize);
      window.removeEventListener('orientationchange', refreshMapSize);
      document.removeEventListener('visibilitychange', refreshMapSize);
      cancelAnimationFrame(refreshFrame);
      refreshTimers.forEach(timer => window.clearTimeout(timer));
      map.current?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const storedLast = (active?.routePoints || []).at(-1);
    // Al confirmar una llegada el viaje deja de estar activo. Ignora cualquier
    // punto vivo que haya quedado en el render anterior para que el mapa pueda
    // retirar el marcador sin intentar leer una ruta ya finalizada.
    const latest = active ? (livePoint || storedLast) : null;
    if (!map.current) return;
    if (!latest) {
      if (marker.current) { marker.current.remove(); marker.current = null; }
      return;
    }
    const last = [latest.lat, latest.lng];
    const vehicle = data.vehicles.find(item => item.id === active.vehicleId);
    const symbol = String(vehicle?.vehicle_type || '').toLowerCase().includes('moto') ? '🏍️' : '🚗';
    const icon = L.divIcon({ className: 'moving-vehicle-icon', html: `<span class="vehicle-map-pin" title="Vehículo en movimiento"><i>${symbol}</i></span>`, iconSize: [48, 48], iconAnchor: [24, 24] });
    if (!marker.current) marker.current = L.marker(last, { icon }).addTo(map.current);
    else {
      marker.current.setIcon(icon);
      if (markerAnimation.current) cancelAnimationFrame(markerAnimation.current);
      const from = marker.current.getLatLng();
      const target = { lat: Number(latest.lat), lng: Number(latest.lng) };
      const distance = gpsDistanceMeters(from, target);
      if (!Number.isFinite(distance) || distance > 180) marker.current.setLatLng(target);
      else {
        const started = performance.now();
        const duration = 850;
        const animate = nowTime => {
          const progress = Math.min(1, (nowTime - started) / duration);
          // Solo interpola entre posiciones reales; nunca predice por delante.
          const eased = 1 - Math.pow(1 - progress, 3);
          marker.current?.setLatLng({ lat: from.lat + (target.lat - from.lat) * eased, lng: from.lng + (target.lng - from.lng) * eased });
          if (progress < 1) markerAnimation.current = requestAnimationFrame(animate);
        };
        markerAnimation.current = requestAnimationFrame(animate);
      }
    }
    if (!manualMapView.current) {
      automaticMapMove.current = true;
      map.current.setView(last, 17, { animate: true });
      window.setTimeout(() => { automaticMapMove.current = false; }, 900);
    }
    setTimeout(() => map.current?.invalidateSize(), 80);
  }, [active?.routePoints, livePoint, data.vehicles]);

  const queueRouteSave = next => {
    pendingRouteSave.current = next;
    if (saveInFlight.current) return;
    const flush = async () => {
      const pending = pendingRouteSave.current;
      if (!pending) return;
      pendingRouteSave.current = null;
      saveInFlight.current = true;
      try { await onUpdate({ ...pending, _routeTracking: true }); }
      finally {
        saveInFlight.current = false;
        if (pendingRouteSave.current) flush();
      }
    };
    flush();
  };

  const queueLiveSave = point => {
    if (!active?.id) return;
    pendingLiveSave.current = point;
    if (liveSaveInFlight.current) return;
    const flush = async () => {
      const pending = pendingLiveSave.current;
      if (!pending) return;
      pendingLiveSave.current = null;
      liveSaveInFlight.current = true;
      try {
        const { error: liveError } = await supabase.from('trip_live_locations').upsert({
          trip_id: active.id,
          latitude: pending.lat,
          longitude: pending.lng,
          accuracy: pending.accuracy,
          speed: Number(pending.speed) >= 0 ? Number(pending.speed) : null,
          heading: Number(pending.heading) >= 0 ? Number(pending.heading) : null,
          captured_at: pending.at,
          updated_at: pending.at,
        }, { onConflict: 'trip_id' });
        if (liveError) console.warn('No se pudo publicar la ubicación en vivo:', liveError.message);
      } finally {
        liveSaveInFlight.current = false;
        if (pendingLiveSave.current) flush();
      }
    };
    flush();
  };

  // El administrador recibe una fila pequeña por WebSocket. Se conserva una
  // consulta de respaldo para recuperarse de redes móviles intermitentes.
  useEffect(() => {
    if (!active?.id || (isTripDriver && nativeGps)) return;
    let mounted = true;
    const acceptRow = row => {
      const previous = livePointRef.current || record.current?.routePoints?.at(-1);
      const point = stabilizeLiveGpsRow(previous, row);
      if (!point || !mounted) return;
      showLivePoint(point);
      setMessage(isGpsPointFresh(point)
        ? `Ubicación recibida en tiempo real con precisión de ${point.accuracy} m.`
        : 'La última ubicación está retrasada. Esperando una señal nueva del celular.');
    };
    const loadLatest = async () => {
      const { data: row, error: liveError } = await supabase
        .from('trip_live_locations')
        .select('trip_id,latitude,longitude,accuracy,speed,heading,captured_at,updated_at')
        .eq('trip_id', active.id)
        .maybeSingle();
      if (!liveError && row) acceptRow(row);
    };
    loadLatest();
    const channel = supabase
      .channel(`trip-live-${active.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'trip_live_locations', filter: `trip_id=eq.${active.id}` }, payload => acceptRow(payload.new))
      .subscribe();
    const fallback = window.setInterval(loadLatest, 5000);
    return () => {
      mounted = false;
      window.clearInterval(fallback);
      supabase.removeChannel(channel);
    };
  }, [active?.id, isTripDriver, nativeGps]);

  useEffect(() => {
    if (!active?.id || isTripDriver) return;
    const timer = window.setInterval(() => {
      const point = livePointRef.current;
      if (!point) return;
      const seconds = Math.max(0, Math.round((Date.now() - Number(point.timestamp)) / 1000));
      setMessage(seconds <= 15
        ? `Ubicación recibida hace ${seconds} s · precisión ${point.accuracy} m.`
        : `Sin actualización desde hace ${seconds} s. Revisa la señal del celular del chofer.`);
    }, 1000);
    return () => window.clearInterval(timer);
  }, [active?.id, isTripDriver]);

  useEffect(() => {
    if (watcher.current) { navigator.geolocation.clearWatch(watcher.current); watcher.current = null; }
    if (browserPoller.current) { window.clearInterval(browserPoller.current); browserPoller.current = null; }
    let disposed = false;
    const tripId = active?.id;

    if (!tripId) {
      setTracking(false);
      setMessage('No hay un vehículo en ruta. Registra una salida primero.');
      if (nativeGps) stopNativeLocationTracking().catch(() => {});
      return;
    }
    if (!isTripDriver) {
      setTracking(false);
      setMessage('Ubicación recibida desde el celular del chofer. Se actualiza automáticamente.');
      return;
    }

    const consumePoint = raw => {
      const previous = record.current;
      if (!previous || previous.id !== tripId || !isTripOpen(previous)) return;
      if (raw?.tripId && String(raw.tripId) !== String(tripId)) return;
      const timestamp = Number(raw.timestamp || Date.parse(raw.at || '') || Date.now());
      const rawPoint = {
        lat: Number(raw.lat),
        lng: Number(raw.lng),
        at: raw.at || new Date(timestamp).toISOString(),
        timestamp,
        accuracy: Math.round(Number(raw.accuracy)),
        speed: raw.speed,
        heading: raw.heading,
        source: raw.source || (nativeGps ? 'android-native' : 'browser'),
      };
      const lastPoint = previous.routePoints?.at(-1);
      if (rawPoint.accuracy > GPS_TRACKING_MAX_ACCURACY_METERS) {
        setMessage(`Esperando una señal GPS más precisa (${rawPoint.accuracy} m).`);
        return;
      }
      if (!shouldKeepGpsPoint(lastPoint, rawPoint)) return;
      const point = stabilizeGpsPoint(lastPoint, rawPoint);
      const next = { ...previous, routePoints: [...(previous.routePoints || []), point] };
      record.current = next;
      showLivePoint(point);
      setTracking(true);
      setMessage(nativeGps
        ? `GPS Android activo · precisión ${point.accuracy} m · funciona con la pantalla apagada.`
        : `Ubicación actualizada con precisión de ${point.accuracy} m.`);
      if (!nativeGps) queueLiveSave(point);
      if (timestamp - lastRoutePersistAt.current >= 8000) {
        lastRoutePersistAt.current = timestamp;
        queueRouteSave(next);
      }
    };

    if (nativeGps) {
      setTracking(true);
      setMessage('Iniciando GPS Android de alta precisión…');
      (async () => {
        try {
          nativeListener.current = await addNativeLocationListener(consumePoint);
          const status = await getNativeLocationStatus();
          if (status?.lastPoint) consumePoint(status.lastPoint);
          const { data: { session } } = await supabase.auth.getSession();
          if (!session) throw new Error('La sesión del conductor no está disponible.');
          await startNativeLocationTracking({
            tripId,
            supabaseUrl: SUPABASE_URL,
            publishableKey: SUPABASE_PUBLISHABLE_KEY,
            accessToken: session.access_token,
            refreshToken: session.refresh_token,
          });
          if (!disposed) setMessage('GPS Android activo. La ubicación continuará con la pantalla apagada.');
        } catch (nativeError) {
          if (!disposed) {
            setTracking(false);
            setMessage(nativeError?.message || 'No se pudo iniciar el GPS Android. Revisa el permiso de ubicación precisa.');
          }
        }
      })();
    } else if (!navigator.geolocation) {
      setTracking(false);
      setMessage('Este navegador no permite GPS.');
    } else {
      setTracking(true);
      setMessage('GPS web activo. Mantén esta página abierta para enviar la ubicación.');
      const handleBrowserPosition = position => consumePoint({
        lat: position.coords.latitude,
        lng: position.coords.longitude,
        accuracy: position.coords.accuracy,
        speed: position.coords.speed,
        heading: position.coords.heading,
        timestamp: Number(position.timestamp || Date.now()),
        at: new Date(Number(position.timestamp || Date.now())).toISOString(),
        source: 'browser',
      });
      const browserOptions = { enableHighAccuracy: true, maximumAge: 0, timeout: 5000 };
      watcher.current = navigator.geolocation.watchPosition(handleBrowserPosition, () => {
        setTracking(false);
        setMessage('No se pudo actualizar el GPS. Activa la ubicación precisa y mantén abierta la aplicación.');
      }, browserOptions);
      // Algunos navegadores espacian demasiado los eventos de watchPosition.
      // Esta lectura de respaldo mantiene el recorrido actualizado sin crear
      // puntos duplicados: consumePoint aplica timestamp, precisión y salto.
      browserPoller.current = window.setInterval(() => {
        navigator.geolocation.getCurrentPosition(handleBrowserPosition, () => {}, browserOptions);
      }, 2500);
    }

    return () => {
      disposed = true;
      if (watcher.current) { navigator.geolocation.clearWatch(watcher.current); watcher.current = null; }
      if (browserPoller.current) { window.clearInterval(browserPoller.current); browserPoller.current = null; }
      if (nativeListener.current) {
        nativeListener.current.remove();
        nativeListener.current = null;
      }
      if (markerAnimation.current) { cancelAnimationFrame(markerAnimation.current); markerAnimation.current = null; }
      // El servicio Android no se detiene al cambiar de sección. Solo se
      // detiene al confirmar la llegada, cerrar sesión o quedarse sin viaje.
    };
  }, [active?.id, isTripDriver, nativeGps, resumeCycle]);

  const focusVehicle = () => {
    const last = livePointRef.current || record.current?.routePoints?.at(-1);
    if (!last || !map.current) return;
    manualMapView.current = false;
    automaticMapMove.current = true;
    map.current.flyTo([last.lat, last.lng], Math.max(map.current.getZoom(), 17), { animate: true, duration: .6 });
    window.setTimeout(() => { automaticMapMove.current = false; }, 750);
  };

  const refreshMap = () => {
    if (livePointRef.current || record.current?.routePoints?.length) focusVehicle();
    else map.current?.invalidateSize();
  };
  const currentPoint = livePoint || active?.routePoints?.at(-1);
  const mapsUrl = googleMapsLocationUrl(currentPoint);
  return <section className={`route-section route-navigation ${gpsPresentation ? 'gps-location-card gps-live-map-card' : ''} ${active ? 'has-active-trip' : 'no-active-trip'}`}>
    <div className={`section-head route-section-title ${gpsPresentation ? 'gps-location-head' : ''}`}>
      <div><p className="eyebrow">SEGUIMIENTO</p><h2>{gpsPresentation ? '⌖ Su ubicación GPS' : (active ? 'Ubicación en tiempo real' : 'Mapa de recorridos')}</h2><p>{active ? `Movilidad ${vehicleName(data, active.vehicleId)} en ruta. Puedes explorar el mapa libremente.` : 'El mapa se ampliará automáticamente cuando inicies una salida.'}</p></div>
      <div className="gps-map-actions">{active && <span className="tracking-badge">● GPS en vivo</span>}{gpsPresentation && <button type="button" className="gps-refresh-button" onClick={refreshMap}>↻ Actualizar</button>}</div>
    </div>
    <div className={`route-map-shell ${gpsPresentation ? 'gps-location-map' : ''}`}><div ref={mapNode} className="route-map" aria-label="Mapa de ubicación GPS en tiempo real" />{active && <><div className="route-map-status"><span className="route-live-dot" /><div><b>{vehicleName(data, active.vehicleId)}</b><small>{isTripDriver && tracking ? 'Enviando ubicación' : 'Ubicación del chofer'}</small></div></div><button type="button" className="map-recenter-button" onClick={focusVehicle} title="Volver a mi vehículo" aria-label="Volver a mi vehículo">⌖</button></>}</div>
    <div className="gps-location-footer">{currentPoint && <span>Lat {Number(currentPoint.lat).toFixed(6)} · Lng {Number(currentPoint.lng).toFixed(6)}</span>}{mapsUrl && <a href={mapsUrl} target="_blank" rel="noreferrer">Ver en Google Maps ↗</a>}</div>
    <p className="route-note">{message}</p>
  </section>;
}
function Metric({label,value,note}) { return <div className="metric"><span className="metric-label">{label}</span><div className="metric-value">{value}</div><small>{note}</small></div>; }
function List({title,text,onAdd,hideAdd=false,children}) { return <section><div className="section-head"><div><h2>{title}</h2><p>{text}</p></div>{!hideAdd&&<button className="primary" onClick={onAdd}>+ Agregar</button>}</div>{children}</section>; }
const vehicleName=(data,vehicleId)=>data.vehicles.find(v=>v.id===vehicleId)?.plate || 'Vehículo eliminado';
const vehicleTypeName=(data,vehicleId)=>{ const type=data.vehicles.find(v=>v.id===vehicleId)?.vehicle_type || 'Carro'; return type === 'Camioneta' ? 'Carro' : type; };
const Actions=({onEdit,onDelete})=><><button className="edit" onClick={onEdit}>Editar</button><button className="delete" onClick={onDelete}>×</button></>;
const VehicleActions=({onEdit,onDelete})=><><button className="edit" onClick={onEdit}>Editar</button><button className="delete" onClick={onDelete}>Eliminar</button></>;
function Table({heads,children}) { return <div className="panel table-panel"><table><thead><tr>{heads.map(head=><th key={head}>{head}</th>)}</tr></thead><tbody>{children}</tbody></table></div>; }
function Trips({data,drivers=[],profile,onEdit,onDelete}) {
  const [filters,setFilters]=useState({search:'',date:'',vehicleId:'',driver:'',status:''});
  const [photo,setPhoto]=useState(null);
  useEffect(()=>()=>{if(photo?.url) URL.revokeObjectURL(photo.url)},[photo?.url]);
  // Defensa adicional de interfaz: aunque un dato antiguo quedara en memoria,
  // cada chofer puede operar y visualizar únicamente sus propios recorridos.
  const visibleTrips = useMemo(() => {
    if (profile?.role !== 'driver') return data.trips;
    const ownId = String(profile.id || '');
    return data.trips.filter(trip => String(trip.driver || '') === ownId || String(trip.driverProfileId || '') === ownId);
  }, [data.trips, profile?.id, profile?.role]);
  const driverName = trip => {
    const profileId = String(trip.driverProfileId || trip.driver || '');
    const registeredDriver = drivers.find(driver => String(driver.id) === profileId);
    if (registeredDriver?.full_name) return registeredDriver.full_name;
    if (profile && String(profile.id) === profileId && profile.full_name) return profile.full_name;
    return trip.driverName || trip.driver || 'Sin conductor registrado';
  };
  const filtered=visibleTrips.filter(t=>{
    const query=filters.search.trim().toLowerCase();
    const displayDriver=driverName(t);
    const searchable=[vehicleName(data,t.vehicleId),displayDriver,t.origin,t.destination].join(' ').toLowerCase();
    return (!query||searchable.includes(query))&&(!filters.date||t.departureDate===filters.date)&&(!filters.vehicleId||t.vehicleId===filters.vehicleId)&&(!filters.driver||displayDriver===filters.driver)&&(!filters.status||(filters.status==='En ruta'?!t.endKm:!!t.endKm));
  });
  const driverNames=[...new Set(visibleTrips.map(driverName).filter(Boolean))];
  const downloadFilteredTrips=()=>{
    const orderedTrips=filtered.slice().reverse();
    const rows=buildTripExportRows(orderedTrips,{
      vehicleName:trip=>vehicleName(data,trip.vehicleId),
      vehicleType:trip=>vehicleTypeName(data,trip.vehicleId),
      driverName,
    });
    const blob=new Blob([buildTripExportXlsx(rows)],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
    const url=URL.createObjectURL(blob);
    const anchor=document.createElement('a');
    anchor.href=url;
    anchor.download=`recorridos_filtrados_${today()}.xlsx`;
    anchor.click();
    window.setTimeout(()=>URL.revokeObjectURL(url),1000);
  };
  const showOdometerPhoto=async (trip,stage)=>{
    const stageLabel=stage==='return'?'llegada':'salida';
    setPhoto({loading:true});
    const {data:evidence,error:evidenceError}=await supabase.from('evidence').select('storage_path').eq('trip_id',trip.id).eq('stage',stage).order('created_at',{ascending:false}).limit(1).maybeSingle();
    if(evidenceError||!evidence?.storage_path){
      setPhoto(null);
      alert(`Este recorrido todavía no tiene una foto de odómetro de ${stageLabel} guardada.`);
      return;
    }
    const {data:file,error:downloadError}=await supabase.storage.from('vehicle-evidence').download(evidence.storage_path);
    if(downloadError||!file){
      setPhoto(null);
      alert(`No se pudo abrir la foto del odómetro de ${stageLabel}: ${downloadError?.message || 'archivo no disponible'}`);
      return;
    }
    setPhoto({url:URL.createObjectURL(file),driver:driverName(trip),vehicle:vehicleName(data,trip.vehicleId),stageLabel});
  };
  return <>
    <div className="trip-filters">
      <input aria-label="Buscar recorridos" placeholder="Buscar placa, chofer, origen o destino" value={filters.search} onChange={e=>setFilters({...filters,search:e.target.value})}/>
      <input aria-label="Filtrar por fecha" type="date" value={filters.date} onChange={e=>setFilters({...filters,date:e.target.value})}/>
      <select aria-label="Filtrar por vehículo" value={filters.vehicleId} onChange={e=>setFilters({...filters,vehicleId:e.target.value})}><option value="">Todos los vehículos</option>{data.vehicles.map(v=><option value={v.id} key={v.id}>{v.plate}</option>)}</select>
      <select aria-label="Filtrar por chofer" value={filters.driver} onChange={e=>setFilters({...filters,driver:e.target.value})}><option value="">Todos los choferes</option>{driverNames.map(driver=><option key={driver}>{driver}</option>)}</select>
      <select aria-label="Filtrar por estado" value={filters.status} onChange={e=>setFilters({...filters,status:e.target.value})}><option value="">Todos los estados</option><option>En ruta</option><option>Finalizado</option></select>
      <button type="button" className="primary trip-export-button" onClick={downloadFilteredTrips} disabled={!filtered.length}>⇩ Descargar Excel ({filtered.length})</button>
    </div>
    <Table heads={['Semana','Mes-año','Día','Fecha','Conductor','Vehículo','Hora inicio','Hora término','Km inicial','Km final','Km recorrido','Tipo de vehículo','Origen → destino','Estado','Observaciones','']}>
      {filtered.slice().reverse().map(t=><tr key={t.id}>
        <td>{weekNumber(t.departureDate)}</td>
        <td>{monthYear(t.departureDate)}</td>
        <td>{weekday(t.departureDate)}</td>
        <td>{date(t.departureDate)}</td>
        <td><div className="trip-driver-evidence"><b className="trip-driver-name">{driverName(t)}</b><div className="trip-evidence-actions"><button type="button" className="text-button" onClick={()=>showOdometerPhoto(t,'departure')}>Foto salida</button>{t.endKm&&<button type="button" className="text-button" onClick={()=>showOdometerPhoto(t,'return')}>Foto llegada</button>}</div></div></td>
        <td>{vehicleName(data,t.vehicleId)}</td>
        <td>{t.departureTime || '—'}</td>
        <td>{t.endKm !== null && t.endKm !== undefined && t.endKm !== '' ? (t.returnTime || '—') : '—'}</td>
        <td>{t.startKm || '—'}</td>
        <td>{t.endKm || '—'}</td>
        <td>{t.endKm ? `${Number(t.endKm)-Number(t.startKm)} km` : <span className="badge warn">En ruta</span>}</td>
        <td>{vehicleTypeName(data,t.vehicleId)}</td>
        <td><div className="trip-route"><div><small>Origen</small><span>{t.origin || 'No registrado'}</span>{gpsCoordinates(tripOriginGps(t)) && <em className="trip-gps-coordinates">GPS: {gpsCoordinates(tripOriginGps(t))}</em>}</div><i>→</i><div><small>Destino</small><span>{t.destination || 'Pendiente'}</span>{gpsCoordinates(tripDestinationGps(t)) && <em className="trip-gps-coordinates">GPS: {gpsCoordinates(tripDestinationGps(t))}</em>}</div></div></td>
        <td>{t.endKm ? 'Finalizado' : 'En ruta'}</td>
        <td>{t.notes || '—'}{String(t.notes || '').includes('ingresado manualmente') && <><br/><span className="badge warn">Km manual · revisar foto</span></>}</td>
        <td><Actions onEdit={()=>onEdit(t)} onDelete={()=>onDelete(t)}/></td>
      </tr>)}
    </Table>
    {filtered.length===0&&<p className="empty-message">No hay recorridos que coincidan con los filtros.</p>}
    {photo?.loading&&<p className="evidence-loading">Abriendo foto del odómetro…</p>}
    {photo?.url&&<dialog open className="odometer-photo-dialog" aria-label={`Foto del odómetro de ${photo.stageLabel}`}><div className="odometer-photo-head"><div><h2>Odómetro de {photo.stageLabel}</h2><p>{photo.vehicle} · {photo.driver}</p></div><button type="button" className="close" aria-label="Cerrar foto" onClick={()=>setPhoto(null)}>×</button></div><img src={photo.url} alt={`Foto del odómetro de ${photo.stageLabel}: ${photo.vehicle}`}/></dialog>}
  </>;
}
function Maintenance({data,onEdit,onDelete}) { return <Table heads={['Fecha','Vehículo','Servicio','Próxima fecha / km','']} >{data.maintenance.slice().reverse().map(x=><tr key={x.id}><td>{date(x.date)}</td><td>{vehicleName(data,x.vehicleId)}</td><td>{x.type}</td><td>{x.nextDate || '—'} {x.nextKm ? ` / ${x.nextKm} km` : ''}</td><td><Actions onEdit={()=>onEdit(x)} onDelete={()=>onDelete(x)}/></td></tr>)}</Table>; }
function FuelKpi({ data, drivers = [], onSaveGallons }) {
  const { onImportExcel, onDeleteImportedExcel } = arguments[0];
  const [monthFilter, setMonthFilter] = useState('');
  const [vehicleFilter, setVehicleFilter] = useState('');
  const rows = data.fuels.slice().sort((a,b) => `${b.date||''}${b.time||''}`.localeCompare(`${a.date||''}${a.time||''}`));
  const months = [...new Set([
    ...rows.map(record => monthKey(record.date)),
    ...data.trips.map(trip => monthKey(trip.departureDate)),
  ].filter(Boolean))].sort().reverse();
  const monthlyRows = useMemo(() => {
    const groups = new Map();
    const weekOfMonth = value => {
      const day = Number(String(value || '').slice(8, 10));
      return day ? Math.min(5, Math.floor((day - 1) / 7) + 1) : null;
    };
    const getGroup = (vehicleId, month) => {
      const groupKey = `${vehicleId || 'sin-vehiculo'}|${month}`;
      const tripDriverId = data.trips.find(trip => String(trip.vehicleId) === String(vehicleId) && monthKey(trip.departureDate) === month)?.driverProfileId;
      const tripDriver = drivers.find(item => String(item.id) === String(tripDriverId));
      const assignedDriver = drivers.find(item => String(item.permissions?.assignedVehicleId || '') === String(vehicleId));
      if (!groups.has(groupKey)) groups.set(groupKey, { vehicleId, month, user: tripDriver?.full_name || assignedDriver?.full_name || 'Usuario sin nombre', km: 0, gallons: 0, weeks: new Set(), manualGallons: null, manualRecordId: '', manualStamp: '' });
      return groups.get(groupKey);
    };
    data.fuels.forEach(record => {
      const month = monthKey(record.date);
      const gallons = Number(record.gallons);
      if (!month || !Number.isFinite(gallons) || gallons <= 0) return;
      const group = getGroup(record.vehicleId, month);
      const week = weekOfMonth(record.date);
      if (week) group.weeks.add(week);
      const importedFromExcel = record.provider === 'Excel proveedor' && record.documentDetails?.some(item => item.key === 'importSource');
      if (record.provider === 'Excel proveedor' && !importedFromExcel) {
        const stamp = `${record.date || ''}T${record.time || ''}`;
        if (!group.manualStamp || stamp >= group.manualStamp) {
          if (group.manualGallons !== null) group.gallons -= group.manualGallons;
          group.gallons += gallons;
          group.manualGallons = gallons;
          group.manualRecordId = record.id;
          group.manualStamp = stamp;
        }
      } else {
        group.gallons += gallons;
      }
    });
    data.trips.forEach(trip => {
      const month = monthKey(trip.departureDate);
      const startKm = Number(trip.startKm);
      const endKm = Number(trip.endKm);
      if (!month || !Number.isFinite(startKm) || !Number.isFinite(endKm) || endKm <= startKm) return;
      const group = getGroup(trip.vehicleId, month);
      const week = weekOfMonth(trip.departureDate);
      if (week) group.weeks.add(week);
      group.km += endKm - startKm;
    });
    return [...groups.values()]
      .filter(row => (!monthFilter || row.month === monthFilter) && (!vehicleFilter || String(row.vehicleId) === String(vehicleFilter)))
      .map(row => ({ ...row, weeks: [...row.weeks].sort((a, b) => a - b) }))
      .sort((a, b) => `${b.month}|${a.vehicleId || ''}`.localeCompare(`${a.month}|${b.vehicleId || ''}`));
  }, [data.fuels, data.trips, drivers, monthFilter, vehicleFilter]);
  const effectiveFuelRecords = useMemo(() => {
    const latestManual = new Map();
    data.fuels.forEach(record => {
      if (record.provider !== 'Excel proveedor' || !record.vehicleId || record.documentDetails?.some(item => item.key === 'importSource')) return;
      const key = `${record.vehicleId}|${monthKey(record.date)}`;
      const stamp = `${record.date || ''}T${record.time || ''}`;
      if (!latestManual.has(key) || stamp >= latestManual.get(key).stamp) latestManual.set(key, { id: record.id, stamp });
    });
    return data.fuels.filter(record => {
      if (record.provider !== 'Excel proveedor') return true;
      if (record.documentDetails?.some(item => item.key === 'importSource')) return true;
      const latest = latestManual.get(`${record.vehicleId}|${monthKey(record.date)}`);
      return latest?.id === record.id;
    });
  }, [data.fuels]);
  const weeklyMonths = useMemo(() => [...new Set(effectiveFuelRecords.map(record => monthKey(record.date)).filter(Boolean))].sort(), [effectiveFuelRecords]);
  const weeklyRows = useMemo(() => {
    const groups = new Map();
    effectiveFuelRecords.forEach(record => {
      const gallons = Number(record.gallons);
      const month = monthKey(record.date);
      if (!month || !Number.isFinite(gallons) || gallons <= 0 || !record.vehicleId) return;
      const vehicle = data.vehicles.find(item => String(item.id) === String(record.vehicleId));
      const tripDriverId = data.trips.find(trip => String(trip.vehicleId) === String(record.vehicleId) && monthKey(trip.departureDate) === month)?.driverProfileId;
      const tripDriver = drivers.find(item => String(item.id) === String(tripDriverId));
      const assignedDriver = drivers.find(item => String(item.permissions?.assignedVehicleId || '') === String(record.vehicleId));
      const key = String(record.vehicleId);
      if (!groups.has(key)) groups.set(key, { user: tripDriver?.full_name || assignedDriver?.full_name || drivers.find(item => String(item.id) === String(record.createdBy))?.full_name || 'Usuario sin nombre', vehicleType: vehicle?.vehicle_type === 'Camioneta' ? 'CARRO' : String(vehicle?.vehicle_type || 'CARRO').toUpperCase(), plate: vehicle?.plate || '—', values: Array(weeklyMonths.length * 5).fill(0), total: 0 });
      const group = groups.get(key);
      const monthIndex = weeklyMonths.indexOf(month);
      const day = Number(String(record.date).slice(8, 10)) || 1;
      const week = Math.min(5, Math.floor((day - 1) / 7));
      group.values[monthIndex * 5 + week] += gallons;
      group.total += gallons;
    });
    return [...groups.values()].map(row => ({ ...row, values: row.values.map(value => value || '') }));
  }, [data.vehicles, drivers, effectiveFuelRecords, weeklyMonths]);
  const downloadKpi = () => {
    const blob = new Blob([buildKpiWeeklyExportXlsx({ months: weeklyMonths.map(monthLabel), rows: weeklyRows })], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
    const link = document.createElement('a');
    link.href = URL.createObjectURL(blob);
    link.download = 'Galones_KPI_por_usuario_semana.xlsx';
    link.click();
    URL.revokeObjectURL(link.href);
  };
  // La acción visible ahora es eliminar y volver a importar; se conserva la
  // función de descarga para compatibilidad con versiones anteriores.
  const legacyKpiDownloadLabel = 'Descargar Excel KPI';
  const weeklyHeads = ['Usuario', 'Tipo vehículo', 'Placa', ...weeklyMonths.flatMap(month => Array.from({ length: 5 }, (_, index) => `${monthLabel(month)} · Sem ${index + 1}`)), 'Total general'];
  return <section className="panel kpi-panel">
    <div className="panel-title"><div><p className="eyebrow">CONTROL DE RENDIMIENTO MENSUAL</p><h2>Rendimiento Km/Gl · KPI</h2><p>Cruza los kilómetros de Recorridos con los galones registrados en Combustible por mes.</p></div></div>
    <div className="kpi-flow" aria-label="Pasos del cálculo KPI">
      <div className="kpi-flow-step"><b>1. Recorridos</b><span>kilómetros del mes</span></div>
      <div className="kpi-flow-step"><b>2. Galones del grifo</b><span>carga mensual manual</span></div>
      <div className="kpi-flow-step"><b>3. Resultado KPI</b><span>rendimiento y estado</span></div>
    </div>
    <div className="maintenance-filters kpi-filters">
      <select className="filter" aria-label="Filtrar KPI por mes" value={monthFilter} onChange={event => setMonthFilter(event.target.value)}>
        <option value="">Todos los meses</option>
        {months.map(month => <option key={month} value={month}>{monthLabel(month)}</option>)}
      </select>
      <select className="filter" aria-label="Filtrar KPI por vehículo" value={vehicleFilter} onChange={event => setVehicleFilter(event.target.value)}>
        <option value="">Todos los vehículos</option>
        {data.vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicleLabel(vehicle)}</option>)}
      </select>
      <div className="kpi-actions">
        <label className="secondary kpi-upload-button">⇧ Importar Excel del grifo<input type="file" accept=".xlsx,.xls,.csv" onChange={event => { const file = event.target.files?.[0]; if (file) onImportExcel?.(file); event.target.value = ''; }} /></label>
        <button type="button" className="danger-button" onClick={onDeleteImportedExcel}>Eliminar datos importados</button>
      </div>
    </div>
    {monthlyRows.length > 0 ? <>
      <div className="kpi-section-title"><h3>Resumen mensual</h3><p>Los kilómetros salen de los recorridos completados. Escribe aquí los galones del reporte del grifo.</p></div>
      <Table heads={['Mes','Semanas','Usuario','Vehículo','Km recorridos','Galones del grifo','Rendimiento','Estado']}>
      {monthlyRows.map(row => {
        const performance = row.gallons > 0 && row.km > 0 ? row.km / row.gallons : null;
        const status = performance === null ? 'Pendiente de datos' : performance < 35 ? 'Revisar' : 'Dentro del parámetro';
        return <tr key={`${row.vehicleId || 'sin-vehiculo'}-${row.month}`}>
          <td>{monthLabel(row.month)}</td>
          <td>{row.weeks.length ? row.weeks.map(week => `Sem. ${week}`).join(', ') : '—'}</td>
          <td>{row.user}</td>
          <td>{vehicleName(data, row.vehicleId)}</td>
          <td>{row.km > 0 ? row.km.toLocaleString('es-PE', {maximumFractionDigits: 1}) : '—'}</td>
          <td><KpiGallonsCell row={row} onSave={onSaveGallons}/></td>
          <td>{performance === null ? '—' : `${performance.toLocaleString('es-PE', {maximumFractionDigits: 1})} km/gal`}</td>
          <td><span className={`badge ${status === 'Dentro del parámetro' ? 'ok' : 'warn'}`}>{status}</span></td>
        </tr>;
      })}
      </Table>
    </> : <p className="empty-message">Aún no hay datos suficientes para calcular el KPI mensual.</p>}
    {weeklyRows.length > 0 && <>
      <div className="section-head kpi-detail-heading"><div><h3>Detalle de galones por usuario y semana</h3><p>Esta tabla muestra la misma información que se descarga en el Excel.</p></div></div>
      <Table heads={weeklyHeads}>{weeklyRows.map(row => <tr key={row.plate}><td>{row.user}</td><td>{row.vehicleType}</td><td>{row.plate}</td>{row.values.map((value, index) => <td key={`${row.plate}-${index}`}>{value === '' ? '—' : Number(value).toLocaleString('es-PE', { maximumFractionDigits: 2 })}</td>)}<td>{Number(row.total).toLocaleString('es-PE', { maximumFractionDigits: 2 })}</td></tr>)}</Table>
    </>}
    <p className="field-help" style={{marginTop: '12px'}}>Referencia inicial: 35 km/galón. El rendimiento mensual se calcula como kilómetros totales del mes ÷ galones totales del mes.</p>
  </section>;
}

function KpiGallonsCell({ row, onSave }) {
  const [value, setValue] = useState(row.manualGallons ?? '');
  const [saving, setSaving] = useState(false);
  useEffect(() => setValue(row.manualGallons ?? ''), [row.manualGallons, row.month, row.vehicleId]);
  const save = async () => {
    const gallons = Number(value);
    if (!(gallons > 0)) return alert('Escribe una cantidad de galones mayor que cero.');
    setSaving(true);
    try { await onSave?.(row, gallons); } finally { setSaving(false); }
  };
  return <div className="kpi-gallons-entry"><input aria-label={`Galones de ${monthLabel(row.month)}`} type="number" min="0.01" step="0.01" value={value} onChange={event => setValue(event.target.value)} placeholder={row.gallons > 0 ? row.gallons.toLocaleString('es-PE', {maximumFractionDigits: 2}) : 'Escribir'}/><button type="button" className="text-button" onClick={save} disabled={saving}>{saving ? 'Guardando…' : 'Guardar'}</button></div>;
}

function Fuel({data,drivers=[],profile,isAdmin=false,onEdit,onDelete}) {
  const [receipt,setReceipt] = useState(null);
  const openReceipt = async record => {
    if (!record.receiptPath) return alert('Este comprobante no tiene una foto disponible.');
    setReceipt({loading:true, record});
    const { data: file, error } = await supabase.storage.from('vehicle-evidence').download(record.receiptPath);
    if (error) return setReceipt({error:'No se pudo abrir la foto del comprobante.', record});
    setReceipt({url:URL.createObjectURL(file), record});
  };
  const closeReceipt = () => {
    if (receipt?.url) URL.revokeObjectURL(receipt.url);
    setReceipt(null);
  };
  const rows = data.fuels.slice().sort((a,b) => `${b.date||''}${b.time||''}`.localeCompare(`${a.date||''}${a.time||''}`));
  const driverName = record => {
    if (String(record.createdBy || '') === String(profile?.id || '')) return profile?.full_name || 'Mi comprobante';
    return drivers.find(driver => String(driver.id) === String(record.createdBy || ''))?.full_name || 'Chofer';
  };
  return <>
  <Table heads={[...(isAdmin ? ['Chofer'] : []),'Mes','Fecha','Vehículo','Comprobante','Estado','']}>
    {rows.map(record => <tr key={record.id}>
      {isAdmin && <td>{driverName(record)}</td>}
      <td>{monthLabel(monthKey(record.date))}</td>
      <td>{date(record.date)}<small className="fuel-product-cell">{record.time || ''}</small></td>
      <td>{vehicleName(data,record.vehicleId)}</td>
      <td><b>{record.provider || 'Comprobante enviado'}</b>{record.product && <small className="fuel-product-cell">{record.product}</small>}{record.receiptPath && <button type="button" className="text-button" onClick={()=>openReceipt(record)}>Ver comprobante</button>}</td>
      <td><span className={`badge ${record.reviewStatus === 'Pendiente de revisión' ? 'warn' : 'ok'}`}>{record.reviewStatus || 'Pendiente de revisión'}</span></td>
      <td>{isAdmin && <Actions onEdit={()=>onEdit(record)} onDelete={()=>onDelete(record)}/>}</td>
    </tr>)}
  </Table>
  {rows.length===0 && <p className="empty-message">Aún no hay comprobantes enviados.</p>}
  {receipt?.loading && <p className="evidence-loading">Abriendo comprobante…</p>}
  {receipt?.error && <p className="sync-error">{receipt.error}</p>}
  {receipt?.url && <dialog open className="odometer-photo-dialog" aria-label="Foto del comprobante"><div className="odometer-photo-head"><div><h2>Comprobante de combustible</h2><p>{vehicleName(data,receipt.record.vehicleId)} · {driverName(receipt.record)}</p></div><button type="button" className="close" aria-label="Cerrar comprobante" onClick={closeReceipt}>×</button></div><img src={receipt.url} alt="Comprobante de combustible"/></dialog>}
  </>;
}
function Expenses({data,onEdit,onDelete}) { return <Table heads={['Fecha','Vehículo','Tipo','Detalle','Proveedor','Costo','']} >{data.expenses.slice().reverse().map(x=><tr key={x.id}><td>{date(x.date)}</td><td>{vehicleName(data,x.vehicleId)}</td><td>{x.type}</td><td>{x.detail}</td><td>{x.provider}</td><td>{money(x.cost)}</td><td><Actions onEdit={()=>onEdit(x)} onDelete={()=>onDelete(x)}/></td></tr>)}</Table>; }
function Vehicles({data,onEdit,onDelete}) { return <div className="vehicle-grid">{data.vehicles.map(v=>{const inRoute=data.trips.some(t=>t.vehicleId===v.id&&!t.endKm);const status=inRoute?'En ruta':(v.status||'Disponible');return <article className="vehicle-card" key={v.id}><div className="card-top"><span className={`badge ${inRoute?'warn':'ok'}`}>{status}</span><VehicleActions onEdit={()=>onEdit(v)} onDelete={()=>onDelete(v)}/></div><div className="vehicle-plate">{v.plate}</div><p>{v.vehicle_type==='Camioneta'?'Carro':(v.vehicle_type || 'Carro')} {vehicleBrandModel(v)}</p>{v.driver&&<div className="info-line">Chofer: {v.driver}</div>}<div className="info-line">Odómetro actual</div><h2>{currentKm(data,v).toLocaleString('es-PE')} km</h2></article>})}</div>; }
function UsersPage({drivers,vehicles,onChanged}) {
  const [form,setForm]=useState({fullName:'',accessCode:'',pin:''});
  const [message,setMessage]=useState('');
  const request=async body=>{
    setMessage('Creando acceso…');
    try {
      const {data:{session}}=await supabase.auth.getSession();
      const response=await fetch('https://idwyvmhfyfsklykxmcdm.supabase.co/functions/v1/quick-taskmanage-drivers',{
        method:'POST',
        headers:{Authorization:`Bearer ${session?.access_token||''}`,'Content-Type':'application/json'},
        body:JSON.stringify(body)
      });
      const result=await response.json().catch(()=>({}));
      if(!response.ok||result?.error){setMessage(result?.error||'No se pudo crear el acceso.');return null;}
      await onChanged();
      setMessage('Chofer creado correctamente. Entrega su código y clave de forma privada.');
      return result;
    } catch {
      setMessage('No se pudo conectar con el servicio de usuarios. Intenta nuevamente.');
      return null;
    }
  };
  const savePermissions=async(driver,permissions)=>{
    const {error}=await supabase.from('user_profiles').update({permissions}).eq('id',driver.id);
    if(error){setMessage(error.message);return false;}
    setMessage('Permisos guardados.');
    onChanged();
    return true;
  };
  const create=async event=>{event.preventDefault();const result=await request({action:'create',...form});if(result)setForm({fullName:'',accessCode:'',pin:''});};
  return <section className="users-page"><div className="users-intro"><p className="eyebrow">ADMINISTRACIÓN</p><h2>Choferes y accesos</h2><p>Autoriza exactamente qué puede ver y usar cada chofer.</p></div><div className="grid-two"><form className="panel users-form" onSubmit={create}><h2>Nuevo chofer</h2><label>Nombre completo</label><input required value={form.fullName} onChange={event=>setForm({...form,fullName:event.target.value})}/><label>Código de acceso</label><input required value={form.accessCode} onChange={event=>setForm({...form,accessCode:event.target.value.toUpperCase()})} pattern="[A-Za-z0-9_-]{4,20}"/><label>Clave: DNI del chofer (8 números)</label><input required value={form.pin} onChange={event=>setForm({...form,pin:event.target.value.replace(/\D/g,'').slice(0,8)})} inputMode="numeric" pattern="\d{8}" title="El DNI debe tener 8 números"/><button className="primary">Crear acceso</button></form><article className="panel"><h2>Permisos</h2><p className="users-message">{message||'Los cambios se guardan para cada chofer.'}</p></article></div><section className="panel users-list"><h2>Choferes registrados</h2>{drivers.map(driver=><article className="driver-card" key={driver.id}><div className="driver-heading"><div><b>{driver.full_name}</b><small>{driver.access_code}</small></div><span className="driver-role">Chofer</span></div><Permissions driver={driver} vehicles={vehicles} onSave={savePermissions}/></article>)}</section></section>;
}
function Permissions({driver,vehicles,onSave}) {
  const defaults={departure:true,arrival:true,trips:true,fuel:false,kpi:false};
  const [permissions,setPermissions]=useState({...defaults,...(driver.permissions||{})});
  const [editing,setEditing]=useState(false);
  const options=[['departure','Salida'],['arrival','Llegada'],['trips','Recorridos propios'],['kpi','Rendimiento Km/Gl · KPI']];
  const cancel=()=>{setPermissions({...defaults,...(driver.permissions||{})});setEditing(false);};
  const save=async()=>{if(await onSave(driver,permissions))setEditing(false);};
  return <div className="permission-controls">
    <div className="permission-fields">
      <label className="permission-field"><span>Vehículo asignado</span><select value={permissions.assignedVehicleId||''} disabled={!editing} onChange={event=>{const vehicle=vehicles.find(item=>item.id===event.target.value);const allowed=[...new Set([...(permissions.allowedVehicleIds||[]),event.target.value].filter(Boolean))];setPermissions({...permissions,assignedVehicleId:event.target.value,assignedVehicleLabel:vehicle?vehicleLabel(vehicle):'',allowedVehicleIds:allowed});}}><option value="">Sin vehículo asignado</option>{vehicles.map(vehicle=><option key={vehicle.id} value={vehicle.id}>{vehicleLabel(vehicle)}</option>)}</select></label>
      <label className="permission-field"><span>Otros vehículos autorizados <small>(opcional)</small></span><select multiple size="4" disabled={!editing} value={(permissions.allowedVehicleIds||[]).filter(vehicleId=>vehicleId!==permissions.assignedVehicleId)} onChange={event=>{const extras=Array.from(event.target.selectedOptions,item=>item.value);const allowed=[...new Set([permissions.assignedVehicleId,...extras].filter(Boolean))];setPermissions({...permissions,allowedVehicleIds:allowed});}}>{vehicles.filter(vehicle=>vehicle.id!==permissions.assignedVehicleId).map(vehicle=><option key={vehicle.id} value={vehicle.id}>{vehicleLabel(vehicle)}</option>)}</select><small>Para seleccionar varios, mantén presionada la tecla Ctrl.</small></label>
    </div>
    <div className="permission-section"><h3>Permisos de acceso</h3><div className="permission-grid">{options.map(([key,label])=><label className="permission-check" key={key}><input type="checkbox" checked={permissions[key]} disabled={!editing} onChange={event=>setPermissions({...permissions,[key]:event.target.checked})}/><span>{label}</span></label>)}</div></div>
    {editing ? <div className="permission-actions"><button type="button" className="secondary" onClick={cancel}>Cancelar</button><button type="button" className="primary" onClick={save}>Guardar permisos</button></div> : <button type="button" className="secondary" onClick={()=>setEditing(true)}>Editar permisos</button>}
  </div>;
}
function DriverVehicleAssignment(){return null;}
function KilometerInputGuard() {
  useEffect(() => {
    const isKilometerField = input => {
      if (!(input instanceof HTMLInputElement) || input.type === 'file') return false;
      const label = input.closest('.field')?.querySelector('label')?.textContent || '';
      return /kilometraje|od[oó]metro/i.test(label);
    };
    const preventLetters = event => {
      if (isKilometerField(event.target) && event.data && /[^\d.,]/.test(event.data)) event.preventDefault();
    };
    const onlyKilometers = event => {
      const input = event.target;
      if (!isKilometerField(input)) return;
      const value = normalizeKilometerInput(input.value);
      if (value === input.value) return;
      input.value = value;
      input.dispatchEvent(new Event('input', { bubbles: true }));
    };
    document.addEventListener('beforeinput', preventLetters, true);
    document.addEventListener('input', onlyKilometers, true);
    return () => {
      document.removeEventListener('beforeinput', preventLetters, true);
      document.removeEventListener('input', onlyKilometers, true);
    };
  }, []);
  return null;
}
function MaintenanceFormHelper({active}) {
  useEffect(() => {
    if (!active) return undefined;
    const form = document.querySelector('.maintenance-modal form');
    if (!form) return undefined;
    const steps = form.querySelector('.maintenance-steps');
    const clock = document.createElement('p');
    clock.className = 'live-clock maintenance-live-clock';
    const refreshClock = () => { clock.innerHTML = `Hora actual: <b>${now()}</b>`; };
    refreshClock();
    steps?.after(clock);

    const fields = [...form.querySelectorAll('.field')];
    const serviceField = fields.find(field => field.querySelector('label')?.textContent === 'Servicio realizado');
    const kmField = fields.find(field => field.querySelector('label')?.textContent === 'Kilometraje del servicio');
    const notesField = fields.find(field => field.querySelector('label')?.textContent === 'Observaciones');
    const serviceSelect = serviceField?.querySelector('select');
    const notesLabel = notesField?.querySelector('label');
    const notesInput = notesField?.querySelector('textarea');
    const applyKmHelp = () => {
      const kmInput = kmField?.querySelector('input');
      if (!kmInput) return;
      kmInput.step = '0.1';
      kmInput.placeholder = 'Se completa con la foto o puedes escribirlo';
      if (!kmField.querySelector('.maintenance-km-help')) {
        const help = document.createElement('small');
        help.className = 'field-help maintenance-km-help';
        help.textContent = 'La foto intenta completar el kilometraje. Si no se lee correctamente, escríbelo manualmente.';
        kmField.append(help);
      }
    };
    applyKmHelp();
    const syncOtherService = () => {
      const isOther = serviceSelect?.value === 'Otro';
      if (!notesField || !notesLabel || !notesInput) return;
      notesField.hidden = !isOther;
      notesLabel.textContent = isOther ? 'Describe el servicio realizado' : 'Observaciones';
      notesInput.required = isOther;
      notesInput.placeholder = isOther
        ? 'Ejemplo: cambio de cadena, reparación de luces o trabajo realizado.'
        : 'Ejemplo: cambio de filtros, estado de neumáticos o recomendaciones del taller.';
    };
    syncOtherService();
    const scheduleOtherServiceSync = () => window.setTimeout(syncOtherService, 0);
    serviceSelect?.addEventListener('change', scheduleOtherServiceSync);
    const observer = kmField ? new MutationObserver(applyKmHelp) : null;
    observer?.observe(kmField, { childList: true, subtree: true, attributes: true, attributeFilter: ['placeholder', 'step'] });
    const timer = window.setInterval(refreshClock, 1000);
    return () => { window.clearInterval(timer); observer?.disconnect(); serviceSelect?.removeEventListener('change', scheduleOtherServiceSync); clock.remove(); kmField?.querySelector('.maintenance-km-help')?.remove(); };
  }, [active]);
  return null;
}
function EvidenceInjector(){useEffect(()=>{const form=document.querySelector('.quick-departure-modal form');if(!form||form.querySelector('.evidence-quick'))return;window.departureEvidence={};const box=document.createElement('div');box.className='evidence-quick';box.innerHTML='<b>Estado al salir <small>(opcional)</small></b><select><option value="Bien">Bien</option><option value="Con observación">Con observación</option></select><label class="evidence-camera">◉ Tomar foto<input type="file" accept="image/*" capture="environment"></label><small class="evidence-selected" aria-live="polite"></small><input type="text" placeholder="Observación breve">';const state=box.querySelector('select');const media=box.querySelector('input[type="file"]');const note=box.querySelector('input[type="text"]');const selected=box.querySelector('.evidence-selected');const sync=()=>{const fileName=media.files?.[0]?.name||'';selected.textContent=fileName?`✓ Foto lista: ${fileName}`:'';window.departureEvidence={departureCondition:state.value,departureEvidence:fileName,departureNotes:note.value};};[state,media,note].forEach(x=>x.addEventListener('change',sync));note.addEventListener('input',sync);form.querySelector('.form-actions')?.before(box);return()=>{window.departureEvidence={};box.remove();};},[]);return null;}
function LegacyDepartureGpsRequired({data,driverName='',assignedVehicleId='',assignedVehicleLabel='',onClose,onSave}) { const [form,setForm]=useState({departureDate:today(),departureTime:now(),driver:driverName,vehicleId:assignedVehicleId});const [status,setStatus]=useState('');const [gpsReady,setGpsReady]=useState(false);const [clock,setClock]=useState(now());const assignedVehicle=data.vehicles.find(vehicle=>String(vehicle.id)===String(assignedVehicleId));const assignedLabel=assignedVehicle?vehicleLabel(assignedVehicle):assignedVehicleLabel;const change=(k,v)=>setForm(x=>({...x,[k]:v}));useEffect(()=>{if(driverName)setForm(x=>({...x,driver:driverName}));},[driverName]);useEffect(()=>{if(assignedVehicleId)setForm(x=>({...x,vehicleId:assignedVehicleId}));},[assignedVehicleId]);useEffect(()=>{const timer=setInterval(()=>{const time=now();setClock(time);setForm(x=>({...x,departureDate:today(),departureTime:time}));},1000);return()=>clearInterval(timer);},[]);const ocr=async(file)=>{if(!file)return;setStatus('Leyendo fotografía…');try{const w=await createWorker('eng');const {data:{text}}=await w.recognize(file);await w.terminate();const km=Math.max(...(text.match(/\b\d{3,7}(?:[.,]\d{3})*\b/g)||[]).map(x=>Number(x.replace(/\D/g,''))).filter(Boolean));change('startPhoto',file.name);if(Number.isFinite(km)){change('startKm',String(km));setStatus(`Odómetro reconocido: ${km.toLocaleString('es-PE')} km.`)}else setStatus('No se pudo leer el odómetro.');}catch{setStatus('No se pudo leer la fotografía.');}};const gps=()=>{if(!navigator.geolocation){setStatus('Este navegador no permite GPS.');return;}setStatus('Obteniendo ubicación y dirección…');navigator.geolocation.getCurrentPosition(async p=>{const {latitude,longitude,accuracy}=p.coords;let origin=`GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;try{const response=await fetch(`https://nominatim.openstreetmap.org/reverse?format=jsonv2&lat=${latitude}&lon=${longitude}`);const place=await response.json();origin=place.display_name||origin;}catch{}change('origin',origin);change('gpsAccuracy',Math.round(accuracy));setGpsReady(true);setStatus('Origen GPS registrado correctamente.');},()=>{setGpsReady(false);setStatus('Debes permitir la ubicación GPS para confirmar la salida.');},{enableHighAccuracy:true,timeout:15000,maximumAge:0});};const submit=e=>{e.preventDefault();if(!gpsReady)return;if(!form.startKm)return alert('Toma una foto clara del odómetro.');onSave({...form,id:id(),departureDate:today(),departureTime:now(),status:'En ruta'});};return <dialog open className="quick-departure-modal"><form onSubmit={submit}><div className="modal-head"><div><p className="eyebrow">SALIDA</p><h2>Registrar salida rápida</h2></div><button type="button" className="close" onClick={onClose}>×</button></div><p className="live-clock">Hora actual: <b>{clock}</b></p>{status&&<p className="ocr-status">{status}</p>}<div className="form-grid"><div className="field full"><label>Vehículo asignado</label><select required value={form.vehicleId||''} onChange={e=>change('vehicleId',e.target.value)}>{assignedVehicleId&&<option value={assignedVehicleId}>{assignedLabel||'Vehículo asignado'}</option>}{!assignedVehicleId&&<option value="">Seleccionar vehículo</option>}{data.vehicles.filter(v=>String(v.id)!==String(assignedVehicleId)).map(v=><option key={v.id} value={v.id}>{vehicleLabel(v)}</option>)}</select><small className="field-help">Tu vehículo aparece por defecto. Cámbialo solo si ese día utilizas otra movilidad.</small></div><div className="field"><label>Fecha</label><input type="date" value={form.departureDate} readOnly/></div><div className="field"><label>Hora</label><input type="time" step="1" value={form.departureTime} readOnly/></div><div className="field"><label>Conductor</label><input required value={form.driver||''} onChange={e=>change('driver',e.target.value)} readOnly={Boolean(driverName)} placeholder="Se completa al iniciar sesión"/></div><div className="field"><label>Origen detectado por GPS</label><input required value={form.origin||''} readOnly placeholder="Activa GPS para obtener la dirección"/><button type="button" className="gps-button" onClick={gps}>⌖ Activar GPS y obtener origen</button></div><div className="field full"><label>Foto del odómetro de salida</label><PhotoSource onChange={e=>ocr(e.target.files?.[0])}/></div></div><div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" disabled={!gpsReady}>Confirmar salida</button></div></form></dialog>; }
function DepartureSimple({data,onClose,onSave}) { return <DepartureGpsRequired data={data} onClose={onClose} onSave={onSave}/>; }
function LegacyArrivalSimple({data,onClose,onSave}) { const active=data.trips.filter(t=>!t.endKm);const [form,setForm]=useState({returnDate:today(),returnTime:now()});const [status,setStatus]=useState('');const trip=active.find(t=>t.id===form.tripId);const change=(k,v)=>setForm(x=>({...x,[k]:v}));const gps=()=>navigator.geolocation?.getCurrentPosition(p=>{change('destination',`GPS: ${p.coords.latitude.toFixed(6)}, ${p.coords.longitude.toFixed(6)}`);setStatus('Destino real GPS registrado.');},()=>setStatus('Permite la ubicación para registrar el destino.'),{enableHighAccuracy:true});const odometer=async file=>{if(!file)return;try{const w=await createWorker('eng');const {data:{text}}=await w.recognize(file);await w.terminate();const km=Math.max(...(text.match(/\b\d{3,7}(?:[.,]\d{3})*\b/g)||[]).map(x=>Number(x.replace(/\D/g,''))).filter(Boolean));change('endPhoto',file.name);if(Number.isFinite(km)){change('endKm',String(km));setStatus(`Odómetro final: ${km.toLocaleString('es-PE')} km.`)}else setStatus('No se pudo leer el odómetro.');}catch{setStatus('No se pudo leer la fotografía.');}};const submit=e=>{e.preventDefault();if(!trip||!form.endKm||!form.destination)return alert('Registra GPS de destino y foto del odómetro.');onSave({...trip,endKm:form.endKm,endPhoto:form.endPhoto,returnDate:form.returnDate,returnTime:form.returnTime,destination:form.destination,status:'Finalizado'});};return <dialog open className="quick-departure-modal"><form onSubmit={submit}><div className="modal-head"><div><p className="eyebrow">LLEGADA</p><h2>Registrar llegada</h2></div><button type="button" className="close" onClick={onClose}>×</button></div>{active.length===0?<p className="empty-message">No hay una salida pendiente.</p>:<><div className="form-grid"><div className="field full"><label>Vehículo en ruta</label><select required value={form.tripId||''} onChange={e=>change('tripId',e.target.value)}><option value="">Seleccionar vehículo</option>{active.map(t=><option key={t.id} value={t.id}>{vehicleName(data,t.vehicleId)} · {t.driver}</option>)}</select></div><div className="field"><label>Fecha</label><input type="date" value={form.returnDate} readOnly/></div><div className="field"><label>Hora</label><input type="time" value={form.returnTime} readOnly/></div><div className="field full"><label>Destino real</label><input required value={form.destination||''} readOnly placeholder="Se obtiene al usar GPS"/><button type="button" className="gps-button" onClick={gps}>⌖ Registrar destino con GPS</button></div><div className="field full"><label>Foto del odómetro final</label><PhotoSource onChange={e=>odometer(e.target.files?.[0])}/></div></div>{status&&<p className="ocr-status">{status}</p>}<div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Confirmar llegada</button></div></>}</form></dialog>; }
function QuickDeparture({data,onClose,onSave}) { const [form,setForm]=useState({departureDate:today(),departureTime:now()}); const [status,setStatus]=useState(''); const change=(key,value)=>setForm(x=>({...x,[key]:value})); const scanPlate=async(file)=>{if(!file)return;setStatus('Leyendo la placa…');try{const worker=await createWorker('eng');const {data:{text}}=await worker.recognize(file);await worker.terminate();const clean=text.toUpperCase().replace(/[^A-Z0-9]/g,'');const vehicle=data.vehicles.find(v=>clean.includes(String(v.plate||'').toUpperCase().replace(/[^A-Z0-9]/g,'')));change('platePhoto',file.name);if(vehicle){change('vehicleId',vehicle.id);setStatus(`Vehículo reconocido: ${vehicle.plate}. Fecha y hora registradas automáticamente.`);}else setStatus('No se encontró la placa. Toma otra foto con buena luz o selecciona el vehículo manualmente.');}catch{setStatus('No se pudo leer la foto. Verifica tu conexión e intenta otra vez.');}}; const scanOdometer=async(file)=>{if(!file)return;setStatus('Leyendo el odómetro…');try{const worker=await createWorker('eng');const {data:{text}}=await worker.recognize(file);await worker.terminate();const values=(text.match(/\b\d{3,7}(?:[.,]\d{3})*\b/g)||[]).map(x=>Number(x.replace(/[^0-9]/g,''))).filter(x=>x>0);const km=Math.max(...values);change('startPhoto',file.name);if(Number.isFinite(km)){change('startKm',String(km));setStatus(`Odómetro reconocido: ${km.toLocaleString('es-PE')} km.`);}else setStatus('No se pudo leer el odómetro. Corrige el kilometraje mostrado.');}catch{setStatus('No se pudo leer la foto del odómetro. Corrige el kilometraje mostrado.');}}; const useGps=()=>{if(!navigator.geolocation){setStatus('Este navegador no permite usar GPS.');return;}setStatus('Buscando ubicación GPS…');navigator.geolocation.getCurrentPosition(position=>{const {latitude,longitude,accuracy}=position.coords;change('origin',`GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`);change('gpsAccuracy',Math.round(accuracy));setStatus(`Ubicación GPS registrada con precisión aproximada de ${Math.round(accuracy)} m.`);},()=>setStatus('No se pudo obtener la ubicación. Permite el acceso al GPS e inténtalo nuevamente.'),{enableHighAccuracy:true,timeout:15000,maximumAge:0});}; const submit=e=>{e.preventDefault();if(!form.startKm)return alert('Toma una foto clara del odómetro o corrige el kilometraje.');onSave({...form,id:id(),status:'En ruta'});}; return <dialog open className="quick-departure-modal"><form onSubmit={submit}><div className="modal-head"><div><p className="eyebrow">PASO 1 · FOTO DE PLACA</p><h2>Registrar salida rápida</h2><p>Fotografía la placa y el vehículo se seleccionará automáticamente.</p></div><button type="button" className="close" onClick={onClose}>×</button></div><div className="plate-capture"><b>▣ Tomar foto de la placa</b><small>Usa la cámara del teléfono o selecciona una imagen.</small><PhotoSource onChange={e=>scanPlate(e.target.files?.[0])}/></div>{status&&<p className="ocr-status">{status}</p>}<div className="form-grid"><div className="field full"><label>Vehículo reconocido</label><select required value={form.vehicleId||''} onChange={e=>change('vehicleId',e.target.value)}><option value="">Esperando foto de placa…</option>{data.vehicles.map(v=><option key={v.id} value={v.id}>{vehicleFullLabel(v)}</option>)}</select></div><div className="field"><label>Fecha de salida</label><input required type="date" value={form.departureDate} readOnly/></div><div className="field"><label>Hora de salida</label><input required type="time" value={form.departureTime} readOnly/></div><div className="field"><label>Chofer</label><input required value={form.driver||''} onChange={e=>change('driver',e.target.value)} placeholder="Nombre del chofer"/></div><div className="field"><label>Origen</label><input required value={form.origin||''} onChange={e=>change('origin',e.target.value)} placeholder="Lugar de partida"/><button type="button" className="gps-button" onClick={useGps}>⌖ Usar mi ubicación GPS</button></div><div className="field"><label>Destino</label><input required value={form.destination||''} onChange={e=>change('destination',e.target.value)} placeholder="Lugar de destino"/></div><div className="field full"><label>Foto del odómetro de salida</label><PhotoSource onChange={e=>scanOdometer(e.target.files?.[0])}/><small className="field-help">El kilometraje se lee automáticamente de la foto.</small><input className="km-correction" type="number" min="0" value={form.startKm||''} onChange={e=>change('startKm',e.target.value)} placeholder="Solo corrige si la lectura no fue correcta"/></div></div><div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Confirmar salida</button></div></form></dialog>; }
function QuickReturn({data,onClose,onSave}) { const active=data.trips.filter(t=>!t.endKm); const [form,setForm]=useState({returnDate:today(),returnTime:now()}); const trip=active.find(t=>t.id===form.tripId); const change=(key,value)=>setForm(x=>({...x,[key]:value})); const submit=e=>{e.preventDefault();if(Number(form.endKm)<Number(trip.startKm))return alert('El kilometraje final no puede ser menor al de salida.');onSave({...trip,endKm:form.endKm,endPhoto:form.endPhoto||trip.endPhoto,returnDate:form.returnDate,returnTime:form.returnTime,status:'Finalizado'});}; return <dialog open><form onSubmit={submit}><div className="modal-head"><div><h2>Registrar retorno</h2><p>Completa el recorrido que regresó a la empresa.</p></div><button type="button" className="close" onClick={onClose}>×</button></div>{active.length===0?<p className="empty-message">No hay vehículos con un recorrido pendiente de retorno.</p>:<><div className="form-grid"><div className="field full"><label>Recorrido en ruta</label><select required value={form.tripId||''} onChange={e=>change('tripId',e.target.value)}><option value="">Seleccionar recorrido</option>{active.map(t=><option key={t.id} value={t.id}>{vehicleName(data,t.vehicleId)} · {t.driver} · {t.origin} → {t.destination}</option>)}</select></div><div className="field"><label>Fecha de retorno</label><input required type="date" value={form.returnDate} onChange={e=>change('returnDate',e.target.value)}/></div><div className="field"><label>Hora de retorno</label><input required type="time" value={form.returnTime} onChange={e=>change('returnTime',e.target.value)}/></div><div className="field"><label>Kilometraje de retorno</label><input required type="number" min={trip?.startKm||0} value={form.endKm||''} onChange={e=>change('endKm',e.target.value)}/></div><div className="field"><label>Foto del odómetro</label><PhotoSource onChange={e=>change('endPhoto',e.target.files?.[0]?.name||'Foto capturada')}/></div></div><div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Finalizar recorrido</button></div></>}</form></dialog>; }
function LegacyVehicleModal({record={},onClose,onSave}){const [form,setForm]=useState(record);const change=(k,v)=>setForm(x=>({...x,[k]:v}));const submit=e=>{e.preventDefault();onSave({...form,id:form.id||id()});};return <dialog open className="maintenance-modal"><form onSubmit={submit}><div className="maintenance-hero"><div><p className="eyebrow">FRUTOS TROPICALES EXPORT. PERÚ</p><h2>{record.id?'Editar vehículo':'Registrar vehículo'}</h2><p>Agrega un vehículo a la flota de forma rápida.</p></div><i className="hero-mango"/></div><button type="button" className="close maintenance-close" onClick={onClose}>×</button><div className="form-grid maintenance-grid-form"><div className="field"><label>Placa</label><input required value={form.plate||''} onChange={e=>change('plate',e.target.value)}/></div><div className="field"><label>Marca</label><input required value={form.brand||''} onChange={e=>change('brand',e.target.value)}/></div><div className="field"><label>Modelo</label><input required value={form.model||''} onChange={e=>change('model',e.target.value)}/></div><div className="field"><label>Año</label><input required type="number" value={form.year||''} onChange={e=>change('year',e.target.value)}/></div><div className="field"><label>Kilometraje inicial</label><input required type="number" min="0" value={form.km||''} onChange={e=>change('km',e.target.value)}/></div><div className="field"><label>Estado</label><select value={form.status||'Disponible'} onChange={e=>change('status',e.target.value)}><option>Disponible</option><option>En mantenimiento</option><option>Fuera de servicio</option></select></div></div><div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Guardar vehículo</button></div></form></dialog>;}
function FuelModalFast({record={},data,assignedVehicleId='',onClose,onSave}) { const [form,setForm]=useState(()=>({...record,vehicleId:record.vehicleId||assignedVehicleId||''}));const [status,setStatus]=useState('');const change=(k,v)=>setForm(x=>({...x,[k]:v}));const scan=async(file,type)=>{if(!file)return;setStatus('Leyendo fotografía…');try{const w=await createWorker('eng');const {data:{text}}=await w.recognize(file);await w.terminate();if(type==='receipt'){const info=receiptInfo(text);change('receipt',file.name);if(Number.isFinite(info.total))change('cost',info.total.toFixed(2));if(info.provider)change('provider',info.provider);setStatus(`${Number.isFinite(info.total)?`Monto final: S/ ${info.total.toFixed(2)}. `:''}${info.provider?`Grifo: ${info.provider}.`:''}`||'No se reconocieron monto ni grifo.');}else{const km=Math.max(...(text.match(/\b\d{3,7}(?:[.,]\d{3})*\b/g)||[]).map(x=>Number(x.replace(/\D/g,''))).filter(Boolean));change('kmPhoto',file.name);if(Number.isFinite(km)){change('km',String(km));setStatus(`Kilometraje reconocido: ${km.toLocaleString('es-PE')} km.`)}else setStatus('No se pudo leer el odómetro.');}}catch{setStatus('No se pudo leer la fotografía.');}};const submit=e=>{e.preventDefault();onSave({...form,id:form.id||id()});};return <dialog open className="quick-departure-modal"><form onSubmit={submit}><div className="modal-head"><div><p className="eyebrow">COMBUSTIBLE</p><h2>Registrar abastecimiento</h2></div><button type="button" className="close" onClick={onClose}>×</button></div><div className="form-grid"><div className="field"><label>{assignedVehicleId?'Vehículo asignado (puedes cambiarlo)':'Vehículo'}</label><select required value={form.vehicleId||''} onChange={e=>change('vehicleId',e.target.value)}><option value="">Seleccionar vehículo</option>{data.vehicles.map(v=><option key={v.id} value={v.id}>{vehicleLabel(v)}</option>)}</select></div><div className="field"><label>Fecha</label><input required type="date" value={form.date||today()} readOnly/></div><div className="field"><label>Grifo / proveedor</label><input required value={form.provider||''} onChange={e=>change('provider',e.target.value)}/></div><div className="field"><label>Monto final / costo total S/</label><input required type="number" min="0" step="0.01" value={form.cost||''} onChange={e=>change('cost',e.target.value)}/></div><div className="field full"><label>Foto del odómetro</label><input required type="file" accept="image/*" onChange={e=>scan(e.target.files?.[0],'km')}/></div><div className="field full"><label>Foto del comprobante</label><PhotoSource onChange={e=>scan(e.target.files?.[0],'receipt')}/></div></div>{status&&<p className="ocr-status">{status}</p>}<div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Guardar combustible</button></div></form></dialog>; }
function FuelModalReceipt({ record = {}, data, assignedVehicleId = '', isAdmin = false, onClose, onSave }) {
  const [form, setForm] = useState(() => ({ ...record, vehicleId: record.vehicleId || assignedVehicleId || '' }));
  const [receiptFile, setReceiptFile] = useState(null);
  const [status, setStatus] = useState('');
  const [saving, setSaving] = useState(false);
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
  const scanReceipt = async file => {
    if (!file) return;
    let preparedFile;
    try {
      setStatus('Comprimiendo foto…');
      preparedFile = await prepareImageForUpload(file);
    } catch (error) {
      setStatus(`No se aceptó la foto: ${error.message}`);
      return;
    }
    setReceiptFile(preparedFile);
    change('receipt', preparedFile.name);
    setStatus(`Foto lista para enviar (${imageSizeLabel(preparedFile.size)}).`);
    try {
      const readings = await readReceiptWithOcr(preparedFile);
      const info = mergeReceiptInfo(readings);
      const exactVehicle = data.vehicles.find(vehicle => plateKey(vehicle.plate) === plateKey(info.plate));
      const approximateVehicle = !exactVehicle && info.plate ? findVehicleFromPlateOcr(info.plate, data.vehicles)?.vehicle : null;
      const matchedVehicle = exactVehicle || approximateVehicle;
      setForm(current => ({
        ...current,
        provider: info.provider || current.provider || null,
        product: info.product || current.product || null,
        gallons: Number.isFinite(info.gallons) && info.gallons > 0 ? String(info.gallons) : current.gallons || null,
        km: Number.isFinite(info.odometer) && info.odometer > 0 ? String(info.odometer) : current.km || null,
        cost: Number.isFinite(info.total) ? info.total.toFixed(2) : current.cost || null,
        vehicleId: matchedVehicle?.id || current.vehicleId,
        documentDetails: info.details || [],
        reviewStatus: info.hasUsefulData ? 'Datos detectados' : 'Pendiente de revisión',
      }));
    } catch {
      change('reviewStatus', 'Pendiente de revisión');
    }
  };
  const submit = async event => {
    event.preventDefault();
    if (!receiptFile && !form.receiptPath) return alert('Primero toma una foto clara del comprobante.');
    if (!form.vehicleId) return alert('Selecciona el vehículo antes de enviar el comprobante.');
    setSaving(true);
    const saved = await onSave({ ...form, id: form.id || id(), receiptFile, reviewStatus: form.reviewStatus || 'Pendiente de revisión' });
    if (!saved) setSaving(false);
  };
  return <dialog open className="quick-departure-modal fuel-modal">
    <form onSubmit={submit}>
      <div className="modal-head"><div><p className="eyebrow">COMBUSTIBLE</p><h2>Enviar comprobante</h2></div><button type="button" className="close" onClick={onClose}>×</button></div>
      <section className="fuel-capture-start">
        <p className="eyebrow">COMPROBANTE</p><h3>Toma una foto clara</h3>
        <p>Solo envía la imagen. La oficina revisará la información del comprobante.</p>
        <label className="evidence-camera">◉ Tomar foto<input required={!form.receiptPath} type="file" accept="image/*" capture="environment" onChange={event => scanReceipt(event.target.files?.[0])}/></label>
        {receiptFile && <small className="photo-loaded">✓ Foto lista: {receiptFile.name}</small>}
      </section>
      <div className="form-grid fuel-basics">
        <div className="field"><label>{assignedVehicleId ? 'Vehículo asignado' : 'Vehículo'}</label><select required value={form.vehicleId || ''} onChange={event => change('vehicleId', event.target.value)}><option value="">Seleccionar vehículo</option>{data.vehicles.map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicleLabel(vehicle)}</option>)}</select>{assignedVehicleId && <small className="field-help">Se completa con tu vehículo asignado.</small>}</div>
        <div className="field"><label>Fecha de envío</label><input type="date" value={form.date || today()} readOnly/></div>
      </div>
      {status && <p className="ocr-status">{status}</p>}
      {isAdmin && form._saved && <p className="field-help">Como administrador puedes revisar la foto en la lista de comprobantes.</p>}
      <div className="form-actions"><button type="button" className="secondary" onClick={onClose} disabled={saving}>Cancelar</button><button className="primary" disabled={saving}>{saving ? 'Enviando comprobante…' : 'Enviar comprobante'}</button></div>
    </form>
  </dialog>;
}
function FuelModalSmart({record={},data,onClose,onSave}) { return <FuelModalFast record={record} data={data} onClose={onClose} onSave={onSave}/>; }
function FuelModal({record={},data,onClose,onSave}) { return <FuelModalSmart record={record} data={data} onClose={onClose} onSave={onSave}/>; }
function MaintenanceModal({record={},data,assignedVehicleId='',onClose,onSave}) {
  const [form,setForm]=useState(()=>({...record,vehicleId:record.vehicleId||assignedVehicleId||''}));
  const [status,setStatus]=useState('');
  const change=(key,value)=>setForm(current=>({...current,[key]:value}));

  useEffect(()=>{
    if(!record.vehicleId&&assignedVehicleId){
      setForm(current=>current.vehicleId?current:{...current,vehicleId:assignedVehicleId});
    }
  },[assignedVehicleId,record.vehicleId]);

  const scan=async(file,target='km')=>{
    if(!file)return;
    setStatus('Analizando la fotografía…');
    try{
      const worker=await createWorker('eng');
      const {data:{text}}=await worker.recognize(file);
      await worker.terminate();
      if(target==='plate'){
        const clean=text.toUpperCase().replace(/[^A-Z0-9]/g,'');
        const vehicle=data.vehicles.find(item=>clean.includes(String(item.plate||'').toUpperCase().replace(/[^A-Z0-9]/g,'')));
        change('platePhoto',file.name);
        if(vehicle){
          change('vehicleId',vehicle.id);
          setStatus(`Placa reconocida: ${vehicle.plate}.`);
        }else{
          setStatus('No se encontró la placa; selecciona el vehículo manualmente.');
        }
        return;
      }
      const values=(text.match(/\b\d{3,7}(?:[.,]\d{3})*\b/g)||[])
        .map(value=>Number(value.replace(/[^0-9]/g,'')))
        .filter(value=>value>0);
      const km=Math.max(...values);
      change('kmPhoto',file.name);
      if(Number.isFinite(km)){
        change('serviceKm',String(km));
        setStatus(`Odómetro reconocido: ${km.toLocaleString('es-PE')} km.`);
      }else{
        setStatus('No se pudo leer el odómetro; escríbelo manualmente.');
      }
    }catch{
      setStatus('No se pudo leer la foto. Procura buena luz y texto enfocado.');
    }
  };

  const submit=e=>{
    e.preventDefault();
    if(!String(form.type||'').trim())return alert('Escribe el servicio realizado antes de guardar.');
    if(!form.kmPhoto)return alert('Debes subir la foto del odómetro antes de guardar el mantenimiento.');
    onSave({...form,id:form.id||id()});
  };

  const canSave=Boolean(form.vehicleId&&String(form.type||'').trim()&&form.date&&form.serviceKm!==''&&form.nextDate&&form.nextKm!==''&&form.kmPhoto);

  return <dialog open className="maintenance-modal"><form onSubmit={submit}>
    <div className="maintenance-hero"><div><p className="eyebrow">FRUTOS TROPICALES EXPORT. PERÚ</p><h2>Mantenimiento del vehículo</h2><p>Un registro claro para cuidar la flota que mueve nuestra cosecha.</p></div><i className="hero-mango"/></div>
    <button type="button" className="close maintenance-close" onClick={onClose}>×</button>
    <div className="maintenance-steps"><span>1. Identifica</span><span>2. Registra</span><span>3. Programa</span></div>
    <section className="photo-capture"><label className="photo-card"><b>◫ Foto de placa</b><small>Selecciona el vehículo automáticamente</small><PhotoSource onChange={e=>scan(e.target.files?.[0],'plate')}/></label><label className="photo-card"><b>◉ Foto del odómetro</b><small>Completa el kilometraje del servicio</small><PhotoSource onChange={e=>scan(e.target.files?.[0],'km')}/></label></section>
    {status&&<p className="ocr-status">{status}</p>}
    <div className="form-grid maintenance-grid-form">
      <div className="field"><label>{assignedVehicleId?'Vehículo asignado (puedes cambiarlo)':'Vehículo'}</label><select required value={form.vehicleId||assignedVehicleId||''} onChange={e=>change('vehicleId',e.target.value)}><option value="">Seleccionar vehículo</option>{data.vehicles.map(vehicle=><option key={vehicle.id} value={vehicle.id}>{vehicleFullLabel(vehicle)}</option>)}</select><small className="field-help">Tu vehículo aparece por defecto. Puedes elegir otro si corresponde.</small></div>
      <div className="field"><label>Servicio realizado</label><input required value={form.type||''} onChange={e=>change('type',e.target.value)} placeholder="Escribe el trabajo realizado"/></div>
      <div className="field"><label>Fecha del servicio</label><input required type="date" value={form.date||today()} onChange={e=>change('date',e.target.value)}/></div>
      <div className="field"><label>Kilometraje del servicio</label><input required type="number" min="0" step="0.1" value={form.serviceKm||''} onChange={e=>change('serviceKm',e.target.value)} placeholder="Se completa con la foto o puedes escribirlo"/></div>
      <div className="field"><label>Próxima fecha</label><input required type="date" value={form.nextDate||''} onChange={e=>change('nextDate',e.target.value)}/></div>
      <div className="field"><label>Próximo kilometraje</label><input required type="number" min="0" step="0.1" value={form.nextKm||''} onChange={e=>change('nextKm',e.target.value)}/></div>
    </div>
    <div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" disabled={!canSave}>Guardar mantenimiento</button></div>
  </form></dialog>;
}
function RecordModal({type,record={},data,onClose,onSave}) { const [form,setForm]=useState(record); const [ocrStatus,setOcrStatus]=useState(''); const fields={vehicle:[['plate','Placa','text'],['brand','Marca','text'],['model','Modelo','text'],['year','Año','number'],['km','Kilometraje inicial','number'],['status','Estado','status'],['color','Color','text']],trip:[['vehicleId','Vehículo','vehicle'],['departureDate','Fecha de salida','date'],['departureTime','Hora de salida','time'],['driver','Chofer','text'],['origin','Origen','text'],['destination','Destino final','text'],['startKm','Kilometraje de salida','number'],['endKm','Kilometraje de retorno','number'],['platePhoto','Foto de placa','file'],['startPhoto','Foto odómetro salida','file'],['endPhoto','Foto odómetro retorno','file'],['notes','Observaciones','textarea']],maintenance:[['vehicleId','Vehículo','vehicle'],['platePhoto','Foto de placa (autocompletar vehículo)','ocrPlate'],['kmPhoto','Foto del odómetro (autocompletar km)','ocrKm'],['type','Servicio','maintenance'],['date','Fecha','date'],['serviceKm','Kilometraje servicio','number'],['nextDate','Próxima fecha','date'],['nextKm','Próximo kilometraje','number'],['notes','Observaciones','textarea']],fuel:[['vehicleId','Vehículo','vehicle'],['date','Fecha','date'],['provider','Grifo / proveedor','text'],['liters','Litros','number'],['cost','Costo total S/','number'],['km','Kilometraje','number'],['receipt','Foto comprobante','file']],expense:[['vehicleId','Vehículo','vehicle'],['date','Fecha','date'],['type','Tipo','expense'],['detail','Detalle','text'],['provider','Taller / proveedor','text'],['cost','Costo total S/','number'],['receipt','Foto comprobante','file']] }[type]; const change=(key,value)=>setForm(previous=>({...previous,[key]:value})); const scan=async(file,kind)=>{if(!file)return;setOcrStatus('Leyendo la foto…');try{const worker=await createWorker('eng');const {data:{text}}=await worker.recognize(file);await worker.terminate();const normalized=text.toUpperCase().replace(/[^A-Z0-9]/g,'');if(kind==='ocrPlate'){const vehicle=data.vehicles.find(v=>normalized.includes(String(v.plate||'').toUpperCase().replace(/[^A-Z0-9]/g,'')));setForm(previous=>({...previous,platePhoto:file.name,...(vehicle?{vehicleId:vehicle.id}:{})}));setOcrStatus(vehicle?`Placa reconocida: ${vehicle.plate}. Vehículo seleccionado.`:'No se encontró una placa registrada. Selecciona el vehículo manualmente.');}else{const values=(text.match(/\b\d{3,7}(?:[.,]\d{3})*\b/g)||[]).map(value=>Number(value.replace(/[^0-9]/g,''))).filter(value=>value>0);const km=Math.max(...values);setForm(previous=>({...previous,kmPhoto:file.name,...(Number.isFinite(km)?{serviceKm:String(km)}:{})}));setOcrStatus(Number.isFinite(km)?`Kilometraje reconocido: ${km.toLocaleString('es-PE')} km.`:'No se pudo leer el kilometraje. Escríbelo manualmente.');}}catch{setOcrStatus('No se pudo leer la foto. Verifica conexión, iluminación o ingresa el dato manualmente.');}}; const submit=e=>{e.preventDefault();if(type==='trip'&&form.endKm&&Number(form.endKm)<Number(form.startKm))return alert('El kilometraje final no puede ser menor al inicial.');onSave(type==='trip'?'trips':type==='fuel'?'fuels':type==='expense'?'expenses':type==='vehicle'?'vehicles':'maintenance',{...form,id:form.id||id()});}; const options={status:['Disponible','En ruta','En mantenimiento','Fuera de servicio'],maintenance:['Afinamiento general','Cambio de aceite y filtros','Revisión de frenos','Rotación / cambio de neumáticos','Revisión técnica','Reparación correctiva','Otro'],expense:['Parche de llanta','Cambio de neumático','Reparación mecánica','Repuesto','Mano de obra','Lavado','Peaje','Otro']}; return <dialog open><form onSubmit={submit}><div className="modal-head"><h2>{record.id?'Editar':'Agregar'} registro</h2><button type="button" className="close" onClick={onClose}>×</button></div>{type==='maintenance'&&<p className="ocr-note">Primero toma las dos fotos: la placa selecciona el vehículo y el odómetro completa el kilometraje. Puedes corregir cualquier dato antes de guardar.</p>}<div className="form-grid">{fields.map(([key,label,kind])=><div className={`field ${kind==='textarea'||kind==='file'||kind.startsWith('ocr')?'full':''}`} key={key}><label>{label}</label>{kind==='vehicle'?<select value={form[key]||''} onChange={e=>change(key,e.target.value)} required><option value="">Seleccionar vehículo</option>{data.vehicles.map(v=><option value={v.id} key={v.id}>{vehicleLabel(v)}</option>)}</select>:options[kind]?<select value={form[key]||options[kind][0]} onChange={e=>change(key,e.target.value)}>{options[kind].map(x=><option key={x}>{x}</option>)}</select>:kind==='textarea'?<textarea value={form[key]||''} onChange={e=>change(key,e.target.value)}/>:kind==='file'?<input type="file" accept="image/*" onChange={e=>change(key,e.target.files?.[0]?.name||'Foto capturada')}/>:kind.startsWith('ocr')?<input type="file" accept="image/*" onChange={e=>scan(e.target.files?.[0],kind)}/>:<input type={kind} value={form[key]||''} onChange={e=>change(key,e.target.value)} required={!['endKm','nextDate','nextKm','notes'].includes(key)}/>}</div>)}</div>{ocrStatus&&<p className="ocr-status">{ocrStatus}</p>}<div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Guardar</button></div></form></dialog>; }

// Versión actualizada: reemplaza el año por el tipo de propiedad del vehículo.
function VehicleModal({ record = {}, onClose, onSave }) {
  const [form, setForm] = useState(record);
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));

  const submit = event => {
    event.preventDefault();
    // Un vehículo nuevo no debe traer id: Supabase genera el identificador al insertarlo.
    // Si se envía un id aquí, el guardado se interpreta como una edición de un registro inexistente.
    onSave({ ...form });
  };

  return <dialog open className="maintenance-modal"><form onSubmit={submit}>
    <div className="maintenance-hero"><div>
      <p className="eyebrow">FRUTOS TROPICALES EXPORT. PERÚ</p>
      <h2>{record.id ? 'Editar vehículo' : 'Registrar vehículo'}</h2>
      <p>Agrega un vehículo a la flota de forma rápida.</p>
    </div><i className="hero-mango" /></div>
    <button type="button" className="close maintenance-close" onClick={onClose}>×</button>
    <div className="form-grid maintenance-grid-form">
      <div className="field"><label>Placa</label><input required value={form.plate || ''} onChange={event => change('plate', event.target.value)} /></div>
      <div className="field"><label>Tipo de vehículo</label><select required value={form.vehicle_type === 'Camioneta' ? 'Carro' : (form.vehicle_type || 'Carro')} onChange={event => change('vehicle_type', event.target.value)}><option>Moto</option><option>Carro</option><option>Otro</option></select></div>
      <div className="field"><label>Tipo de propiedad</label><select required value={form.ownership || ''} onChange={event => change('ownership', event.target.value)}><option value="">Seleccionar</option><option value="Propio">Propiedad de la empresa</option><option value="Alquilado">Alquilado por el usuario</option><option value="Alquilado por la empresa">Alquilado por la empresa</option></select></div>
      <div className="field"><label>Estado</label><select value={form.status || 'Disponible'} onChange={event => change('status', event.target.value)}><option>Disponible</option><option>En mantenimiento</option><option>Fuera de servicio</option></select></div>
    </div>
    <div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary">Guardar vehículo</button></div>
  </form></dialog>;
}

const odometerStoragePaths = new WeakMap();
const preparedImageFiles = new WeakSet();
const MAX_IMAGE_SOURCE_BYTES = 12 * 1024 * 1024;
const MAX_IMAGE_UPLOAD_BYTES = 3 * 1024 * 1024;
const MAX_IMAGE_SIDE = 1600;
const SUPPORTED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const imageSizeLabel = bytes => `${Math.max(1, Math.round(bytes / 1024))} KB`;
const isSupportedImage = file => {
  if (!file) return false;
  return SUPPORTED_IMAGE_TYPES.has(String(file.type || '').toLowerCase()) || /\.(jpe?g|png|webp)$/i.test(file.name || '');
};

// La foto se reduce en el propio teléfono antes de enviarse a Storage. Así la
// base de datos solo conserva la ruta y los archivos no crecen sin control.
const prepareImageForUpload = async originalFile => {
  if (!originalFile) throw new Error('Selecciona una fotografía.');
  if (preparedImageFiles.has(originalFile)) return originalFile;
  if (!isSupportedImage(originalFile)) throw new Error('Solo se permiten fotografías JPG, PNG o WebP. No se aceptan videos.');
  if (originalFile.size > MAX_IMAGE_SOURCE_BYTES) throw new Error('La fotografía supera 12 MB. Toma otra con menor resolución.');

  const objectUrl = URL.createObjectURL(originalFile);
  try {
    const image = await new Promise((resolve, reject) => {
      const element = new Image();
      element.onload = () => resolve(element);
      element.onerror = () => reject(new Error('No se pudo preparar esta fotografía.'));
      element.src = objectUrl;
    });
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(image.naturalWidth || image.width, image.naturalHeight || image.height));
    const width = Math.max(1, Math.round((image.naturalWidth || image.width) * scale));
    const height = Math.max(1, Math.round((image.naturalHeight || image.height) * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    canvas.getContext('2d', { alpha: false }).drawImage(image, 0, 0, width, height);
    let quality = 0.8;
    let blob = null;
    while (quality >= 0.5) {
      blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', quality));
      if (blob && blob.size <= MAX_IMAGE_UPLOAD_BYTES) break;
      quality -= 0.1;
    }
    if (!blob || blob.size > MAX_IMAGE_UPLOAD_BYTES) throw new Error('No se pudo reducir la foto a menos de 3 MB. Toma otra más cerca y enfocada.');
    const baseName = (originalFile.name || 'foto').replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '-').replace(/^-+|-+$/g, '') || 'foto';
    const file = new File([blob], `${baseName}.jpg`, { type: 'image/jpeg', lastModified: Date.now() });
    preparedImageFiles.add(file);
    return file;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
};

const uploadOdometerPhoto = async (file, stage) => {
  const { data: { user } } = await supabase.auth.getUser();
  if (!user) throw new Error('Debes iniciar sesión para guardar la foto.');
  const extension = ({ 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' })[file.type] || 'jpg';
  const path = `odometer/${user.id}/${stage}/${crypto.randomUUID()}.${extension}`;
  const { error } = await supabase.storage.from('vehicle-evidence').upload(path, file, { contentType: file.type || 'image/jpeg', upsert: false });
  if (error) throw error;
  odometerStoragePaths.set(file, path);
  return path;
};

function PhotoSource({ onChange, onStored, accept = 'image/*', withCamera = true, showPreview = false }) {
  const [fileName, setFileName] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  useEffect(() => () => { if (previewUrl) URL.revokeObjectURL(previewUrl); }, [previewUrl]);
  const select = async event => {
    const input = event.currentTarget;
    const originalFile = input.files?.[0];
    if (!originalFile) return;
    const labelText = input.closest('.field')?.querySelector(':scope > label')?.textContent?.toLowerCase() || '';
    let file;
    try {
      setFileName('Preparando foto…');
      file = await prepareImageForUpload(originalFile);
    } catch (error) {
      setFileName(`No se aceptó la foto: ${error.message}`);
      input.value = '';
      return;
    }
    if (showPreview) setPreviewUrl(URL.createObjectURL(file));
    const accepted = await onChange({ target: { files: [file] } });
    if (accepted === false) {
      setPreviewUrl('');
      setFileName('No se pudo adjuntar la foto. Inténtalo nuevamente.');
      input.value = '';
      return;
    }
    const stage = labelText.includes('odómetro') && labelText.includes('salida') ? 'departure' : labelText.includes('odómetro') && (labelText.includes('final') || labelText.includes('retorno')) ? 'return' : '';
    setFileName(stage ? 'Guardando foto en la nube…' : `✓ Foto preparada: ${imageSizeLabel(file.size)}`);
    if (stage) {
      try {
        const path = await uploadOdometerPhoto(file, stage);
        onStored?.({ file, path });
        setFileName(`✓ Foto guardada: ${imageSizeLabel(file.size)}`);
      } catch (error) {
        setFileName(`Foto seleccionada, pero no se pudo guardar: ${error.message}`);
      }
    }
  };
  return <div className="photo-source">{withCamera && <label>◉ Tomar foto<input type="file" accept={accept} capture="environment" onChange={select} /></label>}<label>▣ Elegir de galería<input type="file" accept={accept} onChange={select} /></label>{fileName && <small className="photo-loaded">{fileName}</small>}{showPreview && previewUrl && <figure className="odometer-photo-preview"><img src={previewUrl} alt="Vista previa de la foto adjuntada" /><figcaption>Vista previa de la foto que se guardará</figcaption></figure>}</div>;
}

function GpsLocationReference({ point }) {
  const url = googleMapsLocationUrl(point);
  if (!url) return null;
  const plusCode = encodePlusCode(point.lat, point.lng);
  return <div className="gps-location-reference">
    <GpsPinMap point={point} />
    <small className="gps-coordinate-note">Punto GPS exacto: {formatGpsCoordinates(point)}</small>
    {plusCode && <small className="gps-plus-code">Código de ubicación (Google): <b>{plusCode}</b></small>}
    <a className="gps-map-link" href={url} target="_blank" rel="noreferrer">Ver en Google Maps ↗</a>
  </div>;
}

// Mapa pequeño con un pin en el punto GPS del formulario (OpenStreetMap, sin costo).
function GpsPinMap({ point }) {
  const element = useRef(null);
  const map = useRef(null);
  const marker = useRef(null);
  const lat = Number(point?.lat);
  const lng = Number(point?.lng);
  const accuracy = Number(point?.accuracy);
  useEffect(() => {
    if (!element.current || !Number.isFinite(lat) || !Number.isFinite(lng)) return undefined;
    if (!map.current) {
      map.current = L.map(element.current, { zoomControl: true, attributionControl: true, scrollWheelZoom: false, tap: false });
      L.tileLayer('https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png', { attribution: '© OpenStreetMap', maxNativeZoom: 19, maxZoom: 20 }).addTo(map.current);
      marker.current = L.marker([lat, lng], { icon: L.divIcon({ className: 'gps-pin-icon', html: '<span></span>', iconSize: [30, 40], iconAnchor: [15, 38] }) }).addTo(map.current);
    }
    marker.current.setLatLng([lat, lng]);
    map.current.setView([lat, lng], Number.isFinite(accuracy) && accuracy > 60 ? 16 : 17);
    const timer = window.setTimeout(() => map.current?.invalidateSize({ pan: false }), 200);
    return () => window.clearTimeout(timer);
  }, [lat, lng, accuracy]);
  useEffect(() => () => { map.current?.remove(); map.current = null; marker.current = null; }, []);
  return <div ref={element} className="gps-pin-map" role="img" aria-label="Mapa con la ubicación GPS registrada" />;
}

function DepartureGpsRequired({ data, drivers = [], driverName = '', driverId = '', assignedVehicleId = '', assignedVehicleLabel = '', onClose, onSave }) {
  const [form, setForm] = useState({ departureDate: today(), departureTime: now(), driver: driverName, driverProfileId: driverId, vehicleId: assignedVehicleId });
  const [status, setStatus] = useState('');
  const [gpsReady, setGpsReady] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(true);
  const [clock, setClock] = useState(now());
  const [photoSelected, setPhotoSelected] = useState(false);
  const [dateError, setDateError] = useState('');
  const autoGpsRequested = useRef(false);
  const gpsAttempts = useRef(0);
  const assignedVehicle = data.vehicles.find(vehicle => String(vehicle.id) === String(assignedVehicleId));
  const assignedLabel = assignedVehicle ? vehicleLabel(assignedVehicle) : assignedVehicleLabel;
  const pendingTrip = data.trips.find(trip => isTripOpen(trip) && (
    (driverId && String(trip.driver || '') === String(driverId)) ||
    (!driverId && form.driverProfileId && String(trip.driverProfileId || '') === String(form.driverProfileId)) ||
    (form.vehicleId && String(trip.vehicleId || '') === String(form.vehicleId))
  ));
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
  useEffect(() => {
    if (form.departureDate && !isRecentTripDate(form.departureDate)) {
      setDateError('Solo puedes seleccionar hoy o los dos días anteriores.');
      setForm(current => ({ ...current, departureDate: today() }));
    }
  }, [form.departureDate]);
  const selectDriver = value => {
    const selected = drivers.find(driver => String(driver.id) === String(value));
    setForm(current => ({ ...current, driverProfileId: value, driver: selected?.full_name || '' }));
  };
  useEffect(() => {
    if (driverId) setForm(current => ({ ...current, driver: driverName, driverProfileId: driverId }));
  }, [driverId, driverName]);
  useEffect(() => { if (assignedVehicleId) change('vehicleId', assignedVehicleId); }, [assignedVehicleId]);
  useEffect(() => { const timer = setInterval(() => { const time = now(); setClock(time); setForm(current => ({ ...current, departureTime: time })); }, 1000); return () => clearInterval(timer); }, []);
  const ocr = async file => {
    if (!file) return false;
    setPhotoSelected(false);
    change('startPhoto', '');
    setStatus('Foto adjuntada. Puedes revisarla abajo mientras se guarda; escribe manualmente el kilometraje mostrado.');
    return true;
  };
  const storeDeparturePhoto = ({ path }) => {
    change('startPhoto', path);
    setPhotoSelected(true);
    setStatus('Foto guardada correctamente. Revisa la vista previa y escribe manualmente el kilometraje mostrado.');
  };
  const gps = () => {
    gpsAttempts.current += 1;
    if (!navigator.geolocation) {
      setGpsLoading(false);
      setStatus('Este navegador no permite GPS.');
      window.alert('Este navegador no permite obtener la ubicación GPS. Activa la ubicación del celular y vuelve a “Registrar salida”.');
      return;
    }
    setGpsLoading(true);
    setStatus('Obteniendo ubicación y dirección…');
    getPreciseGpsPosition(navigator.geolocation).then(async position => {
      const { latitude, longitude, accuracy } = position.coords;
      // El primer punto del recorrido es el origen real. Se conserva para
      // impedir que una llegada se confirme en la misma ubicación.
      const departurePoint = {
        lat: latitude,
        lng: longitude,
        accuracy: Math.round(accuracy),
        timestamp: Date.now(),
        at: new Date().toISOString(),
      };
      let origin = `GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
      change('origin', origin);
      change('routePoints', [departurePoint]);
      change('gpsAccuracy', Math.round(accuracy));
      setGpsReady(true);
      setGpsLoading(false);
      setStatus('Ubicación GPS registrada. Buscando la dirección…');
      try { origin = await reverseGeocodeGpsAddress(latitude, longitude, origin); } catch {}
      origin = withPlusCode(origin, latitude, longitude);
      change('origin', origin);
      setStatus(`Origen GPS registrado con precisión aproximada de ${Math.round(accuracy)} m.`);
    }).catch(error => {
      setGpsReady(false);
      setGpsLoading(false);
      if (error?.code !== 1 && gpsAttempts.current < 2) {
        setGpsLoading(true);
        setStatus('No se obtuvo la ubicación. Realizando un segundo intento automático…');
        window.setTimeout(gps, 1200);
        return;
      }
      setStatus(error?.code === 1
        ? 'Chrome tiene bloqueada la ubicación. Pulsa el candado del navegador, permite “Ubicación” y vuelve a abrir este formulario.'
        : error?.accuracy
          ? `La ubicación solo alcanzó una precisión de ±${error.accuracy} m. Abre el formulario desde un celular con el GPS activado.`
          : 'No se pudo obtener el GPS automáticamente. Activa la ubicación del celular y vuelve a abrir este formulario.');
      window.alert(error?.code === 1
        ? 'Chrome tiene bloqueada la ubicación. Pulsa el candado o ajustes del sitio, permite “Ubicación” y vuelve a abrir “Registrar salida”.'
        : 'Activa la ubicación (GPS) de tu celular. Después vuelve a “Registrar salida”.');
    });
  };
  useEffect(() => {
    if (pendingTrip || autoGpsRequested.current) return;
    autoGpsRequested.current = true;
    gps();
  }, [Boolean(pendingTrip)]);
  const submit = event => {
    event.preventDefault();
    if (pendingTrip) return alert('Primero debes registrar la llegada de tu salida pendiente.');
    if (!gpsReady) return;
    if (!isRecentTripDate(form.departureDate)) return alert('Selecciona la fecha de hoy o uno de los dos días anteriores.');
    if (!photoSelected) return alert('Debes subir la foto del tablero y esperar a que termine de guardarse.');
    if (!isPositiveKilometer(form.startKm)) return alert('Escribe manualmente un kilometraje de salida válido.');
    onSave({ ...form, id: id(), departureTime: now(), status: 'En ruta' });
  };
  return <><dialog open className="quick-departure-modal"><form className="departure-form" onSubmit={submit}><div className="modal-head"><div><p className="eyebrow">SALIDA</p><h2>Registrar salida rápida</h2></div><button type="button" className="close" onClick={onClose}>×</button></div><p className="live-clock">Hora actual: <b>{clock}</b></p>{pendingTrip ? <><p className="empty-message">Ya tienes una salida pendiente con <b>{vehicleName(data, pendingTrip.vehicleId)}</b>. Registra primero tu llegada para iniciar otro recorrido.</p><div className="form-actions"><button type="button" className="primary" onClick={onClose}>Entendido</button></div></> : <>{status && <p className="ocr-status" aria-live="polite">{status}</p>}<div className="form-grid"><div className="field full"><label>Vehículo asignado</label><select required value={form.vehicleId || ''} onChange={event => change('vehicleId', event.target.value)}>{assignedVehicleId && <option value={assignedVehicleId}>{assignedLabel || 'Vehículo asignado'}</option>}{!assignedVehicleId && <option value="">Seleccionar vehículo</option>}{data.vehicles.filter(vehicle => String(vehicle.id) !== String(assignedVehicleId)).map(vehicle => <option key={vehicle.id} value={vehicle.id}>{vehicleLabel(vehicle)}</option>)}</select><small className="field-help">Tu vehículo aparece por defecto. Cámbialo solo si ese día utilizas otra movilidad.</small></div><div className="field"><label>Fecha</label><input required type="date" min={dateDaysAgo(2)} max={today()} value={form.departureDate} onChange={event => change('departureDate', event.target.value)} /></div><div className="field"><label>Hora</label><input type="time" step="1" value={form.departureTime} readOnly /></div><div className="field"><label>Conductor asignado</label><select required value={form.driverProfileId || ''} onChange={event => selectDriver(event.target.value)}><option value="">Seleccionar conductor</option>{drivers.map(driver => <option key={driver.id} value={driver.id}>{driver.full_name}</option>)}</select><small className="field-help">Tu usuario aparece por defecto. Selecciona otro conductor solo cuando corresponda.</small></div><div className="field full"><label>Origen detectado por GPS</label><input required value={form.origin || ''} readOnly placeholder={gpsLoading ? 'Obteniendo GPS…' : 'GPS no disponible'} /><GpsLocationReference point={form.routePoints?.[0]} /></div><div className="field full"><label>Foto del odómetro de salida</label><PhotoSource onChange={event => ocr(event.target.files?.[0])} onStored={storeDeparturePhoto} showPreview /></div><div className="field full"><label>Kilometraje de salida</label><input required type="text" inputMode="decimal" pattern="\d+(?:\.\d+)?" value={form.startKm || ''} onChange={event => change('startKm', normalizeKilometerInput(event.target.value))} placeholder="Escribe el kilometraje que muestra el tablero" /><small className="field-help">La foto es obligatoria y podrás revisarla aquí. Después escribe manualmente el kilometraje que aparece en el tablero.</small></div></div><div className="form-actions"><button type="button" className="secondary" onClick={onClose}>Cancelar</button><button className="primary" disabled={!gpsReady || !photoSelected || !form.driverProfileId || !isPositiveKilometer(form.startKm)}>Confirmar salida</button></div></>}</form></dialog>{!pendingTrip && <EvidenceInjector />}</>;
}

function ArrivalSimple({ data, driverName = '', driverId = '', onClose, onSave }) {
  const active = data.trips.filter(trip => isTripOpen(trip) && (driverId ? String(trip.driver || '') === String(driverId) : !driverName || String(trip.driver || '').trim().toLowerCase() === String(driverName).trim().toLowerCase()));
  const [form, setForm] = useState(() => ({ returnDate: today(), returnTime: now(), tripId: active.length === 1 ? active[0].id : '' }));
  const [status, setStatus] = useState('');
  const [gpsStatus, setGpsStatus] = useState('');
  const [gpsReady, setGpsReady] = useState(false);
  const [gpsLoading, setGpsLoading] = useState(true);
  const [photoSelected, setPhotoSelected] = useState(false);
  const [saving, setSaving] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [dateError, setDateError] = useState('');
  const [clock, setClock] = useState(now());
  const autoGpsRequested = useRef(false);
  const gpsAttempts = useRef(0);
  const trip = active.find(item => item.id === form.tripId);
  const change = (key, value) => setForm(current => ({ ...current, [key]: value }));
  useEffect(() => {
    if (form.returnDate && !isRecentTripDate(form.returnDate)) {
      setDateError('Solo puedes seleccionar hoy o los dos días anteriores.');
      setForm(current => ({ ...current, returnDate: today() }));
    }
  }, [form.returnDate]);
  useEffect(() => { if (active.length === 1) change('tripId', active[0].id); }, [active.length, active[0]?.id]);
  useEffect(() => {
    const timer = setInterval(() => {
      const time = now();
      setClock(time);
      setForm(current => ({ ...current, returnTime: time }));
    }, 1000);
    return () => clearInterval(timer);
  }, []);
  const gps = () => {
    gpsAttempts.current += 1;
    setSubmitError('');
    if (!navigator.geolocation) {
      setGpsLoading(false);
      const message = 'Este navegador no permite obtener la ubicación GPS.';
      setGpsStatus(message);
      setSubmitError(message);
      window.alert('Este navegador no permite obtener la ubicación GPS. Activa la ubicación del celular y vuelve a abrir “Registrar llegada”.');
      return;
    }
    setGpsReady(false);
    setGpsLoading(true);
    setGpsStatus('Obteniendo ubicación y dirección…');
    getPreciseGpsPosition(navigator.geolocation).then(async position => {
      const { latitude, longitude, accuracy } = position.coords;
      const arrivalPoint = {
        lat: latitude,
        lng: longitude,
        accuracy: Math.round(accuracy),
        timestamp: Date.now(),
        at: new Date().toISOString(),
      };
      const coordinates = `GPS: ${latitude.toFixed(6)}, ${longitude.toFixed(6)}`;
      change('destination', coordinates);
      change('arrivalPoint', arrivalPoint);
      change('gpsAccuracy', Math.round(accuracy));
      setGpsReady(true);
      setGpsLoading(false);
      setGpsStatus('Ubicación GPS registrada. Buscando la dirección…');
      let destination = coordinates;
      try { destination = await reverseGeocodeGpsAddress(latitude, longitude, destination); } catch {}
      destination = withPlusCode(destination, latitude, longitude);
      change('destination', destination);
      setGpsStatus(`Destino GPS registrado con precisión aproximada de ${Math.round(accuracy)} m.`);
    }).catch(error => {
      setGpsReady(false);
      setGpsLoading(false);
      if (error?.code !== 1 && gpsAttempts.current < 2) {
        setGpsLoading(true);
        setGpsStatus('No se obtuvo la ubicación. Realizando un segundo intento automático…');
        window.setTimeout(gps, 1200);
        return;
      }
      const message = error?.code === 1
        ? 'Chrome tiene bloqueada la ubicación. Pulsa el candado del navegador, permite “Ubicación” y vuelve a abrir este formulario.'
        : error?.accuracy
          ? `La ubicación solo alcanzó una precisión de ±${error.accuracy} m. Abre el formulario desde un celular con el GPS activado.`
        : error?.code === 3
          ? 'El GPS demoró demasiado después de dos intentos automáticos. Activa la ubicación y vuelve a abrir este formulario.'
          : 'No se pudo obtener la ubicación. Activa el GPS del equipo y vuelve a abrir este formulario.';
      setGpsStatus(message);
      setSubmitError(message);
      window.alert(error?.code === 1
        ? 'Chrome tiene bloqueada la ubicación. Pulsa el candado o ajustes del sitio, permite “Ubicación” y vuelve a abrir “Registrar llegada”.'
        : 'Activa la ubicación (GPS) de tu celular. Después vuelve a abrir “Registrar llegada”.');
    });
  };
  useEffect(() => {
    if (!active.length || autoGpsRequested.current) return;
    autoGpsRequested.current = true;
    gps();
  }, [active.length]);
  const odometer = async file => {
    if (!file) return false;
    setSubmitError('');
    setPhotoSelected(false);
    change('endPhoto', '');
    setStatus('Foto adjuntada. Puedes revisarla abajo mientras se guarda; escribe manualmente el kilometraje final.');
    return true;
  };
  const storeArrivalPhoto = ({ path }) => {
    change('endPhoto', path);
    setPhotoSelected(true);
    setStatus('Foto guardada correctamente. Revisa la vista previa y escribe manualmente el kilometraje final.');
  };
  const submit = async event => {
    event.preventDefault();
    if (saving) return;
    setSubmitError('');
    if (!isRecentTripDate(form.returnDate)) {
      setSubmitError('Selecciona la fecha de hoy o uno de los dos días anteriores.');
      return;
    }
    const departurePoint = trip?.routePoints?.[0];
    const distance = departurePoint && form.arrivalPoint ? gpsDistanceMeters(departurePoint, form.arrivalPoint) : null;
    // La dirección devuelta por el mapa puede ser idéntica para distintos puntos
    // de una carretera extensa. Solo usamos el texto como respaldo cuando el
    // recorrido antiguo no conserva coordenadas para calcular la distancia real.
    const samePlace = !Number.isFinite(distance)
      && Boolean(trip?.origin && form.destination && normalizePlace(trip.origin) === normalizePlace(form.destination));
    const validationError = arrivalSubmissionError({
      hasTrip: Boolean(trip),
      gpsReady,
      destination: form.destination,
      photoSelected,
      departureKm: trip?.startKm,
      arrivalKm: form.endKm,
      samePlace,
      distanceMeters: distance,
    });
    if (validationError) {
      setSubmitError(validationError);
      if (samePlace || (Number.isFinite(distance) && distance < 100)) {
        setGpsReady(false);
        setGpsStatus(validationError);
      }
      return;
    }
    setSaving(true);
    setStatus('Guardando llegada y cerrando el recorrido…');
    // La llegada se agrega al mismo historial de puntos que transmite el
    // vehículo. Así queda guardada la coordenada exacta aun cuando el nombre
    // de la calle que devuelve el mapa sea aproximado.
    const routePoints = [...(trip.routePoints || [])];
    if (form.arrivalPoint && !routePoints.some(point => Number(point.timestamp) === Number(form.arrivalPoint.timestamp))) {
      routePoints.push(form.arrivalPoint);
    }
    const registered = await onSave({ ...trip, endKm: form.endKm, endPhoto: form.endPhoto, returnDate: form.returnDate, returnTime: now(), destination: form.destination, routePoints, status: 'Finalizado' });
    if (!registered) {
      setSaving(false);
      setSubmitError('La llegada no se pudo guardar. Revisa el mensaje mostrado e inténtalo nuevamente.');
    }
  };
  return (
    <dialog open className="quick-departure-modal">
      <form className="arrival-form" onSubmit={submit} noValidate>
        <div className="modal-head">
          <div><p className="eyebrow">LLEGADA</p><h2>Registrar llegada</h2></div>
          <button type="button" className="close" onClick={onClose}>×</button>
        </div>
        <p className="live-clock">Hora actual: <b>{clock}</b></p>
        {gpsStatus && <p className="ocr-status">{gpsStatus}</p>}
        {status && <p className="ocr-status" aria-live="polite">{status}</p>}
        {active.length === 0 ? <p className="empty-message">No hay una salida pendiente.</p> : <>
          <div className="form-grid">
            <div className="field full">
              <label>Vehículo en ruta</label>
              {active.length === 1
                ? <input value={vehicleName(data, active[0].vehicleId)} readOnly />
                : <select required value={form.tripId || ''} onChange={event => change('tripId', event.target.value)}>
                    <option value="">Seleccionar vehículo</option>
                    {active.map(item => <option key={item.id} value={item.id}>{vehicleName(data, item.vehicleId)} · {item.driver}</option>)}
                  </select>}
              <small className="field-help">Corresponde al vehículo con el que registraste tu salida.</small>
            </div>
            <div className="field full"><label>Fecha</label><input required type="date" min={dateDaysAgo(2)} max={today()} value={form.returnDate} onChange={event => change('returnDate', event.target.value)} /></div>
            <div className="field full">
              <label>Destino real</label>
              <input required value={form.destination || ''} readOnly placeholder={gpsLoading ? 'Obteniendo GPS…' : 'GPS no disponible'} />
              <GpsLocationReference point={form.arrivalPoint} />
            </div>
            <div className="field full">
              <label>Foto del odómetro final</label>
              <PhotoSource onChange={event => odometer(event.target.files?.[0])} onStored={storeArrivalPhoto} showPreview />
            </div>
            <div className="field full">
              <label>Kilometraje final</label>
              <input required type="text" inputMode="decimal" pattern="\d+(?:\.\d+)?" value={form.endKm || ''} onChange={event => { change('endKm', normalizeKilometerInput(event.target.value)); setSubmitError(''); }} placeholder="Escribe el kilometraje que muestra el tablero" />
              <small className="field-help">La foto es obligatoria y podrás revisarla aquí. Después escribe manualmente el kilometraje final; debe ser mayor al de salida.</small>
            </div>
          </div>
          {submitError && <p className="arrival-submit-error" role="alert">{submitError}</p>}
          <div className="form-actions">
            <button type="button" className="secondary" onClick={onClose} disabled={saving}>Cancelar</button>
            <button type="button" className="primary" disabled={saving} onClick={submit}>{saving ? 'Guardando llegada…' : 'Confirmar llegada'}</button>
          </div>
        </>}
      </form>
    </dialog>
  );
}

function AppUpdateNotice() {
  const [update, setUpdate] = useState(null);
  const [hidden, setHidden] = useState(false);
  useEffect(() => {
    let active = true;
    const check = () => checkForAppUpdate().then(result => { if (active) setUpdate(result); });
    check();
    const onVisible = () => { if (document.visibilityState === 'visible') check(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { active = false; document.removeEventListener('visibilitychange', onVisible); };
  }, []);
  if (!update || hidden) return null;
  return <div className="app-update-notice" role="alert">
    <div className="app-update-text"><strong>Hay una nueva versión de la app</strong><span>{update.notes || 'Toca Actualizar para instalarla.'}</span></div>
    <div className="app-update-actions">
      <button type="button" className="app-update-later" onClick={() => setHidden(true)}>Luego</button>
      <button type="button" className="app-update-button" onClick={() => openAppUpdate(update.apkUrl).catch(() => {})}>Actualizar</button>
    </div>
  </div>;
}

createRoot(document.getElementById('root')).render(<><App /><AppUpdateNotice /></>);

if ('serviceWorker' in navigator) {
  window.addEventListener('load', async () => {
    try {
    const workerVersion = 'v121';
      const workerUrl = `./sw.js?v=${workerVersion}`;
      const previous = await navigator.serviceWorker.getRegistration('./');
      const needsReplacement = Boolean(previous && !previous.active?.scriptURL.includes(`v=${workerVersion}`));
      if (needsReplacement) {
        await previous.unregister();
        navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload(), { once: true });
      }
      const registration = await navigator.serviceWorker.register(workerUrl, { scope: './', updateViaCache: 'none' });
      await registration.update();
    } catch {}
  });
}
