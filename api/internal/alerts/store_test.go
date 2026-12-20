package alerts

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/testutil"
	"github.com/KaloyanYosifov/money-tracker/api/internal/users"
)

type sent struct{ topic, title, body string }

type fakeSender struct {
	mu    sync.Mutex
	sent  []sent
	fail  error
	delay time.Duration
}

func (f *fakeSender) Send(_ context.Context, topic, title, body string) error {
	time.Sleep(f.delay)
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.fail != nil {
		return f.fail
	}
	f.sent = append(f.sent, sent{topic, title, body})
	return nil
}

func (f *fakeSender) count() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.sent)
}

func execSQL(t *testing.T, pool *pgxpool.Pool, sql string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), sql, args...); err != nil {
		t.Fatalf("%s: %v", sql, err)
	}
}

func newUser(t *testing.T, pool *pgxpool.Pool, topic *string) string {
	t.Helper()
	ctx := context.Background()
	tx, err := pool.Begin(ctx)
	if err != nil {
		t.Fatal(err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	var id string
	err = tx.QueryRow(ctx,
		`INSERT INTO users (id, email, password_hash, role)
		 VALUES (gen_random_uuid(), gen_random_uuid()::text || '@example.com', 'x', 'user') RETURNING id::text`).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	if err := users.SeedDefaults(ctx, tx, id, "USD"); err != nil {
		t.Fatal(err)
	}
	if _, err := tx.Exec(ctx, `UPDATE user_settings SET alert_topic = $2 WHERE user_id = $1`, id, topic); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(ctx); err != nil {
		t.Fatal(err)
	}
	return id
}

func addInstrument(t *testing.T, pool *pgxpool.Pool, symbol string) string {
	t.Helper()
	var id string
	err := pool.QueryRow(context.Background(),
		`INSERT INTO instruments (symbol, name, exchange, kind, quote_currency)
		 VALUES ($1, $1 || ' Test Corp', 'NASDAQ', 'stock', 'USD') RETURNING id::text`, symbol).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// addBuy links the instrument and buys 1 unit at 100.
func addBuy(t *testing.T, pool *pgxpool.Pool, userID, instrumentID string) {
	t.Helper()
	execSQL(t, pool, `INSERT INTO user_instruments (user_id, instrument_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
		userID, instrumentID)
	execSQL(t, pool,
		`INSERT INTO trades (id, user_id, instrument_id, side, date, quantity, price, fee)
		 VALUES (gen_random_uuid(), $1, $2, 'buy', '2026-09-01', '1', '100', '0')`, userID, instrumentID)
}

// addStopLoss adds an enabled stop_loss_pct rule of 15% on the whole portfolio.
func addStopLoss(t *testing.T, pool *pgxpool.Pool, userID string) {
	t.Helper()
	execSQL(t, pool,
		`INSERT INTO portfolio_rules (id, user_id, kind, group_id, threshold_pct, enabled)
		 VALUES (gen_random_uuid(), $1, 'stop_loss_pct', NULL, '15', true)`, userID)
}

func setClose(t *testing.T, pool *pgxpool.Pool, instrumentID, date, close string) {
	t.Helper()
	execSQL(t, pool,
		`INSERT INTO instrument_prices (instrument_id, date, close, as_of) VALUES ($1, $2, $3, now())
		 ON CONFLICT (instrument_id, date) DO UPDATE SET close = EXCLUDED.close`, instrumentID, date, close)
}

func stateRows(t *testing.T, pool *pgxpool.Pool, userID string) int {
	t.Helper()
	var n int
	if err := pool.QueryRow(context.Background(), `SELECT count(*) FROM rule_alerts WHERE user_id = $1`, userID).Scan(&n); err != nil {
		t.Fatal(err)
	}
	return n
}

func TestCheckInstrument(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)
	const today = "2026-10-20"
	topic := "mt_0123456789abcdef0123456789abcdef"

	check := func(t *testing.T, sender Sender, instrumentID string) {
		t.Helper()
		if err := CheckInstrument(ctx, pool, sender, instrumentID, today); err != nil {
			t.Fatalf("CheckInstrument: %v", err)
		}
	}

	t.Run("a breach alerts once until it clears", func(t *testing.T) {
		user := newUser(t, pool, &topic)
		inst := addInstrument(t, pool, "ZZAL")
		addBuy(t, pool, user, inst)
		addStopLoss(t, pool, user)
		setClose(t, pool, inst, today, "80")

		sender := &fakeSender{}
		check(t, sender, inst)
		if sender.count() != 1 {
			t.Fatalf("sends = %d, want 1", sender.count())
		}
		got := sender.sent[0]
		if got.topic != topic || got.body != "ZZAL broke your rule: stop loss at 15%" {
			t.Errorf("sent = %+v", got)
		}

		check(t, sender, inst)
		if sender.count() != 1 {
			t.Fatalf("sends = %d after the second check, want 1", sender.count())
		}

		setClose(t, pool, inst, today, "95")
		check(t, sender, inst)
		if sender.count() != 1 {
			t.Fatalf("sends = %d after the breach cleared, want 1", sender.count())
		}

		setClose(t, pool, inst, today, "80")
		check(t, sender, inst)
		if sender.count() != 2 {
			t.Fatalf("sends = %d after the breach came back, want 2", sender.count())
		}
	})

	t.Run("two checks at the same time alert once", func(t *testing.T) {
		user := newUser(t, pool, &topic)
		inst := addInstrument(t, pool, "ZZTW")
		addBuy(t, pool, user, inst)
		addStopLoss(t, pool, user)
		setClose(t, pool, inst, today, "80")

		sender := &fakeSender{delay: 200 * time.Millisecond}
		var wg sync.WaitGroup
		for range 2 {
			wg.Go(func() {
				if err := CheckInstrument(ctx, pool, sender, inst, today); err != nil {
					t.Errorf("CheckInstrument: %v", err)
				}
			})
		}
		wg.Wait()
		if sender.count() != 1 {
			t.Fatalf("sends = %d, want 1", sender.count())
		}
	})

	t.Run("an old price does not alert", func(t *testing.T) {
		user := newUser(t, pool, &topic)
		inst := addInstrument(t, pool, "ZZOD")
		addBuy(t, pool, user, inst)
		addStopLoss(t, pool, user)
		setClose(t, pool, inst, "2026-10-16", "80")

		sender := &fakeSender{}
		check(t, sender, inst)
		if sender.count() != 0 || stateRows(t, pool, user) != 0 {
			t.Errorf("sends = %d, state rows = %d, want none", sender.count(), stateRows(t, pool, user))
		}
	})

	t.Run("a user without a topic gets nothing", func(t *testing.T) {
		user := newUser(t, pool, nil)
		inst := addInstrument(t, pool, "ZZNT")
		addBuy(t, pool, user, inst)
		addStopLoss(t, pool, user)
		setClose(t, pool, inst, today, "80")

		sender := &fakeSender{}
		check(t, sender, inst)
		if sender.count() != 0 || stateRows(t, pool, user) != 0 {
			t.Errorf("sends = %d, state rows = %d, want none", sender.count(), stateRows(t, pool, user))
		}
	})

	t.Run("a failed send leaves no state", func(t *testing.T) {
		user := newUser(t, pool, &topic)
		inst := addInstrument(t, pool, "ZZFS")
		addBuy(t, pool, user, inst)
		addStopLoss(t, pool, user)
		setClose(t, pool, inst, today, "80")

		failing := &fakeSender{fail: errors.New("ntfy down")}
		if err := CheckInstrument(ctx, pool, failing, inst, today); err == nil {
			t.Fatal("CheckInstrument: want the send error")
		}
		if n := stateRows(t, pool, user); n != 0 {
			t.Fatalf("state rows = %d after a failed send, want 0", n)
		}

		sender := &fakeSender{}
		check(t, sender, inst)
		if sender.count() != 1 {
			t.Errorf("sends = %d on the next check, want 1", sender.count())
		}
	})

	t.Run("an FX move alerts for the holdings in that currency", func(t *testing.T) {
		user := newUser(t, pool, &topic)
		usd := addInstrument(t, pool, "ZZUS")
		var eur, pair string
		if err := pool.QueryRow(ctx,
			`INSERT INTO instruments (symbol, name, exchange, kind, quote_currency)
			 VALUES ('ZZEU', 'ZZEU Test Corp', 'XETRA', 'stock', 'EUR') RETURNING id::text`).Scan(&eur); err != nil {
			t.Fatal(err)
		}
		if err := pool.QueryRow(ctx,
			`INSERT INTO instruments (symbol, name, exchange, kind, quote_currency)
			 VALUES ('USDEUR=X', 'USD/EUR', 'CCY', 'fx', 'EUR') RETURNING id::text`).Scan(&pair); err != nil {
			t.Fatal(err)
		}
		addBuy(t, pool, user, usd)
		addBuy(t, pool, user, eur)
		execSQL(t, pool, `INSERT INTO user_instruments (user_id, instrument_id) VALUES ($1, $2)`, user, pair)
		execSQL(t, pool,
			`INSERT INTO portfolio_rules (id, user_id, kind, group_id, threshold_pct, enabled)
			 VALUES (gen_random_uuid(), $1, 'max_position_pct', NULL, '60', true)`, user)
		setClose(t, pool, usd, today, "100")
		setClose(t, pool, eur, "2026-10-19", "100")
		// 0.5 EUR for one USD makes ZZEU worth 200 USD, 66.67% of the portfolio.
		setClose(t, pool, pair, today, "0.5")

		sender := &fakeSender{}
		check(t, sender, pair)
		if sender.count() != 1 || sender.sent[0].body != "ZZEU broke your rule: max 60% per position" {
			t.Fatalf("sent = %+v, want one ZZEU alert", sender.sent)
		}
	})
}
