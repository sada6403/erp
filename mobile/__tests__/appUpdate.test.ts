import { compareVersions } from '../src/lib/format';
import { assertInstallable, isSha256, sha256Matches, toHex } from '../src/features/updates/apkVerify';
import { REMIND_AFTER_MS, shouldShowAvailable } from '../src/features/updates/remind';
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { declaresInstallPermission, declaredForbidden } = require('../scripts/check-play-manifest.cjs') as { declaresInstallPermission: (xml: string) => boolean; declaredForbidden: (xml: string) => string[] };

describe('version compare (semver with test pre-releases)', () => {
  it('orders test builds numerically and puts the release last', () => {
    expect(compareVersions('1.0.0-test.5', '1.0.0-test.6')).toBeLessThan(0);
    expect(compareVersions('1.0.0-test.9', '1.0.0-test.10')).toBeLessThan(0);
    expect(compareVersions('1.0.0-test.10', '1.0.0')).toBeLessThan(0);
    expect(compareVersions('1.0.0', '1.0.0-test.1')).toBeGreaterThan(0);
    expect(compareVersions('1.0.1', '1.0.0')).toBeGreaterThan(0);
    expect(compareVersions('1.2', '1.2.0')).toBe(0);
    expect(compareVersions('1.0.0-test.6', '1.0.0-test.6')).toBe(0);
  });
});

describe('APK checksum helpers', () => {
  const hex = 'a'.repeat(64);
  it('hex-encodes bytes and compares case-insensitively', () => {
    expect(toHex(new Uint8Array([0, 15, 255]))).toBe('000fff');
    expect(sha256Matches(hex.toUpperCase(), hex)).toBe(true);
    expect(sha256Matches('b'.repeat(64), hex)).toBe(false);
    expect(isSha256('xyz')).toBe(false);
  });
  it('refuses non-https urls and a missing checksum', () => {
    expect(() => assertInstallable('http://x/app.apk', hex)).toThrow('UPDATE_URL_INVALID');
    expect(() => assertInstallable(null, hex)).toThrow('UPDATE_URL_INVALID');
    expect(() => assertInstallable('https://x/app.apk', null)).toThrow('UPDATE_CHECKSUM_MISSING');
    expect(assertInstallable('https://x/app.apk', hex.toUpperCase())).toEqual({ url: 'https://x/app.apk', sha256: hex });
  });
});

describe('"New version available" reminder', () => {
  const now = 1_000_000_000_000;
  it('shows again after 3 days, immediately for a newer version', () => {
    expect(shouldShowAvailable('1.0.0-test.7', null, now)).toBe(true);
    expect(shouldShowAvailable('1.0.0-test.7', { version: '1.0.0-test.7', at: now - 1000 }, now)).toBe(false);
    expect(shouldShowAvailable('1.0.0-test.7', { version: '1.0.0-test.7', at: now - REMIND_AFTER_MS }, now)).toBe(true);
    expect(shouldShowAvailable('1.0.0-test.8', { version: '1.0.0-test.7', at: now - 1000 }, now)).toBe(true);
  });
});

describe('Play manifest guard', () => {
  it('flags REQUEST_INSTALL_PACKAGES, ignores a tools:node="remove" declaration', () => {
    expect(declaresInstallPermission('<manifest><uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/></manifest>')).toBe(true);
    expect(declaresInstallPermission('<manifest><uses-permission android:name="android.permission.INTERNET"/></manifest>')).toBe(false);
    expect(declaresInstallPermission('<manifest><uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES" tools:node="remove"/></manifest>')).toBe(false);
  });
  it('Play manifest check flags media/storage permissions too, but not a tools:node="remove" declaration', () => {
    const p = (n: string, extra = '') => `<uses-permission android:name="android.permission.${n}"${extra}/>`;
    expect(declaredForbidden(`<manifest>${p('READ_MEDIA_IMAGES')}${p('READ_MEDIA_VIDEO')}${p('READ_EXTERNAL_STORAGE', ' android:maxSdkVersion="32"')}${p('WRITE_EXTERNAL_STORAGE')}</manifest>`)).toEqual([
      'android.permission.READ_MEDIA_IMAGES', 'android.permission.READ_MEDIA_VIDEO', 'android.permission.READ_EXTERNAL_STORAGE', 'android.permission.WRITE_EXTERNAL_STORAGE',
    ]);
    expect(declaredForbidden(`<manifest>${p('READ_MEDIA_IMAGES', ' tools:node="remove"')}${p('CAMERA')}${p('INTERNET')}</manifest>`)).toEqual([]);
    expect(declaredForbidden('<manifest><uses-permission android:name="com.google.android.gms.permission.AD_ID"/></manifest>')).toEqual(['com.google.android.gms.permission.AD_ID']);
  });
  it('Play manifest check allows only BLUETOOTH_CONNECT (+ legacy BLUETOOTH): scan, advertise and admin are refused', () => {
    const p = (n: string, extra = '') => `<uses-permission android:name="android.permission.${n}"${extra}/>`;
    expect(declaredForbidden(`<manifest>${p('BLUETOOTH_CONNECT')}${p('BLUETOOTH', ' android:maxSdkVersion="30"')}</manifest>`)).toEqual([]);
    expect(declaredForbidden(`<manifest>${p('BLUETOOTH_SCAN')}${p('BLUETOOTH_ADVERTISE')}${p('BLUETOOTH_ADMIN')}</manifest>`)).toEqual([
      'android.permission.BLUETOOTH_SCAN', 'android.permission.BLUETOOTH_ADVERTISE', 'android.permission.BLUETOOTH_ADMIN',
    ]);
  });

  it('featureProblems fails when wifi / screen.portrait are missing or required', () => {
    const { featureProblems } = require('../scripts/check-play-manifest.cjs') as { featureProblems: (xml: string) => string[] };
    const f = (n: string, extra: string) => `<uses-feature android:name="android.hardware.${n}"${extra}/>`;
    const off = ' android:required="false"';
    expect(featureProblems(`<manifest>${f('wifi', off)}${f('screen.portrait', off)}${f('bluetooth', off)}</manifest>`)).toEqual([]);
    expect(featureProblems(`<manifest>${f('wifi', ' android:required="true"')}${f('screen.portrait', off)}${f('bluetooth', off)}</manifest>`)).toEqual(['android.hardware.wifi is required=true']);
    expect(featureProblems(`<manifest>${f('wifi', '')}${f('screen.portrait', off)}${f('bluetooth', off)}</manifest>`)).toEqual(['android.hardware.wifi is required=true']);
    expect(featureProblems(`<manifest>${f('wifi', off)}${f('screen.portrait', off)}${f('bluetooth', '')}</manifest>`)).toEqual(['android.hardware.bluetooth is required=true']);
    expect(featureProblems('<manifest></manifest>')).toHaveLength(3);
  });
});
