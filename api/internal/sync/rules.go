package sync

import (
	"context"
	"errors"
	"fmt"
	"slices"
	"strings"

	"github.com/KaloyanYosifov/go-shares/syncupload"
	"github.com/jackc/pgx/v5"
	"github.com/jackc/pgx/v5/pgconn"
)

// moneyRules are the money-tracker rules of the upload. They run after the
// validation and before the write of go-shares syncupload.
type moneyRules struct{}

func reject(code, msg string) *Result {
	return &Result{Status: Rejected, Code: code, Message: msg}
}

// kindChecks are the CHECK constraints in 00001_core.sql for the transfer and
// expense or income column rules.
var kindChecks = map[string]bool{
	"transactions_kind_check":    true,
	"recurring_rules_kind_check": true,
}

// MapPgError turns a constraint error into a rejection. A foreign key error
// on another table than the op table comes from a DELETE of a record that
// other records still use, because a client cannot write id or user_id.
func (moneyRules) MapPgError(table string, e *pgconn.PgError) *Result {
	switch {
	case e.Code == "23503" && e.TableName != table:
		return reject("in_use", "other records still use this record")
	case e.Code == "23514" && kindChecks[e.ConstraintName]:
		return reject("invalid_transfer", "the record breaks the transfer rules")
	}
	return nil
}

// positiveFields lists the decimal fields of each table that must be greater
// than 0.
var positiveFields = map[string][]string{
	"trades":          {"quantity", "price"},
	"swaps":           {"from_quantity", "to_quantity", "value", "to_value"},
	"portfolio_rules": {"threshold_pct"},
}

// Check runs the money rules on a PUT or a PATCH. op.Data has no id, user_id
// or timestamps at this point.
func (moneyRules) Check(ctx context.Context, tx pgx.Tx, userID string, op syncupload.Op) (*Result, error) {
	if op.Op == syncupload.OpDelete {
		return nil, nil
	}
	table, data := op.Table, op.Data

	if r := checkInsightWrite(table, data); r != nil {
		return r, nil
	}
	if r := checkAdvisorRunWrite(table, data); r != nil {
		return r, nil
	}
	for _, field := range positiveFields[table] {
		if s, ok := data[field].(string); ok && strings.Trim(s, "0.") == "" {
			return reject("invalid_record", field+" must be greater than 0"), nil
		}
	}
	// A question or an advisor run sends the user's data to the AI gateway,
	// so only a user who turned AI Insights on can start one. A repeated
	// upload of a stored row is not a new one, so it skips this check.
	if table == "insight_questions" || table == "advisor_runs" {
		var enabled bool
		err := tx.QueryRow(ctx, fmt.Sprintf(
			`SELECT COALESCE((SELECT insights_enabled FROM user_settings WHERE user_id = $1), false)
			     OR EXISTS (SELECT 1 FROM %s WHERE user_id = $1 AND id = $2)`, pgx.Identifier{table}.Sanitize()),
			userID, op.ID).Scan(&enabled)
		if err != nil {
			return nil, fmt.Errorf("check insights enabled: %w", err)
		}
		if !enabled {
			return reject("not_allowed", "AI Insights is turned off"), nil
		}
	}

	if table == "transactions" || table == "recurring_rules" {
		r, err := checkKind(ctx, tx, userID, op)
		if err != nil || r != nil {
			return r, err
		}
	}

	if typ, ok := data["type"].(string); ok && table == "categories" {
		var used bool
		err := tx.QueryRow(ctx,
			`SELECT EXISTS (SELECT 1 FROM transactions WHERE user_id = $1 AND category_id = $2 AND type <> $3)
			     OR EXISTS (SELECT 1 FROM recurring_rules WHERE user_id = $1 AND category_id = $2 AND type <> $3)`,
			userID, op.ID, typ).Scan(&used)
		if err != nil {
			return nil, fmt.Errorf("check category use: %w", err)
		}
		if used {
			return reject("invalid_category_type", "records of the other type use this category"), nil
		}
	}

	// A recurring occurrence has a UUIDv5 from the rule and the date, so each
	// device makes the same ID. A PUT of an occurrence that exists keeps the
	// stored row, so that it does not undo an edit from another device. An
	// import sets external_id, and a second import updates the rows of the
	// first one, so its PUT writes the row.
	if op.Op == syncupload.OpPut && table == "transactions" && data["source"] == "recurring" && data["external_id"] == nil {
		return keepOccurrence(ctx, tx, userID, op.ID)
	}
	return nil, nil
}

// keepOccurrence accepts the PUT of a stored recurring occurrence of the user
// without a write. An occurrence of another user is forbidden. It returns nil
// if the occurrence is not stored yet, so that the PUT inserts it.
func keepOccurrence(ctx context.Context, tx pgx.Tx, userID, id string) (*Result, error) {
	var own bool
	err := tx.QueryRow(ctx, `SELECT user_id = $2 FROM transactions WHERE id = $1`, id, userID).Scan(&own)
	if errors.Is(err, pgx.ErrNoRows) {
		return nil, nil
	}
	if err != nil {
		return nil, fmt.Errorf("check owner: %w", err)
	}
	if !own {
		return reject("forbidden", "the record belongs to another user"), nil
	}
	return &Result{Status: Applied}, nil
}

