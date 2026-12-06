package db_test

import (
	"context"
	"database/sql"
	"os"
	"slices"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"
	_ "github.com/jackc/pgx/v5/stdlib"
	"github.com/pressly/goose/v3"

	"github.com/KaloyanYosifov/money-tracker/api/internal/db"
	"github.com/KaloyanYosifov/money-tracker/api/internal/testutil"
)

var syncedTables = []string{"accounts", "advisor_runs", "budgets", "categories", "insight_questions", "insights", "instrument_prices", "instruments", "portfolio_group_members", "portfolio_groups", "portfolio_rules", "recurring_rules", "swaps", "trades", "transactions", "user_instruments", "user_settings"}

var privateTables = []string{"users", "invites", "recovery_codes", "refresh_tokens", "deleted_records", "insight_memory", "rule_alerts"}

func TestMigrationsCreateSchema(t *testing.T) {
	pool := testutil.StartPostgres(t)
	ctx := context.Background()

	for _, table := range append(slices.Clone(syncedTables), privateTables...) {
		var exists bool
		err := pool.QueryRow(ctx, "SELECT to_regclass('public.' || $1) IS NOT NULL", table).Scan(&exists)
		if err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if !exists {
			t.Errorf("table %s does not exist", table)
		}
	}

	rows, err := pool.Query(ctx,
		"SELECT tablename FROM pg_publication_tables WHERE pubname = 'powersync' ORDER BY tablename")
	if err != nil {
		t.Fatalf("query publication: %v", err)
	}
	var published []string
	for rows.Next() {
		var name string
		if err := rows.Scan(&name); err != nil {
			t.Fatalf("scan publication table: %v", err)
		}
		published = append(published, name)
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read publication tables: %v", err)
	}
	if !slices.Equal(published, syncedTables) {
		t.Errorf("publication powersync has %v, want %v", published, syncedTables)
	}

	for _, table := range syncedTables {
		if !hasPrivilege(t, pool, table, "SELECT") {
			t.Errorf("powersync_repl has no SELECT on %s", table)
		}
	}
	for _, table := range privateTables {
		if hasPrivilege(t, pool, table, "SELECT, INSERT, UPDATE, DELETE, TRUNCATE, REFERENCES, TRIGGER") {
			t.Errorf("powersync_repl has a privilege on %s", table)
		}
	}
}

func TestMigrationsAreIdempotent(t *testing.T) {
	pool := testutil.StartPostgres(t)
	ctx := context.Background()

	before := gooseRows(t, pool)
	if err := db.Migrate(ctx, pool.Config().ConnString()); err != nil {
		t.Fatalf("second migrate: %v", err)
	}
	if after := gooseRows(t, pool); after != before {
		t.Errorf("goose_db_version has %d rows after the second run, want %d", after, before)
	}
}

func hasPrivilege(t *testing.T, pool *pgxpool.Pool, table, privs string) bool {
	t.Helper()
	var ok bool
	err := pool.QueryRow(context.Background(),
		"SELECT has_table_privilege('powersync_repl', 'public.' || $1, $2)", table, privs).Scan(&ok)
	if err != nil {
		t.Fatalf("check privilege on %s: %v", table, err)
	}
	return ok
}

func gooseRows(t *testing.T, pool *pgxpool.Pool) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), "SELECT count(*) FROM goose_db_version").Scan(&n); err != nil {
		t.Fatalf("count goose_db_version: %v", err)
	}
	return n
}

