package insights

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
	"github.com/KaloyanYosifov/money-tracker/api/internal/metrics"
)

// AdvisorClient is the part of the gateway that the advisor worker calls.
type AdvisorClient interface {
	PortfolioNews(ctx context.Context, input any) (aiclient.PortfolioNewsResult, error)
	PortfolioAdvice(ctx context.Context, input any) (aiclient.DailyInsightsResult, error)
}

const (
	// advisorMaxAge is how long a run can stay pending.
	advisorMaxAge = 24 * time.Hour
	// advisorMinGap is the shortest time after a done run of a user before the
	// next run. The app has the same limit.
	advisorMinGap = 6 * time.Hour

	errTextAdvisorLimit = "You can run the advisor once every 6 hours."
)

var advisorRuns = metrics.NewCounterVec("mtapi_advisor_runs_total",
	"Finished advisor runs by result. rejected is a run that the user started while AI Insights was off or too soon.", "result")

func init() {
	advisorRuns.Init("done")
	advisorRuns.Init("failed")
	advisorRuns.Init("rejected")
}

// RunAdvisorWorker processes pending advisor runs every interval until ctx
// is done.
func RunAdvisorWorker(ctx context.Context, pool *pgxpool.Pool, client AdvisorClient, interval time.Duration) {
	ticker := time.NewTicker(interval)
	defer ticker.Stop()
	for {
		if _, err := processAdvisor(ctx, pool, client, time.Now()); err != nil && ctx.Err() == nil {
			slog.Error("advisor worker pass failed", "err", err)
		}
		select {
		case <-ctx.Done():
			return
		case <-ticker.C:
		}
	}
}

// pendingRun is a locked pending advisor run.
type pendingRun struct {
	id, userID string
	createdAt  time.Time
	lastRun    *time.Time
	attempts   int
	enabled    bool
}

// processAdvisor locks and handles one due run. It returns false when no run
// is due. The row stays locked (FOR UPDATE SKIP LOCKED) during the gateway
// calls, so that two workers do not process the same run.
func processAdvisor(ctx context.Context, pool *pgxpool.Pool, client AdvisorClient, now time.Time) (bool, error) {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return false, fmt.Errorf("begin: %w", err)
	}
	defer func() { _ = tx.Rollback(ctx) }()

	var r pendingRun
	err = tx.QueryRow(ctx,
		`SELECT r.id::text, r.user_id::text, r.created_at, r.attempts, s.insights_enabled,
		        (SELECT max(p.finished_at) FROM advisor_runs p
		         WHERE p.user_id = r.user_id AND p.status = 'done')
		 FROM advisor_runs r
		 JOIN user_settings s ON s.user_id = r.user_id
		 WHERE r.status = 'pending' AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= $1)
		 ORDER BY r.created_at
		 LIMIT 1
		 FOR UPDATE OF r SKIP LOCKED`, now).
		Scan(&r.id, &r.userID, &r.createdAt, &r.attempts, &r.enabled, &r.lastRun)
	if errors.Is(err, pgx.ErrNoRows) {
		return false, nil
	}
	if err != nil {
		return false, fmt.Errorf("select pending advisor run: %w", err)
	}

	switch {
	case now.Sub(r.createdAt) > advisorMaxAge:
		err = failRun(ctx, tx, r.id, r.attempts, errTextUnavailable, "failed", now)
	case !r.enabled:
		err = failRun(ctx, tx, r.id, r.attempts, errTextDisabled, "rejected", now)
	case r.lastRun != nil && r.createdAt.Sub(*r.lastRun) < advisorMinGap:
		err = failRun(ctx, tx, r.id, r.attempts, errTextAdvisorLimit, "rejected", now)
	default:
		err = advise(ctx, tx, pool, client, r, now)
		if err != nil && ctx.Err() == nil {
			// The transaction can be aborted, so count the attempt outside it.
			slog.Error("advisor run failed", "run_id", r.id, "user_id", r.userID, "err", err)
			_ = tx.Rollback(ctx)
			return true, countRunAttempt(ctx, pool, r, now)
		}
	}
	if err != nil {
		return true, err
	}
	if err := tx.Commit(ctx); err != nil {
		return true, fmt.Errorf("commit: %w", err)
	}
	return true, nil
}

