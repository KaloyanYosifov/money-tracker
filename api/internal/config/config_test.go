package config

import (
	"slices"
	"strings"
	"testing"
	"time"
)

const testJWKSURL = "http://auth:8080/keys"

var requiredVars = []string{
	"DATABASE_URL",
	"AUTH_ISSUER",
	"AUTH_JWKS_URL",
}

func envFunc(env map[string]string) func(string) string {
	return func(key string) string { return env[key] }
}

func validEnv(t *testing.T) map[string]string {
	t.Helper()
	return map[string]string{
		"DATABASE_URL":  "postgres://u:p@localhost:5432/money",
		"AUTH_ISSUER":   "https://auth.example.com",
		"AUTH_JWKS_URL": testJWKSURL,
	}
}

func TestLoadRequiresAllSettings(t *testing.T) {
	_, err := Load(envFunc(map[string]string{}))
	if err == nil {
		t.Fatal("expected an error for an empty environment")
	}
	for _, name := range requiredVars {
		if !strings.Contains(err.Error(), name) {
			t.Errorf("error %q does not name %s", err, name)
		}
	}
}

func TestLoadParsesValidEnv(t *testing.T) {
	env := validEnv(t)
	env["LISTEN_ADDR"] = ":9090"
	env["CORS_ORIGINS"] = "http://localhost:8081, https://money.example.com"

	cfg, err := Load(envFunc(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.DatabaseURL != env["DATABASE_URL"] {
		t.Errorf("DatabaseURL = %q", cfg.DatabaseURL)
	}
	if cfg.ListenAddr != ":9090" {
		t.Errorf("ListenAddr = %q", cfg.ListenAddr)
	}
	wantOrigins := []string{"http://localhost:8081", "https://money.example.com"}
	if !slices.Equal(cfg.CORSOrigins, wantOrigins) {
		t.Errorf("CORSOrigins = %v", cfg.CORSOrigins)
	}
}

func TestLoadDefaults(t *testing.T) {
	cfg, err := Load(envFunc(validEnv(t)))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.ListenAddr != ":8080" {
		t.Errorf("ListenAddr = %q, want :8080", cfg.ListenAddr)
	}
	if len(cfg.CORSOrigins) != 0 {
		t.Errorf("CORSOrigins not empty: %v", cfg.CORSOrigins)
	}
}

func TestLoadAuthIssuer(t *testing.T) {
	cfg, err := Load(envFunc(validEnv(t)))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.AuthIssuer != "https://auth.example.com" {
		t.Errorf("AuthIssuer = %q", cfg.AuthIssuer)
	}
	if cfg.AuthJWKSURL != testJWKSURL {
		t.Errorf("AuthJWKSURL = %q", cfg.AuthJWKSURL)
	}
}

func TestLoadAuthRequired(t *testing.T) {
	env := validEnv(t)
	env["AUTH_ISSUER"] = ""
	env["AUTH_JWKS_URL"] = ""
	_, err := Load(envFunc(env))
	if err == nil {
		t.Fatal("expected an error")
	}
	for _, want := range []string{"AUTH_ISSUER is required", "AUTH_JWKS_URL is required"} {
		if !strings.Contains(err.Error(), want) {
			t.Errorf("err = %q, want it to contain %q", err, want)
		}
	}
}

func TestLoadAuthURLsAbsolute(t *testing.T) {
	for _, name := range []string{"AUTH_ISSUER", "AUTH_JWKS_URL"} {
		t.Run(name, func(t *testing.T) {
			env := validEnv(t)
			env[name] = "auth.example.com"
			_, err := Load(envFunc(env))
			want := name + ": must be an absolute URL"
			if err == nil || !strings.Contains(err.Error(), want) {
				t.Fatalf("err = %v, want it to contain %q", err, want)
			}
		})
	}
}

func TestLoadPricesDefaults(t *testing.T) {
	env := validEnv(t)
	cfg, err := Load(envFunc(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if !cfg.PricesEnabled || cfg.PricesFake {
		t.Errorf("PricesEnabled = %v, PricesFake = %v, want true, false", cfg.PricesEnabled, cfg.PricesFake)
	}
	if cfg.PricesSourceURL != "https://query1.finance.yahoo.com" {
		t.Errorf("PricesSourceURL = %q", cfg.PricesSourceURL)
	}
	if cfg.PricesInterval != 5*time.Minute {
		t.Errorf("PricesInterval = %v, want 5m", cfg.PricesInterval)
	}
}

func TestLoadPricesSettings(t *testing.T) {
	env := validEnv(t)
	env["PRICES_ENABLED"] = "false"
	env["PRICES_FAKE"] = "true"
	env["PRICES_SOURCE_URL"] = "http://stub:9000"
	env["PRICES_INTERVAL"] = "2s"
	cfg, err := Load(envFunc(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.PricesEnabled || !cfg.PricesFake {
		t.Errorf("PricesEnabled = %v, PricesFake = %v, want false, true", cfg.PricesEnabled, cfg.PricesFake)
	}
	if cfg.PricesSourceURL != "http://stub:9000" {
		t.Errorf("PricesSourceURL = %q", cfg.PricesSourceURL)
	}
	if cfg.PricesInterval != 2*time.Second {
		t.Errorf("PricesInterval = %v, want 2s", cfg.PricesInterval)
	}
}

func TestLoadNtfy(t *testing.T) {
	env := validEnv(t)
	cfg, err := Load(envFunc(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.NtfyURL != "https://ntfy.sh" || cfg.NtfyToken != "" {
		t.Errorf("NtfyURL = %q, NtfyToken = %q, want the defaults", cfg.NtfyURL, cfg.NtfyToken)
	}

	env["NTFY_URL"] = "http://ntfy.local:8080"
	env["NTFY_TOKEN"] = "tk_example"
	cfg, err = Load(envFunc(env))
	if err != nil {
		t.Fatalf("Load: %v", err)
	}
	if cfg.NtfyURL != "http://ntfy.local:8080" || cfg.NtfyToken != "tk_example" {
		t.Errorf("NtfyURL = %q, NtfyToken = %q", cfg.NtfyURL, cfg.NtfyToken)
	}

	env["NTFY_URL"] = "ntfy.local"
	if _, err := Load(envFunc(env)); err == nil || !strings.Contains(err.Error(), "NTFY_URL") {
		t.Fatalf("err = %v, want an error that names NTFY_URL", err)
	}
}

func TestLoadRejectsInvalidPrices(t *testing.T) {
	cases := []struct{ name, value string }{
		{"PRICES_ENABLED", "maybe"},
		{"PRICES_FAKE", "maybe"},
		{"PRICES_INTERVAL", "abc"},
		{"PRICES_INTERVAL", "0s"},
		{"PRICES_INTERVAL", "-1m"},
		{"PRICES_SOURCE_URL", "not a url"},
		{"PRICES_SOURCE_URL", "/no-host"},
	}
	for _, c := range cases {
		t.Run(c.name+"="+c.value, func(t *testing.T) {
			env := validEnv(t)
			env[c.name] = c.value
			_, err := Load(envFunc(env))
			if err == nil || !strings.Contains(err.Error(), c.name) {
				t.Fatalf("err = %v, want an error that names %s", err, c.name)
			}
		})
	}
}
