package main

import (
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"os"
	"os/signal"
	"sync"
	"syscall"
	"time"
)

const virtioDevicePath = `\\.\Global\com.mudassir.tools.0`

type Agent struct {
	mu               sync.Mutex
	coherenceEnabled bool
	lastClipboard    string
	writeCh          chan []byte
}

func NewAgent() *Agent {
	return &Agent{
		writeCh: make(chan []byte, 64),
	}
}

func (a *Agent) enqueue(msgType byte, payload any) {
	raw, err := EncodeJSONFrame(msgType, payload)
	if err != nil {
		return
	}
	select {
	case a.writeCh <- raw:
	default:
		// Drop oldest frame when pipe is backpressured.
	}
}

func (a *Agent) runSession(rw io.ReadWriteCloser) {
	defer func() {
		a.mu.Lock()
		wasCoherent := a.coherenceEnabled
		a.coherenceEnabled = false
		a.mu.Unlock()
		if wasCoherent {
			SetWindowsShellVisible(true)
		}
		_ = rw.Close()
	}()

	done := make(chan struct{})
	defer close(done)

	// Writer loop
	go func() {
		for {
			select {
			case <-done:
				return
			case pkt := <-a.writeCh:
				if _, err := rw.Write(pkt); err != nil {
					return
				}
			}
		}
	}()

	// Initial Start Menu app inventory
	a.enqueue(MsgStartMenuApps, ScanStartMenuApps())

	// Reader loop (host -> guest commands)
	readErr := make(chan error, 1)
	go func() {
		for {
			frame, err := ReadFrame(rw)
			if err != nil {
				readErr <- err
				return
			}
			a.handleHostFrame(frame)
		}
	}()

	windowTicker := time.NewTicker(120 * time.Millisecond)
	frameTicker := time.NewTicker(66 * time.Millisecond)
	clipTicker := time.NewTicker(450 * time.Millisecond)
	defer windowTicker.Stop()
	defer frameTicker.Stop()
	defer clipTicker.Stop()
	lastFrameDigests := make(map[uint64]string)

	for {
		select {
		case err := <-readErr:
			log.Printf("virtio-serial session ended: %v", err)
			return
		case <-windowTicker.C:
			wins := EnumVisibleWindows()
			a.enqueue(MsgWindowList, wins)
		case <-frameTicker.C:
			a.mu.Lock()
			coh := a.coherenceEnabled
			a.mu.Unlock()
			if !coh {
				continue
			}
			safety := DetectDesktopFallback()
			if safety.UACActive || safety.Locked || safety.Exclusive3D {
				a.enqueue(MsgFrameDelta, safety)
				continue
			}
			for _, w := range EnumVisibleWindows() {
				if w.State == "minimized" {
					continue
				}
				if delta, ok := CaptureWindowPNG(w); ok {
					sum := sha256.Sum256([]byte(delta.DataBase64))
					sig := fmt.Sprintf("%x:%d,%d,%d,%d", sum, w.Bounds.X, w.Bounds.Y, w.Bounds.Width, w.Bounds.Height)
					if lastFrameDigests[w.HWND] == sig {
						continue
					}
					lastFrameDigests[w.HWND] = sig
					a.enqueue(MsgFrameDelta, delta)
				}
			}
		case <-clipTicker.C:
			if txt, ok := ReadClipboardText(); ok {
				a.mu.Lock()
				changed := txt != "" && txt != a.lastClipboard
				if changed {
					a.lastClipboard = txt
				}
				a.mu.Unlock()
				if changed {
					a.enqueue(MsgClipboardSync, ClipboardSync{
						Text:      txt,
						Timestamp: time.Now().UnixMilli(),
					})
				}
			}
		}
	}
}

func (a *Agent) handleHostFrame(f Frame) {
	switch f.Type {
	case MsgCoherenceState:
		var st CoherenceState
		if json.Unmarshal(f.Payload, &st) == nil {
			a.mu.Lock()
			a.coherenceEnabled = st.Enabled
			a.mu.Unlock()
			SetWindowsShellVisible(!st.Enabled)
		}
	case MsgInputEvent:
		var ev InputEvent
		if json.Unmarshal(f.Payload, &ev) == nil {
			InjectInputEvent(ev)
		}
	case MsgClipboardSync:
		var cb ClipboardSync
		if json.Unmarshal(f.Payload, &cb) == nil {
			a.mu.Lock()
			a.lastClipboard = cb.Text
			a.mu.Unlock()
			WriteClipboardText(cb.Text)
		}
	case MsgLaunchApp:
		var req LaunchApp
		if json.Unmarshal(f.Payload, &req) == nil && req.Path != "" {
			LaunchShortcutOrExe(req.Path)
		}
	}
}

func main() {
	sigCh := make(chan os.Signal, 2)
	signal.Notify(sigCh, os.Interrupt, syscall.SIGTERM)
	go func() {
		<-sigCh
		SetWindowsShellVisible(true)
		os.Exit(0)
	}()

	agent := NewAgent()
	for {
		conn, err := OpenVirtioSerial(virtioDevicePath)
		if err != nil {
			time.Sleep(1500 * time.Millisecond)
			continue
		}
		agent.runSession(conn)
		time.Sleep(750 * time.Millisecond)
	}
}
