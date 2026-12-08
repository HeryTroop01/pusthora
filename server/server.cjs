// ==========================================
// IMPORTS AND ENVIRONMENT
// ==========================================

const dotenv = require("dotenv");
dotenv.config();

const express = require("express");
const session = require("express-session");

const Database = require("better-sqlite3");
const SQLiteSessionStore = require("./sqlite-session-store.cjs");
const bcrypt = require("bcryptjs");
const multer = require("multer");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

// ==========================================
// CONFIGURATION
// ==========================================

const app = express();

const PORT = process.env.PORT || 3000;
const ROOT = path.join(__dirname, "..");

const STORAGE = path.join(ROOT, "storage", "pdfs");
const THUMBNAILS = path.join(ROOT, "storage", "thumbnails");
const DATA = path.join(ROOT, "data");
const DIST = path.join(ROOT, "dist");

const PDF_SIGNATURE_SECRET = process.env.PDF_SIGNATURE_SECRET;

const PDF_SIGNATURE_EXPIRY = Math.max(
  5,
  Math.min(
    Number(process.env.PDF_SIGNATURE_EXPIRY) || 30,
    300
  )
);

if (!PDF_SIGNATURE_SECRET || PDF_SIGNATURE_SECRET.length < 32) {
  throw new Error(
    "PDF_SIGNATURE_SECRET must contain at least 32 characters in .env"
  );
}

if (!process.env.SESSION_SECRET || process.env.SESSION_SECRET.length < 32) {
  throw new Error(
    "SESSION_SECRET must contain at least 32 characters in .env"
  );
}

app.set("trust proxy", 1);

// ==========================================
// APPLICATION BASE PATH
// ==========================================

const APP_BASE_PATH = (
  process.env.APP_BASE_PATH || "/pusthora"
).replace(/\/+$/, "");

app.use((req, res, next) => {
  const prefix = APP_BASE_PATH;

  if (
    req.url === prefix ||
    req.url.startsWith(`${prefix}/`) ||
    req.url.startsWith(`${prefix}?`)
  ) {
    req.url = req.url.slice(prefix.length) || "/";

    if (req.url.startsWith("?")) {
      req.url = `/${req.url}`;
    }
  }

  next();
});

// Create required directories.
[STORAGE, THUMBNAILS, DATA].forEach((folder) => {
  fs.mkdirSync(folder, { recursive: true });
});

// ==========================================
// DATABASE
// ==========================================

const db = new Database(
  path.join(DATA, "multipdf.db")
);

db.pragma("foreign_keys = ON");
db.pragma("journal_mode = WAL");

db.exec(`
  CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY,
    username TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS documents (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    size INTEGER NOT NULL,
    sort_order INTEGER NOT NULL,
    scroll_position REAL DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    last_opened TEXT
  );

  CREATE TABLE IF NOT EXISTS workspaces (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT DEFAULT '',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    last_opened TEXT
  );

  CREATE TABLE IF NOT EXISTS workspace_documents (
    workspace_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,

    PRIMARY KEY (workspace_id, document_id),

    FOREIGN KEY (workspace_id)
      REFERENCES workspaces(id)
      ON DELETE CASCADE,

    FOREIGN KEY (document_id)
      REFERENCES documents(id)
      ON DELETE CASCADE
  );

  CREATE TABLE IF NOT EXISTS workspace_document_state (
    workspace_id TEXT NOT NULL,
    document_id TEXT NOT NULL,
    scroll_position REAL DEFAULT 0,
    last_opened TEXT,

    PRIMARY KEY (workspace_id, document_id),

    FOREIGN KEY (workspace_id, document_id)
      REFERENCES workspace_documents(workspace_id, document_id)
      ON DELETE CASCADE
  );
`);

// ==========================================
// DATABASE MIGRATIONS
// ==========================================

const documentColumns = db
  .prepare("PRAGMA table_info(documents)")
  .all();

if (!documentColumns.some((column) => column.name === "last_opened")) {
  db.exec(`
    ALTER TABLE documents
    ADD COLUMN last_opened TEXT
  `);
}

// ==========================================
// PDF SIGNATURE SYSTEM
// ==========================================

function createPDFSignature(userId, workspaceId, documentId) {
  const expiresAt =
    Math.floor(Date.now() / 1000) + PDF_SIGNATURE_EXPIRY;

  const payload = [
    userId,
    workspaceId || "library",
    documentId,
    expiresAt
  ].join(":");

  const signature = crypto
    .createHmac("sha256", PDF_SIGNATURE_SECRET)
    .update(payload)
    .digest("hex");

  return {
    expiresAt,
    signature
  };
}

