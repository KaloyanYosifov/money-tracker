// Package notify sends push notifications through ntfy.
package notify

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	"github.com/KaloyanYosifov/money-tracker/api/internal/metrics"
)

const (
	resultOK     = "ok"
	resultFailed = "failed"
)

const defaultTimeout = 10 * time.Second

var alertsSent = metrics.NewCounterVec("mtapi_alerts_sent_total",
	"Rule alerts sent to ntfy by result.", "result")

func init() {
	alertsSent.Init(resultOK)
	alertsSent.Init(resultFailed)
}

// Ntfy posts messages to topics of an ntfy server.
type Ntfy struct {
	baseURL string
	token   string
	http    *http.Client
	timeout time.Duration
}

// Option changes an Ntfy.
type Option func(*Ntfy)

// WithTimeout sets the time limit of one send. The default is 10 seconds.
func WithTimeout(d time.Duration) Option {
	return func(n *Ntfy) { n.timeout = d }
}

// NewNtfy returns a sender for the server at baseURL. An empty token sends no
// Authorization header. A nil client uses http.DefaultClient.
func NewNtfy(baseURL, token string, client *http.Client, opts ...Option) *Ntfy {
	if client == nil {
		client = http.DefaultClient
	}
	n := &Ntfy{baseURL: strings.TrimRight(baseURL, "/"), token: token, http: client, timeout: defaultTimeout}
	for _, opt := range opts {
		opt(n)
	}
	return n
}

// Send posts body to topic with a title.
func (n *Ntfy) Send(ctx context.Context, topic, title, body string) error {
	err := n.send(ctx, topic, title, body)
	if err != nil {
		alertsSent.Inc(resultFailed)
		return err
	}
	alertsSent.Inc(resultOK)
	return nil
}

func (n *Ntfy) send(ctx context.Context, topic, title, body string) error {
	ctx, cancel := context.WithTimeout(ctx, n.timeout)
	defer cancel()

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, n.baseURL+"/"+topic, strings.NewReader(body))
	if err != nil {
		return fmt.Errorf("ntfy: %w", err)
	}
	req.Header.Set("Title", title)
	req.Header.Set("Priority", "high")
	req.Header.Set("Tags", "warning")
	if n.token != "" {
		req.Header.Set("Authorization", "Bearer "+n.token)
	}
	resp, err := n.http.Do(req)
	if err != nil {
		return fmt.Errorf("ntfy: %w", err)
	}
	defer resp.Body.Close()
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 64<<10))
	if resp.StatusCode < 200 || resp.StatusCode > 299 {
		return fmt.Errorf("ntfy: status %d", resp.StatusCode)
	}
	return nil
}
