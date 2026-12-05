-- +goose Up
-- attempts and next_attempt_at are server-only retry state for the advisor
-- worker. They are not in advisor_run.schema.json, so they do not upload.
CREATE TABLE advisor_runs (
    id              uuid PRIMARY KEY,
    user_id         uuid NOT NULL,
    status          text NOT NULL CHECK (status IN ('pending', 'done', 'failed')),
    error           text,
    cards_written   int,
    finished_at     timestamptz,
    attempts        int NOT NULL DEFAULT 0,
    next_attempt_at timestamptz,
    created_at      timestamptz NOT NULL DEFAULT now(),
    updated_at      timestamptz NOT NULL DEFAULT now(),
    UNIQUE (user_id, id)
);

-- One pending run for each user.
CREATE UNIQUE INDEX advisor_runs_one_pending_idx ON advisor_runs (user_id) WHERE status = 'pending';

ALTER TABLE insights DROP CONSTRAINT insights_kind_check;
ALTER TABLE insights ADD CONSTRAINT insights_kind_check
    CHECK (kind IN ('tip', 'budget', 'recurring_rule', 'trade', 'target_change', 'rule_change'));
ALTER TABLE insights DROP CONSTRAINT insights_source_check;
ALTER TABLE insights ADD CONSTRAINT insights_source_check
    CHECK (source IN ('spending', 'portfolio', 'advisor'));
ALTER TABLE insight_memory DROP CONSTRAINT insight_memory_source_check;
ALTER TABLE insight_memory ADD CONSTRAINT insight_memory_source_check
    CHECK (source IN ('spending', 'portfolio', 'advisor'));

ALTER PUBLICATION powersync ADD TABLE advisor_runs;

GRANT SELECT ON advisor_runs TO powersync_repl;

-- +goose Down
WITH d AS (
    DELETE FROM insights
    WHERE source = 'advisor' OR kind IN ('trade', 'target_change', 'rule_change')
    RETURNING id, user_id
)
INSERT INTO deleted_records (table_name, id, user_id)
SELECT 'insights', id, user_id FROM d
ON CONFLICT (table_name, id) DO NOTHING;
DELETE FROM insight_memory WHERE source = 'advisor';

ALTER TABLE insight_memory DROP CONSTRAINT insight_memory_source_check;
ALTER TABLE insight_memory ADD CONSTRAINT insight_memory_source_check
    CHECK (source IN ('spending', 'portfolio'));
ALTER TABLE insights DROP CONSTRAINT insights_source_check;
ALTER TABLE insights ADD CONSTRAINT insights_source_check
    CHECK (source IN ('spending', 'portfolio'));
ALTER TABLE insights DROP CONSTRAINT insights_kind_check;
ALTER TABLE insights ADD CONSTRAINT insights_kind_check
    CHECK (kind IN ('tip', 'budget', 'recurring_rule'));

DROP TABLE advisor_runs;
