ALTER TABLE "History" ADD COLUMN "sourceIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];

-- Backfill the sources retained in earlier lesson checkpoints and report citations.
UPDATE "History" h SET "sourceIds" = ARRAY(
  SELECT h."documentId"
  UNION
  SELECT doc->>'id' FROM jsonb_array_elements(h.data->'input'->'documents') doc WHERE doc ? 'id'
  UNION
  SELECT c->'evidence'->>'documentId' FROM jsonb_array_elements(h.data->'sections') s,
    jsonb_array_elements(s->'citations') c WHERE c->'evidence' ? 'documentId'
);
