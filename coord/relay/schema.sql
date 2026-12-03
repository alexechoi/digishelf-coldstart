CREATE TABLE IF NOT EXISTS bus_message (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    channel text NOT NULL,
    body text NOT NULL,
    tags text[] NOT NULL,
    title text NOT NULL,
    priority smallint NOT NULL
);
CREATE INDEX IF NOT EXISTS bus_message_time ON bus_message (created_at);
