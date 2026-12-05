package insights

import (
	"encoding/json"
	"errors"
	"fmt"
	"math/big"
	"slices"

	"github.com/KaloyanYosifov/money-tracker/api/internal/portfolio"
)

// TradeAction is the action of a trade card.
type TradeAction struct {
	InstrumentID string `json:"instrument_id"`
	Side         string `json:"side"`
	AmountApp    string `json:"amount_app"`
}

// TargetChangeAction is the action of a target_change card. It has the new
// target of each group of the user.
type TargetChangeAction struct {
	Targets []GroupTarget `json:"targets"`
}

type GroupTarget struct {
	GroupID   string `json:"group_id"`
	TargetPct string `json:"target_pct"`
}

// RuleChangeAction is the action of a rule_change card. A nil RuleID is a new rule.
type RuleChangeAction struct {
	RuleID       *string `json:"rule_id"`
	Kind         string  `json:"kind"`
	GroupID      *string `json:"group_id"`
	ThresholdPct string  `json:"threshold_pct"`
	Enabled      bool    `json:"enabled"`
}

// ruleKinds are the values of portfolio_rule.schema.json kind.
var ruleKinds = []string{"max_position_pct", "max_group_pct", "max_trade_pct", "stop_loss_pct"}

var hundredPct = big.NewInt(0).Mul(big.NewInt(100), big.NewInt(1_000_000_000_000))

// checkAdvisorCard reports why a card of the advice task is not written.
// plan is the engine input with the rules that are in the database now, so a
// rule change in the same answer does not change the trade check. A kept trade
// card is applied to plan, so the next trade card is checked after it. numbers
// is the JSON of advisorNumberSource.
func checkAdvisorCard(card Card, in AdvisorInput, plan *portfolio.PlanInput, numbers []byte, dismissed []string, used map[string]bool) error {
	for _, f := range []struct {
		name, value string
		max         int
	}{{"title", card.Title, 80}, {"body", card.Body, 500}, {"fingerprint", card.Fingerprint, 200}} {
		if err := checkText(f.name, f.value, f.max); err != nil {
			return err
		}
	}
	hasAction := !isNull(card.Action)
	var trade *portfolio.PlanTrade
	switch card.Kind {
	case KindTip:
		if hasAction {
			return errors.New("a tip card has an action")
		}
	case KindTrade, KindTargetChange, KindRuleChange:
		if !hasAction {
			return fmt.Errorf("a %s card has no action", card.Kind)
		}
		var err error
		switch card.Kind {
		case KindTrade:
			trade, err = checkTradeAction(card.Action, *plan)
		case KindTargetChange:
			err = checkTargetChange(card.Action, in)
		default:
			err = checkRuleChange(card.Action, in)
		}
		if err != nil {
			return err
		}
	default:
		return fmt.Errorf("unknown card kind %q", card.Kind)
	}
	var extra [][]byte
	if hasAction {
		extra = append(extra, card.Action)
	}
	if err := checkNumbers(card, numbers, extra...); err != nil {
		return err
	}
	if err := checkFingerprint(card.Fingerprint, dismissed, used); err != nil {
		return err
	}
	if trade != nil {
		// CheckTrade passed, so the trade is not an oversell.
		*plan, _ = portfolio.WithTrade(*plan, *trade)
	}
	return nil
}

func checkTradeAction(raw json.RawMessage, plan portfolio.PlanInput) (*portfolio.PlanTrade, error) {
	var a TradeAction
	if err := decodeStrict(raw, &a); err != nil {
		return nil, fmt.Errorf("trade action: %w", err)
	}
	if a.Side != "buy" && a.Side != "sell" {
		return nil, fmt.Errorf("trade side %q is not buy or sell", a.Side)
	}
	amount, ok := portfolio.ParseFixed(a.AmountApp)
	if !ok || amount.Sign() <= 0 {
		return nil, fmt.Errorf("trade amount %q is not a positive decimal", a.AmountApp)
	}
	plan.Extra = nil
	trade := portfolio.PlanTrade{InstrumentID: a.InstrumentID, Side: a.Side, AmountApp: amount}
	if reason := portfolio.CheckTrade(plan, trade); reason != "ok" {
		return nil, fmt.Errorf("trade check: %s", reason)
	}
	return &trade, nil
}

// parsePercent parses a percent from 0 to 100.
func parsePercent(field, s string) (*big.Int, error) {
	v, ok := portfolio.ParseFixed(s)
	if !ok || v.Cmp(hundredPct) > 0 {
		return nil, fmt.Errorf("%s %q is not a percent from 0 to 100", field, s)
	}
	return v, nil
}

func checkTargetChange(raw json.RawMessage, in AdvisorInput) error {
	var a TargetChangeAction
	if err := decodeStrict(raw, &a); err != nil {
		return fmt.Errorf("target_change action: %w", err)
	}
	seen := map[string]bool{}
	sum := new(big.Int)
	for _, t := range a.Targets {
		if !slices.ContainsFunc(in.Groups, func(g AdvisorGroup) bool { return g.ID == t.GroupID }) {
			return fmt.Errorf("unknown group %q", t.GroupID)
		}
		if seen[t.GroupID] {
			return fmt.Errorf("group %q is in the targets twice", t.GroupID)
		}
		seen[t.GroupID] = true
		v, err := parsePercent("target_pct", t.TargetPct)
		if err != nil {
			return err
		}
		sum.Add(sum, v)
	}
	if len(seen) != len(in.Groups) {
		return errors.New("the targets do not cover all groups")
	}
	if sum.Cmp(hundredPct) != 0 {
		return errors.New("the targets do not add up to 100")
	}
	return nil
}

func checkRuleChange(raw json.RawMessage, in AdvisorInput) error {
	var a RuleChangeAction
	if err := decodeStrict(raw, &a); err != nil {
		return fmt.Errorf("rule_change action: %w", err)
	}
	if a.RuleID != nil && !slices.ContainsFunc(in.Rules, func(r AdvisorRule) bool { return r.ID == *a.RuleID }) {
		return fmt.Errorf("unknown rule %q", *a.RuleID)
	}
	if !slices.Contains(ruleKinds, a.Kind) {
		return fmt.Errorf("unknown rule kind %q", a.Kind)
	}
	if a.GroupID != nil && !slices.ContainsFunc(in.Groups, func(g AdvisorGroup) bool { return g.ID == *a.GroupID }) {
		return fmt.Errorf("unknown group %q", *a.GroupID)
	}
	if a.Kind == "max_group_pct" && a.GroupID == nil {
		return errors.New("a max_group_pct rule needs a group")
	}
	v, err := parsePercent("threshold_pct", a.ThresholdPct)
	if err != nil {
		return err
	}
	if v.Sign() == 0 {
		return errors.New("threshold_pct must be greater than 0")
	}
	return nil
}