func TestPortfolioMigrationDownAndUp(t *testing.T) {
	pool := testutil.StartPostgres(t)
	ctx := context.Background()

	conn, err := sql.Open("pgx", pool.Config().ConnString())
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	defer conn.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("migrations"))
	if err != nil {
		t.Fatalf("create provider: %v", err)
	}

	if _, err := provider.DownTo(ctx, 7); err != nil {
		t.Fatalf("migrate down to 7: %v", err)
	}
	for _, table := range []string{"advisor_runs", "rule_alerts", "portfolio_rules", "portfolio_group_members", "portfolio_groups", "swaps", "trades", "user_instruments", "instrument_prices", "instruments"} {
		var exists bool
		if err := pool.QueryRow(ctx, "SELECT to_regclass('public.' || $1) IS NOT NULL", table).Scan(&exists); err != nil {
			t.Fatalf("check table %s: %v", table, err)
		}
		if exists {
			t.Errorf("table %s still exists after the down migration", table)
		}
	}

	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("migrate up again: %v", err)
	}
}

func TestInsightSourceMigrationDownWritesTombstones(t *testing.T) {
	pool := testutil.StartPostgres(t)
	ctx := context.Background()

	conn, err := sql.Open("pgx", pool.Config().ConnString())
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	defer conn.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("migrations"))
	if err != nil {
		t.Fatalf("create provider: %v", err)
	}

	const userID = "6f1c2a3b-4d5e-4f60-8a71-92b3c4d5e6f7"
	const spendingID = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d"
	const portfolioID = "1b2c3d4e-5f6a-4b7c-8d9e-0f1a2b3c4d5e"
	_, err = pool.Exec(ctx,
		`INSERT INTO insights (id, user_id, kind, title, body, fingerprint, status, source) VALUES
		 ($1, $3, 'tip', 'Spending', 'Body', 'tip:spending', 'open', 'spending'),
		 ($2, $3, 'tip', 'Portfolio', 'Body', 'portfolio:x', 'open', 'portfolio')`,
		spendingID, portfolioID, userID)
	if err != nil {
		t.Fatalf("insert insights: %v", err)
	}

	_, err = pool.Exec(ctx,
		`INSERT INTO insight_memory (user_id, source, summary) VALUES ($1, 'spending', 's'), ($1, 'portfolio', 'p')`, userID)
	if err != nil {
		t.Fatalf("insert memory: %v", err)
	}

	if _, err := provider.DownTo(ctx, 8); err != nil {
		t.Fatalf("migrate down to 8: %v", err)
	}
	var ids []string
	rows, err := pool.Query(ctx, "SELECT id::text FROM insights")
	if err != nil {
		t.Fatalf("read insights: %v", err)
	}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			t.Fatalf("scan insight: %v", err)
		}
		ids = append(ids, id)
	}
	if !slices.Equal(ids, []string{spendingID}) {
		t.Errorf("insights after down = %v, want only the spending card", ids)
	}
	var tombstones int
	err = pool.QueryRow(ctx,
		"SELECT count(*) FROM deleted_records WHERE table_name = 'insights' AND id = $1 AND user_id = $2",
		portfolioID, userID).Scan(&tombstones)
	if err != nil {
		t.Fatalf("read tombstones: %v", err)
	}
	if tombstones != 1 {
		t.Errorf("tombstones for the portfolio card = %d, want 1", tombstones)
	}
	var summaries []string
	rows, err = pool.Query(ctx, "SELECT summary FROM insight_memory WHERE user_id = $1", userID)
	if err != nil {
		t.Fatalf("read memory: %v", err)
	}
	for rows.Next() {
		var s string
		if err := rows.Scan(&s); err != nil {
			t.Fatalf("scan memory: %v", err)
		}
		summaries = append(summaries, s)
	}
	if !slices.Equal(summaries, []string{"s"}) {
		t.Errorf("memory after down = %v, want only the spending summary", summaries)
	}

	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("migrate up again: %v", err)
	}
}

