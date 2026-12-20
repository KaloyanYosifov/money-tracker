package alerts

import (
	"context"
	"fmt"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"
)

// withUserLock runs fn while it holds a lock for the alerts of userID, so
// that two api replicas do not send the same alert. The lock ends with the
// transaction.
func withUserLock(ctx context.Context, pool *pgxpool.Pool, userID string, fn func() error) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return fmt.Errorf("begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if _, err := tx.Exec(ctx, `SELECT pg_advisory_xact_lock(hashtextextended('rule_alerts:' || $1, 0))`, userID); err != nil {
		return fmt.Errorf("lock alerts of user: %w", err)
	}
	return fn()
}

type alertUser struct {
	ID, Topic string
}

// alertUsers returns the users who have the instrument, an alert topic and
// at least one enabled rule.
func alertUsers(ctx context.Context, pool *pgxpool.Pool, instrumentID string) ([]alertUser, error) {
	rows, err := pool.Query(ctx,
		`SELECT s.user_id::text, s.alert_topic FROM user_settings s
		 WHERE s.alert_topic IS NOT NULL
		   AND EXISTS (SELECT 1 FROM user_instruments ui WHERE ui.user_id = s.user_id AND ui.instrument_id = $1)
		   AND EXISTS (SELECT 1 FROM portfolio_rules r WHERE r.user_id = s.user_id AND r.enabled)
		 ORDER BY s.user_id`, instrumentID)
	if err != nil {
		return nil, fmt.Errorf("list alert users: %w", err)
	}
	users, err := pgx.CollectRows(rows, pgx.RowToStructByPos[alertUser])
	if err != nil {
		return nil, fmt.Errorf("list alert users: %w", err)
	}
	return users, nil
}

// fxSymbol returns the symbol of the instrument when it is an FX pair, else "".
func fxSymbol(ctx context.Context, pool *pgxpool.Pool, instrumentID string) (string, error) {
	var symbol string
	err := pool.QueryRow(ctx,
		`SELECT COALESCE((SELECT symbol FROM instruments WHERE id = $1 AND kind = 'fx'), '')`, instrumentID).Scan(&symbol)
	if err != nil {
		return "", fmt.Errorf("read instrument: %w", err)
	}
	return symbol, nil
}

func lastCloseIsToday(ctx context.Context, pool *pgxpool.Pool, instrumentID, today string) (bool, error) {
	var ok bool
	err := pool.QueryRow(ctx,
		`SELECT COALESCE(max(date) = $2::date, false) FROM instrument_prices WHERE instrument_id = $1`,
		instrumentID, today).Scan(&ok)
	if err != nil {
		return false, fmt.Errorf("read last close: %w", err)
	}
	return ok, nil
}

func readState(ctx context.Context, pool *pgxpool.Pool, userID string) ([]State, error) {
	rows, err := pool.Query(ctx,
		`SELECT rule_id::text, subject, cleared_at IS NOT NULL FROM rule_alerts
		 WHERE user_id = $1 ORDER BY rule_id, subject`, userID)
	if err != nil {
		return nil, fmt.Errorf("read alert state: %w", err)
	}
	state, err := pgx.CollectRows(rows, pgx.RowToStructByPos[State])
	if err != nil {
		return nil, fmt.Errorf("read alert state: %w", err)
	}
	return state, nil
}

func markAlerted(ctx context.Context, pool *pgxpool.Pool, userID, ruleID, subject string) error {
	_, err := pool.Exec(ctx,
		`INSERT INTO rule_alerts (user_id, rule_id, subject, alerted_at) VALUES ($1, $2, $3, now())
		 ON CONFLICT (rule_id, subject) DO UPDATE SET alerted_at = now(), cleared_at = NULL`,
		userID, ruleID, subject)
	if err != nil {
		return fmt.Errorf("save alert state: %w", err)
	}
	return nil
}

func markCleared(ctx context.Context, pool *pgxpool.Pool, ruleID, subject string) error {
	_, err := pool.Exec(ctx,
		`UPDATE rule_alerts SET cleared_at = now() WHERE rule_id = $1 AND subject = $2 AND cleared_at IS NULL`,
		ruleID, subject)
	if err != nil {
		return fmt.Errorf("clear alert state: %w", err)
	}
	return nil
}
