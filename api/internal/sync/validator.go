package sync

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	stdsync "sync"

	"github.com/KaloyanYosifov/money-tracker/api/internal/schema"
)

var schemaValidator = stdsync.OnceValues(schema.NewValidator)

// moneyValidator checks the data of an op against the JSON schemas of the
// money tables. It implements syncupload.Validator.
type moneyValidator struct{}

func (moneyValidator) ValidatePut(table string, data map[string]any) error {
	v, err := schemaValidator()
	if err != nil {
		return fmt.Errorf("schema validator: %w", err)
	}
	return v.ValidatePut(table, data)
}

func (moneyValidator) ValidatePatch(table string, data map[string]any) error {
	v, err := schemaValidator()
	if err != nil {
		return fmt.Errorf("schema validator: %w", err)
	}
	return v.ValidatePatch(table, data)
}

// ValidateUpload checks a whole upload body against upload.schema.json.
// Numbers stay json.Number, so that 1.0 and 1 stay different numbers.
func (moneyValidator) ValidateUpload(raw []byte) error {
	v, err := schemaValidator()
	if err != nil {
		return fmt.Errorf("schema validator: %w", err)
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var doc any
	if err := dec.Decode(&doc); err != nil {
		return err
	}
	if dec.More() {
		return errors.New("upload body has more than one JSON value")
	}
	return v.ValidateUpload(doc)
}
