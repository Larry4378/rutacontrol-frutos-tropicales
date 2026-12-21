import { Capacitor, registerPlugin } from '@capacitor/core';

// Aviso de versión nueva del APK. La versión publicada se lee de public/app-version.json.
const AppUpdate = registerPlugin('AppUpdate');

export const isNativeAndroidApp = () => Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android';

export function isNewerVersion(installedCode, latest) {
  const installed = Number(installedCode);
  const published = Number(latest?.versionCode);
  return Number.isFinite(installed) && Number.isFinite(published) && published > installed && Boolean(latest?.apkUrl);
}

export async function checkForAppUpdate(fetchImpl = fetch) {
  if (!isNativeAndroidApp()) return null;
  try {
    const [installed, response] = await Promise.all([
      AppUpdate.getInfo(),
      fetchImpl(`./app-version.json?t=${Date.now()}`, { cache: 'no-store' })
    ]);
    if (!response.ok) return null;
    const latest = await response.json();
    return isNewerVersion(installed?.versionCode, latest) ? { ...latest, installedVersion: installed?.versionName || '' } : null;
  } catch {
    // Un APK antiguo sin el plugin o sin conexión: simplemente no se muestra el aviso.
    return null;
  }
}

export const openAppUpdate = url => AppUpdate.openUrl({ url });
