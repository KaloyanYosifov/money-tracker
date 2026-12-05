package schema_test

import (
	"strings"
	"testing"

	"github.com/santhosh-tekuri/jsonschema/v6"

	"github.com/KaloyanYosifov/money-tracker/api/internal/schema"
)

const (
	recID   = "0b6f3c1e-8d2a-4c47-9a51-2f7e9d3b1a10"
	userID  = "5a1d7e2c-3b4f-4e6a-8c9d-1f2e3a4b5c6d"
	otherID = "9c8b7a6d-5e4f-4a3b-8c2d-1e0f9a8b7c6d"
)

var fullRecords = map[string]string{
	"accounts":   `{"id":"` + recID + `","user_id":"` + userID + `","name":"Wallet","color":"#12ab34","sort_order":0,"archived_at":null}`,
	"categories": `{"id":"` + recID + `","user_id":"` + userID + `","type":"expense","name":"Food","icon":"food","color":"#12ab34","sort_order":1}`,
	"transactions": `{"id":"` + recID + `","user_id":"` + userID + `","type":"expense","amount_minor":1250,"currency_code":"EUR",` +
		`"date":"2026-10-19","name":"Lunch","category_id":"` + otherID + `","account_id":"` + otherID + `","to_account_id":null,` +
		`"note":null,"recurring_rule_id":null,"source":"manual","import_batch_id":null,"external_id":null}`,
	"recurring_rules": `{"id":"` + recID + `","user_id":"` + userID + `","type":"income","amount_minor":300000,"name":"Salary",` +
		`"category_id":"` + otherID + `","account_id":"` + otherID + `","frequency":"monthly","start_date":"2026-10-01","end_date":null}`,
	"budgets": `{"id":"` + recID + `","user_id":"` + userID + `","category_id":null,"period":"monthly","amount_minor":50000}`,
	"user_settings": `{"id":"` + recID + `","user_id":"` + userID + `","currency_code":"EUR","time_period":"monthly","week_start_day":1,` +
		`"month_start_day":1,"year_start_month":1,"budget_mode":false,"carry_over":true,"hide_future":false,"show_note":true,` +
		`"theme":"system","summary_font":"mono","icon_style":"filled","insights_enabled":false}`,
	"insights": `{"id":"` + recID + `","user_id":"` + userID + `","kind":"budget","title":"Cap food","body":"You spend more on food.",` +
		`"fingerprint":"budget:food","status":"open","action":{"category_id":"` + otherID + `","amount_minor":30000}}`,
	"insight_questions": `{"id":"` + recID + `","user_id":"` + userID + `","category_id":"` + otherID + `","question":"Why so high?",` +
		`"answer":null,"action":null,"status":"pending","error":null,"answered_at":null}`,
}

func decode(t *testing.T, s string) any {
	t.Helper()
	v, err := jsonschema.UnmarshalJSON(strings.NewReader(s))
	if err != nil {
		t.Fatalf("decode %s: %v", s, err)
	}
	return v
}

func newValidator(t *testing.T) *schema.Validator {
	t.Helper()
	v, err := schema.NewValidator()
	if err != nil {
		t.Fatalf("NewValidator: %v", err)
	}
	return v
}

func TestValidateFullRecord(t *testing.T) {
	v := newValidator(t)
	for table, rec := range fullRecords {
		if err := v.ValidatePut(table, decode(t, rec)); err != nil {
			t.Errorf("%s: valid record rejected: %v", table, err)
		}
	}

	bad := []struct {
		name, table, data, field string
	}{
		{"extra property", "accounts",
			`{"id":"` + recID + `","user_id":"` + userID + `","name":"W","color":"#12ab34","sort_order":0,"balance":5}`, "balance"},
		{"wrong enum", "categories",
			`{"id":"` + recID + `","user_id":"` + userID + `","type":"gift","name":"F","icon":"food","color":"#12ab34","sort_order":1}`, "type"},
		{"float amount", "budgets",
			`{"id":"` + recID + `","user_id":"` + userID + `","period":"monthly","amount_minor":12.5}`, "amount_minor"},
		{"missing required", "budgets",
			`{"id":"` + recID + `","user_id":"` + userID + `","period":"monthly"}`, "amount_minor"},
		{"bad uuid format", "accounts",
			`{"id":"not-a-uuid","user_id":"` + userID + `","name":"W","color":"#12ab34","sort_order":0}`, "id"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			err := v.ValidatePut(tc.table, decode(t, tc.data))
			if err == nil {
				t.Fatal("invalid record accepted")
			}
			if !strings.Contains(err.Error(), tc.field) {
				t.Errorf("message %q does not name field %q", err, tc.field)
			}
		})
	}
}

