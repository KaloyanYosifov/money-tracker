package portfolio_test

import (
	"encoding/json"
	"errors"
	"math/big"
	"os"
	"testing"

	"github.com/KaloyanYosifov/money-tracker/api/internal/portfolio"
)

type planVectorInput struct {
	Holdings []struct {
		InstrumentID string  `json:"instrument_id"`
		Symbol       string  `json:"symbol"`
		Kind         string  `json:"kind"`
		Quantity     string  `json:"quantity"`
		Close        *string `json:"close"`
		Rate         *string `json:"rate"`
		ValueApp     *string `json:"value_app"`
		CostApp      *string `json:"cost_app"`
	} `json:"holdings"`
	Groups []struct {
		ID              string  `json:"id"`
		Name            string  `json:"name"`
		TargetPct       string  `json:"target_pct"`
		BandPct         string  `json:"band_pct"`
		BuyInstrumentID *string `json:"buy_instrument_id"`
		Sort            int     `json:"sort"`
	} `json:"groups"`
	Members map[string]string `json:"members"`
	Rules   []struct {
		ID           string  `json:"id"`
		Kind         string  `json:"kind"`
		GroupID      *string `json:"group_id"`
		ThresholdPct string  `json:"threshold_pct"`
		Enabled      bool    `json:"enabled"`
	} `json:"rules"`
	Extra *struct {
		Kind         string `json:"kind"`
		InstrumentID string `json:"instrument_id"`
		Side         string `json:"side"`
		AmountApp    string `json:"amount_app"`
	} `json:"extra"`
}

type planVectorTrade struct {
	InstrumentID string `json:"instrument_id"`
	Side         string `json:"side"`
	AmountApp    string `json:"amount_app"`
}

type planVectorHolding struct {
	InstrumentID string  `json:"instrument_id"`
	ValueApp     *string `json:"value_app"`
	WeightPct    *string `json:"weight_pct"`
}

type planVectorGroup struct {
	GroupID     *string `json:"group_id"`
	ValueApp    string  `json:"value_app"`
	WeightPct   *string `json:"weight_pct"`
	TargetPct   *string `json:"target_pct"`
	DriftPct    *string `json:"drift_pct"`
	OutsideBand bool    `json:"outside_band"`
}

type planVectorOrder struct {
	InstrumentID string `json:"instrument_id"`
	Side         string `json:"side"`
	AmountApp    string `json:"amount_app"`
	Quantity     string `json:"quantity"`
}

type planVectorBreach struct {
	RuleID       string `json:"rule_id"`
	Kind         string `json:"kind"`
	Subject      string `json:"subject"`
	ValuePct     string `json:"value_pct"`
	ThresholdPct string `json:"threshold_pct"`
}

type planVectorOutput struct {
	Error     string              `json:"error,omitempty"`
	TotalApp  string              `json:"total_app,omitempty"`
	Holdings  []planVectorHolding `json:"holdings,omitempty"`
	Groups    []planVectorGroup   `json:"groups,omitempty"`
	TargetsOK *bool               `json:"targets_ok,omitempty"`
	Orders    []planVectorOrder   `json:"orders"`
	Breaches  []planVectorBreach  `json:"breaches"`
	Warnings  []string            `json:"warnings"`
}

type planVectors struct {
	Plan []struct {
		Name   string           `json:"name"`
		Input  planVectorInput  `json:"input"`
		Expect planVectorOutput `json:"expect"`
	} `json:"plan"`
	TradeCheck []struct {
		Name   string          `json:"name"`
		Input  planVectorInput `json:"input"`
		Trade  planVectorTrade `json:"trade"`
		Expect string          `json:"expect"`
	} `json:"trade_check"`
}

func readPlanVectors(t *testing.T) planVectors {
	t.Helper()
	data, err := os.ReadFile("../../../testdata/plan-vectors.json")
	if err != nil {
		t.Fatal(err)
	}
	var v planVectors
	if err := json.Unmarshal(data, &v); err != nil {
		t.Fatal(err)
	}
	if len(v.Plan) == 0 || len(v.TradeCheck) == 0 {
		t.Fatal("no cases")
	}
	return v
}

func maybeFixed(t *testing.T, s *string) *big.Int {
	if s == nil {
		return nil
	}
	return fixed(t, *s)
}

