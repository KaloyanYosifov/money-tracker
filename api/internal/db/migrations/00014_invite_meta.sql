-- +goose Up
ALTER TABLE invites ADD COLUMN meta jsonb NOT NULL DEFAULT '{}';
UPDATE invites SET meta = jsonb_build_object('currency', currency_code);
ALTER TABLE invites DROP COLUMN currency_code;

-- +goose Down
ALTER TABLE invites ADD COLUMN currency_code text;
-- A TOTP reset invite can have no currency in meta: use the user's settings.
UPDATE invites SET currency_code = COALESCE(meta ->> 'currency', (
    SELECT s.currency_code FROM user_settings s JOIN users u ON u.id = s.user_id
    WHERE u.email = invites.email));
-- The old schema cannot store an invite without a currency.
DELETE FROM invites WHERE currency_code IS NULL;
ALTER TABLE invites ALTER COLUMN currency_code SET NOT NULL;
ALTER TABLE invites DROP COLUMN meta;
