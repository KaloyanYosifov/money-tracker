package main

import (
	"errors"
	"fmt"
	"log/slog"
	"strings"
	"testing"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
)

func TestInsightsPlan(t *testing.T) {
	tests := []struct {
		name          string
		date          string
		portfolioOnly bool
		advisorOnly   bool
		want          insightsRuns
	}{
		{"monday runs all", "2026-11-16", false, false, insightsRuns{spending: true, portfolio: true, advisor: true}},
		{"tuesday runs spending only", "2026-11-17", false, false, insightsRuns{spending: true}},
		{"flag on monday runs portfolio only", "2026-11-16", true, false, insightsRuns{portfolio: true}},
		{"flag on tuesday runs portfolio only", "2026-11-17", true, false, insightsRuns{portfolio: true}},
		{"advisor flag on monday plans only the enqueue", "2026-11-16", false, true, insightsRuns{advisor: true}},
		{"advisor flag on tuesday plans only the enqueue", "2026-11-17", false, true, insightsRuns{advisor: true}},
	}
	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			got, err := insightsPlan(tt.date, tt.portfolioOnly, tt.advisorOnly)
			if err != nil {
				t.Fatalf("insightsPlan: %v", err)
			}
			if got != tt.want {
				t.Errorf("insightsPlan = %+v, want %+v", got, tt.want)
			}
		})
	}

	t.Run("bad date", func(t *testing.T) {
		if _, err := insightsPlan("2026-13-01", false, false); err == nil {
			t.Error("insightsPlan returned no error for a bad date")
		}
	})
}

func TestInsightsCmdChecksTheDateFirst(t *testing.T) {
	t.Setenv("DATABASE_URL", "")
	err := insightsCmd([]string{"run", "--date", "2026-13-01"}, slog.Default())
	if err == nil || strings.Contains(err.Error(), "DATABASE_URL") {
		t.Errorf("insightsCmd = %v, want the date error", err)
	}
}

func TestRunInsights(t *testing.T) {
	ranPortfolio := false
	portfolio := func() error { ranPortfolio = true; return nil }
	ranAdvisor := false
	advisor := func() error { ranAdvisor = true; return nil }
	all := insightsRuns{spending: true, portfolio: true, advisor: true}

	authErr := fmt.Errorf("call: %w", aiclient.ErrAuth)
	if err := runInsights(all, func() error { return authErr }, portfolio, advisor); !errors.Is(err, aiclient.ErrAuth) {
		t.Errorf("runInsights = %v, want the auth error", err)
	}
	if ranPortfolio || ranAdvisor {
		t.Error("the portfolio run or the advisor enqueue started after an auth error")
	}

	other := errors.New("one user failed")
	err := runInsights(all, func() error { return other }, portfolio, advisor)
	if !errors.Is(err, other) || !ranPortfolio || !ranAdvisor {
		t.Errorf("runInsights = %v, ran portfolio = %v, ran advisor = %v, want the error and both runs", err, ranPortfolio, ranAdvisor)
	}
}
