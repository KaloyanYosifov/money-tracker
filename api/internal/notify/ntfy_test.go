package notify

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

type captured struct {
	method, path, body string
	header             http.Header
}

func captureServer(t *testing.T, status int) (*httptest.Server, *captured) {
	t.Helper()
	got := &captured{}
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		got.method, got.path, got.body, got.header = r.Method, r.URL.Path, string(b), r.Header.Clone()
		w.WriteHeader(status)
	}))
	t.Cleanup(srv.Close)
	return srv, got
}

func TestSendPostsToTopic(t *testing.T) {
	srv, got := captureServer(t, http.StatusOK)
	n := NewNtfy(srv.URL+"/", "", nil)

	before := alertsSent.Value(resultOK)
	if err := n.Send(context.Background(), "mt_topic123", "Rule broken", "AAA broke your rule"); err != nil {
		t.Fatalf("Send: %v", err)
	}
	if got.method != http.MethodPost || got.path != "/mt_topic123" {
		t.Errorf("request = %s %s, want POST /mt_topic123", got.method, got.path)
	}
	if got.body != "AAA broke your rule" {
		t.Errorf("body = %q", got.body)
	}
	for name, want := range map[string]string{"Title": "Rule broken", "Priority": "high", "Tags": "warning"} {
		if v := got.header.Get(name); v != want {
			t.Errorf("header %s = %q, want %q", name, v, want)
		}
	}
	if v := got.header.Get("Authorization"); v != "" {
		t.Errorf("Authorization = %q, want none without a token", v)
	}
	if d := alertsSent.Value(resultOK) - before; d != 1 {
		t.Errorf("ok count grew by %d, want 1", d)
	}
}

func TestSendWithToken(t *testing.T) {
	srv, got := captureServer(t, http.StatusOK)
	n := NewNtfy(srv.URL, "tk_example", nil)
	if err := n.Send(context.Background(), "mt_topic123", "t", "b"); err != nil {
		t.Fatalf("Send: %v", err)
	}
	if v := got.header.Get("Authorization"); v != "Bearer tk_example" {
		t.Errorf("Authorization = %q, want Bearer tk_example", v)
	}
}

func TestSendServerError(t *testing.T) {
	srv, _ := captureServer(t, http.StatusBadGateway)
	n := NewNtfy(srv.URL, "", nil)
	before := alertsSent.Value(resultFailed)
	if err := n.Send(context.Background(), "mt_topic123", "t", "b"); err == nil {
		t.Fatal("Send: want an error for a 5xx answer")
	}
	if d := alertsSent.Value(resultFailed) - before; d != 1 {
		t.Errorf("failed count grew by %d, want 1", d)
	}
}

func TestSendTimeout(t *testing.T) {
	release := make(chan struct{})
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	t.Cleanup(func() { close(release); srv.Close() })

	if d := NewNtfy(srv.URL, "", nil).timeout; d != 10*time.Second {
		t.Errorf("default timeout = %v, want 10s", d)
	}
	n := NewNtfy(srv.URL, "", nil, WithTimeout(50*time.Millisecond))
	start := time.Now()
	if err := n.Send(context.Background(), "mt_topic123", "t", "b"); err == nil {
		t.Fatal("Send: want a timeout error")
	}
	if el := time.Since(start); el > 2*time.Second {
		t.Errorf("Send took %v, want the short timeout", el)
	}
}
