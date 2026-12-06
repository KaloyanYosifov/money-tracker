// Package testutil has helpers for integration tests.
package testutil

import (
	"context"
	"testing"

	"github.com/KaloyanYosifov/go-shares/pgtest"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/db"
)

// StartPostgres returns a pool to a new database with all migrations and the
// powersync_repl role. All tests of a package share one postgres:17 container
// with logical replication, so a full run does not start a container per test.
// The pool closes and the database is dropped when the test ends.
func StartPostgres(t testing.TB) *pgxpool.Pool {
	t.Helper()
	return pgtest.StartPostgres(t, pgtest.Options{Migrate: migrate})
}

func migrate(ctx context.Context, pool *pgxpool.Pool) error {
	return db.Migrate(ctx, pool.Config().ConnString())
}
