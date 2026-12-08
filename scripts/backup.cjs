const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");

const ROOT = path.join(__dirname, "..");

const SOURCE_DB = path.join(ROOT, "data", "multipdf.db");

const SOURCE_PDFS = path.join(ROOT, "storage", "pdfs");

const SOURCE_THUMBNAILS = path.join(
  ROOT,
  "storage",
  "thumbnails"
);

const BACKUP_ROOT = path.join(ROOT, "backups");

function createTimestamp() {
  return new Date()
    .toISOString()
    .replace(/[:.]/g, "-");
}

async function main() {
  const timestamp = createTimestamp();

  const destination = path.join(
    BACKUP_ROOT,
    timestamp
  );

  fs.mkdirSync(destination, { recursive: true });

  console.log("Starting Pusthora backup...");

  // Back up SQLite using its online backup API.
  const db = new Database(SOURCE_DB);

  try {
    await db.backup(
      path.join(destination, "multipdf.db")
    );
  } finally {
    db.close();
  }

  console.log("Database backup completed.");

  // Back up original PDFs.
  fs.cpSync(
    SOURCE_PDFS,
    path.join(destination, "pdfs"),
    { recursive: true }
  );

  console.log("PDF backup completed.");

  // Back up thumbnails.
  fs.cpSync(
    SOURCE_THUMBNAILS,
    path.join(destination, "thumbnails"),
    { recursive: true }
  );

  console.log("Thumbnail backup completed.");

  // Remove backups older than 30 days.
  const retentionDays = 30;

  const cutoff =
    Date.now() - retentionDays * 24 * 60 * 60 * 1000;

  for (const entry of fs.readdirSync(BACKUP_ROOT)) {
    const fullPath = path.join(BACKUP_ROOT, entry);

    if (!fs.statSync(fullPath).isDirectory()) {
      continue;
    }

    if (fs.statSync(fullPath).mtimeMs < cutoff) {
      fs.rmSync(fullPath, {
        recursive: true,
        force: true
      });

      console.log(`Removed old backup: ${entry}`);
    }
  }

  console.log("--------------------------------");
  console.log("Pusthora backup completed.");
  console.log(`Location: ${destination}`);
  console.log("--------------------------------");
}

main().catch((error) => {
  console.error("BACKUP FAILED:", error);
  process.exitCode = 1;
});