-- +goose Up
-- Server-only alert state: one row for each rule and subject that alerted.
CREATE TABLE rule_alerts (
    user_id    uuid NOT NULL,
    rule_id    uuid NOT NULL,
    subject    text NOT NULL,
    alerted_at timestamptz NOT NULL,
    cleared_at timestamptz,
    PRIMARY KEY (rule_id, subject),
    FOREIGN KEY (user_id, rule_id) REFERENCES portfolio_rules (user_id, id) ON DELETE CASCADE
);

-- +goose Down
DROP TABLE rule_alerts;
