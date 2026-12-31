CREATE TABLE IF NOT EXISTS setup_claim (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  secret_hash TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  redeemed_at TEXT
);
