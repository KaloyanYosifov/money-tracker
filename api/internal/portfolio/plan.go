package portfolio

import (
	"errors"
	"math/big"
	"sort"
	"strings"
)

// The plan engine: weights, drift, rebalance orders and rule breaches. It is a Go copy of
// app/src/domain/plan.ts, and testdata/plan-vectors.json keeps the two equal.
// All amounts are fixed values in the app currency. An empty id means none.

var ErrOversell = errors.New("oversell")

type PlanHolding struct {
	InstrumentID string
	Symbol       string
	Kind         string
	Quantity     *big.Int
	// Close is in the quote currency, nil when unknown. Rate is quote units for one app unit, nil when unknown.
	Close    *big.Int
	Rate     *big.Int
	ValueApp *big.Int
	CostApp  *big.Int
}

type PlanGroup struct {
	ID              string
	Name            string
	TargetPct       *big.Int
	BandPct         *big.Int
	BuyInstrumentID string
	Sort            int
}

type PlanRule struct {
	ID           string
	Kind         string
	GroupID      string
	ThresholdPct *big.Int
	Enabled      bool
}

type PlanTrade struct {
	InstrumentID string
	Side         string
	AmountApp    *big.Int
}

// PlanExtra is a trade (Kind "trade") or an amount of cash to invest (Kind "cash", only AmountApp).
type PlanExtra struct {
	Kind         string
	InstrumentID string
	Side         string
	AmountApp    *big.Int
}

type PlanInput struct {
	Holdings []PlanHolding
	Groups   []PlanGroup
	// Members maps an instrument id to a group id.
	Members map[string]string
	Rules   []PlanRule
	Extra   *PlanExtra
}

type PlanHoldingRow struct {
	InstrumentID string
	ValueApp     *big.Int
	WeightPct    *big.Int
}

// PlanGroupRow has an empty GroupID for Ungrouped.
type PlanGroupRow struct {
	GroupID     string
	ValueApp    *big.Int
	WeightPct   *big.Int
	TargetPct   *big.Int
	DriftPct    *big.Int
	OutsideBand bool
}

type PlanOrder struct {
	InstrumentID string
	Side         string
	AmountApp    *big.Int
	Quantity     *big.Int
}

// PlanBreach has an instrument id, a group id or "trade" as the subject.
type PlanBreach struct {
	RuleID       string
	Kind         string
	Subject      string
	ValuePct     *big.Int
	ThresholdPct *big.Int
}

type PlanOutput struct {
	TotalApp  *big.Int
	Holdings  []PlanHoldingRow
	Groups    []PlanGroupRow
	TargetsOK bool
	Orders    []PlanOrder
	Breaches  []PlanBreach
	Warnings  []string
}

var (
	hundred    = new(big.Int).Mul(big.NewInt(100), scale)
	cryptoStep = pow10(scaleDigits - 8)
)

func planPercent(part, whole *big.Int) *big.Int {
	if whole.Sign() == 0 {
		return nil
	}
	return Div(Mul(part, hundred), whole)
}

func sumValues(list []PlanHolding) *big.Int {
	sum := new(big.Int)
	for _, h := range list {
		if h.ValueApp != nil {
			sum.Add(sum, h.ValueApp)
		}
	}
	return sum
}

// applyTrade applies rule 2: the extra trade changes the value of its asset. The cost moves
// with it, so that the loss percent stays meaningful. It returns false for an oversell.
func applyTrade(holdings []PlanHolding, t PlanExtra) ([]PlanHolding, bool) {
	index := -1
	for i, h := range holdings {
		if h.InstrumentID == t.InstrumentID {
			index = i
			break
		}
	}
	out := append([]PlanHolding(nil), holdings...)
	amount := t.AmountApp
	if index < 0 {
		if t.Side == "sell" {
			return nil, false
		}
		return append(out, PlanHolding{
			InstrumentID: t.InstrumentID, Quantity: new(big.Int),
			ValueApp: new(big.Int).Set(amount), CostApp: new(big.Int).Set(amount),
		}), true
	}
	h := out[index]
	if t.Side == "buy" {
		if h.ValueApp != nil {
			h.ValueApp = new(big.Int).Add(h.ValueApp, amount)
		}
		if h.CostApp != nil {
			h.CostApp = new(big.Int).Add(h.CostApp, amount)
		}
	} else if h.ValueApp != nil {
		if amount.Cmp(h.ValueApp) > 0 {
			return nil, false
		}
		left := new(big.Int).Sub(h.ValueApp, amount)
		if h.CostApp != nil && h.ValueApp.Sign() != 0 {
			h.CostApp = Div(Mul(h.CostApp, left), h.ValueApp)
		}
		h.ValueApp = left
	}
	out[index] = h
	return out, true
}

