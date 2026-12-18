//go:build windows

package main

import (
	"bytes"
	"encoding/base64"
	"image"
	"image/png"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"syscall"
	"unicode/utf16"
	"unsafe"
)

var (
	user32   = syscall.NewLazyDLL("user32.dll")
	gdi32    = syscall.NewLazyDLL("gdi32.dll")
	kernel32 = syscall.NewLazyDLL("kernel32.dll")

	procEnumWindows              = user32.NewProc("EnumWindows")
	procIsWindowVisible          = user32.NewProc("IsWindowVisible")
	procIsIconic                 = user32.NewProc("IsIconic")
	procIsZoomed                 = user32.NewProc("IsZoomed")
	procGetWindowTextW           = user32.NewProc("GetWindowTextW")
	procGetWindowTextLengthW     = user32.NewProc("GetWindowTextLengthW")
	procGetClassNameW            = user32.NewProc("GetClassNameW")
	procGetWindowRect            = user32.NewProc("GetWindowRect")
	procFindWindowW              = user32.NewProc("FindWindowW")
	procShowWindow               = user32.NewProc("ShowWindow")
	procGetForegroundWindow      = user32.NewProc("GetForegroundWindow")
	procOpenInputDesktop         = user32.NewProc("OpenInputDesktop")
	procCloseDesktop             = user32.NewProc("CloseDesktop")
	procSetCursorPos             = user32.NewProc("SetCursorPos")
	procSendInput                = user32.NewProc("SendInput")
	procGetWindowDC              = user32.NewProc("GetWindowDC")
	procReleaseDC                = user32.NewProc("ReleaseDC")
	procPrintWindow              = user32.NewProc("PrintWindow")
	procOpenClipboard            = user32.NewProc("OpenClipboard")
	procCloseClipboard           = user32.NewProc("CloseClipboard")
	procEmptyClipboard           = user32.NewProc("EmptyClipboard")
	procGetClipboardData         = user32.NewProc("GetClipboardData")
	procSetClipboardData         = user32.NewProc("SetClipboardData")
	procCreateCompatibleDC       = gdi32.NewProc("CreateCompatibleDC")
	procDeleteDC                 = gdi32.NewProc("DeleteDC")
	procCreateCompatibleBitmap   = gdi32.NewProc("CreateCompatibleBitmap")
	procSelectObject             = gdi32.NewProc("SelectObject")
	procDeleteObject             = gdi32.NewProc("DeleteObject")
	procBitBlt                   = gdi32.NewProc("BitBlt")
	procGetDIBits                = gdi32.NewProc("GetDIBits")
	procGlobalAlloc              = kernel32.NewProc("GlobalAlloc")
	procGlobalLock               = kernel32.NewProc("GlobalLock")
	procGlobalUnlock             = kernel32.NewProc("GlobalUnlock")
)

type winRect struct {
	Left, Top, Right, Bottom int32
}

type bitmapInfoHeader struct {
	BiSize          uint32
	BiWidth         int32
	BiHeight        int32
	BiPlanes        uint16
	BiBitCount      uint16
	BiCompression   uint32
	BiSizeImage     uint32
	BiXPelsPerMeter int32
	BiYPelsPerMeter int32
	BiClrUsed       uint32
	BiClrImportant  uint32
}

type mouseInput struct {
	Type        uint32
	Dx          int32
	Dy          int32
	MouseData   uint32
	DwFlags     uint32
	Time        uint32
	DwExtraInfo uintptr
}

type keybdInput struct {
	Type        uint32
	WVk         uint16
	WScan       uint16
	DwFlags     uint32
	Time        uint32
	DwExtraInfo uintptr
	Pad         [8]byte
}

func OpenVirtioSerial(devicePath string) (io.ReadWriteCloser, error) {
	p, err := syscall.UTF16PtrFromString(devicePath)
	if err != nil {
		return nil, err
	}
	handle, err := syscall.CreateFile(
		p,
		syscall.GENERIC_READ|syscall.GENERIC_WRITE,
		0,
		nil,
		syscall.OPEN_EXISTING,
		syscall.FILE_ATTRIBUTE_NORMAL,
		0,
	)
	if err != nil {
		return nil, err
	}
	return os.NewFile(uintptr(handle), devicePath), nil
}

