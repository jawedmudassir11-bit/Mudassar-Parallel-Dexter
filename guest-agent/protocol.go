package main

import (
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
)

const (
	MsgWindowList     byte = 1
	MsgFrameDelta     byte = 2
	MsgInputEvent     byte = 3
	MsgCoherenceState byte = 4
	MsgClipboardSync  byte = 5
	MsgStartMenuApps  byte = 6
	MsgLaunchApp      byte = 7
)

const MaxFrameSize = 32 * 1024 * 1024

type Rect struct {
	X      int `json:"x"`
	Y      int `json:"y"`
	Width  int `json:"width"`
	Height int `json:"height"`
}

type WindowInfo struct {
	HWND       uint64 `json:"hwnd"`
	Title      string `json:"title"`
	ClassName  string `json:"className,omitempty"`
	Bounds     Rect   `json:"bounds"`
	ZOrder     int    `json:"zOrder"`
	State      string `json:"state"`
	IconBase64 string `json:"iconBase64,omitempty"`
}

type FrameDelta struct {
	HWND        uint64 `json:"hwnd"`
	Bounds      Rect   `json:"bounds"`
	Format      string `json:"format"`
	DataBase64  string `json:"dataBase64"`
	UACActive   bool   `json:"uacActive,omitempty"`
	Locked      bool   `json:"locked,omitempty"`
	Exclusive3D bool   `json:"exclusive3d,omitempty"`
}

type InputEvent struct {
	Kind     string `json:"kind"`
	X        int    `json:"x"`
	Y        int    `json:"y"`
	Button   string `json:"button,omitempty"`
	DeltaY   int    `json:"deltaY,omitempty"`
	VKCode   uint16 `json:"vkCode,omitempty"`
	ScanCode uint16 `json:"scanCode,omitempty"`
}

type CoherenceState struct {
	Enabled bool `json:"enabled"`
}

type ClipboardSync struct {
	Text      string `json:"text"`
	Timestamp int64  `json:"timestamp"`
}

type StartMenuApp struct {
	Name     string `json:"name"`
	Path     string `json:"path"`
	Category string `json:"category"`
}

type LaunchApp struct {
	Path string `json:"path"`
}

type Frame struct {
	Type    byte
	Payload []byte
}

// EncodeFrame serializes a length-prefixed protocol message: [uint32BE len][uint8 type][payload].
func EncodeFrame(msgType byte, payload []byte) []byte {
	total := 1 + len(payload)
	buf := make([]byte, 4+total)
	binary.BigEndian.PutUint32(buf[0:4], uint32(total))
	buf[4] = msgType
	copy(buf[5:], payload)
	return buf
}

func EncodeJSONFrame(msgType byte, v any) ([]byte, error) {
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	return EncodeFrame(msgType, b), nil
}

// ReadFrame decodes one length-prefixed protocol message from r.
func ReadFrame(r io.Reader) (Frame, error) {
	var lenBuf [4]byte
	if _, err := io.ReadFull(r, lenBuf[:]); err != nil {
		return Frame{}, err
	}
	total := binary.BigEndian.Uint32(lenBuf[:])
	if total == 0 || total > MaxFrameSize {
		return Frame{}, fmt.Errorf("invalid frame length: %d", total)
	}
	body := make([]byte, total)
	if _, err := io.ReadFull(r, body); err != nil {
		return Frame{}, err
	}
	if len(body) < 1 {
		return Frame{}, errors.New("empty frame body")
	}
	return Frame{
		Type:    body[0],
		Payload: body[1:],
	}, nil
}
