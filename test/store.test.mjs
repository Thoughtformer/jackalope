import assert from 'node:assert/strict'
import { mkdtempSync, rmdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { DatabaseSync } from 'node:sqlite'
import { openStore, STORE_SCHEMA_VERSION } from '../src/store.mjs'

test('retains notes and jobs across restart without replaying interrupted work', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jackalope-store-'))
  const filename = join(directory, 'state.sqlite')
  let store = openStore(filename)

  try {
    const note = store.addNote('  Review the checkout  ')
    const secondNote = store.addNote('Capture the next step')
    const active = store.createJob(note.id)
    const queued = store.createJob(note.id)
    const passed = store.createJob(secondNote.id)

    assert.equal(store.startJob(active.id).status, 'running')
    const anotherConnection = openStore(filename)
    try {
      assert.throws(() => anotherConnection.startJob(active.id), { statusCode: 409 })
    } finally {
      anotherConnection.close()
    }
    store.startJob(passed.id)
    assert.equal(store.finishJob(passed.id, { exitCode: 0, output: 'Checks passed' }).status, 'verified')
    store.close()
    store = null
    store = openStore(filename)

    const beforeRecovery = store.snapshot()
    assert.deepEqual(beforeRecovery.notes, [note, secondNote])
    assert.deepEqual(beforeRecovery.jobs.map(job => job.status), ['running', 'queued', 'verified'])
    assert.equal(note.text, 'Review the checkout')

    assert.equal(store.recoverInterrupted(), 1)
    assert.equal(store.recoverInterrupted(), 0)
    const afterRecovery = store.snapshot()
    assert.deepEqual(afterRecovery.jobs.map(job => [job.id, job.status]), [
      [active.id, 'interrupted'],
      [queued.id, 'queued'],
      [passed.id, 'verified']
    ])
    assert.throws(() => store.startJob(active.id), { statusCode: 409 })
  } finally {
    store?.close()
    rmSync(filename, { force: true })
    rmdirSync(directory)
  }
})

test('validates input and job transitions, and bounds recorded output', () => {
  const first = openStore(':memory:')

  try {
    assert.throws(() => first.addNote(' \n '), { statusCode: 400 })
    assert.throws(() => first.addNote('a'.repeat(4001)), { statusCode: 400 })
    assert.throws(() => first.createJob('missing-note'), { statusCode: 404 })
    assert.throws(() => first.startJob('missing-job'), { statusCode: 404 })

    const note = first.addNote('Verify a failed job')
    const job = first.createJob(note.id)
    assert.throws(() => first.finishJob(job.id, { exitCode: 1, output: '' }), { statusCode: 409 })
    first.startJob(job.id)
    assert.throws(() => first.startJob(job.id), { statusCode: 409 })
    assert.throws(() => first.finishJob(job.id, { output: '' }), { statusCode: 400 })
    const result = first.finishJob(job.id, { exitCode: null, output: 'a'.repeat(16001) + 'error' })

    assert.equal(result.status, 'failed')
    assert.equal(result.exitCode, null)
    assert.equal(result.output.length, 16000)
    assert.ok(result.output.endsWith('error'))
    assert.throws(() => first.finishJob(job.id, { exitCode: 0, output: '' }), { statusCode: 409 })
  } finally {
    first.close()
  }
})

test('stamps PRAGMA user_version and refuses newer unsupported schema versions', () => {
  const directory = mkdtempSync(join(tmpdir(), 'jackalope-store-ver-'))
  const filename = join(directory, 'state.sqlite')
  try {
    const store = openStore(filename)
    store.close()
    const raw = new DatabaseSync(filename)
    try {
      assert.equal(raw.prepare('PRAGMA user_version').get().user_version, STORE_SCHEMA_VERSION)
      raw.exec(`PRAGMA user_version = ${STORE_SCHEMA_VERSION + 99};`)
    } finally {
      raw.close()
    }
    assert.throws(() => openStore(filename), /Unsupported workspace\.db schema version/)
  } finally {
    rmSync(filename, { force: true })
    rmdirSync(directory)
  }
})
