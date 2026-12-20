package sync

import (
	"encoding/json"
	"log/slog"
	"net/http"

	"github.com/KaloyanYosifov/auth/syncupload"
	"github.com/jackc/pgx/v5/pgxpool"

	"github.com/KaloyanYosifov/money-tracker/api/internal/schema"
)

// NewUploadHandler serves POST /api/sync/upload with the money registry. Wrap
// it in authverify.Verifier.RequireUser, because it reads the user from
// authverify.UserID.
// The whole batch runs in one transaction. A rejected op does not stop the
// batch. A server fault rolls back the batch and gives 503, so that the
// client sends the whole batch again.
func NewUploadHandler(pool *pgxpool.Pool, logger *slog.Logger) http.Handler {
	return syncupload.NewUploadHandler(pool, logger, Registry(), syncupload.HandlerConfig{
		MinSchemaVersion: schema.MinSupportedSchemaVersion,
		ValidateUpload:   moneyValidator{}.ValidateUpload,
	})
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, code string) {
	writeJSON(w, status, map[string]string{"error": code})
}