// BuildPlan returns ErrOversell when the extra trade sells more than the value of its asset.
func BuildPlan(in PlanInput) (PlanOutput, error) {
	totalBefore := sumValues(in.Holdings)
	holdings := in.Holdings
	var trade *PlanExtra
	if in.Extra != nil && in.Extra.Kind == "trade" {
		trade = in.Extra
		changed, ok := applyTrade(holdings, *trade)
		if !ok {
			return PlanOutput{}, ErrOversell
		}
		holdings = changed
	}
	total := sumValues(holdings)
	warnings := []string{}

	weightOf := map[string]*big.Int{}
	holdingRows := make([]PlanHoldingRow, 0, len(holdings))
	for _, h := range holdings {
		var weight *big.Int
		if h.ValueApp != nil {
			weight = planPercent(h.ValueApp, total)
		}
		weightOf[h.InstrumentID] = weight
		holdingRows = append(holdingRows, PlanHoldingRow{InstrumentID: h.InstrumentID, ValueApp: h.ValueApp, WeightPct: weight})
	}

	groups := append([]PlanGroup(nil), in.Groups...)
	sort.SliceStable(groups, func(i, j int) bool {
		a, b := groups[i], groups[j]
		if a.Sort != b.Sort {
			return a.Sort < b.Sort
		}
		if a.Name != b.Name {
			return a.Name < b.Name
		}
		return a.ID < b.ID
	})
	groupIDs := map[string]bool{}
	for _, g := range groups {
		groupIDs[g.ID] = true
	}
	// A buy asset without a member row counts in its group, as CheckTrade expects.
	groupOf := func(h PlanHolding) string {
		if id := in.Members[h.InstrumentID]; groupIDs[id] {
			return id
		}
		for _, g := range groups {
			if g.BuyInstrumentID != "" && g.BuyInstrumentID == h.InstrumentID {
				return g.ID
			}
		}
		return ""
	}
	membersOf := func(groupID string) []PlanHolding {
		var list []PlanHolding
		for _, h := range holdings {
			if groupOf(h) == groupID {
				list = append(list, h)
			}
		}
		return list
	}

	groupRows := make([]PlanGroupRow, 0, len(groups)+1)
	for _, g := range groups {
		v := sumValues(membersOf(g.ID))
		row := PlanGroupRow{GroupID: g.ID, ValueApp: v, WeightPct: planPercent(v, total), TargetPct: g.TargetPct}
		if row.WeightPct != nil {
			row.DriftPct = new(big.Int).Sub(row.WeightPct, g.TargetPct)
			row.OutsideBand = new(big.Int).Abs(row.DriftPct).Cmp(g.BandPct) > 0
		}
		groupRows = append(groupRows, row)
	}
	ungrouped := membersOf("")
	ungroupedValue := sumValues(ungrouped)
	groupRows = append(groupRows, PlanGroupRow{ValueApp: ungroupedValue, WeightPct: planPercent(ungroupedValue, total)})

	targetSum := new(big.Int)
	for _, g := range groups {
		targetSum.Add(targetSum, g.TargetPct)
	}
	targetsOK := len(groups) > 0 && targetSum.Cmp(hundred) == 0
	if len(groups) > 0 && !targetsOK {
		warnings = append(warnings, "targets_sum")
	}
	for _, h := range holdings {
		if h.ValueApp == nil {
			warnings = append(warnings, "unknown_value:"+h.Symbol)
		}
	}

	orders := []PlanOrder{}
	addOrder := func(h PlanHolding, side string, amount *big.Int) {
		if h.Close == nil || h.Rate == nil || h.Close.Sign() == 0 || h.Rate.Sign() == 0 {
			return
		}
		quantity := Div(Mul(amount, h.Rate), h.Close)
		switch h.Kind {
		case "stock", "etf":
			quantity.Quo(quantity, scale).Mul(quantity, scale)
			amount = Div(Mul(quantity, h.Close), h.Rate)
		case "crypto":
			quantity.Quo(quantity, cryptoStep).Mul(quantity, cryptoStep)
		}
		if quantity.Sign() <= 0 {
			return
		}
		orders = append(orders, PlanOrder{InstrumentID: h.InstrumentID, Side: side, AmountApp: amount, Quantity: quantity})
	}
	buy := func(g PlanGroup, amount *big.Int) {
		target := g.BuyInstrumentID
		if target == "" {
			members := membersOf(g.ID)
			sort.SliceStable(members, func(i, j int) bool {
				a, b := members[i].ValueApp, members[j].ValueApp
				if a == nil || b == nil {
					if (a == nil) != (b == nil) {
						return b == nil
					}
				} else if c := a.Cmp(b); c != 0 {
					return c > 0
				}
				return members[i].InstrumentID < members[j].InstrumentID
			})
			if len(members) > 0 {
				target = members[0].InstrumentID
			}
		}
		if target == "" {
			warnings = append(warnings, "no_buy_asset:"+g.ID)
			return
		}
		for _, h := range holdings {
			if h.InstrumentID == target {
				addOrder(h, "buy", amount)
				return
			}
		}
		warnings = append(warnings, "no_price:"+target)
	}
	sell := func(g PlanGroup, amount, groupValue *big.Int) {
		for _, h := range membersOf(g.ID) {
			if h.ValueApp == nil || h.ValueApp.Sign() <= 0 {
				continue
			}
			addOrder(h, "sell", Div(Mul(amount, h.ValueApp), groupValue))
		}
	}

	if targetsOK {
		if in.Extra != nil && in.Extra.Kind == "cash" {
			cash := in.Extra.AmountApp
			after := new(big.Int).Add(total, cash)
			deltas := make([]*big.Int, len(groups))
			positive := new(big.Int)
			for i, g := range groups {
				deltas[i] = new(big.Int).Sub(Div(Mul(g.TargetPct, after), hundred), groupRows[i].ValueApp)
				if deltas[i].Sign() > 0 {
					positive.Add(positive, deltas[i])
				}
			}
			for i, g := range groups {
				if deltas[i].Sign() > 0 {
					buy(g, Div(Mul(cash, deltas[i]), positive))
				}
			}
		} else {
			for i, g := range groups {
				row := groupRows[i]
				if !row.OutsideBand {
					continue
				}
				delta := new(big.Int).Sub(Div(Mul(g.TargetPct, total), hundred), row.ValueApp)
				switch delta.Sign() {
				case 1:
					buy(g, delta)
				case -1:
					sell(g, delta.Neg(delta), row.ValueApp)
				}
			}
		}
	}
	if len(ungrouped) > 0 {
		warnings = append(warnings, "ungrouped")
	}

	symbolOf := map[string]string{}
	for _, h := range holdings {
		symbolOf[h.InstrumentID] = h.Symbol
	}
	sort.SliceStable(orders, func(i, j int) bool {
		a, b := orders[i], orders[j]
		if a.Side != b.Side {
			return a.Side == "sell"
		}
		if c := strings.Compare(symbolOf[a.InstrumentID], symbolOf[b.InstrumentID]); c != 0 {
			return c < 0
		}
		return a.InstrumentID < b.InstrumentID
	})

	breaches := []PlanBreach{}
	for _, r := range in.Rules {
		if !r.Enabled {
			continue
		}
		add := func(subject string, v *big.Int) {
			breaches = append(breaches, PlanBreach{RuleID: r.ID, Kind: r.Kind, Subject: subject, ValuePct: v, ThresholdPct: r.ThresholdPct})
		}
		scoped := holdings
		if r.GroupID != "" {
			scoped = membersOf(r.GroupID)
		}
		switch r.Kind {
		case "max_position_pct":
			for _, h := range scoped {
				if w := weightOf[h.InstrumentID]; w != nil && w.Cmp(r.ThresholdPct) > 0 {
					add(h.InstrumentID, w)
				}
			}
		case "max_group_pct":
			for _, row := range groupRows {
				if row.GroupID != "" && row.GroupID == r.GroupID && row.WeightPct != nil && row.WeightPct.Cmp(r.ThresholdPct) > 0 {
					add(row.GroupID, row.WeightPct)
				}
			}
		case "stop_loss_pct":
			limit := new(big.Int).Neg(r.ThresholdPct)
			for _, h := range scoped {
				if h.ValueApp == nil || h.CostApp == nil || h.CostApp.Sign() <= 0 {
					continue
				}
				loss := Div(Mul(new(big.Int).Sub(h.ValueApp, h.CostApp), hundred), h.CostApp)
				if loss.Cmp(limit) <= 0 {
					add(h.InstrumentID, loss)
				}
			}
		case "max_trade_pct":
			if trade != nil {
				if share := planPercent(trade.AmountApp, totalBefore); share != nil && share.Cmp(r.ThresholdPct) > 0 {
					add("trade", share)
				}
			}
		}
	}
	sort.SliceStable(breaches, func(i, j int) bool {
		if breaches[i].RuleID != breaches[j].RuleID {
			return breaches[i].RuleID < breaches[j].RuleID
		}
		return breaches[i].Subject < breaches[j].Subject
	})

	return PlanOutput{
		TotalApp:  total,
		Holdings:  holdingRows,
		Groups:    groupRows,
		TargetsOK: targetsOK,
		Orders:    orders,
		Breaches:  breaches,
		Warnings:  warnings,
	}, nil
}