func readWinString(proc *syscall.LazyProc, hwnd uintptr, maxChars int) string {
	buf := make([]uint16, maxChars)
	n, _, _ := proc.Call(hwnd, uintptr(unsafe.Pointer(&buf[0])), uintptr(len(buf)))
	if n == 0 {
		return ""
	}
	return syscall.UTF16ToString(buf[:n])
}

func EnumVisibleWindows() []WindowInfo {
	var list []WindowInfo
	z := 0
	cb := syscall.NewCallback(func(hwnd uintptr, _ uintptr) uintptr {
		vis, _, _ := procIsWindowVisible.Call(hwnd)
		if vis == 0 {
			return 1
		}
		tLen, _, _ := procGetWindowTextLengthW.Call(hwnd)
		if tLen == 0 {
			return 1
		}
		title := readWinString(procGetWindowTextW, hwnd, 256)
		cls := readWinString(procGetClassNameW, hwnd, 128)
		if cls == "Shell_TrayWnd" || cls == "Progman" || cls == "WorkerW" || cls == "Windows.UI.Core.CoreWindow" {
			return 1
		}
		var r winRect
		ok, _, _ := procGetWindowRect.Call(hwnd, uintptr(unsafe.Pointer(&r)))
		if ok == 0 {
			return 1
		}
		w := int(r.Right - r.Left)
		h := int(r.Bottom - r.Top)
		if w <= 20 || h <= 20 {
			return 1
		}
		state := "normal"
		if iconic, _, _ := procIsIconic.Call(hwnd); iconic != 0 {
			state = "minimized"
		} else if zoomed, _, _ := procIsZoomed.Call(hwnd); zoomed != 0 {
			state = "maximized"
		}
		list = append(list, WindowInfo{
			HWND:      uint64(hwnd),
			Title:     title,
			ClassName: cls,
			Bounds:    Rect{X: int(r.Left), Y: int(r.Top), Width: w, Height: h},
			ZOrder:    z,
			State:     state,
		})
		z++
		return 1
	})
	_, _, _ = procEnumWindows.Call(cb, 0)
	return list
}

func CaptureWindowPNG(w WindowInfo) (FrameDelta, bool) {
	hwnd := uintptr(w.HWND)
	if w.Bounds.Width <= 0 || w.Bounds.Height <= 0 || w.Bounds.Width > 3840 || w.Bounds.Height > 2160 {
		return FrameDelta{}, false
	}
	hdcWin, _, _ := procGetWindowDC.Call(hwnd)
	if hdcWin == 0 {
		return FrameDelta{}, false
	}
	defer procReleaseDC.Call(hwnd, hdcWin)

	hdcMem, _, _ := procCreateCompatibleDC.Call(hdcWin)
	if hdcMem == 0 {
		return FrameDelta{}, false
	}
	defer procDeleteDC.Call(hdcMem)

	hbmp, _, _ := procCreateCompatibleBitmap.Call(hdcWin, uintptr(w.Bounds.Width), uintptr(w.Bounds.Height))
	if hbmp == 0 {
		return FrameDelta{}, false
	}
	defer procDeleteObject.Call(hbmp)

	old, _, _ := procSelectObject.Call(hdcMem, hbmp)
	defer procSelectObject.Call(hdcMem, old)

	// PW_RENDERFULLCONTENT (2) captures DWM/UWP/Chromium GPU surfaces reliably; fallback to BitBlt.
	ok, _, _ := procPrintWindow.Call(hwnd, hdcMem, 2)
	if ok == 0 {
		ok, _, _ = procBitBlt.Call(hdcMem, 0, 0, uintptr(w.Bounds.Width), uintptr(w.Bounds.Height), hdcWin, 0, 0, 0x00CC0020)
	}
	if ok == 0 {
		return FrameDelta{}, false
	}

	var bi bitmapInfoHeader
	bi.BiSize = uint32(unsafe.Sizeof(bi))
	bi.BiWidth = int32(w.Bounds.Width)
	bi.BiHeight = -int32(w.Bounds.Height) // top-down DIB
	bi.BiPlanes = 1
	bi.BiBitCount = 32
	bi.BiCompression = 0 // BI_RGB

	pixels := make([]byte, w.Bounds.Width*w.Bounds.Height*4)
	lines, _, _ := procGetDIBits.Call(hdcMem, hbmp, 0, uintptr(w.Bounds.Height), uintptr(unsafe.Pointer(&pixels[0])), uintptr(unsafe.Pointer(&bi)), 0)
	if lines == 0 {
		return FrameDelta{}, false
	}

	img := image.NewRGBA(image.Rect(0, 0, w.Bounds.Width, w.Bounds.Height))
	for i := 0; i < len(pixels); i += 4 {
		img.Pix[i+0] = pixels[i+2] // R
		img.Pix[i+1] = pixels[i+1] // G
		img.Pix[i+2] = pixels[i+0] // B
		img.Pix[i+3] = 255         // opaque alpha
	}

	var out bytes.Buffer
	if err := png.Encode(&out, img); err != nil {
		return FrameDelta{}, false
	}

	return FrameDelta{
		HWND:       w.HWND,
		Bounds:     w.Bounds,
		Format:     "png",
		DataBase64: base64.StdEncoding.EncodeToString(out.Bytes()),
	}, true
}

