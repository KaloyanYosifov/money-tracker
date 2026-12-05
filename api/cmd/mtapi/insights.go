package main

import (
	"context"
	"errors"
	"flag"
	"log/slog"
	"os"
	"os/signal"
	"strings"
	"syscall"
	"time"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
	"github.com/KaloyanYosifov/money-tracker/api/internal/db"
	"github.com/KaloyanYosifov/money-tracker/api/internal/insights"
)

const insightsUsage = `usage:
  mtapi insights run [--date YYYY-MM-DD] [--portfolio] [--advisor]`

// insightsCmd runs an insights subcommand. It reads DATABASE_URL and
// AI_BASE_URL. The name is not insights, so that main.go can import the
// insights package.
func insightsCmd(args []string, logger *slog.Logger) error {
	if len(args) == 0 || args[0] != "run" {
		return errors.New(insightsUsage)
	}
	fs := flag.NewFlagSet("insights run", flag.ContinueOnError)
	date := fs.String("date", time.Now().Format(time.DateOnly), "the day of the run")
	portfolioOnly := fs.Bool("portfolio", false, "run only the weekly portfolio insights")
	advisorOnly := fs.Bool("advisor", false, "only enqueue the weekly advisor runs")
	if err := fs.Parse(args[1:]); err != nil {
		return err
	}
	runs, err := insightsPlan(*date, *portfolioOnly, *advisorOnly)
	if err != nil {
		return err
	}

	dbURL := os.Getenv("DATABASE_URL")
	if dbURL == "" {
		return errors.New("DATABASE_URL is required")
	}
	// The advisor enqueue only writes rows; the worker in mtapi serve calls the AI.
	aiURL := strings.TrimSpace(os.Getenv("AI_BASE_URL"))
	if aiURL == "" && (runs.spending || runs.portfolio) {
		return errors.New("AI_BASE_URL is required")
	}

	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	pool, err := db.Open(ctx, dbURL)
	if err != nil {
		return err
	}
	defer pool.Close()

	// insights.Run logs through the default logger.
	slog.SetDefault(logger)
	client := aiclient.New(aiURL, nil)
	return runInsights(runs,
		func() error { return insights.Run(ctx, pool, client, *date) },
		func() error { return insights.RunPortfolio(ctx, pool, client, *date) },
		func() error {
			n, err := insights.EnqueueAdvisor(ctx, pool, *date)
			if err == nil {
				slog.Info("advisor runs enqueued", "count", n)
			}
			return err
		})
}

// runInsights runs the planned parts. An auth error of the spending run
// stops before the portfolio run and the advisor enqueue.
func runInsights(runs insightsRuns, runSpending, runPortfolio, runAdvisor func() error) error {
	var errs []error
	if runs.spending {
		err := runSpending()
		if errors.Is(err, aiclient.ErrAuth) {
			return err
		}
		errs = append(errs, err)
	}
	if runs.portfolio {
		errs = append(errs, runPortfolio())
	}
	if runs.advisor {
		errs = append(errs, runAdvisor())
	}
	return errors.Join(errs...)
}

// insightsRuns are the parts of one insights run.
type insightsRuns struct {
	spending, portfolio, advisor bool
}

// insightsPlan returns which runs to do on date. The spending run is daily.
// The portfolio run and the advisor enqueue are on Mondays. portfolioOnly
// and advisorOnly run only those parts.
func insightsPlan(date string, portfolioOnly, advisorOnly bool) (insightsRuns, error) {
	day, err := time.Parse(time.DateOnly, date)
	if err != nil {
		return insightsRuns{}, err
	}
	if portfolioOnly || advisorOnly {
		return insightsRuns{portfolio: portfolioOnly, advisor: advisorOnly}, nil
	}
	monday := day.Weekday() == time.Monday
	return insightsRuns{spending: true, portfolio: monday, advisor: monday}, nil
}
