package insights

import (
	"context"
	"encoding/json"
	"fmt"
	"math/big"
	"slices"
	"strings"

	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/aiclient"
	"github.com/KaloyanYosifov/money-tracker/api/internal/portfolio"
)

// AdvisorInput is the data of one user that the portfolio_advice task gets.
// Amounts are decimal strings in the app currency with the fraction digits of
// that currency. Weights and percents of the plan have 1 fraction digit.
type AdvisorInput struct {
	Today                 string               `json:"today"`
	CurrencyCode          string               `json:"currency_code"`
	Summary               string               `json:"summary"`
	Holdings              []AdvisorHolding     `json:"holdings"`
	Plan                  AdvisorPlan          `json:"plan"`
	Groups                []AdvisorGroup       `json:"groups"`
	Rules                 []AdvisorRule        `json:"rules"`
	ClosedTrades          []AdvisorClosedTrade `json:"closed_trades"`
	News                  []aiclient.NewsItem  `json:"news"`
	RecentCards           []InputCard          `json:"recent_cards"`
	DismissedFingerprints []string             `json:"dismissed_fingerprints"`
}

// AdvisorHolding is an open holding. A nil value is unknown.
type AdvisorHolding struct {
	InstrumentID  string  `json:"instrument_id"`
	Symbol        string  `json:"symbol"`
	Name          string  `json:"name"`
	Kind          string  `json:"kind"`
	QuoteCurrency string  `json:"quote_currency"`
	Quantity      string  `json:"quantity"`
	Value         *string `json:"value"`
	Weight        *string `json:"weight"`
	OpenProfit    *string `json:"open_profit"`
	OpenProfitPct *string `json:"open_profit_pct"`
	LastCloseDate *string `json:"last_close_date"`
}

// AdvisorPlan is the output of portfolio.BuildPlan.
type AdvisorPlan struct {
	Total     string             `json:"total"`
	TargetsOK bool               `json:"targets_ok"`
	Groups    []AdvisorPlanGroup `json:"groups"`
	Orders    []AdvisorOrder     `json:"orders"`
	Breaches  []AdvisorBreach    `json:"breaches"`
	Warnings  []string           `json:"warnings"`
}

// AdvisorPlanGroup has a nil GroupID and Target for Ungrouped.
type AdvisorPlanGroup struct {
	GroupID     *string `json:"group_id"`
	Value       string  `json:"value"`
	Weight      *string `json:"weight"`
	Target      *string `json:"target"`
	Drift       *string `json:"drift"`
	OutsideBand bool    `json:"outside_band"`
}

type AdvisorOrder struct {
	InstrumentID string `json:"instrument_id"`
	Side         string `json:"side"`
	Amount       string `json:"amount"`
	Quantity     string `json:"quantity"`
}

type AdvisorBreach struct {
	RuleID       string `json:"rule_id"`
	Kind         string `json:"kind"`
	Subject      string `json:"subject"`
	ValuePct     string `json:"value_pct"`
	ThresholdPct string `json:"threshold_pct"`
}

type AdvisorGroup struct {
	ID              string   `json:"id"`
	Name            string   `json:"name"`
	TargetPct       string   `json:"target_pct"`
	BandPct         string   `json:"band_pct"`
	BuyInstrumentID *string  `json:"buy_instrument_id"`
	Members         []string `json:"members"`
}

type AdvisorRule struct {
	ID           string  `json:"id"`
	Kind         string  `json:"kind"`
	GroupID      *string `json:"group_id"`
	ThresholdPct string  `json:"threshold_pct"`
	Enabled      bool    `json:"enabled"`
}

type AdvisorClosedTrade struct {
	Symbol      string  `json:"symbol"`
	SellDate    string  `json:"sell_date"`
	Quantity    string  `json:"quantity"`
	Proceeds    *string `json:"proceeds"`
	Realized    *string `json:"realized"`
	RealizedPct *string `json:"realized_pct"`
	HoldDays    int     `json:"hold_days"`
	RunUp30dPct *string `json:"run_up_30d_pct"`
}

