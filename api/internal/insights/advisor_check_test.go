package insights

import (
	"encoding/json"
	"math/big"
	"strings"
	"testing"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
	"github.com/KaloyanYosifov/money-tracker/api/internal/portfolio"
)

func fixedValue(t *testing.T, s string) *big.Int {
	t.Helper()
	v, ok := portfolio.ParseFixed(s)
	if !ok {
		t.Fatalf("bad fixed value %q", s)
	}
	return v
}

// advisorFixture is a portfolio of ZZA (700) and ZZB (300) in two groups
// with targets 60 and 40, a position limit of 75 and a trade limit of 20.
func advisorFixture(t *testing.T) (AdvisorInput, portfolio.PlanInput) {
	t.Helper()
	f := func(s string) *big.Int { return fixedValue(t, s) }
	plan := portfolio.PlanInput{
		Holdings: []portfolio.PlanHolding{
			{InstrumentID: "inst-a", Symbol: "ZZA", Kind: "stock", Quantity: f("7"), Close: f("100"), Rate: f("1"), ValueApp: f("700"), CostApp: f("600")},
			{InstrumentID: "inst-b", Symbol: "ZZB", Kind: "stock", Quantity: f("3"), Close: f("100"), Rate: f("1"), ValueApp: f("300"), CostApp: f("300")},
		},
		Groups: []portfolio.PlanGroup{
			{ID: "grp-core", Name: "Core", TargetPct: f("60"), BandPct: f("5")},
			{ID: "grp-growth", Name: "Growth", TargetPct: f("40"), BandPct: f("5"), BuyInstrumentID: "inst-b", Sort: 1},
		},
		Members: map[string]string{"inst-a": "grp-core", "inst-b": "grp-growth"},
		Rules: []portfolio.PlanRule{
			{ID: "rule-pos", Kind: "max_position_pct", ThresholdPct: f("75"), Enabled: true},
			{ID: "rule-trade", Kind: "max_trade_pct", ThresholdPct: f("20"), Enabled: true},
		},
	}
	str := func(s string) *string { return &s }
	in := AdvisorInput{
		Today:        "2026-12-01",
		CurrencyCode: "USD",
		Summary:      "Earlier advice said 77 things.",
		Holdings: []AdvisorHolding{
			{InstrumentID: "inst-a", Symbol: "ZZA", Name: "Synthetic 99 Corp", Kind: "stock", QuoteCurrency: "USD", Quantity: "7", Value: str("700.00"), Weight: str("70.0")},
			{InstrumentID: "inst-b", Symbol: "ZZB", Name: "Synthetic B", Kind: "stock", QuoteCurrency: "USD", Quantity: "3", Value: str("300.00"), Weight: str("30.0")},
		},
		Plan: AdvisorPlan{Total: "1000.00", TargetsOK: true, Orders: []AdvisorOrder{}, Breaches: []AdvisorBreach{}, Warnings: []string{}},
		Groups: []AdvisorGroup{
			{ID: "grp-core", Name: "Core", TargetPct: "60", BandPct: "5", Members: []string{"inst-a"}},
			{ID: "grp-growth", Name: "Growth", TargetPct: "40", BandPct: "5", BuyInstrumentID: str("inst-b"), Members: []string{"inst-b"}},
		},
		Rules: []AdvisorRule{
			{ID: "rule-pos", Kind: "max_position_pct", ThresholdPct: "75", Enabled: true},
			{ID: "rule-trade", Kind: "max_trade_pct", ThresholdPct: "20", Enabled: true},
		},
		ClosedTrades: []AdvisorClosedTrade{},
		News: []aiclient.NewsItem{
			{Symbol: "ZZB", Headline: "ZZB rose 12% after results", Summary: "Synthetic news.", Date: "2026-11-30", URL: "https://example.com/zzb"},
		},
		RecentCards:           []InputCard{{Kind: "tip", Title: "Card 88", Fingerprint: "advisor:old", Status: "dismissed"}},
		DismissedFingerprints: []string{"advisor:old"},
	}
	return in, plan
}

func advisorCard(kind, title, body, fingerprint, action string) Card {
	c := Card{Kind: kind, Title: title, Body: body, Fingerprint: fingerprint}
	if action != "" {
		c.Action = json.RawMessage(action)
	}
	return c
}

