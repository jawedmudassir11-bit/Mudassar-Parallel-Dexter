const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const crypto = require('crypto');
const { spawn, execFileSync } = require('child_process');

const GITHUB_OWNER = 'jawedmudassir11-bit';
const GITHUB_REPO = 'Mudassar-Parallel-Dexter';
const RELEASES_API_URL = `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases?per_page=15`;
const FALLBACK_WEBSITE_URL = 'https://hyperdesk.is-a.dev';

function compareSemver(a = '0.0.0', b = '0.0.0') {
  const cleanA = String(a).trim().replace(/^v/i, '').split('-')[0];
  const cleanB = String(b).trim().replace(/^v/i, '').split('-')[0];
  const pa = cleanA.split('.').map((n) => parseInt(n, 10) || 0);
  const pb = cleanB.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i++) {
    if ((pa[i] || 0) > (pb[i] || 0)) return 1;
    if ((pa[i] || 0) < (pb[i] || 0)) return -1;
  }
  return 0;
}

function isStableRelease(rel) {
  if (!rel || rel.draft || rel.prerelease) return false;
  const tag = String(rel.tag_name || '').trim();
  // Ignore SemVer pre-release suffixes like v1.2.0-beta.1
  if (/^v?\d+\.\d+\.\d+-/i.test(tag)) return false;
  return Boolean(tag);
}

function selectLatestStableRelease(releases = []) {
  const list = Array.isArray(releases) ? releases.filter(isStableRelease) : [];
  if (list.length === 0) return null;
  return [...list].sort((a, b) => compareSemver(b.tag_name, a.tag_name))[0];
}

function selectMatchingAsset(assets = [], arch = os.arch() === 'arm64' ? 'arm64' : 'x64') {
  const targetArch = arch === 'arm64' ? 'arm64' : 'x64';
  const otherArch = targetArch === 'arm64' ? 'x64' : 'arm64';
  const list = Array.isArray(assets) ? assets.filter((a) => a && a.name && a.browser_download_url) : [];

  const matchesArch = (name) => {
    const lower = name.toLowerCase();
    return lower.includes(targetArch) && !lower.includes(otherArch);
  };

  // Prefer .zip (faster extraction + zero DMG mount needed), fallback to .dmg
  const zipMatch = list.find((a) => matchesArch(a.name) && a.name.toLowerCase().endsWith('.zip'));
  if (zipMatch) return zipMatch;
  const dmgMatch = list.find((a) => matchesArch(a.name) && a.name.toLowerCase().endsWith('.dmg'));
  if (dmgMatch) return dmgMatch;
  return null;
}

function extractExpectedSha256(fileName, checksumText = '', releaseBody = '') {
  const lowerName = String(fileName || '').toLowerCase();
  if (!lowerName) return null;

  const sources = [String(checksumText || ''), String(releaseBody || '')];
  for (const src of sources) {
    for (const line of src.split(/\r?\n/)) {
      const m = line.match(/([a-fA-F0-9]{64})\s+\*?([^\s]+)/);
      if (m && m[2].toLowerCase().endsWith(lowerName)) {
        return m[1].toLowerCase();
      }
      if (line.toLowerCase().includes(lowerName)) {
        const inline = line.match(/\b([a-fA-F0-9]{64})\b/);
        if (inline) return inline[1].toLowerCase();
      }
    }
  }
  return null;
}

function isOfflineError(err) {
  const msg = String(err?.message || err || '').toLowerCase();
  return (
    msg.includes('enotfound') ||
    msg.includes('eai_again') ||
    msg.includes('enetunreach') ||
    msg.includes('ehostunreach') ||
    msg.includes('etimedout') ||
    msg.includes('timed out') ||
    msg.includes('econnrefused') ||
    msg.includes('network') ||
    msg.includes('offline')
  );
}

