package users_test

import (
	"context"
	"io"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/testutil"
	"github.com/KaloyanYosifov/money-tracker/api/internal/users"
)

type setupEnv struct {
	pool    *pgxpool.Pool
	handler http.Handler
	iss     *testutil.Issuer
}

func newSetupEnv(t *testing.T) *setupEnv {
	t.Helper()
	pool := testutil.StartPostgres(t)
	iss := testutil.NewIssuer(t)
	logger := slog.New(slog.NewTextHandler(io.Discard, nil))
	return &setupEnv{
		pool:    pool,
		handler: iss.Verifier.RequireUser(users.NewSetupHandler(pool, logger)),
		iss:     iss,
	}
}

// do sends a request as the user and returns the status and the trimmed body.
func (e *setupEnv) do(t *testing.T, userID, method, body string) (int, string) {
	t.Helper()
	req := httptest.NewRequest(method, "/api/setup", strings.NewReader(body))
	req.Header.Set("Authorization", "Bearer "+e.iss.Token(userID, "a@example.com", "mt-api"))
	if body != "" {
		req.Header.Set("Content-Type", "application/json")
	}
	rec := httptest.NewRecorder()
	e.handler.ServeHTTP(rec, req)
	return rec.Code, strings.TrimSpace(rec.Body.String())
}

func (e *setupEnv) newUserID(t *testing.T) string {
	t.Helper()
	var id string
	if err := e.pool.QueryRow(context.Background(), `SELECT gen_random_uuid()::text`).Scan(&id); err != nil {
		t.Fatal(err)
	}
	return id
}

func (e *setupEnv) counts(t *testing.T, userID string) (settings, categories, accounts int) {
	t.Helper()
	err := e.pool.QueryRow(context.Background(),
		`SELECT (SELECT count(*) FROM user_settings WHERE user_id = $1),
		        (SELECT count(*) FROM categories WHERE user_id = $1),
		        (SELECT count(*) FROM accounts WHERE user_id = $1)`, userID).
		Scan(&settings, &categories, &accounts)
	if err != nil {
		t.Fatal(err)
	}
	return settings, categories, accounts
}

func (e *setupEnv) currency(t *testing.T, userID string) string {
	t.Helper()
	var c string
	err := e.pool.QueryRow(context.Background(),
		`SELECT currency_code FROM user_settings WHERE user_id = $1`, userID).Scan(&c)
	if err != nil {
		t.Fatal(err)
	}
	return c
}

func TestSetupNeededForNewUser(t *testing.T) {
	e := newSetupEnv(t)
	code, body := e.do(t, e.newUserID(t), http.MethodGet, "")
	if code != http.StatusOK || body != `{"needs_setup":true}` {
		t.Fatalf("GET = %d %s, want 200 {\"needs_setup\":true}", code, body)
	}
}

func TestSetupCreatesDefaults(t *testing.T) {
	e := newSetupEnv(t)
	userID := e.newUserID(t)

	if code, body := e.do(t, userID, http.MethodPost, `{"currency":"EUR"}`); code != http.StatusNoContent {
		t.Fatalf("POST = %d %s, want 204", code, body)
	}
	settings, categories, accounts := e.counts(t, userID)
	if settings != 1 || categories != 14 || accounts != 2 {
		t.Fatalf("got %d settings, %d categories, %d accounts; want 1, 14, 2", settings, categories, accounts)
	}
	if c := e.currency(t, userID); c != "EUR" {
		t.Fatalf("currency = %q, want EUR", c)
	}
	code, body := e.do(t, userID, http.MethodGet, "")
	if code != http.StatusOK || body != `{"needs_setup":false}` {
		t.Fatalf("GET = %d %s, want 200 {\"needs_setup\":false}", code, body)
	}
}

func TestSetupTwiceKeepsFirst(t *testing.T) {
	e := newSetupEnv(t)
	userID := e.newUserID(t)

	if code, body := e.do(t, userID, http.MethodPost, `{"currency":"EUR"}`); code != http.StatusNoContent {
		t.Fatalf("first POST = %d %s, want 204", code, body)
	}
	if code, body := e.do(t, userID, http.MethodPost, `{"currency":"USD"}`); code != http.StatusNoContent {
		t.Fatalf("second POST = %d %s, want 204", code, body)
	}
	if c := e.currency(t, userID); c != "EUR" {
		t.Fatalf("currency = %q, want EUR", c)
	}
	if _, categories, _ := e.counts(t, userID); categories != 14 {
		t.Fatalf("categories = %d, want 14", categories)
	}
}

func TestSetupRejectsBadCurrency(t *testing.T) {
	e := newSetupEnv(t)
	userID := e.newUserID(t)

	for _, body := range []string{`{"currency":"eur"}`, `{"currency":"EURO"}`} {
		code, got := e.do(t, userID, http.MethodPost, body)
		if code != http.StatusBadRequest || got != `{"error":"invalid_currency"}` {
			t.Fatalf("POST %s = %d %s, want 400 {\"error\":\"invalid_currency\"}", body, code, got)
		}
	}
	if settings, categories, accounts := e.counts(t, userID); settings+categories+accounts != 0 {
		t.Fatalf("got %d settings, %d categories, %d accounts; want none", settings, categories, accounts)
	}
}

func TestSetupExistingUser(t *testing.T) {
	e := newSetupEnv(t)
	userID := e.newUserID(t)
	seed(t, e.pool, userID, "EUR")

	code, body := e.do(t, userID, http.MethodGet, "")
	if code != http.StatusOK || body != `{"needs_setup":false}` {
		t.Fatalf("GET = %d %s, want 200 {\"needs_setup\":false}", code, body)
	}
}
