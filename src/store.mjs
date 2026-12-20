import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

const NOTE_LIMIT = 4000
const OUTPUT_LIMIT = 16000
const noteFields = 'id, text, created_at AS createdAt'
const jobFields = `id, note_id AS noteId, status, created_at AS createdAt,
  updated_at AS updatedAt, exit_code AS exitCode, output`

function storeError(statusCode, message) {
  return Object.assign(new Error(message), { statusCode })
}

function requireId(id) {
  if (typeof id !== 'string' || !id.trim()) {
    throw storeError(400, 'An ID is required.')
  }
}

export const STORE_SCHEMA_VERSION = 1

export function openStore(filename) {
  const db = new DatabaseSync(filename, { timeout: 10_000 })

  try {
    const currentVersion = db.prepare('PRAGMA user_version').get()?.user_version ?? 0
    if (currentVersion > STORE_SCHEMA_VERSION) {
      throw storeError(500, `Unsupported workspace.db schema version ${currentVersion} (max supported: ${STORE_SCHEMA_VERSION}).`)
    }
    db.exec(`
      PRAGMA journal_mode = WAL;
      CREATE TABLE IF NOT EXISTS notes (
        id TEXT PRIMARY KEY NOT NULL,
        text TEXT NOT NULL,
        created_at TEXT NOT NULL
      ) STRICT;
      CREATE TABLE IF NOT EXISTS jobs (
        id TEXT PRIMARY KEY NOT NULL,
        note_id TEXT NOT NULL REFERENCES notes(id),
        status TEXT NOT NULL CHECK (status IN ('queued', 'running', 'verified', 'failed', 'interrupted')),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        exit_code INTEGER,
        output TEXT NOT NULL DEFAULT ''
      ) STRICT;
      PRAGMA user_version = ${STORE_SCHEMA_VERSION};
    `)

    const listNotes = db.prepare(`SELECT ${noteFields} FROM notes ORDER BY created_at, rowid`)
    const listJobs = db.prepare(`SELECT ${jobFields} FROM jobs ORDER BY created_at, rowid`)
    const insertNote = db.prepare(`
      INSERT INTO notes (id, text, created_at) VALUES (?, ?, ?)
      RETURNING ${noteFields}
    `)
    const insertJob = db.prepare(`
      INSERT INTO jobs (id, note_id, status, created_at, updated_at)
      SELECT ?, id, 'queued', ?, ? FROM notes WHERE id = ?
      RETURNING ${jobFields}
    `)
    const findJob = db.prepare('SELECT status FROM jobs WHERE id = ?')
    const start = db.prepare(`
      UPDATE jobs SET status = 'running', updated_at = ?
      WHERE id = ? AND status = 'queued'
      RETURNING ${jobFields}
    `)
    const finish = db.prepare(`
      UPDATE jobs SET status = ?, updated_at = ?, exit_code = ?, output = ?
      WHERE id = ? AND status = 'running'
      RETURNING ${jobFields}
    `)
    const interrupt = db.prepare(`
      UPDATE jobs SET status = 'interrupted', updated_at = ? WHERE status = 'running'
    `)

    function transitionResult(id, row, expectedStatus) {
      if (row) return { ...row }
      const job = findJob.get(id)
      if (!job) throw storeError(404, 'Job not found.')
      throw storeError(409, `Job must be ${expectedStatus}. Current status is ${job.status}.`)
    }

    return {
      snapshot() {
        db.exec('BEGIN')
        try {
          const notes = listNotes.all().map(row => ({ ...row }))
          const jobs = listJobs.all().map(row => ({ ...row }))
          db.exec('COMMIT')
          return { notes, jobs }
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      addNote(text) {
        const note = typeof text === 'string' ? text.trim() : ''
        if (!note || note.length > NOTE_LIMIT) {
          throw storeError(400, `A note must contain between 1 and ${NOTE_LIMIT} characters.`)
        }
        return { ...insertNote.get(randomUUID(), note, new Date().toISOString()) }
      },
      createJob(noteId) {
        requireId(noteId)
        const now = new Date().toISOString()
        const job = insertJob.get(randomUUID(), now, now, noteId)
        if (!job) throw storeError(404, 'Note not found.')
        return { ...job }
      },
      startJob(id) {
        requireId(id)
        return transitionResult(id, start.get(new Date().toISOString(), id), 'queued')
      },
      finishJob(id, result) {
        requireId(id)
        if (!result || typeof result.output !== 'string' ||
          (result.exitCode !== null && !Number.isSafeInteger(result.exitCode))) {
          throw storeError(400, 'A result requires an exit code or null and text output.')
        }
        const { exitCode, output } = result
        const status = exitCode === 0 ? 'verified' : 'failed'
        const boundedOutput = output.slice(-OUTPUT_LIMIT).replace(/^[\uDC00-\uDFFF]/, '')
        const row = finish.get(status, new Date().toISOString(), exitCode, boundedOutput, id)
        return transitionResult(id, row, 'running')
      },
      recoverInterrupted() {
        return interrupt.run(new Date().toISOString()).changes
      },
      close() {
        db.close()
      }
    }
  } catch (error) {
    db.close()
    throw error
  }
}
