ALTER TABLE "Document" ADD COLUMN "indexedHash" TEXT;

CREATE TABLE "KnowledgeChunk" (
    "userId" UUID NOT NULL,
    "documentId" TEXT NOT NULL,
    "id" TEXT NOT NULL,
    "heading" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "start" INTEGER NOT NULL,
    "end" INTEGER NOT NULL,
    "lineStart" INTEGER NOT NULL,
    "lineEnd" INTEGER NOT NULL,
    "page" INTEGER,
    "pageOffset" INTEGER,
    "sparse" JSONB NOT NULL,
    "encoder" TEXT,
    "embedding" REAL[] NOT NULL DEFAULT ARRAY[]::REAL[],
    CONSTRAINT "KnowledgeChunk_pkey" PRIMARY KEY ("userId", "id"),
    CONSTRAINT "KnowledgeChunk_userId_documentId_fkey" FOREIGN KEY ("userId", "documentId")
        REFERENCES "Document"("userId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
CREATE INDEX "KnowledgeChunk_userId_documentId_start_idx" ON "KnowledgeChunk"("userId", "documentId", "start");
