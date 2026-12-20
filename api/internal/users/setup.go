package users

import (
	"context"
	"encoding/json"
	"log/slog"
	"net/http"
	"regexp"

	"github.com/KaloyanYosifov/auth/authverify"
	"github.com/jackc/pgx/v5/pgxpool"
)

const maxSetupBodyBytes = 1 << 10

var currencyCode = regexp.MustCompile(`^[A-Z]{3}$`)

// NewSetupHandler serves /api/setup. GET tells if the user still needs the
// default data. POST creates it with the currency of the body. Wrap it in
// authverify.Verifier.RequireUser.
func NewSetupHandler(pool *pgxpool.Pool, logger *slog.Logger) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		userID := authverify.UserID(r.Context())
		if userID == "" {
			writeError(w, http.StatusUnauthorized, "unauthorized")
			return
		}
		switch r.Method {
		case http.MethodGet:
			var exists bool
			err := pool.QueryRow(r.Context(),
				`SELECT EXISTS (SELECT 1 FROM user_settings WHERE user_id = $1)`, userID).Scan(&exists)
			if err != nil {
				logger.Error("setup check", "user_id", userID, "err", err)
				writeError(w, http.StatusInternalServerError, "server")
				return
			}
			writeJSON(w, http.StatusOK, map[string]bool{"needs_setup": !exists})
		case http.MethodPost:
			var body struct {
				Currency string `json:"currency"`
			}
			if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, maxSetupBodyBytes)).Decode(&body); err != nil {
				writeError(w, http.StatusBadRequest, "invalid_body")
				return
			}
			if !currencyCode.MatchString(body.Currency) {
				writeError(w, http.StatusBadRequest, "invalid_currency")
				return
			}
			if err := seedInTx(r.Context(), pool, userID, body.Currency); err != nil {
				logger.Error("setup seed", "user_id", userID, "err", err)
				writeError(w, http.StatusInternalServerError, "server")
				return
			}
			w.WriteHeader(http.StatusNoContent)
		default:
			w.Header().Set("Allow", "GET, POST")
			writeError(w, http.StatusMethodNotAllowed, "method_not_allowed")
		}
	})
}

func seedInTx(ctx context.Context, pool *pgxpool.Pool, userID, currency string) error {
	tx, err := pool.Begin(ctx)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback(ctx) }()
	if err := SeedDefaults(ctx, tx, userID, currency); err != nil {
		return err
	}
	return tx.Commit(ctx)
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}
