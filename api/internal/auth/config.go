// Package auth has the money-tracker values of the go-shares auth code.
package auth

import (
	sharedauth "github.com/KaloyanYosifov/go-shares/auth"
)

// Config returns the money-tracker auth config for the JWT issuer.
func Config(issuer string) sharedauth.Config {
	return sharedauth.Config{
		Issuer: issuer,
		Audiences: sharedauth.Audiences{
			API:  "mt-api",
			Sync: "mt-powersync",
			MFA:  "mt-mfa",
		},
		TOTPIssuer:        "Money Tracker",
		RefreshCookieName: "mt_refresh",
		CSRFValue:         "money-tracker",
	}
}