function detectAppCodeSignature(appBundlePath) {
  if (!appBundlePath || !fs.existsSync(appBundlePath)) {
    return { signed: false, adhoc: true, reason: 'not packaged' };
  }
  try {
    const out = execFileSync('/usr/bin/codesign', ['-dvv', appBundlePath], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe']
    });
    const combined = String(out || '');
    const isAdhoc = /Signature=adhoc/i.test(combined);
    const hasAuthority = /Authority=/i.test(combined);
    return {
      signed: hasAuthority && !isAdhoc,
      adhoc: isAdhoc,
      reason: hasAuthority && !isAdhoc ? 'developer-id' : 'ad-hoc'
    };
  } catch (err) {
    const stderr = String(err?.stderr || err?.message || '');
    const isAdhoc = /Signature=adhoc/i.test(stderr);
    const hasAuthority = /Authority=/i.test(stderr);
    return {
      signed: hasAuthority && !isAdhoc,
      adhoc: isAdhoc,
      reason: hasAuthority && !isAdhoc ? 'developer-id' : 'unsigned-or-adhoc'
    };
  }
}

function shellQuote(value) {
  return `'${String(value || '').replace(/'/g, `'\\''`)}'`;
}

function generateAppSwapHelperScript({
  pid,
  archivePath,
  targetAppPath,
  tempWorkDir
}) {
  const qPid = Number(pid) || 0;
  const qArchive = shellQuote(archivePath);
  const qTarget = shellQuote(targetAppPath);
  const qWork = shellQuote(tempWorkDir);
  const qBak = shellQuote(`${targetAppPath}.backup`);

  return `#!/usr/bin/env bash
set -euo pipefail

APP_PID=${qPid}
ARCHIVE_PATH=${qArchive}
TARGET_APP=${qTarget}
WORK_DIR=${qWork}
BACKUP_APP=${qBak}
MOUNT_POINT="\${WORK_DIR}/mnt"

cleanup() {
  if [ -d "$MOUNT_POINT" ] && mount | grep -q "$MOUNT_POINT"; then
    /usr/bin/hdiutil detach "$MOUNT_POINT" -quiet -force || true
  fi
  rm -rf "$WORK_DIR" || true
}
trap cleanup EXIT

# Wait cleanly for running HyperDesk process to exit before replacing bundle
if [ "$APP_PID" -gt 1 ]; then
  for _ in $(seq 1 40); do
    if ! kill -0 "$APP_PID" >/dev/null 2>&1; then
      break
    fi
    sleep 0.25
  done
fi

SRC_APP=""
case "$ARCHIVE_PATH" in
  *.zip|*.ZIP)
    EXTRACT_DIR="\${WORK_DIR}/extracted"
    mkdir -p "$EXTRACT_DIR"
    /usr/bin/ditto -x -k "$ARCHIVE_PATH" "$EXTRACT_DIR"
    SRC_APP="$(find "$EXTRACT_DIR" -maxdepth 3 -name "*.app" | head -n 1)"
    ;;
  *.dmg|*.DMG)
    mkdir -p "$MOUNT_POINT"
    /usr/bin/hdiutil attach "$ARCHIVE_PATH" -mountpoint "$MOUNT_POINT" -nobrowse -readonly -quiet
    SRC_APP="$(find "$MOUNT_POINT" -maxdepth 2 -name "*.app" | head -n 1)"
    ;;
  *)
    echo "Unsupported update archive: $ARCHIVE_PATH" >&2
    exit 1
    ;;
esac

if [ -z "$SRC_APP" ] || [ ! -d "$SRC_APP" ]; then
  echo "Updated .app bundle not found in archive" >&2
  exit 1
fi

STAGE_APP="\${TARGET_APP}.staging"
rm -rf "$STAGE_APP" "$BACKUP_APP"
/usr/bin/ditto "$SRC_APP" "$STAGE_APP"
/usr/bin/xattr -cr "$STAGE_APP" || true

