-- +goose Up
ALTER TABLE user_settings ADD COLUMN alert_topic text;

CREATE TABLE portfolio_groups (
    id                uuid PRIMARY KEY,
    user_id           uuid NOT NULL,
    name              text NOT NULL,
    target_pct        text NOT NULL,
    band_pct          text NOT NULL,
    buy_instrument_id uuid,
    sort              int NOT NULL DEFAULT 0,
    created_at        timestamptz NOT NULL DEFAULT now(),
    updated_at        timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id),
    FOREIGN KEY (user_id, buy_instrument_id) REFERENCES user_instruments (user_id, instrument_id)
);

-- One group for each asset.
CREATE TABLE portfolio_group_members (
    id            uuid PRIMARY KEY,
    user_id       uuid NOT NULL,
    instrument_id uuid NOT NULL,
    group_id      uuid NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, instrument_id),
    FOREIGN KEY (user_id, instrument_id) REFERENCES user_instruments (user_id, instrument_id),
    FOREIGN KEY (user_id, group_id) REFERENCES portfolio_groups (user_id, id) ON DELETE CASCADE
);

CREATE TABLE portfolio_rules (
    id            uuid PRIMARY KEY,
    user_id       uuid NOT NULL,
    kind          text NOT NULL CHECK (kind IN ('max_position_pct', 'max_group_pct', 'max_trade_pct', 'stop_loss_pct')),
    group_id      uuid,
    threshold_pct text NOT NULL,
    enabled       boolean NOT NULL,
    created_at    timestamptz NOT NULL DEFAULT now(),
    updated_at    timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id),
    FOREIGN KEY (user_id, group_id) REFERENCES portfolio_groups (user_id, id) ON DELETE CASCADE,
    CHECK (kind <> 'max_group_pct' OR group_id IS NOT NULL)
);

ALTER PUBLICATION powersync ADD TABLE portfolio_groups, portfolio_group_members, portfolio_rules;

GRANT SELECT ON portfolio_groups, portfolio_group_members, portfolio_rules TO powersync_repl;

-- +goose Down
DROP TABLE portfolio_rules;
DROP TABLE portfolio_group_members;
DROP TABLE portfolio_groups;
ALTER TABLE user_settings DROP COLUMN alert_topic;
