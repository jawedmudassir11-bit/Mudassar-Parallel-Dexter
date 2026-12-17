package main

import (
	"bytes"
	"encoding/json"
	"testing"
)

func TestEncodeAndReadFrameRoundTrip(t *testing.T) {
	state := CoherenceState{Enabled: true}
	raw, err := EncodeJSONFrame(MsgCoherenceState, state)
	if err != nil {
		t.Fatalf("EncodeJSONFrame failed: %v", err)
	}

	frame, err := ReadFrame(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("ReadFrame failed: %v", err)
	}
	if frame.Type != MsgCoherenceState {
		t.Fatalf("expected type %d, got %d", MsgCoherenceState, frame.Type)
	}

	var decoded CoherenceState
	if err := json.Unmarshal(frame.Payload, &decoded); err != nil {
		t.Fatalf("Unmarshal failed: %v", err)
	}
	if !decoded.Enabled {
		t.Fatalf("expected decoded.Enabled=true")
	}
}

func TestWindowListEncoding(t *testing.T) {
	wins := []WindowInfo{
		{
			HWND:   1024,
			Title:  "File Explorer",
			Bounds: Rect{X: 120, Y: 80, Width: 900, Height: 600},
			ZOrder: 0,
			State:  "normal",
		},
	}
	raw, err := EncodeJSONFrame(MsgWindowList, wins)
	if err != nil {
		t.Fatalf("EncodeJSONFrame failed: %v", err)
	}
	frame, err := ReadFrame(bytes.NewReader(raw))
	if err != nil {
		t.Fatalf("ReadFrame failed: %v", err)
	}
	if frame.Type != MsgWindowList {
		t.Fatalf("expected MsgWindowList")
	}
	var out []WindowInfo
	if err := json.Unmarshal(frame.Payload, &out); err != nil {
		t.Fatalf("unmarshal failed: %v", err)
	}
	if len(out) != 1 || out[0].Title != "File Explorer" || out[0].Bounds.Width != 900 {
		t.Fatalf("unexpected decoded window list: %+v", out)
	}
}

func TestRejectsOversizedFrame(t *testing.T) {
	bad := []byte{0x7f, 0xff, 0xff, 0xff, 0x01}
	if _, err := ReadFrame(bytes.NewReader(bad)); err == nil {
		t.Fatal("expected error for oversized frame")
	}
}
