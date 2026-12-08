const session = require("express-session");

class SQLiteSessionStore extends session.Store {
  constructor(db) {
    super();

    this.db = db;

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS express_sessions (
        sid TEXT PRIMARY KEY,
        sess TEXT NOT NULL,
        expired INTEGER NOT NULL
      );

      CREATE INDEX IF NOT EXISTS idx_express_sessions_expired
      ON express_sessions(expired);
    `);

    this.db.prepare(
      "DELETE FROM express_sessions WHERE expired <= ?"
    ).run(Date.now());

    this.insertStatement = this.db.prepare(`
      INSERT INTO express_sessions (sid, sess, expired)
      VALUES (?, ?, ?)
      ON CONFLICT(sid) DO UPDATE SET
        sess = excluded.sess,
        expired = excluded.expired
    `);

    this.getStatement = this.db.prepare(`
      SELECT sess, expired
      FROM express_sessions
      WHERE sid = ?
    `);

    this.deleteStatement = this.db.prepare(`
      DELETE FROM express_sessions WHERE sid = ?
    `);

    this.touchStatement = this.db.prepare(`
      UPDATE express_sessions
      SET expired = ?
      WHERE sid = ?
    `);
  }

  getExpiry(sess) {
    const cookie = sess.cookie || {};

    if (cookie.expires) {
      const expiry = new Date(cookie.expires).getTime();

      if (Number.isFinite(expiry)) {
        return expiry;
      }
    }

    const maxAge = Number(cookie.originalMaxAge ?? cookie.maxAge);

    return Date.now() + (
      Number.isFinite(maxAge) && maxAge > 0
        ? maxAge
        : 24 * 60 * 60 * 1000
    );
  }

  get(sid, callback) {
    try {
      const row = this.getStatement.get(sid);

      if (!row) {
        return callback(null, null);
      }

      if (row.expired <= Date.now()) {
        this.deleteStatement.run(sid);
        return callback(null, null);
      }

      callback(null, JSON.parse(row.sess));
    } catch (error) {
      callback(error);
    }
  }

  set(sid, sess, callback) {
    try {
      this.insertStatement.run(
        sid,
        JSON.stringify(sess),
        this.getExpiry(sess)
      );

      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  touch(sid, sess, callback) {
    try {
      this.touchStatement.run(this.getExpiry(sess), sid);

      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  destroy(sid, callback) {
    try {
      this.deleteStatement.run(sid);

      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  clear(callback) {
    try {
      this.db.prepare("DELETE FROM express_sessions").run();

      if (callback) callback(null);
    } catch (error) {
      if (callback) callback(error);
    }
  }

  length(callback) {
    try {
      const result = this.db.prepare(`
        SELECT COUNT(*) AS count
        FROM express_sessions
        WHERE expired > ?
      `).get(Date.now());

      callback(null, result.count);
    } catch (error) {
      callback(error);
    }
  }
}

module.exports = SQLiteSessionStore;
