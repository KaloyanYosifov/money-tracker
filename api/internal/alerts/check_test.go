package alerts

import (
	"math/big"
	"regexp"
	"slices"
	"testing"

	"github.com/KaloyanYosifov/money-tracker/api/internal/portfolio"
)

func pct(t *testing.T, s string) *big.Int {
	t.Helper()
	v, ok := portfolio.ParseFixed(s)
	if !ok {
		t.Fatalf("bad fixed %q", s)
	}
	return v
}

func TestDecide(t *testing.T) {
	position := func(t *testing.T) Breach {
		return Breach{RuleID: "r1", Kind: "max_position_pct", Subject: "i1", Label: "AAA", ThresholdPct: pct(t, "10")}
	}
	fresh := map[string]bool{"i1": true}

	t.Run("a new breach alerts", func(t *testing.T) {
		alerts, changes := decide([]Breach{position(t)}, nil, fresh)
		if len(alerts) != 1 || alerts[0].RuleID != "r1" || alerts[0].Subject != "i1" {
			t.Fatalf("alerts = %+v, want one for r1/i1", alerts)
		}
		want := []Change{{RuleID: "r1", Subject: "i1", Cleared: false}}
		if !slices.Equal(changes, want) {
			t.Errorf("changes = %+v, want %+v", changes, want)
		}
	})

	t.Run("an open breach does not alert again", func(t *testing.T) {
		state := []State{{RuleID: "r1", Subject: "i1", Cleared: false}}
		alerts, changes := decide([]Breach{position(t)}, state, fresh)
		if len(alerts) != 0 || len(changes) != 0 {
			t.Errorf("alerts = %+v, changes = %+v, want none", alerts, changes)
		}
	})

	t.Run("a breach that is gone clears its state", func(t *testing.T) {
		state := []State{{RuleID: "r1", Subject: "i1", Cleared: false}}
		alerts, changes := decide(nil, state, fresh)
		if len(alerts) != 0 {
			t.Errorf("alerts = %+v, want none", alerts)
		}
		want := []Change{{RuleID: "r1", Subject: "i1", Cleared: true}}
		if !slices.Equal(changes, want) {
			t.Errorf("changes = %+v, want %+v", changes, want)
		}
	})

	t.Run("a cleared state already cleared does not change", func(t *testing.T) {
		state := []State{{RuleID: "r1", Subject: "i1", Cleared: true}}
		alerts, changes := decide(nil, state, fresh)
		if len(alerts) != 0 || len(changes) != 0 {
			t.Errorf("alerts = %+v, changes = %+v, want none", alerts, changes)
		}
	})

	t.Run("a breach after a cleared state alerts again", func(t *testing.T) {
		state := []State{{RuleID: "r1", Subject: "i1", Cleared: true}}
		alerts, changes := decide([]Breach{position(t)}, state, fresh)
		if len(alerts) != 1 {
			t.Fatalf("alerts = %+v, want one", alerts)
		}
		want := []Change{{RuleID: "r1", Subject: "i1", Cleared: false}}
		if !slices.Equal(changes, want) {
			t.Errorf("changes = %+v, want %+v", changes, want)
		}
	})

	t.Run("an old price gives no alert and no change", func(t *testing.T) {
		stale := map[string]bool{"i1": false}
		if alerts, changes := decide([]Breach{position(t)}, nil, stale); len(alerts) != 0 || len(changes) != 0 {
			t.Errorf("new breach: alerts = %+v, changes = %+v, want none", alerts, changes)
		}
		state := []State{{RuleID: "r1", Subject: "i1", Cleared: false}}
		if alerts, changes := decide(nil, state, stale); len(alerts) != 0 || len(changes) != 0 {
			t.Errorf("gone breach: alerts = %+v, changes = %+v, want none", alerts, changes)
		}
	})

	t.Run("the text names the symbol and the rule only", func(t *testing.T) {
		alerts, _ := decide([]Breach{position(t)}, nil, fresh)
		if len(alerts) != 1 {
			t.Fatalf("alerts = %+v", alerts)
		}
		if got := alerts[0].Text; got != "AAA broke your rule: max 10% per position" {
			t.Errorf("text = %q", got)
		}
		digits := regexp.MustCompile(`\d+`).FindAllString(alerts[0].Text, -1)
		if !slices.Equal(digits, []string{"10"}) {
			t.Errorf("digits = %v, want only the threshold 10", digits)
		}
	})

	t.Run("the texts of the other kinds", func(t *testing.T) {
		breaches := []Breach{
			{RuleID: "r2", Kind: "max_group_pct", Subject: "g1", Label: "Core", ThresholdPct: pct(t, "40")},
			{RuleID: "r3", Kind: "stop_loss_pct", Subject: "i1", Label: "AAA", ThresholdPct: pct(t, "12.50")},
		}
		alerts, _ := decide(breaches, nil, map[string]bool{"g1": true, "i1": true})
		var texts []string
		for _, a := range alerts {
			texts = append(texts, a.Text)
		}
		want := []string{"Core broke your rule: max 40% per group", "AAA broke your rule: stop loss at 12.5%"}
		if !slices.Equal(texts, want) {
			t.Errorf("texts = %q, want %q", texts, want)
		}
	})
}
