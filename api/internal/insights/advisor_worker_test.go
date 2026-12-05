package insights

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	gosync "sync"
	"testing"
	"time"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
	"github.com/KaloyanYosifov/money-tracker/api/internal/testutil"
)

// advisorAI is the gateway for the advisor worker tests.
type advisorAI struct {
	mu            gosync.Mutex
	news          []NewsInput
	advice        []AdvisorInput
	respondNews   func(in NewsInput) (aiclient.PortfolioNewsResult, error)
	respondAdvice func(in AdvisorInput) (aiclient.DailyInsightsResult, error)
}

func (f *advisorAI) PortfolioNews(_ context.Context, input any) (aiclient.PortfolioNewsResult, error) {
	in, ok := input.(NewsInput)
	if !ok {
		return aiclient.PortfolioNewsResult{}, fmt.Errorf("input is %T, not NewsInput", input)
	}
	f.mu.Lock()
	f.news = append(f.news, in)
	f.mu.Unlock()
	if f.respondNews == nil {
		return aiclient.PortfolioNewsResult{Items: []aiclient.NewsItem{}}, nil
	}
	return f.respondNews(in)
}

func (f *advisorAI) PortfolioAdvice(_ context.Context, input any) (aiclient.DailyInsightsResult, error) {
	in, ok := input.(AdvisorInput)
	if !ok {
		return aiclient.DailyInsightsResult{}, fmt.Errorf("input is %T, not AdvisorInput", input)
	}
	f.mu.Lock()
	f.advice = append(f.advice, in)
	f.mu.Unlock()
	return f.respondAdvice(in)
}

func (f *advisorAI) calls() (news, advice int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.news), len(f.advice)
}

func adviceAnswer(summary string, cards ...aiclient.Card) func(AdvisorInput) (aiclient.DailyInsightsResult, error) {
	return func(AdvisorInput) (aiclient.DailyInsightsResult, error) {
		return aiclient.DailyInsightsResult{Cards: cards, Summary: summary}, nil
	}
}

// unknownTradeCard is a trade card that the checks drop: its asset is not a
// holding of the user.
func unknownTradeCard(fingerprint string) aiclient.Card {
	return aiclient.Card{
		Kind: KindTrade, Title: "Buy more", Body: "Buy this asset.", Fingerprint: fingerprint,
		Action: json.RawMessage(`{"instrument_id":"00000000-0000-0000-0000-000000000000","side":"buy","amount_app":"10"}`),
	}
}

// addRun inserts an advisor run for u and returns its id. A zero finished
// time stores null.
func addRun(t *testing.T, pool *pgxpool.Pool, u runUser, status string, created, finished time.Time) string {
	t.Helper()
	var fin *time.Time
	if !finished.IsZero() {
		fin = &finished
	}
	var id string
	err := pool.QueryRow(context.Background(),
		`INSERT INTO advisor_runs (id, user_id, status, finished_at, created_at, updated_at)
		 VALUES (gen_random_uuid(), $1, $2, $3, $4, $4) RETURNING id::text`,
		u.userID, status, fin, created).Scan(&id)
	if err != nil {
		t.Fatal(err)
	}
	return id
}

// runRow is the server-written state of one advisor run.
type runRow struct {
	Status        string
	Error         *string
	CardsWritten  *int
	FinishedAt    *time.Time
	Attempts      int
	NextAttemptAt *time.Time
}

func readRun(t *testing.T, pool *pgxpool.Pool, id string) runRow {
	t.Helper()
	var r runRow
	err := pool.QueryRow(context.Background(),
		`SELECT status, error, cards_written, finished_at, attempts, next_attempt_at FROM advisor_runs WHERE id = $1`, id).
		Scan(&r.Status, &r.Error, &r.CardsWritten, &r.FinishedAt, &r.Attempts, &r.NextAttemptAt)
	if err != nil {
		t.Fatal(err)
	}
	return r
}

