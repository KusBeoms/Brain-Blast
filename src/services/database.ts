import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import fs from 'node:fs';

export function inTransaction<T>(db: DatabaseSync, work: () => T): T {
  if (db.isTransaction) return work();
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
}

export function openDatabase(filePath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const db = new DatabaseSync(filePath);
  db.exec('PRAGMA journal_mode = WAL');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(`
    CREATE TABLE IF NOT EXISTS exams (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, starts_at TEXT, archived INTEGER NOT NULL DEFAULT 0,
      pinned INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS datasets (
      dataset_id TEXT PRIMARY KEY, name TEXT NOT NULL, revision INTEGER NOT NULL,
      manifest_json TEXT NOT NULL, created_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS units (
      dataset_id TEXT NOT NULL REFERENCES datasets(dataset_id) ON DELETE CASCADE,
      unit_id TEXT NOT NULL, title TEXT NOT NULL, document_json TEXT NOT NULL,
      PRIMARY KEY(dataset_id, unit_id)
    );
    CREATE TABLE IF NOT EXISTS assets (
      dataset_id TEXT NOT NULL REFERENCES datasets(dataset_id) ON DELETE CASCADE,
      asset_path TEXT NOT NULL, mime_type TEXT NOT NULL, content BLOB NOT NULL,
      PRIMARY KEY(dataset_id, asset_path)
    );
    CREATE TABLE IF NOT EXISTS exam_subjects (
      exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      dataset_id TEXT NOT NULL REFERENCES datasets(dataset_id) ON DELETE CASCADE,
      attached_at TEXT NOT NULL, PRIMARY KEY(exam_id, dataset_id)
    );
    CREATE TABLE IF NOT EXISTS subject_options (
      exam_id TEXT NOT NULL, dataset_id TEXT NOT NULL, name TEXT NOT NULL, exam_notes TEXT NOT NULL,
      disabled_modes TEXT NOT NULL,
      PRIMARY KEY(exam_id,dataset_id),
      FOREIGN KEY(exam_id,dataset_id) REFERENCES exam_subjects(exam_id,dataset_id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS study_sessions (
      id TEXT PRIMARY KEY, exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      started_at TEXT NOT NULL, finished_at TEXT
    );
    CREATE TABLE IF NOT EXISTS answers (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      session_id TEXT NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
      dataset_id TEXT NOT NULL, question_id TEXT NOT NULL, answer_json TEXT NOT NULL,
      correct INTEGER, score REAL, max_score REAL NOT NULL, answered_at TEXT NOT NULL,
      UNIQUE(session_id, dataset_id, question_id)
    );
    CREATE TABLE IF NOT EXISTS study_items (
      session_id TEXT NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
      item_id TEXT NOT NULL, dataset_id TEXT NOT NULL, question_id TEXT NOT NULL,
      unit_id TEXT NOT NULL, revision INTEGER NOT NULL, item_json TEXT NOT NULL, draft_json TEXT,
      PRIMARY KEY(session_id, item_id)
    );
    CREATE TABLE IF NOT EXISTS study_timing (
      session_id TEXT PRIMARY KEY REFERENCES study_sessions(id) ON DELETE CASCADE,
      deadline INTEGER NOT NULL, reveal TEXT NOT NULL DEFAULT 'after_submit'
    );
    CREATE TABLE IF NOT EXISTS preferences (
      id INTEGER PRIMARY KEY CHECK(id=1), document_json TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS notifications (
      exam_id TEXT NOT NULL REFERENCES exams(id) ON DELETE CASCADE,
      starts_at TEXT NOT NULL, reminder_minutes INTEGER NOT NULL,
      PRIMARY KEY(exam_id, starts_at, reminder_minutes)
    );
    CREATE INDEX IF NOT EXISTS answers_question_time ON answers(question_id, answered_at DESC);
  `);
  if (!db.prepare('PRAGMA table_info(study_timing)').all().some(row=>row.name==='reveal')) {
    db.exec("ALTER TABLE study_timing ADD COLUMN reveal TEXT NOT NULL DEFAULT 'after_submit'");
  }
  if (!db.prepare('PRAGMA table_info(study_items)').all().some(row=>row.name==='draft_json')) {
    db.exec('ALTER TABLE study_items ADD COLUMN draft_json TEXT');
  }
  const answerTable = db.prepare("SELECT sql FROM sqlite_master WHERE name='answers'").get();
  if (/UNIQUE\s*\(session_id,\s*question_id\)/i.test(String(answerTable?.sql))) {
    inTransaction(db, () => db.exec(`
      ALTER TABLE answers RENAME TO old_answers;
      CREATE TABLE answers (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL REFERENCES study_sessions(id) ON DELETE CASCADE,
        dataset_id TEXT NOT NULL, question_id TEXT NOT NULL, answer_json TEXT NOT NULL,
        correct INTEGER, score REAL, max_score REAL NOT NULL, answered_at TEXT NOT NULL,
        UNIQUE(session_id, dataset_id, question_id)
      );
      INSERT INTO answers SELECT * FROM old_answers;
      DROP TABLE old_answers;
      CREATE INDEX answers_question_time ON answers(question_id, answered_at DESC);
    `));
  }
  return db;
}
