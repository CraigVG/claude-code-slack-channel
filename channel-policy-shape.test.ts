// DrillerDB fork: a channel entry without allowFrom must still deliver.
import { describe, expect, test } from 'bun:test'
import { type Access, gate, getChannelPolicy } from './lib.ts'

function accessWith(channel: Record<string, unknown>): Access {
  return {
    dmPolicy: 'allowlist',
    allowFrom: ['U_OPERATOR'],
    channels: { C_NEW: channel as never },
    pending: {},
  }
}

describe('channel entry without allowFrom', () => {
  test('getChannelPolicy fills allowFrom with []', () => {
    const policy = getChannelPolicy(accessWith({ requireMention: false }), 'C_NEW')
    expect(policy?.allowFrom).toEqual([])
    expect(policy?.requireMention).toBe(false)
  })

  test('an existing allowFrom is returned unchanged', () => {
    const policy = getChannelPolicy(accessWith({ requireMention: true, allowFrom: ['U_X'] }), 'C_NEW')
    expect(policy?.allowFrom).toEqual(['U_X'])
  })

  test('the gate delivers an ambient message instead of throwing', async () => {
    const result = await gate(
      { type: 'message', channel: 'C_NEW', channel_type: 'channel', user: 'U_ANY', text: 'hi', ts: '1.1' },
      { access: accessWith({ requireMention: false }), staticMode: true, saveAccess: () => {}, botUserId: 'U_BOT', selfBotId: 'B_BOT', selfAppId: 'A_BOT' } as never,
    )
    expect(result.action).toBe('deliver')
  })
})
