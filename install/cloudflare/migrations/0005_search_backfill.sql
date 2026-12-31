-- Rebuild the external-content FTS index. COUNT(*) / EXISTS on documents_fts
-- reads the documents table, so the original backfill skipped existing rows.
INSERT INTO documents_fts(documents_fts) VALUES('rebuild');
