#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")/.." && pwd)"
AGENT_DIR="$ROOT_DIR/guest-agent"
STAGE_DIR="$ROOT_DIR/.build-tools-iso"
OUT_ISO="$ROOT_DIR/resources/MudassirTools.iso"

if ! command -v go >/dev/null 2>&1; then
  echo "ERROR: 'go' binary not found in PATH ($PATH)" >&2
  exit 1
fi

rm -rf "$STAGE_DIR"
mkdir -p "$STAGE_DIR/arm64" "$ROOT_DIR/resources"

echo "Cross-compiling mudassir-guest-agent.exe (Windows amd64)..."
(cd "$AGENT_DIR" && GOOS=windows GOARCH=amd64 go build -ldflags="-H=windowsgui -s -w" -o "$STAGE_DIR/mudassir-guest-agent.exe" .)

echo "Cross-compiling mudassir-guest-agent.exe (Windows arm64)..."
(cd "$AGENT_DIR" && GOOS=windows GOARCH=arm64 go build -ldflags="-H=windowsgui -s -w" -o "$STAGE_DIR/arm64/mudassir-guest-agent.exe" .)

cp "$AGENT_DIR/Install-Mudassir-Tools.bat" "$STAGE_DIR/Install-Mudassir-Tools.bat"
cat << 'TXT' > "$STAGE_DIR/README.txt"
Mudassir Tools for Windows 10 & 11 (Home & Pro)
Run Install-Mudassir-Tools.bat as Administrator inside Windows to enable:
- Coherence Mode (Control+Command+C)
- Bidirectional Shared Clipboard
- Windows Start Menu Integration
- Auto-Resize & Shared Folders Support
TXT

rm -f "$OUT_ISO"
/usr/bin/hdiutil makehybrid -o "$OUT_ISO" -iso -joliet -default-volume-name "MudassirTools" "$STAGE_DIR" >/dev/null
rm -rf "$STAGE_DIR"
ls -lh "$OUT_ISO"