function verifyPDFSignature(
  userId,
  workspaceId,
  documentId,
  expiresAt,
  signature
) {
  if (
    typeof signature !== "string" ||
    !/^[a-f0-9]{64}$/i.test(signature)
  ) {
    return false;
  }

  const expiry = Number(expiresAt);

  if (!Number.isSafeInteger(expiry)) {
    return false;
  }

  const now = Math.floor(Date.now() / 1000);

  if (expiry <= now) {
    return false;
  }

  // Reject signatures with expiry times beyond the configured lifetime.
  if (expiry > now + PDF_SIGNATURE_EXPIRY + 2) {
    return false;
  }

  const payload = [
    userId,
    workspaceId || "library",
    documentId,
    expiry
  ].join(":");

  const expectedSignature = crypto
    .createHmac("sha256", PDF_SIGNATURE_SECRET)
    .update(payload)
    .digest("hex");

  const expected = Buffer.from(expectedSignature, "hex");
  const received = Buffer.from(signature, "hex");

  return (
    expected.length === received.length &&
    crypto.timingSafeEqual(expected, received)
  );
}

// ==========================================
// INITIAL ADMINISTRATOR
// ==========================================

async function initializeAdmin() {
  const username = process.env.ADMIN_USERNAME;
  const password = process.env.ADMIN_PASSWORD;

  if (!username || !password) {
    throw new Error(
      "Set ADMIN_USERNAME and ADMIN_PASSWORD in .env"
    );
  }

  const existing = db.prepare(`
    SELECT id
    FROM users
    WHERE username = ?
  `).get(username);

  if (!existing) {
    const hash = await bcrypt.hash(password, 12);

    db.prepare(`
      INSERT INTO users (username, password_hash)
      VALUES (?, ?)
    `).run(username, hash);

    console.log("Initial administrator created.");
  }
}

// ==========================================
// SECURITY AND MIDDLEWARE
// ==========================================

app.use(
  helmet({
    contentSecurityPolicy: false
  })
);

app.use(express.json({
  limit: "5mb"
}));

app.use(
  session({
    store: new SQLiteStore({
      db: "sessions.sqlite",
      dir: DATA
    }),

    secret: process.env.SESSION_SECRET,

    resave: false,
    saveUninitialized: false,

    cookie: {
      httpOnly: true,
      secure: "auto",
      sameSite: "strict",
      maxAge: 7 * 24 * 60 * 60 * 1000
    }
  })
);

// ==========================================
// RATE LIMITING
// ==========================================

const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  standardHeaders: "draft-8",
  legacyHeaders: false
});

// ==========================================
// AUTHENTICATION MIDDLEWARE
// ==========================================

function requireLogin(req, res, next) {
  if (!req.session.user) {
    return res.status(401).json({
      error: "Authentication required."
    });
  }

  next();
}

// ==========================================
// AUTHENTICATION API
// ==========================================

// LOGIN

app.post(
  "/api/auth/login",
  loginLimiter,
  async (req, res) => {
    try {
      const { username, password } = req.body || {};

      if (
        typeof username !== "string" ||
        typeof password !== "string"
      ) {
        return res.status(400).json({
          error: "Invalid credentials."
        });
      }

      const user = db.prepare(`
        SELECT *
        FROM users
        WHERE username = ?
      `).get(username);

      if (
        !user ||
        !(await bcrypt.compare(password, user.password_hash))
      ) {
        return res.status(401).json({
          error: "Incorrect username or password."
        });
      }

      req.session.regenerate((error) => {
        if (error) {
          console.error("SESSION ERROR:", error);

          return res.status(500).json({
            error: "Could not create session."
          });
        }

        req.session.user = {
          id: user.id,
          username: user.username
        };

        res.json({
          success: true,
          username: user.username
        });
      });

    } catch (error) {
      console.error("LOGIN ERROR:", error);

      res.status(500).json({
        error: "Login failed."
      });
    }
  }
);

// CHECK LOGIN

app.get("/api/auth/me", (req, res) => {
  res.json({
    authenticated: Boolean(req.session.user),
    username: req.session.user?.username || null
  });
});

// LOGOUT

app.post(
  "/api/auth/logout",
  requireLogin,
  (req, res) => {
    req.session.destroy((error) => {
      if (error) {
        console.error("LOGOUT ERROR:", error);

        return res.status(500).json({
          error: "Could not log out."
        });
      }

      res.clearCookie("connect.sid");

      res.json({
        success: true
      });
    });
  }
);

// ==========================================
// PDF UPLOAD CONFIGURATION
// ==========================================

const upload = multer({
  storage: multer.diskStorage({
    destination: STORAGE,

    filename: (req, file, callback) => {
      callback(
        null,
        crypto.randomUUID() + ".pdf"
      );
    }
  }),

  limits: {
    fileSize: 200 * 1024 * 1024,
    files: 30
  },

  fileFilter: (req, file, callback) => {
    if (!/\.pdf$/i.test(file.originalname)) {
      return callback(
        new Error("Only PDF files are allowed.")
      );
    }

    callback(null, true);
  }
});