func TestValidatePatch(t *testing.T) {
	v := newValidator(t)
	if err := v.ValidatePatch("transactions", decode(t, `{"id":"`+recID+`","note":"lunch with Ana"}`)); err != nil {
		t.Errorf("partial patch rejected: %v", err)
	}
	if err := v.ValidatePatch("user_settings", decode(t, `{"theme":"dark"}`)); err != nil {
		t.Errorf("partial patch rejected: %v", err)
	}

	err := v.ValidatePatch("transactions", decode(t, `{"id":"`+recID+`","tip":5}`))
	if err == nil || !strings.Contains(err.Error(), "tip") {
		t.Errorf("unknown property: got %v, want an error that names tip", err)
	}
	err = v.ValidatePatch("transactions", decode(t, `{"amount_minor":1.5}`))
	if err == nil || !strings.Contains(err.Error(), "amount_minor") {
		t.Errorf("float amount: got %v, want an error that names amount_minor", err)
	}
}

func TestValidateUnknownTable(t *testing.T) {
	v := newValidator(t)
	if err := v.ValidatePut("users", decode(t, `{}`)); err == nil {
		t.Error("PUT on unknown table accepted")
	}
	if err := v.ValidatePatch("users", decode(t, `{}`)); err == nil {
		t.Error("PATCH on unknown table accepted")
	}
}

func TestValidateUpload(t *testing.T) {
	v := newValidator(t)
	ok := `{"schema_version":1,"ops":[{"op":"DELETE","table":"accounts","id":"` + recID + `"}]}`
	if err := v.ValidateUpload(decode(t, ok)); err != nil {
		t.Errorf("valid upload rejected: %v", err)
	}
	missingData := `{"schema_version":1,"ops":[{"op":"PUT","table":"accounts","id":"` + recID + `"}]}`
	if err := v.ValidateUpload(decode(t, missingData)); err == nil {
		t.Error("PUT without data accepted")
	}
}

func TestValidateTrade(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `","instrument_id":"` + otherID + `",`
	valid := head + `"side":"buy","date":"2026-03-14","quantity":"0.00012345","price":"172.5","fee":"1","note":null}`
	if err := v.ValidatePut("trades", decode(t, valid)); err != nil {
		t.Errorf("valid trade rejected: %v", err)
	}

	bad := []struct{ name, data, field string }{
		{"wrong side", `"side":"hold","date":"2026-03-14","quantity":"1","price":"172.5","fee":"1"}`, "side"},
		{"number quantity", `"side":"buy","date":"2026-03-14","quantity":1.5,"price":"172.5","fee":"1"}`, "quantity"},
		{"comma quantity", `"side":"buy","date":"2026-03-14","quantity":"1,5","price":"172.5","fee":"1"}`, "quantity"},
		{"negative quantity", `"side":"buy","date":"2026-03-14","quantity":"-1","price":"172.5","fee":"1"}`, "quantity"},
		{"13 fraction digits", `"side":"buy","date":"2026-03-14","quantity":"0.1234567890123","price":"172.5","fee":"1"}`, "quantity"},
		{"missing fee", `"side":"buy","date":"2026-03-14","quantity":"1","price":"172.5"}`, "fee"},
		{"extra currency_code", `"side":"buy","date":"2026-03-14","quantity":"1","price":"172.5","fee":"1","currency_code":"USD"}`, "currency_code"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			err := v.ValidatePut("trades", decode(t, head+tc.data))
			if err == nil {
				t.Fatal("invalid trade accepted")
			}
			if !strings.Contains(err.Error(), tc.field) {
				t.Errorf("message %q does not name field %q", err, tc.field)
			}
		})
	}
}

func TestValidateSwap(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `","from_instrument_id":"` + otherID + `","to_instrument_id":"` + recID + `","date":"2026-03-14",`
	valid := head + `"from_quantity":"1","to_quantity":"2498","fee":"2","value":"2500","to_value":"2500","note":null}`
	if err := v.ValidatePut("swaps", decode(t, valid)); err != nil {
		t.Errorf("valid swap rejected: %v", err)
	}

	bad := []struct{ name, data, field string }{
		{"number value", `"from_quantity":"1","to_quantity":"2498","fee":"2","value":2500,"to_value":"2500"}`, "value"},
		{"comma from_quantity", `"from_quantity":"1,5","to_quantity":"2498","fee":"2","value":"2500","to_value":"2500"}`, "from_quantity"},
		{"negative fee", `"from_quantity":"1","to_quantity":"2498","fee":"-1","value":"2500","to_value":"2500"}`, "fee"},
		{"13 fraction digits", `"from_quantity":"1","to_quantity":"2498","fee":"2","value":"2500","to_value":"0.1234567890123"}`, "to_value"},
		{"missing to_value", `"from_quantity":"1","to_quantity":"2498","fee":"2","value":"2500"}`, "to_value"},
		{"long note", `"from_quantity":"1","to_quantity":"2498","fee":"2","value":"2500","to_value":"2500","note":"` + strings.Repeat("a", 201) + `"}`, "note"},
		{"extra price", `"from_quantity":"1","to_quantity":"2498","fee":"2","value":"2500","to_value":"2500","price":"1"}`, "price"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			err := v.ValidatePut("swaps", decode(t, head+tc.data))
			if err == nil {
				t.Fatal("invalid swap accepted")
			}
			if !strings.Contains(err.Error(), tc.field) {
				t.Errorf("message %q does not name field %q", err, tc.field)
			}
		})
	}
}

