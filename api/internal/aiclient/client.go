// Package aiclient calls the AI gateway (money-tracker-ai) over HTTP.
//
// The package does not import internal/insights, because insights uses the
// typed errors of this package. Card has the same fields as insights.Card, so
// a caller converts it with insights.Card(card).
package aiclient

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"
)

// DefaultTimeout is the time limit of one call. The gateway gives Claude up to
// 3 minutes for a task, and a request can wait in its queue first.
const DefaultTimeout = 5 * time.Minute

// DefaultNewsTimeout is the time limit of a portfolio_news call. The gateway
// gives that task 4 minutes, plus the same queue wait as other calls.
const DefaultNewsTimeout = 6 * time.Minute

// The gateway failures that a caller handles. Other failures are generic
// errors.
var (
	ErrAuth        = errors.New("ai gateway: auth failed")
	ErrTimeout     = errors.New("ai gateway: timeout")
	ErrRateLimited = errors.New("ai gateway: rate limited")
	ErrBadOutput   = errors.New("ai gateway: bad output")
)

var errorCodes = map[string]error{
	"auth":         ErrAuth,
	"timeout":      ErrTimeout,
	"rate_limited": ErrRateLimited,
	"bad_output":   ErrBadOutput,
}

// Card is one card of the daily_insights task. Action is the raw JSON action
// or null; insights.CheckCard checks it.
type Card struct {
	Kind        string          `json:"kind"`
	Title       string          `json:"title"`
	Body        string          `json:"body"`
	Fingerprint string          `json:"fingerprint"`
	Action      json.RawMessage `json:"action,omitempty"`
}

// DailyInsightsResult is the output of the daily_insights task.
type DailyInsightsResult struct {
	Cards   []Card `json:"cards"`
	Summary string `json:"summary"`
}

// CategoryQuestionResult is the output of the category_question task. Action
// is the raw JSON action or null; insights.CheckAnswerAction checks it.
type CategoryQuestionResult struct {
	Answer string          `json:"answer"`
	Action json.RawMessage `json:"action,omitempty"`
}

// NewsItem is one news item of the portfolio_news task.
type NewsItem struct {
	Symbol   string `json:"symbol"`
	Headline string `json:"headline"`
	Summary  string `json:"summary"`
	Date     string `json:"date"`
	URL      string `json:"url"`
}

// PortfolioNewsResult is the output of the portfolio_news task.
type PortfolioNewsResult struct {
	Items []NewsItem `json:"items"`
}

// Client calls the gateway. Timeout limits each call and NewsTimeout limits a
// portfolio_news call; New sets them to DefaultTimeout and DefaultNewsTimeout.
type Client struct {
	baseURL     string
	http        *http.Client
	Timeout     time.Duration
	NewsTimeout time.Duration
}

// New returns a client for the gateway at baseURL. A nil httpClient uses
// http.DefaultClient.
func New(baseURL string, httpClient *http.Client) *Client {
	if httpClient == nil {
		httpClient = http.DefaultClient
	}
	return &Client{baseURL: strings.TrimRight(baseURL, "/"), http: httpClient, Timeout: DefaultTimeout, NewsTimeout: DefaultNewsTimeout}
}

// DailyInsights runs the daily_insights task. input is sent as the JSON body.
func (c *Client) DailyInsights(ctx context.Context, input any) (DailyInsightsResult, error) {
	var out DailyInsightsResult
	err := c.call(ctx, "daily_insights", input, &out)
	return out, err
}

// PortfolioInsights runs the portfolio_insights task. input is sent as the
// JSON body. The output has the same shape as the daily_insights output.
func (c *Client) PortfolioInsights(ctx context.Context, input any) (DailyInsightsResult, error) {
	var out DailyInsightsResult
	err := c.call(ctx, "portfolio_insights", input, &out)
	return out, err
}

// PortfolioNews runs the portfolio_news task. input is sent as the JSON body.
func (c *Client) PortfolioNews(ctx context.Context, input any) (PortfolioNewsResult, error) {
	var out PortfolioNewsResult
	err := c.callWithTimeout(ctx, "portfolio_news", c.NewsTimeout, input, &out)
	return out, err
}

// PortfolioAdvice runs the portfolio_advice task. input is sent as the JSON
// body. The output has the same shape as the daily_insights output.
func (c *Client) PortfolioAdvice(ctx context.Context, input any) (DailyInsightsResult, error) {
	var out DailyInsightsResult
	err := c.call(ctx, "portfolio_advice", input, &out)
	return out, err
}

// CategoryQuestion runs the category_question task. input is sent as the
// JSON body.
func (c *Client) CategoryQuestion(ctx context.Context, input any) (CategoryQuestionResult, error) {
	var out CategoryQuestionResult
	err := c.call(ctx, "category_question", input, &out)
	return out, err
}

func (c *Client) call(ctx context.Context, task string, input, out any) error {
	return c.callWithTimeout(ctx, task, c.Timeout, input, out)
}

func (c *Client) callWithTimeout(ctx context.Context, task string, timeout time.Duration, input, out any) error {
	body, err := json.Marshal(input)
	if err != nil {
		return fmt.Errorf("ai gateway %s: encode input: %w", task, err)
	}

	callCtx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	req, err := http.NewRequestWithContext(callCtx, http.MethodPost, c.baseURL+"/v1/tasks/"+task, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("ai gateway %s: %w", task, err)
	}
	req.Header.Set("Content-Type", "application/json")

	resp, err := c.http.Do(req)
	if err != nil {
		// Our own time limit is a timeout; a cancel by the caller is not.
		if ctx.Err() == nil && errors.Is(callCtx.Err(), context.DeadlineExceeded) {
			return fmt.Errorf("ai gateway %s: %w", task, ErrTimeout)
		}
		return fmt.Errorf("ai gateway %s: %w", task, err)
	}
	defer resp.Body.Close()
	respBody, err := io.ReadAll(resp.Body)
	if err != nil {
		return fmt.Errorf("ai gateway %s: read response: %w", task, err)
	}

	if resp.StatusCode != http.StatusOK {
		var e struct {
			Error string `json:"error"`
		}
		_ = json.Unmarshal(respBody, &e)
		if typed, ok := errorCodes[e.Error]; ok {
			return fmt.Errorf("ai gateway %s: %w", task, typed)
		}
		return fmt.Errorf("ai gateway %s: status %d, error %q", task, resp.StatusCode, e.Error)
	}
	if err := json.Unmarshal(respBody, out); err != nil {
		return fmt.Errorf("ai gateway %s: decode response: %w", task, err)
	}
	return nil
}
