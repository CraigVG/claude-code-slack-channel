// DrillerDB fork: running.json records the commit a plugin process runs.
import { describe, expect, test } from 'bun:test'
import { mkdtempSync, readFileSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pluginDir, readGitCommit, writeRunningRecord } from './running-record.ts'

describe('running record', () => {
  test('readGitCommit returns this checkout HEAD as 40 hex chars', () => {
    expect(readGitCommit(pluginDir())).toMatch(/^[0-9a-f]{40}$/)
  })

  test('readGitCommit returns unknown outside a git checkout', () => {
    expect(readGitCommit(mkdtempSync(join(tmpdir(), 'rr-')))).toBe('unknown')
  })

  test('writeRunningRecord writes JSON with mode 0600', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rr-'))
    const record = {
      pid: 42,
      commit: 'abc',
      plugin_dir: '/x',
      started_at: '2026-12-04T00:00:00.000Z',
      connected_at: '2026-12-04T00:00:01.000Z',
    }
    const path = writeRunningRecord(dir, record)
    expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual(record)
    expect(statSync(path).mode & 0o777).toBe(0o600)
  })
})