func TestCheckAdvisorCard(t *testing.T) {
	in, plan := advisorFixture(t)
	numbers, err := advisorNumberSource(in)
	if err != nil {
		t.Fatal(err)
	}

	cases := []struct {
		name   string
		card   Card
		reason string // empty when the card is kept
	}{
		{"trade kept", advisorCard("trade", "Buy ZZB", "Buy 100 of ZZB to move Growth toward 40%.", "trade:ZZB",
			`{"instrument_id":"inst-b","side":"buy","amount_app":"100"}`), ""},
		{"trade breaks a rule", advisorCard("trade", "Buy ZZA", "Buy 300 of ZZA.", "trade:ZZA",
			`{"instrument_id":"inst-a","side":"buy","amount_app":"300"}`), "new_breach:rule-"},
		{"trade oversell", advisorCard("trade", "Sell ZZB", "Sell 500 of ZZB.", "trade:ZZB-sell",
			`{"instrument_id":"inst-b","side":"sell","amount_app":"500"}`), "oversell"},
		{"trade unknown instrument", advisorCard("trade", "Buy ZZQ", "Buy 100 of ZZQ.", "trade:ZZQ",
			`{"instrument_id":"inst-q","side":"buy","amount_app":"100"}`), "unknown_instrument"},
		{"trade without action", advisorCard("trade", "Buy ZZB", "Buy ZZB.", "trade:none", ""), "no action"},

		{"targets kept", advisorCard("target_change", "Even split", "Set Core and Growth to 50% each.", "target:even",
			`{"targets":[{"group_id":"grp-core","target_pct":"50"},{"group_id":"grp-growth","target_pct":"50"}]}`), ""},
		{"targets miss a group", advisorCard("target_change", "All core", "Set Core to 100%.", "target:core",
			`{"targets":[{"group_id":"grp-core","target_pct":"100"}]}`), "all groups"},
		{"targets sum to 90", advisorCard("target_change", "Lower", "Set Core to 50% and Growth to 40%.", "target:lower",
			`{"targets":[{"group_id":"grp-core","target_pct":"50"},{"group_id":"grp-growth","target_pct":"40"}]}`), "add up to 100"},

		{"rule kept", advisorCard("rule_change", "Cap Core", "Add a limit of 65% for Core.", "rule:core",
			`{"rule_id":null,"kind":"max_group_pct","group_id":"grp-core","threshold_pct":"65","enabled":true}`), ""},
		{"rule unknown id", advisorCard("rule_change", "Change rule", "Set the limit to 65%.", "rule:x",
			`{"rule_id":"rule-x","kind":"max_position_pct","group_id":null,"threshold_pct":"65","enabled":true}`), "unknown rule"},
		{"rule unknown group", advisorCard("rule_change", "Cap group", "Add a limit of 65%.", "rule:grp-x",
			`{"rule_id":null,"kind":"max_position_pct","group_id":"grp-x","threshold_pct":"65","enabled":true}`), "unknown group"},
		{"group rule without group", advisorCard("rule_change", "Cap group", "Add a group limit of 65%.", "rule:nogroup",
			`{"rule_id":null,"kind":"max_group_pct","group_id":null,"threshold_pct":"65","enabled":true}`), "needs a group"},

		{"tip with input number", advisorCard("tip", "ZZA is large", "ZZA is 70.0% of the portfolio.", "tip:zza", ""), ""},
		{"tip with news number", advisorCard("tip", "ZZB news", "ZZB rose 12% after results (2026-11-30).", "tip:news", ""), ""},
		{"tip with a number from nowhere", advisorCard("tip", "ZZA outlook", "ZZA could reach 93% of the portfolio.", "tip:nowhere", ""), "93"},
		{"tip with a name number", advisorCard("tip", "ZZA", "ZZA is the 99 company.", "tip:name", ""), "99"},
		{"tip with a summary number", advisorCard("tip", "Again", "There are 77 things.", "tip:summary", ""), "77"},
		{"action number only in another card", advisorCard("tip", "Buy", "Buy 250 of ZZB.", "tip:other-action", ""), "250"},
		{"tip with an action", advisorCard("tip", "Tip", "A tip.", "tip:action",
			`{"instrument_id":"inst-b","side":"buy","amount_app":"100"}`), "has an action"},
		{"unknown kind", advisorCard("budget", "Budget", "A budget.", "budget:x", `{"category_id":"c","amount_minor":5}`), "unknown card kind"},

		{"dismissed fingerprint", advisorCard("tip", "Old", "An old card.", "advisor:old", ""), "dismissed"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			p := plan
			err := checkAdvisorCard(tc.card, in, &p, numbers, in.DismissedFingerprints, map[string]bool{})
			if tc.reason == "" {
				if err != nil {
					t.Fatalf("card dropped: %v", err)
				}
				return
			}
			if err == nil {
				t.Fatalf("card kept, want a drop with %q", tc.reason)
			}
			if !strings.Contains(err.Error(), tc.reason) {
				t.Fatalf("reason = %q, want it to contain %q", err, tc.reason)
			}
		})
	}

	t.Run("repeated fingerprint", func(t *testing.T) {
		used := map[string]bool{}
		p := plan
		card := advisorCard("tip", "ZZA is large", "ZZA is 70.0% of the portfolio.", "tip:twice", "")
		if err := checkAdvisorCard(card, in, &p, numbers, nil, used); err != nil {
			t.Fatalf("first card dropped: %v", err)
		}
		err := checkAdvisorCard(card, in, &p, numbers, nil, used)
		if err == nil || !strings.Contains(err.Error(), "used twice") {
			t.Fatalf("second card: err = %v, want used twice", err)
		}
	})

	t.Run("trades checked together", func(t *testing.T) {
		// Each buy alone keeps ZZA under 75%; after both, ZZA is 1000 of 1300.
		// Without groups, only the rules decide.
		used := map[string]bool{}
		p := plan
		p.Groups, p.Members = nil, nil
		first := advisorCard("trade", "Buy ZZA", "Buy 150 of ZZA.", "trade:ZZA-1", `{"instrument_id":"inst-a","side":"buy","amount_app":"150"}`)
		second := advisorCard("trade", "Buy more ZZA", "Buy 150 more of ZZA.", "trade:ZZA-2", `{"instrument_id":"inst-a","side":"buy","amount_app":"150"}`)
		if err := checkAdvisorCard(first, in, &p, numbers, nil, used); err != nil {
			t.Fatalf("first card dropped: %v", err)
		}
		err := checkAdvisorCard(second, in, &p, numbers, nil, used)
		if err == nil || !strings.Contains(err.Error(), "new_breach:rule-pos") {
			t.Fatalf("second card: err = %v, want new_breach:rule-pos", err)
		}
		if plan.Holdings[0].ValueApp.Cmp(fixedValue(t, "700")) != 0 {
			t.Error("checkAdvisorCard changed the caller's base plan")
		}
	})
}