func DetectDesktopFallback() FrameDelta {
	// Detect UAC secure desktop
	desk, _, _ := procOpenInputDesktop.Call(0, 0, 0x0001)
	if desk == 0 {
		return FrameDelta{UACActive: true}
	}
	_, _, _ = procCloseDesktop.Call(desk)

	fg, _, _ := procGetForegroundWindow.Call()
	if fg != 0 {
		cls := readWinString(procGetClassNameW, fg, 128)
		if strings.Contains(cls, "LockScreen") || strings.Contains(cls, "Credential") {
			return FrameDelta{Locked: true}
		}
	}
	return FrameDelta{}
}

func SetWindowsShellVisible(visible bool) {
	cmd := uintptr(0) // SW_HIDE
	if visible {
		cmd = 5 // SW_SHOW
	}
	if ptr, err := syscall.UTF16PtrFromString("Shell_TrayWnd"); err == nil {
		hwnd, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(ptr)), 0)
		if hwnd != 0 {
			_, _, _ = procShowWindow.Call(hwnd, cmd)
		}
	}
	if ptr, err := syscall.UTF16PtrFromString("Progman"); err == nil {
		hwnd, _, _ := procFindWindowW.Call(uintptr(unsafe.Pointer(ptr)), 0)
		if hwnd != 0 {
			_, _, _ = procShowWindow.Call(hwnd, cmd)
		}
	}
}

func clampCoord(v int) uintptr {
	if v < 0 {
		return 0
	}
	return uintptr(v)
}

func mouseButtonFlag(button string, down bool) uint32 {
	if button == "right" {
		if down {
			return 0x0008 // MOUSEEVENTF_RIGHTDOWN
		}
		return 0x0010 // MOUSEEVENTF_RIGHTUP
	}
	if button == "middle" {
		if down {
			return 0x0020 // MOUSEEVENTF_MIDDLEDOWN
		}
		return 0x0040 // MOUSEEVENTF_MIDDLEUP
	}
	if down {
		return 0x0002 // MOUSEEVENTF_LEFTDOWN
	}
	return 0x0004 // MOUSEEVENTF_LEFTUP
}

