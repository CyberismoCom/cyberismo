-- The FTS5 table, which drizzle-kit cannot express. An ordinary table, not
-- contentless: it keeps its own copy of the words, so deleting a row removes
-- them exactly and bm25() stays right on every SQLite version.
CREATE VIRTUAL TABLE `fts` USING fts5(
  key, title, content, fields, links, rendered, raw,
  detail = full, prefix = '2 3',
  tokenize = "unicode61 remove_diacritics 0 tokenchars '_'"
);
--> statement-breakpoint
-- A docs row deleted by a cascade (a pruned project) takes its words along.
CREATE TRIGGER `docs_fts_delete` AFTER DELETE ON `docs` BEGIN
  DELETE FROM `fts` WHERE rowid = old.id;
END;