// ==========================================
// PDF UPLOAD API
// ==========================================

app.post(
  "/api/files/upload",
  requireLogin,
  upload.array("files", 30),
  (req, res) => {
    try {
      const insert = db.prepare(`
        INSERT INTO documents (
          id,
          name,
          stored_name,
          size,
          sort_order
        )
        VALUES (?, ?, ?, ?, ?)
      `);

      const currentCount = db.prepare(`
        SELECT COUNT(*) AS count
        FROM documents
      `).get().count;

      const addFiles = db.transaction((files) => {
        return files.map((file, index) => {
          const id = crypto.randomUUID();

          const name = path.basename(file.originalname);

          const sortOrder = currentCount + index;

          insert.run(
            id,
            name,
            file.filename,
            file.size,
            sortOrder
          );

          const metadata = db.prepare(`
            SELECT created_at
            FROM documents
            WHERE id = ?
          `).get(id);

          return {
            id,
            name,
            size: file.size,
            sortOrder,
            uploadedAt: metadata.created_at,
            lastOpenedAt: null
          };
        });
      });

      const files = addFiles(req.files || []);

      res.json({ files });

    } catch (error) {
      console.error("UPLOAD ERROR:", error);

      res.status(500).json({
        error: "Could not save uploaded PDFs."
      });
    }
  }
);

// ==========================================
// LIST ALL PDFS
// ==========================================

app.get(
  "/api/files",
  requireLogin,
  (req, res) => {
    try {
      const files = db.prepare(`
        SELECT
          id,
          name,
          size,
          sort_order AS sortOrder,
          scroll_position AS scrollPosition,
          created_at AS uploadedAt,
          last_opened AS lastOpenedAt
        FROM documents
        ORDER BY sort_order ASC
      `).all();

      res.json({ files });

    } catch (error) {
      console.error("LIST FILES ERROR:", error);

      res.status(500).json({
        error: "Could not load PDFs."
      });
    }
  }
);

// ==========================================
// DASHBOARD API
// ==========================================

app.get(
  "/api/dashboard",
  requireLogin,
  (req, res) => {
    try {
      const stats = db.prepare(`
        SELECT
          COUNT(*) AS documentCount,
          COALESCE(SUM(size), 0) AS storageUsed
        FROM documents
      `).get();

      const workspaceCount = db.prepare(`
        SELECT COUNT(*) AS count
        FROM workspaces
      `).get().count;

      const recentDocuments = db.prepare(`
        SELECT
          id,
          name,
          size,
          sort_order AS sortOrder,
          scroll_position AS scrollPosition,
          created_at AS uploadedAt,
          last_opened AS lastOpenedAt
        FROM documents
        WHERE last_opened IS NOT NULL
        ORDER BY last_opened DESC
        LIMIT 6
      `).all();

      const getWorkspaceNames = db.prepare(`
        SELECT
          w.id,
          w.name
        FROM workspace_documents wd
        JOIN workspaces w
          ON w.id = wd.workspace_id
        WHERE wd.document_id = ?
        ORDER BY w.name COLLATE NOCASE
      `);

      const recentWithWorkspaces = recentDocuments.map((doc) => ({
        ...doc,
        workspaces: getWorkspaceNames.all(doc.id)
      }));

      res.json({
        stats: {
          documentCount: stats.documentCount,
          storageUsed: stats.storageUsed,
          workspaceCount
        },
        recentDocuments: recentWithWorkspaces
      });

    } catch (error) {
      console.error("DASHBOARD ERROR:", error);

      res.status(500).json({
        error: "Could not load dashboard."
      });
    }
  }
);

// ==========================================
// THUMBNAIL API
// ==========================================

// GET THUMBNAIL

app.get(
  "/api/files/:id/thumbnail",
  requireLogin,
  (req, res) => {
    try {
      const document = db.prepare(`
        SELECT id
        FROM documents
        WHERE id = ?
      `).get(req.params.id);

      if (!document) {
        return res.sendStatus(404);
      }

      const thumbnailPath = path.join(
        THUMBNAILS,
        `${req.params.id}.png`
      );

      if (!fs.existsSync(thumbnailPath)) {
        return res.sendStatus(404);
      }

      res.setHeader("Content-Type", "image/png");
      res.setHeader("Cache-Control", "private, no-store");

      res.sendFile(thumbnailPath);

    } catch (error) {
      console.error("THUMBNAIL ERROR:", error);

      res.status(500).json({
        error: "Could not serve PDF thumbnail."
      });
    }
  }
);

// SAVE THUMBNAIL

