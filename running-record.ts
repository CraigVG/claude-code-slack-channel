/**
 * running-record.ts — which code this plugin process runs (DrillerDB fork).
 *
 * When a process takes the Socket Mode connection it writes
 * `<state dir>/running.json`: its pid, the git commit of the plugin checkout
 * it was started from, and when it connected. A deploy only changes files on
 * disk; a running session keeps the old code until its plugin reconnects.
 * Comparing this record with the checkout's HEAD (scripts/drillerdb-deploy.sh
 * status) shows which sessions still need a reconnect.
 *
 * Best-effort: a failure here is logged and never blocks Slack delivery.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import { execFileSync } from 'node:child_process'
import { renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

export interface RunningRecord {
  pid: number
  commit: string
  plugin_dir: string
  started_at: string
  connected_at: string
}

/** The plugin checkout this module was loaded from. */
export function pluginDir(): string {
  return dirname(fileURLToPath(import.meta.url))
}

/** HEAD of the git checkout at `dir`, or 'unknown' when it is not one. */
export function readGitCommit(dir: string): string {
  try {
    return execFileSync('git', ['-C', dir, 'rev-parse', 'HEAD'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 5_000,
    }).trim()
  } catch {
    return 'unknown'
  }
}

/** Write the record atomically (tmp file + rename), mode 0600. */
export function writeRunningRecord(stateDir: string, record: RunningRecord): string {
  const path = join(stateDir, 'running.json')
  const tmp = `${path}.tmp.${process.pid}`
  writeFileSync(tmp, `${JSON.stringify(record, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  return path
}