if [ -d "$TARGET_APP" ]; then
  mv "$TARGET_APP" "$BACKUP_APP"
fi

if ! mv "$STAGE_APP" "$TARGET_APP"; then
  if [ -d "$BACKUP_APP" ]; then
    mv "$BACKUP_APP" "$TARGET_APP" || true
  fi
  exit 1
fi

rm -rf "$BACKUP_APP" || true
/usr/bin/xattr -cr "$TARGET_APP" || true
/usr/bin/open -n "$TARGET_APP"
`;
}

function fetchJson(url, timeoutMs = 7000) {
  return new Promise((resolve, reject) => {
    const req = https.get(
      url,
      {
        headers: {
          'User-Agent': 'HyperDesk-Updater/1.0',
          Accept: 'application/vnd.github+json'
        },
        timeout: timeoutMs
      },
      (res) => {
        let body = '';
        res.on('data', (c) => {
          body += c.toString();
        });
        res.on('end', () => {
          if (res.statusCode < 200 || res.statusCode >= 300) {
            return reject(new Error(`GitHub API HTTP ${res.statusCode}`));
          }
          try {
            resolve(JSON.parse(body));
          } catch (e) {
            reject(e);
          }
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Update check timed out')));
    req.on('error', reject);
  });
}

function fetchTextQuiet(url, timeoutMs = 7000, maxRedirects = 5) {
  return new Promise((resolve) => {
    const run = (cur, hops) => {
      try {
        const u = new URL(cur);
        const mod = u.protocol === 'http:' ? http : https;
        const req = mod.get(
          cur,
          { headers: { 'User-Agent': 'HyperDesk-Updater/1.0' }, timeout: timeoutMs },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location && hops > 0) {
              const next = new URL(res.headers.location, cur).toString();
              res.resume();
              return run(next, hops - 1);
            }
            if (res.statusCode !== 200) {
              res.resume();
              return resolve('');
            }
            let out = '';
            res.on('data', (c) => {
              out += c.toString();
            });
            res.on('end', () => resolve(out));
          }
        );
        req.on('timeout', () => {
          req.destroy();
          resolve('');
        });
        req.on('error', () => resolve(''));
      } catch {
        resolve('');
      }
    };
    run(url, maxRedirects);
  });
}

function downloadArchiveWithProgress(url, destPath, onProgress, maxRedirects = 8) {
  return new Promise((resolve, reject) => {
    fs.mkdirSync(path.dirname(destPath), { recursive: true });
    const partPath = `${destPath}.part`;
    try {
      if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
    } catch {}

    let settled = false;
    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        if (fs.existsSync(partPath)) fs.unlinkSync(partPath);
      } catch {}
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    const run = (cur, hops) => {
      try {
        const u = new URL(cur);
        const mod = u.protocol === 'http:' ? http : https;
        const req = mod.get(
          cur,
          { headers: { 'User-Agent': 'HyperDesk-Updater/1.0' } },
          (res) => {
            if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
              if (hops <= 0) {
                res.resume();
                return fail(new Error('Too many redirects downloading update.'));
              }
              const next = new URL(res.headers.location, cur).toString();
              res.resume();
              return run(next, hops - 1);
            }
            if (res.statusCode !== 200) {
              res.resume();
              return fail(new Error(`Update download HTTP ${res.statusCode}`));
            }
            const total = parseInt(res.headers['content-length'] || '0', 10);
            let received = 0;
            let lastEmit = 0;
            const file = fs.createWriteStream(partPath);
            res.on('data', (chunk) => {
              received += chunk.length;
              const now = Date.now();
              if (now - lastEmit >= 200 || (total > 0 && received >= total)) {
                lastEmit = now;
                onProgress?.({
                  percent: total > 0 ? Math.min(100, Math.round((received / total) * 100)) : 0,
                  downloadedMB: Math.round((received / 1024 ** 2) * 10) / 10,
                  totalMB: Math.round((total / 1024 ** 2) * 10) / 10
                });
              }
            });
            res.on('error', fail);
            file.on('error', fail);
            file.on('finish', () => {
              file.close(() => {
                try {
                  fs.renameSync(partPath, destPath);
                  onProgress?.({ percent: 100, downloadedMB: Math.round((received / 1024 ** 2) * 10) / 10, totalMB: Math.round((total / 1024 ** 2) * 10) / 10 });
                  settled = true;
                  resolve(destPath);
                } catch (err) {
                  fail(err);
                }
              });
            });
            res.pipe(file);
          }
        );
        req.setTimeout(30000, () => req.destroy(new Error('Update download timed out.')));
        req.on('error', fail);
      } catch (err) {
        fail(err);
      }
    };
    run(url, maxRedirects);
  });
}

function computeSha256File(filePath) {
  return new Promise((resolve, reject) => {
    const h = crypto.createHash('sha256');
    const s = fs.createReadStream(filePath);
    s.on('data', (c) => h.update(c));
    s.on('end', () => resolve(h.digest('hex').toLowerCase()));
    s.on('error', reject);
  });
}

function resolveRunningAppBundlePath(execPath = process.execPath) {
  const m = String(execPath || '').match(/^(.*?\.app)\/Contents\//);
  return m ? m[1] : null;
}

class DualModeUpdater {
  constructor({ app, vmStore, getRunningVmCount, onUpdateAvailable, onProgress, onState }) {
    this.app = app;
    this.vmStore = vmStore;
    this.getRunningVmCount = getRunningVmCount;
    this.onUpdateAvailable = onUpdateAvailable;
    this.onProgress = onProgress;
    this.onState = onState;
    this.latestResult = null;
    this.periodicTimer = null;
    this.nativeAutoUpdater = null;
    this.nativeReady = false;
  }

  canUseNativeSquirrel() {
    if (!this.app?.isPackaged) return false;
    const bundlePath = resolveRunningAppBundlePath(process.execPath);
    const sig = detectAppCodeSignature(bundlePath);
    return Boolean(sig.signed && !sig.adhoc);
  }

  initNativeUpdaterIfSigned() {
    if (!this.canUseNativeSquirrel() || this.nativeAutoUpdater) return;
    try {
      const { autoUpdater } = require('electron-updater');
      autoUpdater.autoDownload = false;
      autoUpdater.autoInstallOnAppQuit = false;
      autoUpdater.on('download-progress', (p) => {
        this.onProgress?.({
          percent: Math.round(p.percent || 0),
          downloadedMB: Math.round(((p.transferred || 0) / 1024 ** 2) * 10) / 10,
          totalMB: Math.round(((p.total || 0) / 1024 ** 2) * 10) / 10
        });
      });
      this.nativeAutoUpdater = autoUpdater;
      this.nativeReady = true;
    } catch {
      this.nativeReady = false;
    }
  }

  async checkForUpdates({ manual = false } = {}) {
    const currentVersion = this.app.getVersion();
    const store = this.vmStore.loadStore();
    const skippedVersion = store.skippedVersion || '';

    this.initNativeUpdaterIfSigned();
    if (this.nativeReady && this.nativeAutoUpdater) {
      try {
        const res = await this.nativeAutoUpdater.checkForUpdates();
        const ver = String(res?.updateInfo?.version || '').replace(/^v/i, '');
        const hasUpdate = Boolean(ver && compareSemver(ver, currentVersion) > 0);
        const skipped = !manual && skippedVersion && ver === skippedVersion;
        this.latestResult = {
          checked: true,
          mode: 'electron-updater',
          hasUpdate: hasUpdate && !skipped,
          rawHasUpdate: hasUpdate,
          currentVersion,
          latestVersion: ver || currentVersion,
          releaseNotes:
            typeof res?.updateInfo?.releaseNotes === 'string'
              ? res.updateInfo.releaseNotes
              : '',
          releaseUrl: `https://github.com/${GITHUB_OWNER}/${GITHUB_REPO}/releases`,
          downloadUrl: '',
          assetName: ''
        };
        if (this.latestResult.hasUpdate) {
          this.onUpdateAvailable?.(this.latestResult);
        }
        return this.latestResult;
      } catch (err) {
        if (isOfflineError(err) && !manual) {
          return { checked: false, offline: true, hasUpdate: false, currentVersion };
        }
        // Signature rejection or native error -> seamlessly fall back to GitHub Releases API updater
        this.nativeReady = false;
      }
    }

    try {
      let releases = await fetchJson(RELEASES_API_URL).catch(() => null);
      let latest = Array.isArray(releases) ? selectLatestStableRelease(releases) : null;
      if (!latest) {
        const single = await fetchJson(
          `https://api.github.com/repos/${GITHUB_OWNER}/${GITHUB_REPO}/releases/latest`
        );
        if (isStableRelease(single)) latest = single;
      }
      if (!latest) {
        return {
          checked: true,
          mode: 'github-fallback',
          hasUpdate: false,
          currentVersion,
          latestVersion: currentVersion
        };
      }
      const latestVersion = String(latest.tag_name || '').replace(/^v/i, '') || currentVersion;
      const rawHasUpdate = compareSemver(latestVersion, currentVersion) > 0;
      const isSkipped = Boolean(!manual && skippedVersion && latestVersion === skippedVersion);
      const arch = os.arch() === 'arm64' ? 'arm64' : 'x64';
      const asset = selectMatchingAsset(latest.assets || [], arch);
      const checksumAsset = (latest.assets || []).find(
        (a) => a.name && /sha256sums/i.test(a.name)
      );

      this.latestResult = {
        checked: true,
        mode: 'github-fallback',
        hasUpdate: rawHasUpdate && !isSkipped,
        rawHasUpdate,
        currentVersion,
        latestVersion,
        releaseNotes: String(latest.body || '').trim(),
        releaseUrl: latest.html_url || FALLBACK_WEBSITE_URL,
        downloadUrl: asset?.browser_download_url || '',
        assetName: asset?.name || '',
        assetSizeBytes: Number(asset?.size) || 0,
        checksumUrl: checksumAsset?.browser_download_url || ''
      };

      if (this.latestResult.hasUpdate) {
        this.onUpdateAvailable?.(this.latestResult);
      }
      return this.latestResult;
    } catch (err) {
      if (isOfflineError(err)) {
        return {
          checked: false,
          offline: true,
          hasUpdate: false,
          currentVersion
        };
      }
      return {
        checked: false,
        hasUpdate: false,
        currentVersion,
        error: err.message
      };
    }
  }

  skipVersion(version) {
    const clean = String(version || '').replace(/^v/i, '');
    const store = this.vmStore.loadStore();
    store.skippedVersion = clean;
    this.vmStore.saveStore(store);
    if (this.latestResult && this.latestResult.latestVersion === clean) {
      this.latestResult.hasUpdate = false;
    }
    return true;
  }

  async downloadAndInstall() {
    const runningCount = Number(this.getRunningVmCount?.() || 0);
    if (runningCount > 0) {
      throw new Error(
        `Please shut down or suspend running virtual machine(s) (${runningCount} active) before installing the update.`
      );
    }

    const info = this.latestResult || (await this.checkForUpdates({ manual: true }));
    if (!info?.rawHasUpdate && !info?.hasUpdate) {
      throw new Error(`HyperDesk v${this.app.getVersion()} is already up to date.`);
    }

    if (info.mode === 'electron-updater' && this.nativeReady && this.nativeAutoUpdater) {
      try {
        this.onState?.({ stage: 'downloading', message: `Downloading HyperDesk v${info.latestVersion}...` });
        await this.nativeAutoUpdater.downloadUpdate();
        this.onState?.({ stage: 'installing', message: 'Restarting HyperDesk to apply update...' });
        setTimeout(() => this.nativeAutoUpdater.quitAndInstall(false, true), 400);
        return { started: true, mode: 'electron-updater' };
      } catch (err) {
        // Fallback if Squirrel.Mac signature verification rejects at download/install time
        this.nativeReady = false;
        if (!info.downloadUrl) {
          await this.checkForUpdates({ manual: true });
        }
      }
    }

    const fallbackInfo = this.latestResult;
    if (!fallbackInfo?.downloadUrl) {
      throw new Error('No matching release package found for this Mac architecture yet.');
    }

    const bundlePath = resolveRunningAppBundlePath(process.execPath);
    if (!this.app.isPackaged || !bundlePath) {
      throw new Error(
        'In-place self-update only runs from an installed HyperDesk.app bundle (download manually in dev mode).'
      );
    }

    const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'hyperdesk-update-'));
    const archiveName = fallbackInfo.assetName || `HyperDesk-update.zip`;
    const archivePath = path.join(workDir, archiveName);

    this.onState?.({
      stage: 'downloading',
      message: `Downloading ${archiveName} (${fallbackInfo.latestVersion})...`
    });
    await downloadArchiveWithProgress(fallbackInfo.downloadUrl, archivePath, (prog) => {
      this.onProgress?.(prog);
    });

    const checksumText = fallbackInfo.checksumUrl
      ? await fetchTextQuiet(fallbackInfo.checksumUrl)
      : '';
    const expectedSha256 = extractExpectedSha256(archiveName, checksumText, fallbackInfo.releaseNotes);
    if (expectedSha256) {
      this.onState?.({ stage: 'verifying', message: 'Verifying SHA-256 package checksum...' });
      const actualSha = await computeSha256File(archivePath);
      if (actualSha !== expectedSha256) {
        fs.rmSync(workDir, { recursive: true, force: true });
        throw new Error(`Checksum mismatch on downloaded update (expected ${expectedSha256.slice(0, 12)}, got ${actualSha.slice(0, 12)}).`);
      }
    }

    const scriptPath = path.join(workDir, 'apply-update.sh');
    const scriptBody = generateAppSwapHelperScript({
      pid: process.pid,
      archivePath,
      targetAppPath: bundlePath,
      tempWorkDir: workDir
    });
    fs.writeFileSync(scriptPath, scriptBody, { mode: 0o755 });

    this.onState?.({
      stage: 'installing',
      message: 'Replacing HyperDesk.app cleanly and relaunching...'
    });

    const child = spawn('/bin/bash', [scriptPath], {
      detached: true,
      stdio: 'ignore'
    });
    child.unref();

    setTimeout(() => {
      this.app.quit();
    }, 350);

    return { started: true, mode: 'github-fallback' };
  }

  startPeriodicChecks(intervalMs = 4 * 60 * 60 * 1000) {
    setTimeout(() => {
      this.checkForUpdates({ manual: false }).catch(() => {});
    }, 2000);
    if (this.periodicTimer) clearInterval(this.periodicTimer);
    this.periodicTimer = setInterval(() => {
      this.checkForUpdates({ manual: false }).catch(() => {});
    }, intervalMs);
  }

  stopPeriodicChecks() {
    if (this.periodicTimer) {
      clearInterval(this.periodicTimer);
      this.periodicTimer = null;
    }
  }
}

module.exports = {
  GITHUB_OWNER,
  GITHUB_REPO,
  compareSemver,
  isStableRelease,
  selectLatestStableRelease,
  selectMatchingAsset,
  extractExpectedSha256,
  isOfflineError,
  detectAppCodeSignature,
  generateAppSwapHelperScript,
  resolveRunningAppBundlePath,
  DualModeUpdater
};