app.post(
  "/api/files/:id/thumbnail",
  requireLogin,
  (req, res) => {
    try {
      const document = db.prepare(`
        SELECT id
        FROM documents
        WHERE id = ?
      `).get(req.params.id);

      if (!document) {
        return res.status(404).json({
          error: "PDF not found."
        });
      }

      const { image } = req.body || {};

      if (
        typeof image !== "string" ||
        !image.startsWith("data:image/png;base64,")
      ) {
        return res.status(400).json({
          error: "Invalid thumbnail image."
        });
      }

      const base64 = image.replace(
        /^data:image\/png;base64,/,
        ""
      );

      const buffer = Buffer.from(base64, "base64");

      if (
        buffer.length === 0 ||
        buffer.length > 3 * 1024 * 1024
      ) {
        return res.status(400).json({
          error: "Thumbnail size is invalid."
        });
      }

      // Verify PNG file signature.
      const pngHeader = Buffer.from([
        0x89, 0x50, 0x4E, 0x47,
        0x0D, 0x0A, 0x1A, 0x0A
      ]);

      if (
        buffer.length < 8 ||
        !buffer.subarray(0, 8).equals(pngHeader)
      ) {
        return res.status(400).json({
          error: "Invalid PNG file."
        });
      }

      const thumbnailPath = path.join(
        THUMBNAILS,
        `${req.params.id}.png`
      );

      fs.writeFileSync(thumbnailPath, buffer);

      res.json({
        success: true
      });

    } catch (error) {
      console.error("SAVE THUMBNAIL ERROR:", error);

      res.status(500).json({
        error: "Could not save thumbnail."
      });
    }
  }
);

// ==========================================
// RECORD PDF OPENED
// ==========================================