func TestInviteMetaMigration(t *testing.T) {
	pool := testutil.StartPostgres(t)
	ctx := context.Background()

	conn, err := sql.Open("pgx", pool.Config().ConnString())
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	defer conn.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("migrations"))
	if err != nil {
		t.Fatalf("create provider: %v", err)
	}

	if _, err := provider.DownTo(ctx, 13); err != nil {
		t.Fatalf("migrate down to 13: %v", err)
	}
	tokenHash := []byte("invite-meta-token")
	_, err = pool.Exec(ctx,
		`INSERT INTO invites (token_hash, email, currency_code, role, expires_at)
		 VALUES ($1, 'meta@example.com', 'EUR', 'user', now() + interval '1 day')`, tokenHash)
	if err != nil {
		t.Fatalf("insert invite: %v", err)
	}

	if _, err := provider.Up(ctx); err != nil {
		t.Fatalf("migrate up again: %v", err)
	}

	var currency string
	if err := pool.QueryRow(ctx, "SELECT meta ->> 'currency' FROM invites WHERE token_hash = $1", tokenHash).Scan(&currency); err != nil {
		t.Fatalf("read invite meta: %v", err)
	}
	if currency != "EUR" {
		t.Errorf("invite meta currency = %q, want EUR", currency)
	}

	var hasColumn bool
	err = pool.QueryRow(ctx,
		`SELECT EXISTS (SELECT 1 FROM information_schema.columns
		 WHERE table_schema = 'public' AND table_name = 'invites' AND column_name = 'currency_code')`).Scan(&hasColumn)
	if err != nil {
		t.Fatalf("check column: %v", err)
	}
	if hasColumn {
		t.Error("column invites.currency_code still exists")
	}
}

func TestInviteMetaMigrationDown(t *testing.T) {
	pool := testutil.StartPostgres(t)
	ctx := context.Background()

	_, err := pool.Exec(ctx, `
		INSERT INTO users (id, email, password_hash, role)
		VALUES ('00000000-0000-0000-0000-000000000001', 'reset@example.com', 'x', 'user');
		INSERT INTO user_settings (id, user_id, currency_code, time_period, week_start_day, month_start_day,
			year_start_month, budget_mode, carry_over, hide_future, show_note, theme, summary_font, icon_style)
		VALUES ('00000000-0000-0000-0000-000000000002', '00000000-0000-0000-0000-000000000001', 'BGN',
			'month', 1, 1, 1, false, false, false, false, 'system', 'default', 'default');
		INSERT INTO invites (token_hash, email, meta, role, expires_at) VALUES
			('with-currency', 'new@example.com', '{"currency": "EUR"}', 'user', now() + interval '1 day'),
			('from-settings', 'reset@example.com', '{}', 'user', now() + interval '1 day'),
			('no-currency', 'nobody@example.com', '{}', 'user', now() + interval '1 day')`)
	if err != nil {
		t.Fatalf("insert invites: %v", err)
	}

	conn, err := sql.Open("pgx", pool.Config().ConnString())
	if err != nil {
		t.Fatalf("open database: %v", err)
	}
	defer conn.Close()
	provider, err := goose.NewProvider(goose.DialectPostgres, conn, os.DirFS("migrations"))
	if err != nil {
		t.Fatalf("create provider: %v", err)
	}
	if _, err := provider.DownTo(ctx, 13); err != nil {
		t.Fatalf("migrate down to 13: %v", err)
	}

	rows, err := pool.Query(ctx, "SELECT convert_from(token_hash, 'UTF8'), currency_code FROM invites ORDER BY 1")
	if err != nil {
		t.Fatalf("read invites: %v", err)
	}
	got := map[string]string{}
	for rows.Next() {
		var token, currency string
		if err := rows.Scan(&token, &currency); err != nil {
			t.Fatalf("scan invite: %v", err)
		}
		got[token] = currency
	}
	if err := rows.Err(); err != nil {
		t.Fatalf("read invites: %v", err)
	}
	want := map[string]string{"with-currency": "EUR", "from-settings": "BGN"}
	if len(got) != len(want) || got["with-currency"] != "EUR" || got["from-settings"] != "BGN" {
		t.Errorf("invites after down = %v, want %v", got, want)
	}
}
