//go:build !windows

package main

import (
	"errors"
	"io"
)

func OpenVirtioSerial(_ string) (io.ReadWriteCloser, error) {
	return nil, errors.New("virtio-serial guest device only exists on Windows")
}

func EnumVisibleWindows() []WindowInfo { return nil }
func CaptureWindowPNG(_ WindowInfo) (FrameDelta, bool) {
	return FrameDelta{}, false
}
func DetectDesktopFallback() FrameDelta { return FrameDelta{} }
func SetWindowsShellVisible(_ bool)     {}
func InjectInputEvent(_ InputEvent)     {}
func ReadClipboardText() (string, bool) { return "", false }
func WriteClipboardText(_ string)       {}
func ScanStartMenuApps() []StartMenuApp { return nil }
func LaunchShortcutOrExe(_ string)      {}
