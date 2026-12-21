import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { isNewerVersion } from '../src/app-update.js';

test('detecta una versión publicada más nueva que la instalada', () => {
  const latest = { versionCode: 3, apkUrl: 'https://example.test/app.apk' };
  assert.equal(isNewerVersion(2, latest), true);
  assert.equal(isNewerVersion(3, latest), false);
  assert.equal(isNewerVersion(4, latest), false);
  assert.equal(isNewerVersion(2, { versionCode: 3 }), false);
  assert.equal(isNewerVersion(undefined, latest), false);
});

test('app-version.json coincide con la versión del APK', () => {
  const published = JSON.parse(fs.readFileSync(new URL('../public/app-version.json', import.meta.url), 'utf8'));
  const gradle = fs.readFileSync(new URL('../android/app/build.gradle', import.meta.url), 'utf8');
  assert.equal(published.versionCode, Number(gradle.match(/versionCode (\d+)/)[1]));
  assert.equal(published.versionName, gradle.match(/versionName "([^"]+)"/)[1]);
  assert.match(published.apkUrl, /^https:\/\//);
});
