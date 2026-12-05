package insights

import (
	"context"
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/testutil"
)

func addAdvisorCard(t *testing.T, pool *pgxpool.Pool, u runUser, status, fingerprint string) {
	t.Helper()
	execSQL(t, pool,
		`INSERT INTO insights (id, user_id, kind, title, body, fingerprint, status, source)
		 VALUES (gen_random_uuid(), $1, 'tip', 'Old', 'Old card', $2, $3, 'advisor')`,
		u.userID, fingerprint, status)
}

func TestReadAdvisorData(t *testing.T) {
	ctx := context.Background()
	pool := testutil.StartPostgres(t)
	const today = "2026-12-01"

	u := seedRunUser(t, pool, "read-advisor@example.com", true)
	zza := addInstrument(t, pool, u, "ZZIA", "Synthetic IA", "stock", "EUR")
	zzb := addInstrument(t, pool, u, "ZZIB", "Synthetic IB", "etf", "EUR")
	addTrade(t, pool, u, zza, "buy", "2026-01-10", "10", "10", "0", "")
	addTrade(t, pool, u, zza, "sell", "2026-06-01", "2", "15", "0", "")
	addTrade(t, pool, u, zzb, "buy", "2026-02-10", "5", "20", "0", "")
	addClose(t, pool, zza, "2026-11-30", "12")
	addClose(t, pool, zzb, "2026-11-30", "20")

	var core, growth, rule string
	q := func(sql string, dst *string, args ...any) {
		t.Helper()
		if err := pool.QueryRow(ctx, sql, args...).Scan(dst); err != nil {
			t.Fatal(err)
		}
	}
	q(`INSERT INTO portfolio_groups (id, user_id, name, target_pct, band_pct, sort)
	   VALUES (gen_random_uuid(), $1, 'Core', '50', '5', 0) RETURNING id::text`, &core, u.userID)
	q(`INSERT INTO portfolio_groups (id, user_id, name, target_pct, band_pct, buy_instrument_id, sort)
	   VALUES (gen_random_uuid(), $1, 'Growth', '50', '5', $2, 1) RETURNING id::text`, &growth, u.userID, zzb)
	execSQL(t, pool, `INSERT INTO portfolio_group_members (id, user_id, instrument_id, group_id)
	   VALUES (gen_random_uuid(), $1, $2, $3), (gen_random_uuid(), $1, $4, $5)`, u.userID, zza, core, zzb, growth)
	q(`INSERT INTO portfolio_rules (id, user_id, kind, group_id, threshold_pct, enabled)
	   VALUES (gen_random_uuid(), $1, 'max_position_pct', NULL, '60', true) RETURNING id::text`, &rule, u.userID)

	addAdvisorCard(t, pool, u, "open", "advisor:open")
	addAdvisorCard(t, pool, u, "dismissed", "advisor:dismissed")
	addAdvisorCard(t, pool, u, "accepted", "advisor:accepted")
	addPortfolioCard(t, pool, u, "open", "portfolio:open", 1)
	addPortfolioMemory(t, pool, u, "portfolio memory")
	execSQL(t, pool, `INSERT INTO insight_memory (user_id, source, summary) VALUES ($1, 'advisor', 'advisor memory')`, u.userID)

	in, plan, err := readAdvisorData(ctx, pool, u.userID, today)
	if err != nil {
		t.Fatalf("readAdvisorData: %v", err)
	}

	str := func(s string) *string { return &s }
	if in.Today != today || in.CurrencyCode != "EUR" || in.Summary != "advisor memory" {
		t.Errorf("today, currency, summary = %q, %q, %q", in.Today, in.CurrencyCode, in.Summary)
	}
	wantHoldings := []AdvisorHolding{
		{InstrumentID: zzb, Symbol: "ZZIB", Name: "Synthetic IB", Kind: "etf", QuoteCurrency: "EUR", Quantity: "5",
			Value: str("100.00"), Weight: str("51.0"), OpenProfit: str("0.00"), OpenProfitPct: str("0.0"), LastCloseDate: str("2026-11-30")},
		{InstrumentID: zza, Symbol: "ZZIA", Name: "Synthetic IA", Kind: "stock", QuoteCurrency: "EUR", Quantity: "8",
			Value: str("96.00"), Weight: str("49.0"), OpenProfit: str("16.00"), OpenProfitPct: str("20.0"), LastCloseDate: str("2026-11-30")},
	}
	if !reflect.DeepEqual(in.Holdings, wantHoldings) {
		got, _ := json.Marshal(in.Holdings)
		t.Errorf("holdings = %s", got)
	}

	if in.Plan.Total != "196.00" || !in.Plan.TargetsOK || len(in.Plan.Groups) != 3 || len(in.Plan.Breaches) != 0 {
		got, _ := json.Marshal(in.Plan)
		t.Errorf("plan = %s", got)
	}
	wantGroups := []AdvisorGroup{
		{ID: core, Name: "Core", TargetPct: "50", BandPct: "5", Members: []string{zza}},
		{ID: growth, Name: "Growth", TargetPct: "50", BandPct: "5", BuyInstrumentID: str(zzb), Members: []string{zzb}},
	}
	if !reflect.DeepEqual(in.Groups, wantGroups) {
		got, _ := json.Marshal(in.Groups)
		t.Errorf("groups = %s", got)
	}
	wantRules := []AdvisorRule{{ID: rule, Kind: "max_position_pct", ThresholdPct: "60", Enabled: true}}
	if !reflect.DeepEqual(in.Rules, wantRules) {
		got, _ := json.Marshal(in.Rules)
		t.Errorf("rules = %s", got)
	}
	wantClosed := []AdvisorClosedTrade{{
		Symbol: "ZZIA", SellDate: "2026-06-01", Quantity: "2", Proceeds: str("30.00"), Realized: str("10.00"),
		RealizedPct: str("50.0"), HoldDays: 142,
	}}
	if !reflect.DeepEqual(in.ClosedTrades, wantClosed) {
		got, _ := json.Marshal(in.ClosedTrades)
		t.Errorf("closed trades = %s", got)
	}
	if in.News == nil || len(in.News) != 0 {
		t.Errorf("news = %#v, want an empty list", in.News)
	}
	wantCards := []InputCard{
		{Kind: "tip", Title: "Old", Fingerprint: "advisor:open", Status: "open"},
		{Kind: "tip", Title: "Old", Fingerprint: "advisor:dismissed", Status: "dismissed"},
	}
	if !reflect.DeepEqual(in.RecentCards, wantCards) {
		t.Errorf("recent cards = %+v", in.RecentCards)
	}
	if !reflect.DeepEqual(in.DismissedFingerprints, []string{"advisor:dismissed"}) {
		t.Errorf("dismissed = %v", in.DismissedFingerprints)
	}
	if len(plan.Holdings) != 2 || len(plan.Groups) != 2 || len(plan.Rules) != 1 || plan.Members[zza] != core {
		t.Errorf("plan input = %+v", plan)
	}

	news, err := json.Marshal(newsInput(in))
	if err != nil {
		t.Fatal(err)
	}
	if string(news) != `{"holdings":[{"symbol":"ZZIB","kind":"etf"},{"symbol":"ZZIA","kind":"stock"}]}` {
		t.Errorf("news input = %s", news)
	}
	for _, leak := range []string{zza, zzb, core, rule, "Synthetic", "Core"} {
		if strings.Contains(string(news), leak) {
			t.Errorf("news input has %q", leak)
		}
	}
	if strings.ContainsAny(string(news), "0123456789") {
		t.Errorf("news input has a number: %s", news)
	}
}
