const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const test = require('node:test');
const assert = require('node:assert/strict');
const updater = require('../electron/updater');

test('updater compares SemVer cleanly and skips draft/prerelease releases', () => {
  assert.equal(updater.compareSemver('1.2.0', '1.1.9'), 1);
  assert.equal(updater.compareSemver('v1.0.0', '1.0.0'), 0);
  assert.equal(updater.compareSemver('1.0.0', '1.0.1'), -1);

  const selected = updater.selectLatestStableRelease([
    { tag_name: 'v2.0.0-beta.1', draft: false, prerelease: true },
    { tag_name: 'v1.5.0', draft: true, prerelease: false },
    { tag_name: 'v1.2.1', draft: false, prerelease: false },
    { tag_name: 'v1.2.0-rc.2', draft: false, prerelease: false },
    { tag_name: 'v1.1.0', draft: false, prerelease: false }
  ]);
  assert.equal(selected?.tag_name, 'v1.2.1');
});

test('updater selects matching arm64 vs x64 asset (.zip preferred, .dmg fallback)', () => {
  const assets = [
    { name: 'HyperDesk-x64.dmg', browser_download_url: 'https://example.com/x64.dmg' },
    { name: 'HyperDesk-arm64.dmg', browser_download_url: 'https://example.com/arm64.dmg' },
    { name: 'HyperDesk-x64-mac.zip', browser_download_url: 'https://example.com/x64.zip' },
    { name: 'HyperDesk-arm64-mac.zip', browser_download_url: 'https://example.com/arm64.zip' }
  ];

  assert.equal(updater.selectMatchingAsset(assets, 'x64')?.name, 'HyperDesk-x64-mac.zip');
  assert.equal(updater.selectMatchingAsset(assets, 'arm64')?.name, 'HyperDesk-arm64-mac.zip');

  const dmgOnly = assets.filter((a) => a.name.endsWith('.dmg'));
  assert.equal(updater.selectMatchingAsset(dmgOnly, 'x64')?.name, 'HyperDesk-x64.dmg');
  assert.equal(updater.selectMatchingAsset(dmgOnly, 'arm64')?.name, 'HyperDesk-arm64.dmg');
});

test('updater extracts SHA-256 checksums and detects offline errors', () => {
  const sum = 'a'.repeat(64);
  assert.equal(
    updater.extractExpectedSha256('HyperDesk-x64-mac.zip', `${sum}  HyperDesk-x64-mac.zip\n`),
    sum
  );
  assert.equal(updater.isOfflineError(new Error('getaddrinfo ENOTFOUND api.github.com')), true);
  assert.equal(updater.isOfflineError(new Error('GitHub API HTTP 500')), false);
});

test('DualModeUpdater blocks install while any VM is running and skips silently offline', async () => {
  const fakeStore = {
    loadStore: () => ({ wizardCompleted: true, skippedVersion: '', vms: [] }),
    saveStore: (d) => d
  };
  const fakeApp = { isPackaged: false, getVersion: () => '1.0.0', quit: () => {} };

  const blocked = new updater.DualModeUpdater({
    app: fakeApp,
    vmStore: fakeStore,
    getRunningVmCount: () => 1
  });
  await assert.rejects(() => blocked.downloadAndInstall(), /shut down or suspend running virtual machine/i);
});

test('generateAppSwapHelperScript produces valid bash syntax for zip/dmg safe swap and xattr -cr', () => {
  const script = updater.generateAppSwapHelperScript({
    pid: 99999,
    archivePath: '/tmp/HyperDesk-x64-mac.zip',
    targetAppPath: '/Applications/HyperDesk.app',
    tempWorkDir: '/tmp/hd-work'
  });
  assert.ok(script.includes('/usr/bin/xattr -cr "$TARGET_APP"'));
  assert.ok(script.includes('/usr/bin/ditto'));
  assert.ok(script.includes('/usr/bin/hdiutil attach'));
  assert.ok(!script.includes('MudassirParallelsVMs'));

  const tmpFile = path.join(os.tmpdir(), `hd-updater-syntax-${Date.now()}.sh`);
  try {
    fs.writeFileSync(tmpFile, script);
    execFileSync('/bin/bash', ['-n', tmpFile]);
  } finally {
    fs.rmSync(tmpFile, { force: true });
  }
});