func orEmpty(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

func planInput(t *testing.T, v planVectorInput) portfolio.PlanInput {
	in := portfolio.PlanInput{Members: v.Members}
	for _, h := range v.Holdings {
		in.Holdings = append(in.Holdings, portfolio.PlanHolding{
			InstrumentID: h.InstrumentID, Symbol: h.Symbol, Kind: h.Kind,
			Quantity: fixed(t, h.Quantity), Close: maybeFixed(t, h.Close), Rate: maybeFixed(t, h.Rate),
			ValueApp: maybeFixed(t, h.ValueApp), CostApp: maybeFixed(t, h.CostApp),
		})
	}
	for _, g := range v.Groups {
		in.Groups = append(in.Groups, portfolio.PlanGroup{
			ID: g.ID, Name: g.Name, TargetPct: fixed(t, g.TargetPct), BandPct: fixed(t, g.BandPct),
			BuyInstrumentID: orEmpty(g.BuyInstrumentID), Sort: g.Sort,
		})
	}
	for _, r := range v.Rules {
		in.Rules = append(in.Rules, portfolio.PlanRule{
			ID: r.ID, Kind: r.Kind, GroupID: orEmpty(r.GroupID), ThresholdPct: fixed(t, r.ThresholdPct), Enabled: r.Enabled,
		})
	}
	if e := v.Extra; e != nil {
		in.Extra = &portfolio.PlanExtra{Kind: e.Kind, InstrumentID: e.InstrumentID, Side: e.Side, AmountApp: fixed(t, e.AmountApp)}
	}
	return in
}

func nullable(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// outputJSON writes the engine output in the shape of the vectors.
func outputJSON(t *testing.T, out portfolio.PlanOutput) []byte {
	ok := out.TargetsOK
	v := planVectorOutput{
		TotalApp: portfolio.FormatFixed(out.TotalApp), TargetsOK: &ok, Warnings: out.Warnings,
		Orders: []planVectorOrder{}, Breaches: []planVectorBreach{},
	}
	for _, h := range out.Holdings {
		v.Holdings = append(v.Holdings, planVectorHolding{h.InstrumentID, text(h.ValueApp), text(h.WeightPct)})
	}
	for _, g := range out.Groups {
		v.Groups = append(v.Groups, planVectorGroup{
			nullable(g.GroupID), portfolio.FormatFixed(g.ValueApp), text(g.WeightPct), text(g.TargetPct), text(g.DriftPct), g.OutsideBand,
		})
	}
	for _, o := range out.Orders {
		v.Orders = append(v.Orders, planVectorOrder{o.InstrumentID, o.Side, portfolio.FormatFixed(o.AmountApp), portfolio.FormatFixed(o.Quantity)})
	}
	for _, b := range out.Breaches {
		v.Breaches = append(v.Breaches, planVectorBreach{
			b.RuleID, b.Kind, b.Subject, portfolio.FormatFixed(b.ValuePct), portfolio.FormatFixed(b.ThresholdPct),
		})
	}
	data, err := json.Marshal(v)
	if err != nil {
		t.Fatal(err)
	}
	return data
}

func TestPlanVectors(t *testing.T) {
	for _, c := range readPlanVectors(t).Plan {
		t.Run(c.Name, func(t *testing.T) {
			want, err := json.Marshal(c.Expect)
			if err != nil {
				t.Fatal(err)
			}
			out, err := portfolio.BuildPlan(planInput(t, c.Input))
			var got []byte
			switch {
			case errors.Is(err, portfolio.ErrOversell):
				got, _ = json.Marshal(planVectorOutput{Error: "oversell"})
			case err != nil:
				t.Fatal(err)
			default:
				got = outputJSON(t, out)
			}
			if string(got) != string(want) {
				t.Errorf("got  %s\nwant %s", got, want)
			}
		})
	}
}

func TestTradeCheckVectors(t *testing.T) {
	for _, c := range readPlanVectors(t).TradeCheck {
		t.Run(c.Name, func(t *testing.T) {
			trade := portfolio.PlanTrade{InstrumentID: c.Trade.InstrumentID, Side: c.Trade.Side, AmountApp: fixed(t, c.Trade.AmountApp)}
			if got := portfolio.CheckTrade(planInput(t, c.Input), trade); got != c.Expect {
				t.Errorf("CheckTrade = %q, want %q", got, c.Expect)
			}
		})
	}
}

func TestWithTrade(t *testing.T) {
	in := planInput(t, readPlanVectors(t).TradeCheck[0].Input)
	first := in.Holdings[0]
	amount := fixed(t, "100")

	after, ok := portfolio.WithTrade(in, portfolio.PlanTrade{InstrumentID: first.InstrumentID, Side: "buy", AmountApp: amount})
	if !ok {
		t.Fatal("WithTrade(buy) = oversell")
	}
	want := new(big.Int).Add(first.ValueApp, amount)
	if got := after.Holdings[0].ValueApp; got.Cmp(want) != 0 {
		t.Errorf("value after buy = %s, want %s", got, want)
	}
	if in.Holdings[0].ValueApp.Cmp(first.ValueApp) != 0 {
		t.Error("WithTrade changed the input holdings")
	}

	tooMuch := new(big.Int).Add(first.ValueApp, amount)
	if _, ok := portfolio.WithTrade(in, portfolio.PlanTrade{InstrumentID: first.InstrumentID, Side: "sell", AmountApp: tooMuch}); ok {
		t.Error("WithTrade(sell more than the value) = ok, want oversell")
	}
}

func TestBuildPlanEmpty(t *testing.T) {
	out, err := portfolio.BuildPlan(portfolio.PlanInput{})
	if err != nil {
		t.Fatal(err)
	}
	if out.TotalApp.Sign() != 0 || len(out.Orders) != 0 || len(out.Breaches) != 0 {
		t.Errorf("BuildPlan(empty) = %+v, want a zero total, no orders and no breaches", out)
	}
}
