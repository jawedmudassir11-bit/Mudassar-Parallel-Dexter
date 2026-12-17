#!/usr/bin/env bash
set -euo pipefail

# HyperDesk 1-line quarantine-free installer for Intel (x64) & Apple Silicon (arm64) Macs
REPO="jawedmudassir11-bit/Mudassar-Parallel-Dexter"
RELEASE_TAG="v1.0.0"

HOST_ARCH="$(uname -m)"
if [ "$HOST_ARCH" = "arm64" ]; then
  ARCH="arm64"
else
  ARCH="x64"
fi

DMG_NAME="HyperDesk-${ARCH}.dmg"
DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${RELEASE_TAG}/${DMG_NAME}"

TMP_DIR="$(mktemp -d /tmp/hyperdesk-install.XXXXXX)"
MOUNT_POINT="${TMP_DIR}/mnt"
DMG_PATH="${TMP_DIR}/${DMG_NAME}"

cleanup() {
  if [ -d "$MOUNT_POINT" ] && mount | grep -q "$MOUNT_POINT"; then
    hdiutil detach "$MOUNT_POINT" -quiet -force || true
  fi
  rm -rf "$TMP_DIR"
}
trap cleanup EXIT

echo "================================================================"
echo "  HyperDesk Installer (${ARCH})"
echo "================================================================"
echo "Downloading ${DMG_NAME} (quarantine-free via curl)..."
curl -fSL --progress-bar "$DOWNLOAD_URL" -o "$DMG_PATH"

mkdir -p "$MOUNT_POINT"
echo "Mounting ${DMG_NAME}..."
hdiutil attach "$DMG_PATH" -mountpoint "$MOUNT_POINT" -nobrowse -readonly -quiet

SRC_APP="$(find "$MOUNT_POINT" -maxdepth 2 -name "*.app" | head -n 1)"
if [ -z "$SRC_APP" ] || [ ! -d "$SRC_APP" ]; then
  echo "ERROR: Could not find HyperDesk.app inside mounted DMG." >&2
  exit 1
fi

DEST_APP="/Applications/HyperDesk.app"
echo "Installing to ${DEST_APP}..."
rm -rf "$DEST_APP"
ditto "$SRC_APP" "$DEST_APP"

echo "Clearing macOS quarantine attributes..."
xattr -cr "$DEST_APP" || true

hdiutil detach "$MOUNT_POINT" -quiet || true

echo "Launching HyperDesk..."
open "$DEST_APP"
echo "Done! HyperDesk installed cleanly in /Applications/HyperDesk.app."