// checkInsightWrite limits the fields a client can write on insights and
// insight_questions. data has no id, user_id or timestamps at this point. It
// returns nil if the write is allowed or the table is another one.
func checkInsightWrite(table string, data map[string]any) *Result {
	var allowed []string
	switch table {
	case "insights":
		allowed = []string{"status"}
	case "insight_questions":
		allowed = []string{"category_id", "question", "status"}
	default:
		return nil
	}
	for k := range data {
		if !slices.Contains(allowed, k) {
			return reject("not_allowed", fmt.Sprintf("%s does not accept field %q", table, k))
		}
	}
	status, _ := data["status"].(string)
	if table == "insights" && status != "accepted" && status != "dismissed" {
		return reject("invalid_record", "an insight status can change only to accepted or dismissed")
	}
	if table == "insight_questions" && status != "pending" {
		return reject("not_allowed", "a new question must have status pending")
	}
	return nil
}

// checkAdvisorRunWrite allows a client to write only a new pending advisor
// run. The worker writes the other fields. It returns nil if the write is
// allowed or the table is another one.
func checkAdvisorRunWrite(table string, data map[string]any) *Result {
	if table != "advisor_runs" {
		return nil
	}
	for k := range data {
		if k != "status" {
			return reject("not_allowed", fmt.Sprintf("advisor_runs does not accept field %q", k))
		}
	}
	if status, _ := data["status"].(string); status != "pending" {
		return reject("not_allowed", "a new advisor run must have status pending")
	}
	return nil
}

// kind holds the fields of a transaction or recurring rule that decide its
// type rules.
type kind struct {
	typ                                string
	categoryID, accountID, toAccountID *string
}

// checkKind checks the transfer rules and the category type of a transaction
// or recurring rule. For PATCH it combines the stored row with op.Data. It
// returns nil if the record is valid.
func checkKind(ctx context.Context, tx pgx.Tx, userID string, op syncupload.Op) (*Result, error) {
	table, data := op.Table, op.Data
	var k kind
	if op.Op == syncupload.OpPatch {
		err := tx.QueryRow(ctx, fmt.Sprintf(
			`SELECT type, category_id::text, account_id::text, to_account_id::text
			 FROM %s WHERE id = $1 AND user_id = $2 FOR UPDATE`, pgx.Identifier{table}.Sanitize()),
			op.ID, userID).Scan(&k.typ, &k.categoryID, &k.accountID, &k.toAccountID)
		if errors.Is(err, pgx.ErrNoRows) {
			return rejectPatchTarget(ctx, tx, table, op.ID)
		}
		if err != nil {
			return nil, fmt.Errorf("load %s: %w", table, err)
		}
	}
	if v, ok := data["type"]; ok {
		k.typ, _ = v.(string)
	}
	for field, dst := range map[string]**string{
		"category_id": &k.categoryID, "account_id": &k.accountID, "to_account_id": &k.toAccountID,
	} {
		if v, ok := data[field]; ok {
			s, isString := v.(string)
			if isString {
				*dst = &s
			} else {
				*dst = nil
			}
		}
	}

	if k.typ == "transfer" {
		if k.categoryID != nil || k.toAccountID == nil || (k.accountID != nil && *k.toAccountID == *k.accountID) {
			return reject("invalid_transfer", "a transfer needs two different accounts and no category"), nil
		}
		return nil, nil
	}
	if k.categoryID == nil || k.toAccountID != nil {
		return reject("invalid_record", "expense and income need a category and no to_account_id"), nil
	}
	var catType string
	err := tx.QueryRow(ctx, `SELECT type FROM categories WHERE id = $1 AND user_id = $2`,
		*k.categoryID, userID).Scan(&catType)
	if errors.Is(err, pgx.ErrNoRows) {
		return reject("invalid_reference", "the category does not exist"), nil
	}
	if err != nil {
		return nil, fmt.Errorf("load category: %w", err)
	}
	if catType != k.typ {
		return reject("invalid_category_type", fmt.Sprintf("a %s needs a %s category", k.typ, k.typ)), nil
	}
	return nil, nil
}

// rejectPatchTarget rejects a PATCH whose record the user does not have. Like PUT and
// DELETE, a record of another user is forbidden. A record that does not exist is not_found.
func rejectPatchTarget(ctx context.Context, tx pgx.Tx, table, id string) (*Result, error) {
	var other bool
	err := tx.QueryRow(ctx, fmt.Sprintf(`SELECT EXISTS (SELECT 1 FROM %s WHERE id = $1)`, pgx.Identifier{table}.Sanitize()), id).
		Scan(&other)
	if err != nil {
		return nil, fmt.Errorf("check owner: %w", err)
	}
	if other {
		return reject("forbidden", "the record belongs to another user"), nil
	}
	return reject("not_found", "the record does not exist"), nil
}
