const path = require('path');
const { execFileSync } = require('child_process');
const { signAsync } = require('@electron/osx-sign');

/**
 * Custom electron-builder mac.sign hook:
 * - If CSC_LINK / APPLE_ID credentials are present, delegates to @electron/osx-sign
 *   for Developer ID signing.
 * - Otherwise performs free deep ad-hoc signing (`identity: "-"`) with entitlements.
 */
module.exports = async function adhocOrDevIdSign(opts) {
  const entPath = path.resolve(__dirname, '..', 'build', 'entitlements.mac.plist');
  const hasRealCert = Boolean(process.env.CSC_LINK);

  try {
    execFileSync('/usr/bin/xattr', ['-cr', opts.app], { stdio: 'ignore' });
  } catch {
    // ignore if clean
  }

  if (hasRealCert && opts.identity && opts.identity !== '-') {
    return signAsync(opts);
  }

  return signAsync({
    ...opts,
    identity: '-',
    identityValidation: false,
    preAutoEntitlements: false,
    hardenedRuntime: true,
    entitlements: entPath,
    entitlementsInherit: entPath,
    optionsForFile: () => ({
      entitlements: entPath,
      hardenedRuntime: true
    })
  });
};
