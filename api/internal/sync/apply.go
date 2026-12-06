package sync

import (
	"context"

	"github.com/KaloyanYosifov/go-shares/syncupload"
	"github.com/jackc/pgx/v5"

	"github.com/KaloyanYosifov/money-tracker/api/internal/schema"
)

// Status is the outcome of one upload op.
type Status = syncupload.Status

const (
	// Applied means the op changed the database.
	Applied = syncupload.Applied
	// Ignored means the op targets a deleted record. The client drops it.
	Ignored = syncupload.Ignored
	// Rejected means the op can never succeed. Code and Message say why.
	Rejected = syncupload.Rejected
)

// Result is the outcome of ApplyOp. Code and Message are set only for Rejected.
type Result = syncupload.Result

// ApplyOp validates one upload op and applies it for userID inside tx with
// the money registry. The op runs in a savepoint: if the result is Rejected
// or the error is not nil, tx is still usable and the op left no changes. An
// error means a failure that is not the fault of the op (for example a lost
// connection).
func ApplyOp(ctx context.Context, tx pgx.Tx, userID string, op schema.UploadOp) (Result, error) {
	if _, err := Columns(string(op.Table)); err != nil {
		return Result{Status: Rejected, Code: "invalid_record", Message: err.Error()}, nil
	}
	return syncupload.ApplyOp(ctx, tx, Registry(), userID, syncupload.Op{
		Op:    string(op.Op),
		Table: string(op.Table),
		ID:    op.ID,
		Data:  map[string]any(op.Data),
	})
}
