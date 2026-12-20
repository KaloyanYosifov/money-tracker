// Package alerts checks the portfolio rules of the users after a saved price
// and sends an ntfy alert once for each breach.
package alerts

import (
	"context"
	"errors"
	"fmt"
	"log/slog"
	"math/big"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/insights"
	"github.com/KaloyanYosifov/money-tracker/api/internal/portfolio"
)

const alertTitle = "Money Tracker rule alert"

// Sender sends one push message to a topic. notify.Ntfy implements it.
type Sender interface {
	Send(ctx context.Context, topic, title, body string) error
}

// Breach is a breach of the plan engine with the label of its subject: the
// symbol of an asset or the name of a group.
type Breach struct {
	RuleID       string
	Kind         string
	Subject      string
	Label        string
	ThresholdPct *big.Int
}

// State is a row of rule_alerts.
type State struct {
	RuleID  string
	Subject string
	Cleared bool
}

// Alert is a message to send.
type Alert struct {
	RuleID  string
	Subject string
	Text    string
}

// Change is a state change: Cleared false sets alerted_at (only after the
// alert was sent), Cleared true sets cleared_at.
type Change struct {
	RuleID  string
	Subject string
	Cleared bool
}

func key(ruleID, subject string) string { return ruleID + "|" + subject }

// decide returns the alerts to send and the state changes. A subject that is
// not fresh (its price is older than today) gets no alert and no change.
func decide(breaches []Breach, state []State, fresh map[string]bool) ([]Alert, []Change) {
	open := map[string]bool{}
	known := map[string]bool{}
	for _, s := range state {
		known[key(s.RuleID, s.Subject)] = true
		if !s.Cleared {
			open[key(s.RuleID, s.Subject)] = true
		}
	}
	var alerts []Alert
	var changes []Change
	broken := map[string]bool{}
	for _, b := range breaches {
		k := key(b.RuleID, b.Subject)
		broken[k] = true
		if !fresh[b.Subject] || open[k] {
			continue
		}
		alerts = append(alerts, Alert{RuleID: b.RuleID, Subject: b.Subject, Text: alertText(b)})
		changes = append(changes, Change{RuleID: b.RuleID, Subject: b.Subject})
	}
	for _, s := range state {
		k := key(s.RuleID, s.Subject)
		if open[k] && !broken[k] && fresh[s.Subject] {
			changes = append(changes, Change{RuleID: s.RuleID, Subject: s.Subject, Cleared: true})
		}
	}
	return alerts, changes
}

// alertText names the subject and the rule only. Apple and the ntfy server
// carry the text, so it has no amount, quantity or weight.
func alertText(b Breach) string {
	threshold := portfolio.FormatFixed(b.ThresholdPct) + "%"
	var rule string
	switch b.Kind {
	case "max_position_pct":
		rule = "max " + threshold + " per position"
	case "max_group_pct":
		rule = "max " + threshold + " per group"
	case "stop_loss_pct":
		rule = "stop loss at " + threshold
	default:
		rule = "max " + threshold + " per trade"
	}
	return b.Label + " broke your rule: " + rule
}

// CheckInstrument checks the rules of each user who has the instrument, an
// alert topic and an enabled rule, and sends the new alerts. A failed send leaves no state, so
// the next check tries again.
func CheckInstrument(ctx context.Context, pool *pgxpool.Pool, sender Sender, instrumentID, today string) error {
	triggerFresh, err := lastCloseIsToday(ctx, pool, instrumentID, today)
	if err != nil {
		return err
	}
	pair, err := fxSymbol(ctx, pool, instrumentID)
	if err != nil {
		return err
	}
	users, err := alertUsers(ctx, pool, instrumentID)
	if err != nil {
		return err
	}
	var errs []error
	for _, u := range users {
		err := withUserLock(ctx, pool, u.ID, func() error {
			return checkUser(ctx, pool, sender, u, today, pair, triggerFresh)
		})
		if err != nil {
			errs = append(errs, fmt.Errorf("user %s: %w", u.ID, err))
		}
	}
	return errors.Join(errs...)
}

// checkUser checks the rules of u. pair is the symbol of the FX pair that
// triggered the check, or "".
func checkUser(ctx context.Context, pool *pgxpool.Pool, sender Sender, u alertUser, today, pair string, triggerFresh bool) error {
	instruments, currency, err := insights.ReadInstruments(ctx, pool, u.ID, today)
	if err != nil {
		return err
	}
	facts := portfolio.BuildFacts(instruments, currency, today)
	in, groupNames, err := insights.ReadPlan(ctx, pool, u.ID)
	if err != nil {
		return err
	}
	in.Holdings = portfolio.PlanHoldings(facts.Holdings)
	out, err := portfolio.BuildPlan(in)
	if err != nil {
		return err
	}

	labels := map[string]string{}
	fresh := map[string]bool{}
	for _, h := range facts.Holdings {
		labels[h.InstrumentID] = h.Symbol
		// A fresh rate of the holding's currency is a new value too.
		movedByFX := pair != "" && triggerFresh && pair == currency+h.QuoteCurrency+"=X"
		fresh[h.InstrumentID] = h.LastCloseDate == today || movedByFX
	}
	for id, name := range groupNames {
		labels[id] = name
		fresh[id] = triggerFresh
	}
	var breaches []Breach
	for _, b := range out.Breaches {
		if b.Subject == "trade" {
			continue
		}
		breaches = append(breaches, Breach{RuleID: b.RuleID, Kind: b.Kind, Subject: b.Subject, Label: labels[b.Subject], ThresholdPct: b.ThresholdPct})
	}

	state, err := readState(ctx, pool, u.ID)
	if err != nil {
		return err
	}
	// A subject that is gone (a sold asset) has no price to wait for.
	for _, s := range state {
		if _, ok := fresh[s.Subject]; !ok {
			fresh[s.Subject] = true
		}
	}

	alerts, changes := decide(breaches, state, fresh)
	for _, c := range changes {
		if c.Cleared {
			if err := markCleared(ctx, pool, c.RuleID, c.Subject); err != nil {
				return err
			}
		}
	}
	var errs []error
	for _, a := range alerts {
		if err := sender.Send(ctx, u.Topic, alertTitle, a.Text); err != nil {
			slog.Warn("rule alert send failed", "user_id", u.ID, "rule_id", a.RuleID, "err", err)
			errs = append(errs, err)
			continue
		}
		if err := markAlerted(ctx, pool, u.ID, a.RuleID, a.Subject); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}