app.post(
  "/api/files/:id/open",
  requireLogin,
  (req, res) => {
    try {
      const result = db.prepare(`
        UPDATE documents
        SET last_opened = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(req.params.id);

      if (!result.changes) {
        return res.status(404).json({
          error: "PDF not found."
        });
      }

      res.json({
        success: true
      });

    } catch (error) {
      console.error("OPEN PDF ERROR:", error);

      res.status(500).json({
        error: "Could not update PDF."
      });
    }
  }
);

// ==========================================
// GENERATE LIBRARY PDF SIGNATURE
// ==========================================

app.post(
  "/api/files/:id/signature",
  requireLogin,
  (req, res) => {
    try {
      const document = db.prepare(`
        SELECT id
        FROM documents
        WHERE id = ?
      `).get(req.params.id);

      if (!document) {
        return res.status(404).json({
          error: "PDF not found."
        });
      }

      const token = createPDFSignature(
        req.session.user.id,
        null,
        document.id
      );

      res.setHeader("Cache-Control", "no-store");

      res.json(token);

    } catch (error) {
      console.error("SIGNATURE ERROR:", error);

      res.status(500).json({
        error: "Could not generate PDF signature."
      });
    }
  }
);

// ==========================================
// SERVE LIBRARY PDF CONTENT
// ==========================================

app.get(
  "/api/files/:id/content",
  requireLogin,
  (req, res) => {
    try {
      const document = db.prepare(`
        SELECT id, name, stored_name
        FROM documents
        WHERE id = ?
      `).get(req.params.id);

      if (!document) {
        return res.status(404).json({
          error: "PDF not found."
        });
      }

      // Validate signed access.
      const validSignature = verifyPDFSignature(
        req.session.user.id,
        null,
        document.id,
        req.query.expires,
        req.query.signature
      );

      if (!validSignature) {
        return res.status(403).json({
          error: "PDF access signature expired or invalid."
        });
      }

      const filePath = path.join(
        STORAGE,
        document.stored_name
      );

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({
          error: "PDF file not found."
        });
      }

      const safeName = document.name
        .replace(/[\\/:*?"<>|]/g, "_")
        .replace(/[\r\n]/g, "");

      res.setHeader("Content-Type", "application/pdf");

      res.setHeader(
        "Content-Disposition",
        `inline; filename="${safeName}"`
      );

      res.setHeader("X-Content-Type-Options", "nosniff");

      res.setHeader(
        "Cache-Control",
        "private, no-store, no-cache, must-revalidate"
      );

      res.sendFile(filePath);

    } catch (error) {
      console.error("SERVE PDF ERROR:", error);

      res.status(500).json({
        error: "Could not serve PDF."
      });
    }
  }
);

// ==========================================
// DELETE PDF
// ==========================================

app.delete(
  "/api/files/:id",
  requireLogin,
  (req, res) => {
    try {
      const file = db.prepare(`
        SELECT stored_name
        FROM documents
        WHERE id = ?
      `).get(req.params.id);

      if (!file) {
        return res.status(404).json({
          error: "PDF not found."
        });
      }

      const filePath = path.join(
        STORAGE,
        file.stored_name
      );

      if (fs.existsSync(filePath)) {
        fs.unlinkSync(filePath);
      }

      const thumbnailPath = path.join(
        THUMBNAILS,
        `${req.params.id}.png`
      );

      if (fs.existsSync(thumbnailPath)) {
        fs.unlinkSync(thumbnailPath);
      }

      db.prepare(`
        DELETE FROM documents
        WHERE id = ?
      `).run(req.params.id);

      res.json({
        success: true
      });

    } catch (error) {
      console.error("DELETE PDF ERROR:", error);

      res.status(500).json({
        error: "Could not delete PDF."
      });
    }
  }
);

// ==========================================
// REORDER GLOBAL LIBRARY
// ==========================================

app.put(
  "/api/files/reorder",
  requireLogin,
  (req, res) => {
    try {
      const { ids } = req.body || {};

      if (
        !Array.isArray(ids) ||
        ids.length > 10000 ||
        !ids.every((id) => typeof id === "string")
      ) {
        return res.status(400).json({
          error: "Invalid ordering."
        });
      }

      const existing = db.prepare(`
        SELECT id
        FROM documents
      `).all().map((item) => item.id);

      if (
        existing.length !== ids.length ||
        new Set(ids).size !== ids.length ||
        !ids.every((id) => existing.includes(id))
      ) {
        return res.status(400).json({
          error: "Invalid document list."
        });
      }

      const update = db.prepare(`
        UPDATE documents
        SET sort_order = ?
        WHERE id = ?
      `);

      const reorder = db.transaction(() => {
        ids.forEach((id, index) => {
          update.run(index, id);
        });
      });

      reorder();

      res.json({
        success: true
      });

    } catch (error) {
      console.error("GLOBAL REORDER ERROR:", error);

      res.status(500).json({
        error: "Could not reorder documents."
      });
    }
  }
);

// ==========================================
// SAVE GLOBAL READING POSITION
// ==========================================

app.put(
  "/api/files/:id/position",
  requireLogin,
  (req, res) => {
    try {
      const position = Number(
        req.body?.scrollPosition ?? req.body?.position
      );

      if (
        !Number.isFinite(position) ||
        position < 0
      ) {
        return res.status(400).json({
          error: "Invalid position."
        });
      }

      const result = db.prepare(`
        UPDATE documents
        SET scroll_position = ?
        WHERE id = ?
      `).run(position, req.params.id);

      if (!result.changes) {
        return res.status(404).json({
          error: "PDF not found."
        });
      }

      res.json({
        success: true
      });

    } catch (error) {
      console.error("SAVE POSITION ERROR:", error);

      res.status(500).json({
        error: "Could not save reading position."
      });
    }
  }
);

// ==========================================
// WORKSPACE API
// ==========================================

// LIST WORKSPACES

app.get(
  "/api/workspaces",
  requireLogin,
  (req, res) => {
    try {
      const workspaces = db.prepare(`
        SELECT
          w.id,
          w.name,
          w.description,
          w.created_at AS createdAt,
          w.last_opened AS lastOpenedAt,
          COUNT(wd.document_id) AS documentCount
        FROM workspaces w
        LEFT JOIN workspace_documents wd
          ON wd.workspace_id = w.id
        GROUP BY w.id
        ORDER BY
          w.last_opened IS NULL,
          w.last_opened DESC,
          w.created_at DESC
      `).all();

      res.json(workspaces);

    } catch (error) {
      console.error("LIST WORKSPACES ERROR:", error);

      res.status(500).json({
        error: "Could not load workspaces."
      });
    }
  }
);

// CREATE WORKSPACE

app.post(
  "/api/workspaces",
  requireLogin,
  (req, res) => {
    try {
      const {
        name,
        description = ""
      } = req.body || {};

      if (
        typeof name !== "string" ||
        !name.trim() ||
        name.trim().length > 100
      ) {
        return res.status(400).json({
          error: "Workspace name must contain 1-100 characters."
        });
      }

      if (
        typeof description !== "string" ||
        description.length > 500
      ) {
        return res.status(400).json({
          error: "Description must be 500 characters or fewer."
        });
      }

      const id = crypto.randomUUID();

      db.prepare(`
        INSERT INTO workspaces (
          id,
          name,
          description
        )
        VALUES (?, ?, ?)
      `).run(
        id,
        name.trim(),
        description.trim()
      );

      res.status(201).json({
        id,
        name: name.trim(),
        description: description.trim(),
        documentCount: 0
      });

    } catch (error) {
      console.error("CREATE WORKSPACE ERROR:", error);

      res.status(500).json({
        error: "Could not create workspace."
      });
    }
  }
);

// GET WORKSPACE DETAILS

app.get(
  "/api/workspaces/:id",
  requireLogin,
  (req, res) => {
    try {
      const workspace = db.prepare(`
        SELECT
          id,
          name,
          description,
          created_at AS createdAt,
          last_opened AS lastOpenedAt
        FROM workspaces
        WHERE id = ?
      `).get(req.params.id);

      if (!workspace) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      res.json(workspace);

    } catch (error) {
      console.error("WORKSPACE DETAILS ERROR:", error);

      res.status(500).json({
        error: "Could not load workspace."
      });
    }
  }
);

// UPDATE WORKSPACE

app.patch(
  "/api/workspaces/:id",
  requireLogin,
  (req, res) => {
    try {
      const { name, description } = req.body || {};

      const workspace = db.prepare(`
        SELECT id
        FROM workspaces
        WHERE id = ?
      `).get(req.params.id);

      if (!workspace) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      if (
        name === undefined &&
        description === undefined
      ) {
        return res.status(400).json({
          error: "Nothing to update."
        });
      }

      if (
        name !== undefined &&
        (
          typeof name !== "string" ||
          !name.trim() ||
          name.trim().length > 100
        )
      ) {
        return res.status(400).json({
          error: "Invalid workspace name."
        });
      }

      if (
        description !== undefined &&
        (
          typeof description !== "string" ||
          description.length > 500
        )
      ) {
        return res.status(400).json({
          error: "Invalid workspace description."
        });
      }

      if (name !== undefined) {
        db.prepare(`
          UPDATE workspaces
          SET name = ?
          WHERE id = ?
        `).run(name.trim(), req.params.id);
      }

      if (description !== undefined) {
        db.prepare(`
          UPDATE workspaces
          SET description = ?
          WHERE id = ?
        `).run(description.trim(), req.params.id);
      }

      res.json({
        success: true
      });

    } catch (error) {
      console.error("UPDATE WORKSPACE ERROR:", error);

      res.status(500).json({
        error: "Could not update workspace."
      });
    }
  }
);

// DELETE WORKSPACE

app.delete(
  "/api/workspaces/:id",
  requireLogin,
  (req, res) => {
    try {
      const result = db.prepare(`
        DELETE FROM workspaces
        WHERE id = ?
      `).run(req.params.id);

      if (!result.changes) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      res.json({
        success: true
      });

    } catch (error) {
      console.error("DELETE WORKSPACE ERROR:", error);

      res.status(500).json({
        error: "Could not delete workspace."
      });
    }
  }
);

// ==========================================
// GET PDFs INSIDE WORKSPACE
// ==========================================

app.get(
  "/api/workspaces/:id/documents",
  requireLogin,
  (req, res) => {
    try {
      const workspace = db.prepare(`
        SELECT id
        FROM workspaces
        WHERE id = ?
      `).get(req.params.id);

      if (!workspace) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      const documents = db.prepare(`
        SELECT
          d.id,
          d.name,
          d.size,
          wd.sort_order AS sortOrder,
          COALESCE(wds.scroll_position, 0) AS scrollPosition,
          d.created_at AS uploadedAt,
          d.last_opened AS lastOpenedAt
        FROM documents d
        INNER JOIN workspace_documents wd
          ON wd.document_id = d.id
        LEFT JOIN workspace_document_state wds
          ON wds.workspace_id = wd.workspace_id
          AND wds.document_id = wd.document_id
        WHERE wd.workspace_id = ?
        ORDER BY
          wd.sort_order ASC,
          d.name COLLATE NOCASE ASC
      `).all(req.params.id);

      res.json(documents);

    } catch (error) {
      console.error("GET WORKSPACE DOCUMENTS ERROR:", error);

      res.status(500).json({
        error: "Could not load workspace documents."
      });
    }
  }
);

// ==========================================
// ADD EXISTING PDFs TO WORKSPACE
// ==========================================

app.post(
  "/api/workspaces/:id/documents",
  requireLogin,
  (req, res) => {
    try {
      const workspaceId = req.params.id;
      const { documentIds } = req.body || {};

      if (
        !Array.isArray(documentIds) ||
        documentIds.length > 1000 ||
        !documentIds.every((id) => typeof id === "string")
      ) {
        return res.status(400).json({
          error: "Invalid document list."
        });
      }

      const workspace = db.prepare(`
        SELECT id
        FROM workspaces
        WHERE id = ?
      `).get(workspaceId);

      if (!workspace) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      const uniqueIds = [...new Set(documentIds)];

      const findDocument = db.prepare(`
        SELECT id
        FROM documents
        WHERE id = ?
      `);

      for (const id of uniqueIds) {
        if (!findDocument.get(id)) {
          return res.status(400).json({
            error: "One or more PDFs do not exist."
          });
        }
      }

      const getNextOrder = db.prepare(`
        SELECT
          COALESCE(MAX(sort_order), -1) + 1 AS nextOrder
        FROM workspace_documents
        WHERE workspace_id = ?
      `);

      const insertDocument = db.prepare(`
        INSERT OR IGNORE INTO workspace_documents (
          workspace_id,
          document_id,
          sort_order
        )
        VALUES (?, ?, ?)
      `);

      const addDocuments = db.transaction(() => {
        let order = getNextOrder.get(workspaceId).nextOrder;

        for (const id of uniqueIds) {
          const result = insertDocument.run(
            workspaceId,
            id,
            order
          );

          if (result.changes) {
            order++;
          }
        }
      });

      addDocuments();

      res.json({
        success: true
      });

    } catch (error) {
      console.error("ADD WORKSPACE DOCUMENTS ERROR:", error);

      res.status(500).json({
        error: "Could not add PDFs to workspace."
      });
    }
  }
);

// ==========================================
// REMOVE PDF FROM WORKSPACE
// ==========================================

app.delete(
  "/api/workspaces/:id/documents/:docId",
  requireLogin,
  (req, res) => {
    try {
      const result = db.prepare(`
        DELETE FROM workspace_documents
        WHERE workspace_id = ?
          AND document_id = ?
      `).run(
        req.params.id,
        req.params.docId
      );

      if (!result.changes) {
        return res.status(404).json({
          error: "PDF not found in workspace."
        });
      }

      // Original PDF remains in storage.

      res.json({
        success: true
      });

    } catch (error) {
      console.error("REMOVE WORKSPACE DOCUMENT ERROR:", error);

      res.status(500).json({
        error: "Could not remove PDF from workspace."
      });
    }
  }
);

// ==========================================
// REORDER WORKSPACE PDFs
// ==========================================

app.put(
  "/api/workspaces/:id/documents/reorder",
  requireLogin,
  (req, res) => {
    try {
      const workspaceId = req.params.id;
      const { ids } = req.body || {};

      if (
        !Array.isArray(ids) ||
        !ids.every((id) => typeof id === "string") ||
        new Set(ids).size !== ids.length
      ) {
        return res.status(400).json({
          error: "Invalid document ordering."
        });
      }

      const workspace = db.prepare(`
        SELECT id
        FROM workspaces
        WHERE id = ?
      `).get(workspaceId);

      if (!workspace) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      const existing = db.prepare(`
        SELECT document_id
        FROM workspace_documents
        WHERE workspace_id = ?
      `).all(workspaceId).map((row) => row.document_id);

      if (
        ids.length !== existing.length ||
        !ids.every((id) => existing.includes(id))
      ) {
        return res.status(400).json({
          error: "IDs must match all PDFs in this workspace."
        });
      }

      const update = db.prepare(`
        UPDATE workspace_documents
        SET sort_order = ?
        WHERE workspace_id = ?
          AND document_id = ?
      `);

      const reorder = db.transaction(() => {
        ids.forEach((id, index) => {
          update.run(index, workspaceId, id);
        });
      });

      reorder();

      res.json({
        success: true
      });

    } catch (error) {
      console.error("WORKSPACE REORDER ERROR:", error);

      res.status(500).json({
        error: "Could not reorder workspace PDFs."
      });
    }
  }
);

// ==========================================
// SAVE WORKSPACE READING POSITION
// ==========================================

app.put(
  "/api/workspaces/:id/documents/:docId/state",
  requireLogin,
  (req, res) => {
    try {
      const position = Number(
        req.body?.scrollPosition ?? req.body?.position
      );

      if (
        !Number.isFinite(position) ||
        position < 0
      ) {
        return res.status(400).json({
          error: "Invalid scroll position."
        });
      }

      const association = db.prepare(`
        SELECT 1
        FROM workspace_documents
        WHERE workspace_id = ?
          AND document_id = ?
      `).get(
        req.params.id,
        req.params.docId
      );

      if (!association) {
        return res.status(404).json({
          error: "PDF not found in workspace."
        });
      }

      db.prepare(`
        INSERT INTO workspace_document_state (
          workspace_id,
          document_id,
          scroll_position,
          last_opened
        )
        VALUES (?, ?, ?, CURRENT_TIMESTAMP)

        ON CONFLICT(workspace_id, document_id)
        DO UPDATE SET
          scroll_position = excluded.scroll_position,
          last_opened = CURRENT_TIMESTAMP
      `).run(
        req.params.id,
        req.params.docId,
        position
      );

      res.json({
        success: true
      });

    } catch (error) {
      console.error("WORKSPACE STATE ERROR:", error);

      res.status(500).json({
        error: "Could not save workspace reading state."
      });
    }
  }
);

// ==========================================
// MARK WORKSPACE AS OPENED
// ==========================================

app.post(
  "/api/workspaces/:id/open",
  requireLogin,
  (req, res) => {
    try {
      const result = db.prepare(`
        UPDATE workspaces
        SET last_opened = CURRENT_TIMESTAMP
        WHERE id = ?
      `).run(req.params.id);

      if (!result.changes) {
        return res.status(404).json({
          error: "Workspace not found."
        });
      }

      res.json({
        success: true
      });

    } catch (error) {
      console.error("WORKSPACE OPEN ERROR:", error);

      res.status(500).json({
        error: "Could not update workspace."
      });
    }
  }
);

// ==========================================
// GENERATE WORKSPACE PDF SIGNATURE
// ==========================================

app.post(
  "/api/workspaces/:id/documents/:docId/signature",
  requireLogin,
  (req, res) => {
    try {
      const membership = db.prepare(`
        SELECT document_id
        FROM workspace_documents
        WHERE workspace_id = ?
          AND document_id = ?
      `).get(
        req.params.id,
        req.params.docId
      );

      if (!membership) {
        return res.status(404).json({
          error: "PDF not found in this workspace."
        });
      }

      const token = createPDFSignature(
        req.session.user.id,
        req.params.id,
        req.params.docId
      );

      res.setHeader("Cache-Control", "no-store");

      res.json(token);

    } catch (error) {
      console.error("WORKSPACE SIGNATURE ERROR:", error);

      res.status(500).json({
        error: "Could not generate PDF signature."
      });
    }
  }
);

// ==========================================
// SERVE WORKSPACE PDF CONTENT
// ==========================================

app.get(
  "/api/workspaces/:id/documents/:docId/content",
  requireLogin,
  (req, res) => {
    try {
      const { id: workspaceId, docId } = req.params;

      // Verify PDF belongs to this workspace.
      const document = db.prepare(`
        SELECT
          d.id,
          d.name,
          d.stored_name
        FROM documents d
        INNER JOIN workspace_documents wd
          ON wd.document_id = d.id
        WHERE wd.workspace_id = ?
          AND d.id = ?
      `).get(workspaceId, docId);

      if (!document) {
        return res.status(404).json({
          error: "PDF not found in this workspace."
        });
      }

      // Validate signed access.
      const validSignature = verifyPDFSignature(
        req.session.user.id,
        workspaceId,
        docId,
        req.query.expires,
        req.query.signature
      );

      if (!validSignature) {
        return res.status(403).json({
          error: "PDF access signature expired or invalid."
        });
      }

      const filePath = path.join(
        STORAGE,
        document.stored_name
      );

      if (!fs.existsSync(filePath)) {
        return res.status(404).json({
          error: "PDF file not found."
        });
      }

      const safeName = document.name
        .replace(/[\\/:*?"<>|]/g, "_")
        .replace(/[\r\n]/g, "");

      res.setHeader("Content-Type", "application/pdf");

      res.setHeader(
        "Content-Disposition",
        `inline; filename="${safeName}"`
      );

      res.setHeader("X-Content-Type-Options", "nosniff");

      res.setHeader(
        "Cache-Control",
        "private, no-store, no-cache, must-revalidate"
      );

      res.sendFile(filePath);

    } catch (error) {
      console.error("WORKSPACE PDF ERROR:", error);

      res.status(500).json({
        error: "Could not serve workspace PDF."
      });
    }
  }
);

// ==========================================
// MULTER / API ERROR HANDLER
// ==========================================

app.use((error, req, res, next) => {
  console.error("SERVER ERROR:", error);

  if (res.headersSent) {
    return next(error);
  }

  if (error instanceof multer.MulterError) {
    return res.status(400).json({
      error: error.message
    });
  }

  res.status(400).json({
    error: error.message || "Request failed."
  });
});

// ==========================================
// SERVE REACT FRONTEND
// ==========================================

app.use(express.static(DIST));

app.get("/{*splat}", (req, res) => {
  res.sendFile(
    path.join(DIST, "index.html")
  );
});

// ==========================================
// START SERVER
// ==========================================

initializeAdmin()
  .then(() => {
    app.listen(PORT, "0.0.0.0", () => {
      console.log("--------------------------------");
      console.log("MultiPDF server is running.");
      console.log(`Port: ${PORT}`);
      console.log(`PDF storage: ${STORAGE}`);
      console.log(`Database: ${path.join(DATA, "multipdf.db")}`);
      console.log(`PDF signature expiry: ${PDF_SIGNATURE_EXPIRY} seconds`);
      console.log("--------------------------------");
    });
  })
  .catch((error) => {
    console.error("SERVER STARTUP ERROR:", error);
    process.exit(1);
  });