// advise makes the news and the advice call for r and writes the checked
// cards, or counts a failed attempt of the advice call. A failed news call
// only leaves the news empty.
func advise(ctx context.Context, tx pgx.Tx, pool *pgxpool.Pool, client AdvisorClient, r pendingRun, now time.Time) error {
	in, plan, err := readAdvisorData(ctx, pool, r.userID, now.UTC().Format(time.DateOnly))
	if err != nil {
		return err
	}

	news, err := client.PortfolioNews(ctx, newsInput(in))
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		slog.Warn("advisor news call failed", "run_id", r.id, "user_id", r.userID, "err", err)
	} else if news.Items != nil {
		in.News = news.Items
	}

	numbers, err := advisorNumberSource(in)
	if err != nil {
		return fmt.Errorf("marshal input: %w", err)
	}
	result, err := client.PortfolioAdvice(ctx, in)
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if err != nil {
		slog.Warn("advisor attempt failed", "run_id", r.id, "user_id", r.userID, "attempt", r.attempts+1, "err", err)
		return countRunAttempt(ctx, tx, r, now)
	}

	cards := make([]Card, 0, len(result.Cards))
	used := map[string]bool{}
	for _, c := range result.Cards {
		card := Card(c)
		if err := checkAdvisorCard(card, in, &plan, numbers, in.DismissedFingerprints, used); err != nil {
			slog.Warn("advisor card dropped", "user_id", r.userID, "kind", card.Kind, "fingerprint", card.Fingerprint, "err", err)
			continue
		}
		cards = append(cards, card)
	}

	if err := pruneCards(ctx, tx, r.userID, SourceAdvisor, now.Add(-retention)); err != nil {
		return err
	}
	// The open cards always go, because their orders are not current. The
	// saved summary stays when the checks drop every card, because the new
	// summary describes the dropped cards.
	if err := replaceOpenCards(ctx, tx, r.userID, SourceAdvisor, cards); err != nil {
		return err
	}
	if keep := len(cards) == 0 && len(result.Cards) > 0; !keep && strings.TrimSpace(result.Summary) != "" {
		if err := saveMemory(ctx, tx, r.userID, SourceAdvisor, limitSummary(result.Summary)); err != nil {
			return err
		}
	}
	_, err = tx.Exec(ctx,
		`UPDATE advisor_runs
		 SET status = 'done', cards_written = $2, error = NULL, finished_at = $3,
		     attempts = $4, next_attempt_at = NULL, updated_at = $3
		 WHERE id = $1`,
		r.id, len(cards), now, r.attempts+1)
	if err != nil {
		return fmt.Errorf("write run: %w", err)
	}
	advisorRuns.Inc("done")
	return nil
}

// countRunAttempt counts a failed attempt of r. It sets the time of the next
// attempt, or sets the run failed after the last attempt.
func countRunAttempt(ctx context.Context, db execer, r pendingRun, now time.Time) error {
	attempts := r.attempts + 1
	if attempts > len(retryDelays) {
		return failRun(ctx, db, r.id, attempts, errTextUnavailable, "failed", now)
	}
	_, err := db.Exec(ctx,
		`UPDATE advisor_runs SET attempts = $2, next_attempt_at = $3, updated_at = $4
		 WHERE id = $1 AND status = 'pending'`,
		r.id, attempts, now.Add(retryDelays[attempts-1]), now)
	if err != nil {
		return fmt.Errorf("count attempt: %w", err)
	}
	return nil
}

// failRun sets the run failed with the text that the app shows, and counts it
// with result ("failed" or "rejected").
func failRun(ctx context.Context, db execer, id string, attempts int, text, result string, now time.Time) error {
	tag, err := db.Exec(ctx,
		`UPDATE advisor_runs
		 SET status = 'failed', error = $2, attempts = $3, finished_at = $4, next_attempt_at = NULL, updated_at = $4
		 WHERE id = $1 AND status = 'pending'`, id, text, attempts, now)
	if err != nil {
		return fmt.Errorf("fail run: %w", err)
	}
	if tag.RowsAffected() > 0 {
		advisorRuns.Inc(result)
	}
	return nil
}

// EnqueueAdvisor inserts a pending run for each user with AI Insights on and
// a trade on or before today, unless the user has a pending run or a done run
// that finished less than advisorMinGap ago. It returns the count of inserted runs.
func EnqueueAdvisor(ctx context.Context, pool *pgxpool.Pool, today string) (int64, error) {
	tag, err := pool.Exec(ctx,
		`INSERT INTO advisor_runs (id, user_id, status)
		 SELECT gen_random_uuid(), s.user_id, 'pending' FROM user_settings s
		 WHERE s.insights_enabled
		   AND EXISTS (SELECT 1 FROM trades t WHERE t.user_id = s.user_id AND t.date <= $1::date)
		   AND NOT EXISTS (SELECT 1 FROM advisor_runs p WHERE p.user_id = s.user_id
		                   AND p.status = 'done' AND p.finished_at > now() - make_interval(secs => $2))
		 ON CONFLICT (user_id) WHERE status = 'pending' DO NOTHING`, today, advisorMinGap.Seconds())
	if err != nil {
		return 0, fmt.Errorf("enqueue advisor runs: %w", err)
	}
	return tag.RowsAffected(), nil
}