// NewsInput is the input of the portfolio_news task: only the symbols and
// kinds, because that call searches the web.
type NewsInput struct {
	Holdings []NewsHolding `json:"holdings"`
}

type NewsHolding struct {
	Symbol string `json:"symbol"`
	Kind   string `json:"kind"`
}

func optionalID(id string) *string {
	if id == "" {
		return nil
	}
	return &id
}

func planPct(v *big.Int) *string {
	if v == nil {
		return nil
	}
	s := portfolio.FormatAmount(v, 1)
	return &s
}

// readAdvisorData builds the advice input of one user for the day today, and
// the plan engine input that the trade cards are checked with. News is empty;
// the worker adds it.
func readAdvisorData(ctx context.Context, pool *pgxpool.Pool, userID, today string) (AdvisorInput, portfolio.PlanInput, error) {
	in := AdvisorInput{Today: today, News: []aiclient.NewsItem{}}
	list, currency, err := ReadInstruments(ctx, pool, userID, today)
	if err != nil {
		return in, portfolio.PlanInput{}, err
	}
	in.CurrencyCode = currency
	digits := portfolio.MinorUnits(currency)
	facts := portfolio.BuildFacts(list, currency, today)

	in.Holdings = []AdvisorHolding{}
	for _, h := range facts.Holdings {
		in.Holdings = append(in.Holdings, AdvisorHolding{
			InstrumentID:  h.InstrumentID,
			Symbol:        h.Symbol,
			Name:          cutName(h.Name),
			Kind:          h.Kind,
			QuoteCurrency: h.QuoteCurrency,
			Quantity:      portfolio.FormatFixed(h.Quantity),
			Value:         optionalAmount(h.ValueApp, digits),
			Weight:        h.Weight,
			OpenProfit:    optionalAmount(h.OpenProfitApp, digits),
			OpenProfitPct: h.OpenProfitPct,
			LastCloseDate: optionalDate(h.LastCloseDate),
		})
	}

	planIn, names, err := ReadPlan(ctx, pool, userID)
	if err != nil {
		return in, planIn, err
	}
	planIn.Holdings = portfolio.PlanHoldings(facts.Holdings)
	slices.SortStableFunc(planIn.Groups, func(a, b portfolio.PlanGroup) int { return a.Sort - b.Sort })
	slices.SortFunc(planIn.Rules, func(a, b portfolio.PlanRule) int { return strings.Compare(a.ID, b.ID) })
	out, err := portfolio.BuildPlan(planIn)
	if err != nil {
		return in, planIn, fmt.Errorf("build plan: %w", err)
	}
	in.Plan = AdvisorPlan{
		Total:     portfolio.FormatAmount(out.TotalApp, digits),
		TargetsOK: out.TargetsOK,
		Groups:    []AdvisorPlanGroup{},
		Orders:    []AdvisorOrder{},
		Breaches:  []AdvisorBreach{},
		Warnings:  append([]string{}, out.Warnings...),
	}
	for _, g := range out.Groups {
		in.Plan.Groups = append(in.Plan.Groups, AdvisorPlanGroup{
			GroupID:     optionalID(g.GroupID),
			Value:       portfolio.FormatAmount(g.ValueApp, digits),
			Weight:      planPct(g.WeightPct),
			Target:      planPct(g.TargetPct),
			Drift:       planPct(g.DriftPct),
			OutsideBand: g.OutsideBand,
		})
	}
	for _, o := range out.Orders {
		in.Plan.Orders = append(in.Plan.Orders, AdvisorOrder{
			InstrumentID: o.InstrumentID,
			Side:         o.Side,
			Amount:       portfolio.FormatAmount(o.AmountApp, digits),
			Quantity:     portfolio.FormatFixed(o.Quantity),
		})
	}
	for _, b := range out.Breaches {
		in.Plan.Breaches = append(in.Plan.Breaches, AdvisorBreach{
			RuleID:       b.RuleID,
			Kind:         b.Kind,
			Subject:      b.Subject,
			ValuePct:     portfolio.FormatAmount(b.ValuePct, 1),
			ThresholdPct: portfolio.FormatFixed(b.ThresholdPct),
		})
	}

	in.Groups = []AdvisorGroup{}
	for _, g := range planIn.Groups {
		members := []string{}
		for instrumentID, groupID := range planIn.Members {
			if groupID == g.ID {
				members = append(members, instrumentID)
			}
		}
		slices.Sort(members)
		in.Groups = append(in.Groups, AdvisorGroup{
			ID:              g.ID,
			Name:            names[g.ID],
			TargetPct:       portfolio.FormatFixed(g.TargetPct),
			BandPct:         portfolio.FormatFixed(g.BandPct),
			BuyInstrumentID: optionalID(g.BuyInstrumentID),
			Members:         members,
		})
	}
	in.Rules = []AdvisorRule{}
	for _, r := range planIn.Rules {
		in.Rules = append(in.Rules, AdvisorRule{
			ID:           r.ID,
			Kind:         r.Kind,
			GroupID:      optionalID(r.GroupID),
			ThresholdPct: portfolio.FormatFixed(r.ThresholdPct),
			Enabled:      r.Enabled,
		})
	}

	in.ClosedTrades = []AdvisorClosedTrade{}
	for _, c := range portfolio.ClosedTrades(list, currency, today) {
		in.ClosedTrades = append(in.ClosedTrades, AdvisorClosedTrade{
			Symbol:      c.Symbol,
			SellDate:    c.SellDate,
			Quantity:    portfolio.FormatFixed(c.Quantity),
			Proceeds:    optionalAmount(c.ProceedsApp, digits),
			Realized:    optionalAmount(c.RealizedApp, digits),
			RealizedPct: c.RealizedPct,
			HoldDays:    c.HoldDays,
			RunUp30dPct: c.RunUp30dPct,
		})
	}

	rows, err := pool.Query(ctx,
		`SELECT kind, title, fingerprint, status FROM insights
		 WHERE user_id = $1 AND source = $2 AND status IN ('open', 'dismissed') ORDER BY created_at, fingerprint`,
		userID, SourceAdvisor)
	if err != nil {
		return in, planIn, fmt.Errorf("read cards: %w", err)
	}
	if in.RecentCards, err = pgx.CollectRows(rows, pgx.RowToStructByPos[InputCard]); err != nil {
		return in, planIn, fmt.Errorf("read cards: %w", err)
	}
	if in.DismissedFingerprints, err = dismissedFingerprints(ctx, pool, userID, SourceAdvisor); err != nil {
		return in, planIn, err
	}
	if in.Summary, err = readMemory(ctx, pool, userID, SourceAdvisor); err != nil {
		return in, planIn, err
	}
	return in, planIn, nil
}

// newsInput returns the symbols and kinds of the holdings, and nothing else.
func newsInput(in AdvisorInput) NewsInput {
	out := NewsInput{Holdings: []NewsHolding{}}
	for _, h := range in.Holdings {
		out.Holdings = append(out.Holdings, NewsHolding{Symbol: h.Symbol, Kind: h.Kind})
	}
	return out
}

// advisorNumberSource is the input JSON without the instrument and group
// names, the summary and the earlier cards, as numberSource does.
func advisorNumberSource(in AdvisorInput) ([]byte, error) {
	in.Summary = ""
	in.RecentCards = nil
	in.DismissedFingerprints = nil
	in.Holdings = slices.Clone(in.Holdings)
	for i := range in.Holdings {
		in.Holdings[i].Name = ""
	}
	in.Groups = slices.Clone(in.Groups)
	for i := range in.Groups {
		in.Groups[i].Name = ""
	}
	return json.Marshal(in)
}