func TestValidatePortfolioGroup(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `",`
	valid := head + `"name":"Core","target_pct":"70","band_pct":"5","buy_instrument_id":null,"sort":0}`
	if err := v.ValidatePut("portfolio_groups", decode(t, valid)); err != nil {
		t.Errorf("valid group rejected: %v", err)
	}

	bad := []struct{ name, data, field string }{
		{"target above 100", `"name":"Core","target_pct":"101","band_pct":"5","sort":0}`, "target_pct"},
		{"three fraction digits", `"name":"Core","target_pct":"7.555","band_pct":"5","sort":0}`, "target_pct"},
		{"number target", `"name":"Core","target_pct":70,"band_pct":"5","sort":0}`, "target_pct"},
		{"empty name", `"name":"","target_pct":"70","band_pct":"5","sort":0}`, "name"},
		{"long name", `"name":"` + strings.Repeat("a", 61) + `","target_pct":"70","band_pct":"5","sort":0}`, "name"},
		{"extra color", `"name":"Core","target_pct":"70","band_pct":"5","sort":0,"color":"#12ab34"}`, "color"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			err := v.ValidatePut("portfolio_groups", decode(t, head+tc.data))
			if err == nil {
				t.Fatal("invalid group accepted")
			}
			if !strings.Contains(err.Error(), tc.field) {
				t.Errorf("message %q does not name field %q", err, tc.field)
			}
		})
	}
}

func TestValidatePortfolioGroupMember(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `","instrument_id":"` + otherID + `"`
	if err := v.ValidatePut("portfolio_group_members", decode(t, head+`,"group_id":"`+recID+`"}`)); err != nil {
		t.Errorf("valid member rejected: %v", err)
	}
	err := v.ValidatePut("portfolio_group_members", decode(t, head+`}`))
	if err == nil || !strings.Contains(err.Error(), "group_id") {
		t.Errorf("missing group_id: got %v, want an error that names group_id", err)
	}
}

func TestValidatePortfolioRule(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `",`
	valid := head + `"kind":"max_position_pct","group_id":null,"threshold_pct":"10","enabled":true}`
	if err := v.ValidatePut("portfolio_rules", decode(t, valid)); err != nil {
		t.Errorf("valid rule rejected: %v", err)
	}

	bad := []struct{ name, data, field string }{
		{"unknown kind", `"kind":"max_loss","group_id":null,"threshold_pct":"10","enabled":true}`, "kind"},
		{"zero threshold", `"kind":"max_position_pct","group_id":null,"threshold_pct":"0","enabled":true}`, "threshold_pct"},
		{"threshold above 100", `"kind":"max_position_pct","group_id":null,"threshold_pct":"100.01","enabled":true}`, "threshold_pct"},
		{"missing enabled", `"kind":"max_position_pct","group_id":null,"threshold_pct":"10"}`, "enabled"},
	}
	for _, tc := range bad {
		t.Run(tc.name, func(t *testing.T) {
			err := v.ValidatePut("portfolio_rules", decode(t, head+tc.data))
			if err == nil {
				t.Fatal("invalid rule accepted")
			}
			if !strings.Contains(err.Error(), tc.field) {
				t.Errorf("message %q does not name field %q", err, tc.field)
			}
		})
	}
}

func TestValidateUserSettingsAlertTopic(t *testing.T) {
	v := newValidator(t)
	base := strings.TrimSuffix(fullRecords["user_settings"], "}")
	for _, topic := range []string{`null`, `"mt_ABCDEFGHJKMNPQRSTVWXYZ0123"`} {
		if err := v.ValidatePut("user_settings", decode(t, base+`,"alert_topic":`+topic+`}`)); err != nil {
			t.Errorf("alert_topic %s rejected: %v", topic, err)
		}
	}
	for _, topic := range []string{`"short"`, `"has space in it 1234567890"`} {
		err := v.ValidatePut("user_settings", decode(t, base+`,"alert_topic":`+topic+`}`))
		if err == nil || !strings.Contains(err.Error(), "alert_topic") {
			t.Errorf("alert_topic %s: got %v, want an error that names alert_topic", topic, err)
		}
	}
}

func TestValidateAdvisorRun(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `",`
	for _, status := range []string{"pending", "done"} {
		if err := v.ValidatePut("advisor_runs", decode(t, head+`"status":"`+status+`"}`)); err != nil {
			t.Errorf("status %s rejected: %v", status, err)
		}
	}
	err := v.ValidatePut("advisor_runs", decode(t, head+`"status":"pending","attempts":1}`))
	if err == nil || !strings.Contains(err.Error(), "attempts") {
		t.Errorf("extra attempts: got %v, want an error that names attempts", err)
	}
}

func TestValidateInsightAdvisor(t *testing.T) {
	v := newValidator(t)
	head := `{"id":"` + recID + `","user_id":"` + userID + `","title":"T","body":"B","fingerprint":"f","status":"open","source":"advisor",`
	for _, kind := range []string{"trade", "target_change", "rule_change"} {
		if err := v.ValidatePut("insights", decode(t, head+`"kind":"`+kind+`"}`)); err != nil {
			t.Errorf("kind %s rejected: %v", kind, err)
		}
	}
}
