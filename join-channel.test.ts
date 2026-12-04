// DrillerDB fork: join_channel authorization and access.json update.
import { describe, expect, test } from 'bun:test'
import {
  checkJoinRequest,
  createDeliveredHumanLog,
  explainJoinError,
  withChannelOptIn,
} from './join-channel.ts'
import type { Access } from './lib.ts'

const OPERATOR = 'U07OPERATOR'
const access: Access = {
  dmPolicy: 'allowlist',
  allowFrom: [OPERATOR],
  channels: {
    C0EXISTING1: { requireMention: false, allowFrom: [], deferTo: ['U0SIBLING'] } as never,
  },
  pending: {},
}
const request = { chat_id: 'D0OPDM12', message_id: '1796400000.000100' }

function logWith(userId: string, at = 1_000) {
  const log = createDeliveredHumanLog(60_000, 3)
  log.record(request.chat_id, request.message_id, userId, at)
  return log
}

describe('checkJoinRequest', () => {
  test('allows a join an operator asked for', () => {
    const r = checkJoinRequest({ channel: 'C0NEWCHAN1', requestedBy: request }, access, logWith(OPERATOR), 2_000)
    expect(r).toEqual({ ok: true, channel: 'C0NEWCHAN1', mode: 'mention', operatorId: OPERATOR })
  })

  test('passes ambient mode through', () => {
    const r = checkJoinRequest(
      { channel: 'C0NEWCHAN1', mode: 'ambient', requestedBy: request },
      access,
      logWith(OPERATOR),
      2_000,
    )
    expect(r.ok && r.mode).toBe('ambient')
  })

  test('refuses when the requester is not an operator', () => {
    const r = checkJoinRequest({ channel: 'C0NEWCHAN1', requestedBy: request }, access, logWith('U0STRANGER'), 2_000)
    expect(r.ok).toBe(false)
    expect(!r.ok && r.reason).toContain('not an operator')
  })

  test('refuses a message the session never received', () => {
    const r = checkJoinRequest(
      { channel: 'C0NEWCHAN1', requestedBy: { chat_id: 'C0OTHER123', message_id: '1.2' } },
      access,
      logWith(OPERATOR),
      2_000,
    )
    expect(r.ok).toBe(false)
  })

  test('refuses an expired request', () => {
    const r = checkJoinRequest({ channel: 'C0NEWCHAN1', requestedBy: request }, access, logWith(OPERATOR, 1_000), 62_000)
    expect(r.ok).toBe(false)
  })

  test('re-checks operator status at call time', () => {
    const demoted: Access = { ...access, allowFrom: [] }
    const r = checkJoinRequest({ channel: 'C0NEWCHAN1', requestedBy: request }, demoted, logWith(OPERATOR), 2_000)
    expect(r.ok).toBe(false)
  })

  test('refuses DM, group and name targets, and a bad mode', () => {
    for (const channel of ['D0OPDM12', 'G0GROUP12', '#general', '']) {
      expect(checkJoinRequest({ channel, requestedBy: request }, access, logWith(OPERATOR), 2_000).ok).toBe(false)
    }
    expect(
      checkJoinRequest({ channel: 'C0NEWCHAN1', mode: 'loud', requestedBy: request }, access, logWith(OPERATOR), 2_000)
        .ok,
    ).toBe(false)
  })

  test('refuses without requested_by', () => {
    expect(checkJoinRequest({ channel: 'C0NEWCHAN1' }, access, logWith(OPERATOR), 2_000).ok).toBe(false)
  })
})

describe('createDeliveredHumanLog', () => {
  test('evicts the oldest entry past the cap', () => {
    const log = createDeliveredHumanLog(60_000, 2)
    log.record('C1', '1', 'U1', 0)
    log.record('C1', '2', 'U1', 0)
    log.record('C1', '3', 'U1', 0)
    expect(log.size()).toBe(2)
    expect(log.lookup('C1', '1', 0)).toBeUndefined()
    expect(log.lookup('C1', '3', 0)?.userId).toBe('U1')
  })
})

describe('withChannelOptIn', () => {
  test('adds a new channel with allowFrom []', () => {
    const next = withChannelOptIn(access, 'C0NEWCHAN1', 'mention')
    expect(next.channels.C0NEWCHAN1).toEqual({ requireMention: true, allowFrom: [] } as never)
    expect(access.channels.C0NEWCHAN1).toBeUndefined()
  })

  test('keeps the other fields of an existing entry', () => {
    const next = withChannelOptIn(access, 'C0EXISTING1', 'mention')
    expect(next.channels.C0EXISTING1).toEqual({ requireMention: true, allowFrom: [], deferTo: ['U0SIBLING'] } as never)
  })
})

test('explainJoinError names the fix for the common errors', () => {
  expect(explainJoinError('missing_scope')).toContain('channels:join')
  expect(explainJoinError('method_not_supported_for_channel_type')).toContain('/invite')
})
