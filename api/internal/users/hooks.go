package users

import (
	"context"
	"errors"
	"fmt"
	"regexp"

	sharedusers "github.com/KaloyanYosifov/go-shares/users"
	"github.com/jackc/pgx/v5"
)

var currencyCode = regexp.MustCompile(`^[A-Z]{3}$`)

// OnInviteConfirmed seeds the default data of a new user with the currency of
// the invite. It runs in the transaction of the invite confirm.
func OnInviteConfirmed(ctx context.Context, tx pgx.Tx, userID string, inv sharedusers.Invite) error {
	currency := inv.Meta["currency"]
	if currency == "" {
		return errors.New("invite has no currency")
	}
	if !currencyCode.MatchString(currency) {
		return fmt.Errorf("invite currency %q is not an ISO 4217 code", currency)
	}
	return SeedDefaults(ctx, tx, userID, currency)
}

// ResetMeta returns the meta of the invite that a TOTP reset makes. The
// currency comes from the user settings. A user who never finished the setup
// has no settings yet, so the currency then comes from the last invite for
// the email.
func ResetMeta(ctx context.Context, tx pgx.Tx, userID, email string) (map[string]string, error) {
	var currency *string
	err := tx.QueryRow(ctx,
		`SELECT COALESCE(
		   (SELECT currency_code FROM user_settings WHERE user_id = $1),
		   (SELECT meta ->> 'currency' FROM invites WHERE email = $2 ORDER BY expires_at DESC LIMIT 1))`,
		userID, email).Scan(&currency)
	if err != nil {
		return nil, fmt.Errorf("find currency: %w", err)
	}
	if currency == nil {
		return nil, fmt.Errorf("no currency found for %s", email)
	}
	return map[string]string{"currency": *currency}, nil
}
