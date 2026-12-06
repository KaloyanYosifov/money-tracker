package users_test

import (
	"context"
	"testing"
	"time"

	sharedusers "github.com/KaloyanYosifov/go-shares/users"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/testutil"
	"github.com/KaloyanYosifov/money-tracker/api/internal/users"
)

func insertUser(t *testing.T, pool *pgxpool.Pool, email string) string {
	t.Helper()
	var id string
	err := pool.QueryRow(context.Background(),
		`INSERT INTO users (id, email, password_hash, role)
		 VALUES (gen_random_uuid(), $1, 'x', 'user') RETURNING id::text`, email).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

func insertInvite(t *testing.T, pool *pgxpool.Pool, email, currency string, expiresAt time.Time) {
	t.Helper()
	_, err := pool.Exec(context.Background(),
		`INSERT INTO invites (token_hash, email, role, expires_at, meta)
		 VALUES (sha256(gen_random_uuid()::text::bytea), $1, 'user', $2, jsonb_build_object('currency', $3::text))`,
		email, expiresAt, currency)
	if err != nil {
		t.Fatal(err)
	}
}

// inTx runs fn in a transaction and commits it if fn returns nil.
func inTx(t *testing.T, pool *pgxpool.Pool, fn func(tx pgx.Tx) error) error {
	t.Helper()
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := fn(tx); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

// seededRows returns the settings currency and the categories and accounts of a user.
func seededRows(t *testing.T, pool *pgxpool.Pool, userID string) (string, []string) {
	t.Helper()
	ctx := context.Background()
	var currency string
	err := pool.QueryRow(ctx, `SELECT currency_code FROM user_settings WHERE user_id = $1`, userID).Scan(&currency)
	if err != nil {
		t.Fatalf("read settings: %v", err)
	}
	rows, err := pool.Query(ctx,
		`SELECT 'category:' || type || ':' || name || ':' || icon || ':' || color || ':' || sort_order
		   FROM categories WHERE user_id = $1
		 UNION ALL
		 SELECT 'account:' || name || ':' || color || ':' || sort_order
		   FROM accounts WHERE user_id = $1
		 ORDER BY 1`, userID)
	if err != nil {
		t.Fatal(err)
	}
	got, err := pgx.CollectRows(rows, pgx.RowTo[string])
	if err != nil {
		t.Fatal(err)
	}
	return currency, got
}

func TestSeedOnInviteConfirmed(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)
	hooked := insertUser(t, pool, "hooked@example.com")
	direct := insertUser(t, pool, "direct@example.com")

	inv := sharedusers.Invite{Email: "hooked@example.com", Role: "user", Meta: map[string]string{"currency": "EUR"}}
	if err := inTx(t, pool, func(tx pgx.Tx) error { return users.OnInviteConfirmed(ctx, tx, hooked, inv) }); err != nil {
		t.Fatalf("OnInviteConfirmed: %v", err)
	}
	seed(t, pool, direct, "EUR")

	gotCurrency, got := seededRows(t, pool, hooked)
	wantCurrency, want := seededRows(t, pool, direct)
	if gotCurrency != "EUR" || gotCurrency != wantCurrency {
		t.Fatalf("settings currency = %q, want %q", gotCurrency, wantCurrency)
	}
	if len(want) == 0 {
		t.Fatal("SeedDefaults made no categories or accounts")
	}
	if len(got) != len(want) {
		t.Fatalf("hook made %d rows, SeedDefaults made %d", len(got), len(want))
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("row %d = %q, want %q", i, got[i], want[i])
		}
	}
}

func TestSeedOnInviteConfirmedNoCurrency(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)

	metas := map[string]map[string]string{
		"nocurrency@example.com": {},
		"lowercase@example.com":  {"currency": "eur"},
		"long@example.com":       {"currency": "EURO"},
	}
	for email, meta := range metas {
		userID := insertUser(t, pool, email)
		inv := sharedusers.Invite{Email: email, Role: "user", Meta: meta}
		err := inTx(t, pool, func(tx pgx.Tx) error { return users.OnInviteConfirmed(ctx, tx, userID, inv) })
		if err == nil {
			t.Fatalf("OnInviteConfirmed with meta %v returned nil, want an error", meta)
		}
		var count int
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM user_settings WHERE user_id = $1`, userID).Scan(&count); err != nil {
			t.Fatal(err)
		}
		if count != 0 {
			t.Fatalf("meta %v: user_settings has %d rows, want 0", meta, count)
		}
	}
}

func TestResetMetaPrefersSettings(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)
	userID := insertUser(t, pool, "settings@example.com")
	seed(t, pool, userID, "BGN")
	insertInvite(t, pool, "settings@example.com", "EUR", time.Now().Add(time.Hour))

	var meta map[string]string
	err := inTx(t, pool, func(tx pgx.Tx) error {
		var err error
		meta, err = users.ResetMeta(ctx, tx, userID, "settings@example.com")
		return err
	})
	if err != nil {
		t.Fatalf("ResetMeta: %v", err)
	}
	if len(meta) != 1 || meta["currency"] != "BGN" {
		t.Fatalf("ResetMeta = %v, want map[currency:BGN]", meta)
	}
}

func TestResetMetaFallsBackToInvite(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)
	userID := insertUser(t, pool, "invite@example.com")
	now := time.Now()
	insertInvite(t, pool, "invite@example.com", "USD", now.Add(-time.Hour))
	insertInvite(t, pool, "invite@example.com", "EUR", now.Add(time.Hour))

	var meta map[string]string
	err := inTx(t, pool, func(tx pgx.Tx) error {
		var err error
		meta, err = users.ResetMeta(ctx, tx, userID, "invite@example.com")
		return err
	})
	if err != nil {
		t.Fatalf("ResetMeta: %v", err)
	}
	if len(meta) != 1 || meta["currency"] != "EUR" {
		t.Fatalf("ResetMeta = %v, want map[currency:EUR]", meta)
	}

	other := insertUser(t, pool, "none@example.com")
	err = inTx(t, pool, func(tx pgx.Tx) error {
		_, err := users.ResetMeta(ctx, tx, other, "none@example.com")
		return err
	})
	if err == nil {
		t.Fatal("ResetMeta with no settings and no invite returned nil, want an error")
	}
}
