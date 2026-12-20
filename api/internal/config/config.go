package config

import (
	"errors"
	"fmt"
	"net/url"
	"strconv"
	"strings"
	"time"
)

type Config struct {
	DatabaseURL string
	ListenAddr  string
	CORSOrigins []string
	// AuthIssuer is the iss of the central auth service tokens. AuthJWKSURL
	// is where the api gets its public keys.
	AuthIssuer  string
	AuthJWKSURL string

	PricesEnabled bool
	// PricesFake replaces Yahoo with a fake source. Only for the e2e stack.
	PricesFake      bool
	PricesSourceURL string
	// PricesInterval is how often the worker checks for due instruments.
	PricesInterval time.Duration

	// NtfyURL is the ntfy server that gets the rule alerts. NtfyToken is
	// optional.
	NtfyURL   string
	NtfyToken string
}

// Load reads the configuration through getenv (os.Getenv in production).
// The returned error names every missing or invalid variable.
func Load(getenv func(string) string) (*Config, error) {
	var errs []error
	required := func(name string) string {
		v := strings.TrimSpace(getenv(name))
		if v == "" {
			errs = append(errs, fmt.Errorf("%s is required", name))
		}
		return v
	}

	cfg := &Config{
		DatabaseURL: required("DATABASE_URL"),
		ListenAddr:  strings.TrimSpace(getenv("LISTEN_ADDR")),
		CORSOrigins: splitList(getenv("CORS_ORIGINS")),
		AuthIssuer:  required("AUTH_ISSUER"),
		AuthJWKSURL: required("AUTH_JWKS_URL"),

		PricesEnabled:   true,
		PricesSourceURL: "https://query1.finance.yahoo.com",
		PricesInterval:  5 * time.Minute,

		NtfyURL:   "https://ntfy.sh",
		NtfyToken: strings.TrimSpace(getenv("NTFY_TOKEN")),
	}
	if cfg.ListenAddr == "" {
		cfg.ListenAddr = ":8080"
	}

	for name, v := range map[string]string{"AUTH_ISSUER": cfg.AuthIssuer, "AUTH_JWKS_URL": cfg.AuthJWKSURL} {
		if v != "" && !isAbsoluteURL(v) {
			errs = append(errs, fmt.Errorf("%s: must be an absolute URL with a scheme and a host", name))
		}
	}

	for name, dst := range map[string]*bool{"PRICES_ENABLED": &cfg.PricesEnabled, "PRICES_FAKE": &cfg.PricesFake} {
		if v := strings.TrimSpace(getenv(name)); v != "" {
			b, err := strconv.ParseBool(v)
			if err != nil {
				errs = append(errs, fmt.Errorf("%s: %w", name, err))
			}
			*dst = b
		}
	}

	if v := strings.TrimSpace(getenv("PRICES_SOURCE_URL")); v != "" {
		u, err := url.Parse(v)
		if err != nil || u.Scheme == "" || u.Host == "" {
			errs = append(errs, errors.New("PRICES_SOURCE_URL: must be an absolute URL with a scheme and a host"))
		}
		cfg.PricesSourceURL = v
	}

	if v := strings.TrimSpace(getenv("NTFY_URL")); v != "" {
		u, err := url.Parse(v)
		if err != nil || u.Scheme == "" || u.Host == "" {
			errs = append(errs, errors.New("NTFY_URL: must be an absolute URL with a scheme and a host"))
		}
		cfg.NtfyURL = v
	}

	if v := strings.TrimSpace(getenv("PRICES_INTERVAL")); v != "" {
		d, err := time.ParseDuration(v)
		switch {
		case err != nil:
			errs = append(errs, fmt.Errorf("PRICES_INTERVAL: %w", err))
		case d <= 0:
			errs = append(errs, errors.New("PRICES_INTERVAL: must be greater than 0"))
		default:
			cfg.PricesInterval = d
		}
	}

	if len(errs) > 0 {
		return nil, errors.Join(errs...)
	}
	return cfg, nil
}

func isAbsoluteURL(s string) bool {
	u, err := url.Parse(s)
	return err == nil && u.Scheme != "" && u.Host != ""
}

func splitList(s string) []string {
	var out []string
	for _, part := range strings.Split(s, ",") {
		if part = strings.TrimSpace(part); part != "" {
			out = append(out, part)
		}
	}
	return out
}
