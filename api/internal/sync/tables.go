// Package sync validates and applies the PowerSync upload queue.
package sync

import (
	"fmt"
	"maps"
	"slices"

	"github.com/KaloyanYosifov/go-shares/syncupload"

	"github.com/KaloyanYosifov/money-tracker/api/internal/schema"
)

// ErrUnknownTable is returned for a table that is not synced.
var ErrUnknownTable = schema.ErrUnknownTable

// tables are the synced tables. The column names come from the json tags of
// the generated Go types, so SQL uses only these names.
var tables = map[string]syncupload.Table{
	"accounts":                table(schema.Account{}, syncupload.ReadWrite, false),
	"categories":              table(schema.Category{}, syncupload.ReadWrite, false),
	"transactions":            table(schema.Transaction{}, syncupload.ReadWrite, false),
	"recurring_rules":         table(schema.RecurringRule{}, syncupload.ReadWrite, false),
	"budgets":                 table(schema.Budget{}, syncupload.ReadWrite, false),
	"user_settings":           table(schema.UserSettings{}, syncupload.PatchOnly, false),
	"insights":                table(schema.Insight{}, syncupload.PatchOnly, false),
	"insight_questions":       table(schema.InsightQuestion{}, syncupload.PutOnly, true),
	"trades":                  table(schema.Trade{}, syncupload.ReadWrite, false),
	"swaps":                   table(schema.Swap{}, syncupload.ReadWrite, false),
	"portfolio_groups":        table(schema.PortfolioGroup{}, syncupload.ReadWrite, false),
	"portfolio_group_members": table(schema.PortfolioGroupMember{}, syncupload.ReadWrite, false),
	"portfolio_rules":         table(schema.PortfolioRule{}, syncupload.ReadWrite, false),
	"advisor_runs":            table(schema.AdvisorRun{}, syncupload.PutOnly, true),
}

// table describes one money table. A question or an advisor run that exists
// keeps its stored row on PUT, so that a repeated upload does not reset it to
// pending. The keep rule of recurring transactions depends on the data, so it
// is in moneyRules.
func table(v any, mode syncupload.Mode, keepExisting bool) syncupload.Table {
	return syncupload.Table{
		Columns:           syncupload.ColumnsOf(v),
		Mode:              mode,
		KeepExistingOnPut: keepExisting,
		Scope:             syncupload.OwnerScope("user_id"),
	}
}

// Registry returns the money tables with the money upload rules and the
// schema validator.
func Registry() syncupload.Registry {
	return syncupload.Registry{
		Tables:    tables,
		Rules:     moneyRules{},
		Validator: moneyValidator{},
	}
}

// TableNames returns the synced table names in sorted order.
func TableNames() []string {
	return slices.Sorted(maps.Keys(tables))
}

// Columns returns the column names of a synced table.
func Columns(table string) ([]string, error) {
	t, ok := tables[table]
	if !ok {
		return nil, fmt.Errorf("%w: %q", ErrUnknownTable, table)
	}
	return slices.Clone(t.Columns), nil
}

// DropReadOnly removes id, created_at and updated_at from data before a write.
func DropReadOnly(data map[string]any) {
	syncupload.DropReadOnly(data)
}
