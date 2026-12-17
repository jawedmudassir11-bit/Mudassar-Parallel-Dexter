const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

/**
 * electron-builder afterSign hook:
 * Strips any extended/quarantine attributes (`xattr -cr`) and verifies the deep
 * signature + entitlements on the packaged .app bundle before DMG assembly.
 */
module.exports = async function afterSign(context) {
  if (context.electronPlatformName !== 'darwin') return;
  const appName = `${context.packager.appInfo.productFilename}.app`;
  const appPath = path.join(context.appOutDir, appName);
  const entPath = path.resolve(__dirname, '..', 'build', 'entitlements.mac.plist');

  if (!fs.existsSync(appPath)) {
    throw new Error(`afterSign: built app missing at ${appPath}`);
  }

  execFileSync('/usr/bin/xattr', ['-cr', appPath], { stdio: 'inherit' });

  if (!process.env.CSC_LINK) {
    execFileSync(
      '/usr/bin/codesign',
      [
        '--force',
        '--deep',
        '--options',
        'runtime',
        '--entitlements',
        entPath,
        '--sign',
        '-',
        appPath
      ],
      { stdio: 'inherit' }
    );
  }

  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', '--verbose=2', appPath], {
    stdio: 'inherit'
  });
};
