# Installing HyperDesk (Unsigned / Ad-Hoc Signed Free macOS Build)

HyperDesk is 100% free and open source, distributed with **free ad-hoc code signing**
so anyone can download and run `.dmg` installers without a paid $99/year Apple
Developer Program subscription.

## 1. Install the Application
1. Double-click `HyperDesk-x64.dmg` (Intel Mac) or `HyperDesk-arm64.dmg` (Apple Silicon M1/M2/M3/M4).
2. Drag **HyperDesk.app** into your **Applications** folder.

## 2. First Launch (macOS Gatekeeper Notice)
Because this free build is ad-hoc signed rather than notarized with a paid Apple Developer ID,
macOS may show *"HyperDesk cannot be opened because the developer cannot be verified"*
on first launch.

### Option A — System Settings (GUI)
1. Attempt to open **HyperDesk** once, then click **Done**.
2. Open **System Settings → Privacy & Security**.
3. Scroll down to the **Security** section and click **Open Anyway** next to *HyperDesk*.
4. Confirm with your Mac password or Touch ID.

### Option B — One-Line Terminal Fix
```zsh
xattr -cr "/Applications/HyperDesk.app"
```

## 3. Virtualization Engine Prerequisites (One-Time Free Setup)
- **Intel Mac (`x86_64`):** Install MacPorts (`https://www.macports.org/install.php`), then run:
  ```zsh
  sudo port install qemu swtpm go
  ```
- **Apple Silicon Mac (`arm64`):** Install Homebrew (`https://brew.sh`), then run:
  ```zsh
  brew install qemu swtpm go
  ```
- Launch **HyperDesk**, verify the Setup Wizard checks, and drop in your official
  Microsoft Windows 10, Windows 11, or Ubuntu ISO.