func InjectInputEvent(ev InputEvent) {
	switch ev.Kind {
	case "mousemove":
		_, _, _ = procSetCursorPos.Call(clampCoord(ev.X), clampCoord(ev.Y))
	case "relmousemove":
		in := mouseInput{Type: 0, Dx: int32(ev.X), Dy: int32(ev.Y), DwFlags: 0x0001}
		_, _, _ = procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	case "relmousedown", "relmouseup":
		in := mouseInput{Type: 0, DwFlags: mouseButtonFlag(ev.Button, ev.Kind == "relmousedown")}
		_, _, _ = procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	case "mousedown", "mouseup":
		_, _, _ = procSetCursorPos.Call(clampCoord(ev.X), clampCoord(ev.Y))
		in := mouseInput{Type: 0, DwFlags: mouseButtonFlag(ev.Button, ev.Kind == "mousedown")}
		_, _, _ = procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	case "wheel":
		in := mouseInput{Type: 0, MouseData: uint32(ev.DeltaY), DwFlags: 0x0800}
		_, _, _ = procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	case "keydown", "keyup":
		var flag uint32
		if ev.Kind == "keyup" {
			flag = 0x0002 // KEYEVENTF_KEYUP
		}
		in := keybdInput{Type: 1, WVk: ev.VKCode, WScan: ev.ScanCode, DwFlags: flag}
		_, _, _ = procSendInput.Call(1, uintptr(unsafe.Pointer(&in)), unsafe.Sizeof(in))
	}
}

func ReadClipboardText() (string, bool) {
	ok, _, _ := procOpenClipboard.Call(0)
	if ok == 0 {
		return "", false
	}
	defer procCloseClipboard.Call()
	// CF_UNICODETEXT = 13
	h, _, _ := procGetClipboardData.Call(13)
	if h == 0 {
		return "", false
	}
	ptr, _, _ := procGlobalLock.Call(h)
	if ptr == 0 {
		return "", false
	}
	defer procGlobalUnlock.Call(h)
	slice := unsafe.Slice((*uint16)(unsafe.Pointer(ptr)), 65536)
	end := 0
	for end < len(slice) && slice[end] != 0 {
		end++
	}
	return syscall.UTF16ToString(slice[:end]), true
}

func WriteClipboardText(txt string) {
	u16 := utf16.Encode([]rune(txt + "\x00"))
	size := uintptr(len(u16) * 2)
	h, _, _ := procGlobalAlloc.Call(0x0042, size) // GHND
	if h == 0 {
		return
	}
	ptr, _, _ := procGlobalLock.Call(h)
	if ptr == 0 {
		return
	}
	dst := unsafe.Slice((*uint16)(unsafe.Pointer(ptr)), len(u16))
	copy(dst, u16)
	_, _, _ = procGlobalUnlock.Call(h)

	if ok, _, _ := procOpenClipboard.Call(0); ok != 0 {
		_, _, _ = procEmptyClipboard.Call()
		_, _, _ = procSetClipboardData.Call(13, h)
		_, _, _ = procCloseClipboard.Call()
	}
}

func ScanStartMenuApps() []StartMenuApp {
	dirs := []string{
		`C:\ProgramData\Microsoft\Windows\Start Menu\Programs`,
	}
	if appData := os.Getenv("APPDATA"); appData != "" {
		dirs = append(dirs, filepath.Join(appData, `Microsoft\Windows\Start Menu\Programs`))
	}
	var apps []StartMenuApp
	seen := map[string]bool{}
	for _, root := range dirs {
		_ = filepath.WalkDir(root, func(path string, d os.DirEntry, err error) error {
			if err != nil || d.IsDir() {
				return nil
			}
			if !strings.EqualFold(filepath.Ext(d.Name()), ".lnk") {
				return nil
			}
			name := strings.TrimSuffix(d.Name(), filepath.Ext(d.Name()))
			lower := strings.ToLower(name)
			if strings.Contains(lower, "uninstall") || strings.Contains(lower, "readme") || seen[name] {
				return nil
			}
			seen[name] = true
			cat := filepath.Base(filepath.Dir(path))
			if cat == "Programs" {
				cat = "Windows"
			}
			apps = append(apps, StartMenuApp{Name: name, Path: path, Category: cat})
			return nil
		})
	}
	sort.Slice(apps, func(i, j int) bool { return apps[i].Name < apps[j].Name })
	return apps
}

func LaunchShortcutOrExe(path string) {
	cmd := exec.Command("cmd.exe", "/C", "start", "", path)
	_ = cmd.Start()
}