// WithTrade returns the input with the trade applied to its holding, as if the
// trade were done. It returns false for an oversell.
func WithTrade(in PlanInput, t PlanTrade) (PlanInput, bool) {
	holdings, ok := applyTrade(in.Holdings, PlanExtra{Kind: "trade", InstrumentID: t.InstrumentID, Side: t.Side, AmountApp: t.AmountApp})
	if !ok {
		return PlanInput{}, false
	}
	out := in
	out.Holdings = holdings
	out.Extra = nil
	return out, true
}

// CheckTrade returns "ok" or the first reason that the trade fails.
func CheckTrade(in PlanInput, t PlanTrade) string {
	known := false
	for _, h := range in.Holdings {
		if h.InstrumentID == t.InstrumentID {
			if h.ValueApp == nil {
				return "unknown_value"
			}
			known = true
		}
	}
	for _, g := range in.Groups {
		known = known || (g.BuyInstrumentID != "" && g.BuyInstrumentID == t.InstrumentID)
	}
	if !known {
		return "unknown_instrument"
	}

	base := in
	base.Extra = nil
	before, err := BuildPlan(base)
	if err != nil {
		return "oversell"
	}
	base.Extra = &PlanExtra{Kind: "trade", InstrumentID: t.InstrumentID, Side: t.Side, AmountApp: t.AmountApp}
	after, err := BuildPlan(base)
	if err != nil {
		return "oversell"
	}

	for _, b := range after.Breaches {
		var prev *PlanBreach
		for i, p := range before.Breaches {
			if p.RuleID == b.RuleID && p.Subject == b.Subject {
				prev = &before.Breaches[i]
				break
			}
		}
		if prev == nil {
			return "new_breach:" + b.RuleID
		}
		// A sell keeps the loss percent of the asset, so only rounding could change it.
		if b.Kind == "stop_loss_pct" {
			if t.Side == "buy" && b.ValuePct.Cmp(prev.ValuePct) < 0 {
				return "new_breach:" + b.RuleID
			}
		} else if b.ValuePct.Cmp(prev.ValuePct) > 0 {
			return "new_breach:" + b.RuleID
		}
	}

	groupID := ""
	if id := in.Members[t.InstrumentID]; id != "" {
		for _, g := range in.Groups {
			if g.ID == id {
				groupID = id
			}
		}
	}
	if groupID == "" {
		for _, g := range in.Groups {
			if g.BuyInstrumentID == t.InstrumentID {
				groupID = g.ID
				break
			}
		}
	}
	if groupID == "" {
		return "ok"
	}
	var was, now *PlanGroupRow
	for i := range before.Groups {
		if before.Groups[i].GroupID == groupID {
			was = &before.Groups[i]
		}
	}
	for i := range after.Groups {
		if after.Groups[i].GroupID == groupID {
			now = &after.Groups[i]
		}
	}
	if was != nil && now != nil && now.OutsideBand && was.DriftPct != nil && now.DriftPct != nil &&
		new(big.Int).Abs(now.DriftPct).Cmp(new(big.Int).Abs(was.DriftPct)) > 0 {
		return "band:" + groupID
	}
	return "ok"
}

// PlanHoldings maps the holding facts to the engine input.
func PlanHoldings(facts []HoldingFacts) []PlanHolding {
	out := make([]PlanHolding, 0, len(facts))
	for _, f := range facts {
		out = append(out, PlanHolding{
			InstrumentID: f.InstrumentID,
			Symbol:       f.Symbol,
			Kind:         f.Kind,
			Quantity:     f.Quantity,
			Close:        f.Close,
			Rate:         f.Rate,
			ValueApp:     f.ValueApp,
			CostApp:      f.CostApp,
		})
	}
	return out
}