func advisorFingerprints(t *testing.T, pool *pgxpool.Pool, userID string) []string {
	t.Helper()
	var out []string
	for _, fp := range openFingerprints(t, pool, userID) {
		if strings.HasPrefix(fp, "advisor:") {
			out = append(out, fp)
		}
	}
	return out
}

func TestAdvisorWorker(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)
	now := time.Now().UTC().Truncate(time.Second)
	daysAgo := func(n int) string { return now.AddDate(0, 0, -n).Format(time.DateOnly) }

	clean := func(t *testing.T) {
		t.Cleanup(func() { execSQL(t, pool, `DELETE FROM advisor_runs WHERE status = 'pending'`) })
	}
	// addHolding gives u an open holding of symbol with the value 125.00 EUR.
	addHolding := func(t *testing.T, u runUser, symbol string) {
		t.Helper()
		id := addInstrument(t, pool, u, symbol, "Synthetic "+symbol, "stock", "EUR")
		addTrade(t, pool, u, id, "buy", daysAgo(10), "10", "10", "0", "")
		addClose(t, pool, id, daysAgo(1), "12.5")
	}
	memory := func(t *testing.T, u runUser) string {
		t.Helper()
		var summary string
		if err := pool.QueryRow(ctx, `SELECT summary FROM insight_memory WHERE user_id = $1 AND source = 'advisor'`,
			u.userID).Scan(&summary); err != nil {
			t.Fatal(err)
		}
		return summary
	}
	process := func(t *testing.T, fake *advisorAI, at time.Time) {
		t.Helper()
		if _, err := processAdvisor(ctx, pool, fake, at); err != nil {
			t.Fatalf("processAdvisor: %v", err)
		}
	}

	t.Run("processes a pending run", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-runs@example.com", true)
		addHolding(t, u, "ZZWA")
		addAdvisorCard(t, pool, u, "open", "advisor:old")
		addPortfolioCard(t, pool, u, "open", "portfolio:keep", 1)
		id := addRun(t, pool, u, "pending", now.Add(-time.Minute), time.Time{})

		news := aiclient.NewsItem{Symbol: "ZZWA", Headline: "Synthetic headline", Summary: "Synthetic news.", Date: daysAgo(2), URL: "https://example.com/a"}
		fake := &advisorAI{
			respondNews: func(NewsInput) (aiclient.PortfolioNewsResult, error) {
				return aiclient.PortfolioNewsResult{Items: []aiclient.NewsItem{news}}, nil
			},
			respondAdvice: adviceAnswer("Advisor summary.", tipCard("advisor:a"), unknownTradeCard("advisor:bad")),
		}
		process(t, fake, now)

		if n, a := fake.calls(); n != 1 || a != 1 {
			t.Fatalf("news, advice calls = %d, %d, want 1, 1", n, a)
		}
		sent, _ := json.Marshal(fake.news[0])
		if string(sent) != `{"holdings":[{"symbol":"ZZWA","kind":"stock"}]}` {
			t.Errorf("news input = %s, want symbols and kinds only", sent)
		}
		in := fake.advice[0]
		if len(in.Holdings) != 1 || in.Holdings[0].Symbol != "ZZWA" || len(in.News) != 1 || in.News[0] != news {
			t.Errorf("advice input holdings, news = %+v, %+v", in.Holdings, in.News)
		}
		if got := advisorFingerprints(t, pool, u.userID); !slices.Equal(got, []string{"advisor:a"}) {
			t.Errorf("open advisor cards = %v", got)
		}
		if n := countRows(t, pool,
			`SELECT count(*) FROM insights WHERE user_id = $1 AND source = 'portfolio' AND status = 'open'`, u.userID); n != 1 {
			t.Errorf("open portfolio cards = %d, want 1", n)
		}
		if got := memory(t, u); got != "Advisor summary." {
			t.Errorf("memory = %q", got)
		}
		r := readRun(t, pool, id)
		if r.Status != "done" || r.CardsWritten == nil || *r.CardsWritten != 1 || r.FinishedAt == nil || !r.FinishedAt.Equal(now) || r.Error != nil {
			t.Errorf("run = %+v", r)
		}
	})

	t.Run("no valid cards deletes the open cards and keeps the summary", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-none@example.com", true)
		addHolding(t, u, "ZZWB")
		addAdvisorCard(t, pool, u, "open", "advisor:old")
		execSQL(t, pool, `INSERT INTO insight_memory (user_id, source, summary) VALUES ($1, 'advisor', 'Old summary.')`, u.userID)
		id := addRun(t, pool, u, "pending", now.Add(-time.Minute), time.Time{})

		fake := &advisorAI{respondAdvice: adviceAnswer("New summary.", unknownTradeCard("advisor:bad"))}
		process(t, fake, now)

		if got := advisorFingerprints(t, pool, u.userID); len(got) != 0 {
			t.Errorf("open advisor cards = %v, want none", got)
		}
		if got := memory(t, u); got != "Old summary." {
			t.Errorf("memory = %q, want the old summary", got)
		}
		r := readRun(t, pool, id)
		if r.Status != "done" || r.CardsWritten == nil || *r.CardsWritten != 0 {
			t.Errorf("run = %+v", r)
		}
	})

	t.Run("a failed news call does not stop the run", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-news@example.com", true)
		addHolding(t, u, "ZZWC")
		id := addRun(t, pool, u, "pending", now.Add(-time.Minute), time.Time{})

		fake := &advisorAI{
			respondNews: func(NewsInput) (aiclient.PortfolioNewsResult, error) {
				return aiclient.PortfolioNewsResult{}, fmt.Errorf("call: %w", aiclient.ErrTimeout)
			},
			respondAdvice: adviceAnswer("Summary.", tipCard("advisor:a")),
		}
		process(t, fake, now)

		if n, a := fake.calls(); n != 1 || a != 1 {
			t.Fatalf("news, advice calls = %d, %d, want 1, 1", n, a)
		}
		if in := fake.advice[0]; in.News == nil || len(in.News) != 0 {
			t.Errorf("news = %#v, want an empty list", in.News)
		}
		if r := readRun(t, pool, id); r.Status != "done" {
			t.Errorf("run = %+v", r)
		}
	})

	t.Run("retry then fail", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-retry@example.com", true)
		addHolding(t, u, "ZZWD")
		id := addRun(t, pool, u, "pending", now, time.Time{})
		fake := &advisorAI{respondAdvice: func(AdvisorInput) (aiclient.DailyInsightsResult, error) {
			return aiclient.DailyInsightsResult{}, fmt.Errorf("call: %w", aiclient.ErrTimeout)
		}}

		process(t, fake, now)
		r := readRun(t, pool, id)
		if r.Status != "pending" || r.Attempts != 1 || r.NextAttemptAt == nil || !r.NextAttemptAt.Equal(now.Add(time.Minute)) {
			t.Fatalf("after pass 1: %+v", r)
		}

		process(t, fake, now.Add(30*time.Second))
		if _, a := fake.calls(); a != 1 {
			t.Fatalf("advice calls before due = %d, want 1", a)
		}

		second := now.Add(time.Minute)
		process(t, fake, second)
		r = readRun(t, pool, id)
		if r.Status != "pending" || r.Attempts != 2 || r.NextAttemptAt == nil || !r.NextAttemptAt.Equal(second.Add(5*time.Minute)) {
			t.Fatalf("after pass 2: %+v", r)
		}

		process(t, fake, second.Add(5*time.Minute))
		r = readRun(t, pool, id)
		if r.Status != "failed" || r.Attempts != 3 || r.Error == nil || *r.Error != "AI is not available now. Try again later." || r.FinishedAt == nil {
			t.Fatalf("after pass 3: %+v", r)
		}
		if _, a := fake.calls(); a != 3 {
			t.Errorf("advice calls = %d, want 3", a)
		}
	})

	t.Run("a run of an opted-out user fails", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-off@example.com", false)
		addHolding(t, u, "ZZWE")
		id := addRun(t, pool, u, "pending", now, time.Time{})
		fake := &advisorAI{respondAdvice: adviceAnswer("No.")}
		failedBefore, rejectedBefore, doneBefore := advisorRuns.Value("failed"), advisorRuns.Value("rejected"), advisorRuns.Value("done")

		process(t, fake, now)
		r := readRun(t, pool, id)
		if r.Status != "failed" || r.Error == nil || *r.Error != "AI Insights is turned off." {
			t.Errorf("run = %+v", r)
		}
		if d := advisorRuns.Value("rejected") - rejectedBefore; d != 1 {
			t.Errorf("rejected runs counted = %d, want 1", d)
		}
		if d := advisorRuns.Value("failed") - failedBefore; d != 0 {
			t.Errorf("failed runs counted = %d, want 0", d)
		}
		if d := advisorRuns.Value("done") - doneBefore; d != 0 {
			t.Errorf("done runs counted = %d, want 0", d)
		}
		if n, a := fake.calls(); n != 0 || a != 0 {
			t.Errorf("news, advice calls = %d, %d, want 0, 0", n, a)
		}
	})

	t.Run("a run within 6 hours of the last done run fails", func(t *testing.T) {
		clean(t)
		soon := seedRunUser(t, pool, "advisor-soon@example.com", true)
		addHolding(t, soon, "ZZWF")
		addRun(t, pool, soon, "done", now.Add(-6*time.Hour), now.Add(-5*time.Hour))
		tooSoon := addRun(t, pool, soon, "pending", now, time.Time{})
		fake := &advisorAI{respondAdvice: adviceAnswer("Summary.", tipCard("advisor:a"))}
		rejectedBefore := advisorRuns.Value("rejected")

		process(t, fake, now)
		r := readRun(t, pool, tooSoon)
		if r.Status != "failed" || r.Error == nil || *r.Error != "You can run the advisor once every 6 hours." {
			t.Errorf("run = %+v", r)
		}
		if d := advisorRuns.Value("rejected") - rejectedBefore; d != 1 {
			t.Errorf("rejected runs counted = %d, want 1", d)
		}
		if n, a := fake.calls(); n != 0 || a != 0 {
			t.Errorf("news, advice calls = %d, %d, want 0, 0", n, a)
		}

		later := seedRunUser(t, pool, "advisor-later@example.com", true)
		addHolding(t, later, "ZZWG")
		addRun(t, pool, later, "done", now.Add(-8*time.Hour), now.Add(-7*time.Hour))
		ok := addRun(t, pool, later, "pending", now, time.Time{})
		process(t, fake, now)
		if r := readRun(t, pool, ok); r.Status != "done" {
			t.Errorf("run 7 hours after the last = %+v, want done", r)
		}

		afterFail := seedRunUser(t, pool, "advisor-after-fail@example.com", true)
		addHolding(t, afterFail, "ZZWO")
		addRun(t, pool, afterFail, "failed", now.Add(-2*time.Hour), now.Add(-time.Hour))
		retry := addRun(t, pool, afterFail, "pending", now, time.Time{})
		process(t, fake, now)
		if r := readRun(t, pool, retry); r.Status != "done" {
			t.Errorf("run 1 hour after a failed run = %+v, want done", r)
		}
	})

	t.Run("a 24-hour-old pending run fails", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-old@example.com", true)
		addHolding(t, u, "ZZWH")
		id := addRun(t, pool, u, "pending", now.Add(-25*time.Hour), time.Time{})
		fake := &advisorAI{respondAdvice: adviceAnswer("Late.")}

		process(t, fake, now)
		r := readRun(t, pool, id)
		if r.Status != "failed" || r.Error == nil || *r.Error != "AI is not available now. Try again later." {
			t.Errorf("run = %+v", r)
		}
		if n, a := fake.calls(); n != 0 || a != 0 {
			t.Errorf("news, advice calls = %d, %d, want 0, 0", n, a)
		}
	})

	t.Run("two workers do not process the same run", func(t *testing.T) {
		clean(t)
		u := seedRunUser(t, pool, "advisor-twice@example.com", true)
		addHolding(t, u, "ZZWI")
		id := addRun(t, pool, u, "pending", now, time.Time{})
		fake := &advisorAI{respondAdvice: func(AdvisorInput) (aiclient.DailyInsightsResult, error) {
			time.Sleep(200 * time.Millisecond)
			return aiclient.DailyInsightsResult{Cards: []aiclient.Card{tipCard("advisor:a")}, Summary: "Once."}, nil
		}}
		var wg gosync.WaitGroup
		errs := make([]error, 2)
		for i := range 2 {
			wg.Go(func() { _, errs[i] = processAdvisor(ctx, pool, fake, now) })
		}
		wg.Wait()
		for _, err := range errs {
			if err != nil {
				t.Fatalf("processAdvisor: %v", err)
			}
		}
		if _, a := fake.calls(); a != 1 {
			t.Errorf("advice calls = %d, want 1", a)
		}
		if r := readRun(t, pool, id); r.Status != "done" {
			t.Errorf("status = %q", r.Status)
		}
	})

	t.Run("enqueue", func(t *testing.T) {
		clean(t)
		today := now.Format(time.DateOnly)
		withTrade := seedRunUser(t, pool, "enqueue-trade@example.com", true)
		addHolding(t, withTrade, "ZZWJ")
		future := seedRunUser(t, pool, "enqueue-future@example.com", true)
		futureID := addInstrument(t, pool, future, "ZZWK", "Synthetic ZZWK", "stock", "EUR")
		addTrade(t, pool, future, futureID, "buy", now.AddDate(0, 0, 1).Format(time.DateOnly), "1", "10", "0", "")
		off := seedRunUser(t, pool, "enqueue-off@example.com", true)
		addHolding(t, off, "ZZWL")
		pending := seedRunUser(t, pool, "enqueue-pending@example.com", true)
		addHolding(t, pending, "ZZWM")
		addRun(t, pool, pending, "pending", now.Add(-time.Hour), time.Time{})
		recent := seedRunUser(t, pool, "enqueue-recent@example.com", true)
		addHolding(t, recent, "ZZWN")
		addRun(t, pool, recent, "done", now.Add(-2*time.Hour), now.Add(-time.Hour))
		recentFail := seedRunUser(t, pool, "enqueue-recent-fail@example.com", true)
		addHolding(t, recentFail, "ZZWP")
		addRun(t, pool, recentFail, "failed", now.Add(-2*time.Hour), now.Add(-time.Hour))
		execSQL(t, pool, `UPDATE user_settings SET insights_enabled = user_id IN ($1, $2, $3, $4, $5)`,
			withTrade.userID, future.userID, pending.userID, recent.userID, recentFail.userID)

		n, err := EnqueueAdvisor(ctx, pool, today)
		if err != nil {
			t.Fatalf("EnqueueAdvisor: %v", err)
		}
		if n != 2 {
			t.Errorf("inserted = %d, want 2", n)
		}
		for _, c := range []struct {
			u    runUser
			want int
		}{{withTrade, 1}, {future, 0}, {off, 0}, {pending, 1}, {recent, 0}, {recentFail, 1}} {
			got := countRows(t, pool, `SELECT count(*) FROM advisor_runs WHERE user_id = $1 AND status = 'pending'`, c.u.userID)
			if got != c.want {
				t.Errorf("pending runs of %s = %d, want %d", c.u.userID, got, c.want)
			}
		}
	})
}
