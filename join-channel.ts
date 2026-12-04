/**
 * join-channel.ts — operator-requested channel joins (DrillerDB fork).
 *
 * An operator (a Slack user ID in the top-level `allowFrom` of access.json)
 * asks the agent in Slack to join a channel. The agent calls the
 * `join_channel` tool and names the operator's message in `requested_by`.
 * The server checks in code, not in the model's judgment, that:
 *
 *   - this process delivered that exact message (chat_id + ts) recently,
 *   - a human sent it (peer bots never carry authority), and
 *   - the sender's user_id is an operator now.
 *
 * Only then does it call conversations.join and opt the channel in.
 *
 * Kept free of server.ts boot side effects so the test suite imports it
 * directly.
 *
 * SPDX-License-Identifier: Apache-2.0
 */

import type { Access, ChannelPolicy } from './lib.ts'

/** How long a delivered human message can authorize a join. */
export const OPERATOR_REQUEST_TTL_MS = 60 * 60 * 1000
/** Upper bound on remembered messages; the oldest is evicted first. */
export const OPERATOR_REQUEST_MAX = 1000

export type ListenMode = 'mention' | 'ambient'

interface DeliveredMessage {
  userId: string
  at: number
}

export interface DeliveredHumanLog {
  record(chatId: string, ts: string, userId: string, now?: number): void
  lookup(chatId: string, ts: string, now?: number): DeliveredMessage | undefined
  size(): number
}

/** Remembers human messages this process delivered to the session. A Map
 *  keeps insertion order, so eviction drops the oldest entry. */
export function createDeliveredHumanLog(
  ttlMs: number = OPERATOR_REQUEST_TTL_MS,
  max: number = OPERATOR_REQUEST_MAX,
): DeliveredHumanLog {
  const entries = new Map<string, DeliveredMessage>()
  const key = (chatId: string, ts: string) => `${chatId}\u0000${ts}`
  return {
    record(chatId, ts, userId, now = Date.now()) {
      if (!chatId || !ts || !userId) return
      const k = key(chatId, ts)
      entries.delete(k)
      entries.set(k, { userId, at: now })
      while (entries.size > max) {
        const oldest = entries.keys().next().value
        if (oldest === undefined) break
        entries.delete(oldest)
      }
    },
    lookup(chatId, ts, now = Date.now()) {
      const hit = entries.get(key(chatId, ts))
      if (!hit) return undefined
      if (now - hit.at > ttlMs) {
        entries.delete(key(chatId, ts))
        return undefined
      }
      return hit
    },
    size: () => entries.size,
  }
}

export interface JoinRequest {
  channel: unknown
  mode?: unknown
  requestedBy?: { chat_id?: unknown; message_id?: unknown }
}

export type JoinCheck =
  | { ok: true; channel: string; mode: ListenMode; operatorId: string }
  | { ok: false; reason: string }

const CHANNEL_ID = /^C[A-Z0-9]{6,}$/

/** Decide whether a join may proceed. Pure: no I/O. */
export function checkJoinRequest(
  req: JoinRequest,
  access: Access,
  log: DeliveredHumanLog,
  now: number = Date.now(),
): JoinCheck {
  const channel = typeof req.channel === 'string' ? req.channel.trim() : ''
  if (!CHANNEL_ID.test(channel)) {
    return { ok: false, reason: 'channel must be a channel ID like C0123ABCD (not a name, DM or group).' }
  }
  const mode = req.mode === undefined ? 'mention' : req.mode
  if (mode !== 'mention' && mode !== 'ambient') {
    return { ok: false, reason: 'mode must be "mention" or "ambient".' }
  }
  const chatId = req.requestedBy?.chat_id
  const messageId = req.requestedBy?.message_id
  if (typeof chatId !== 'string' || typeof messageId !== 'string' || !chatId || !messageId) {
    return {
      ok: false,
      reason:
        "requested_by needs the chat_id and message_id of the operator's Slack message that asked for this join.",
    }
  }
  const hit = log.lookup(chatId, messageId, now)
  if (!hit) {
    return {
      ok: false,
      reason:
        'requested_by does not name a human message this session received in the last hour. Ask the operator to request the join in Slack.',
    }
  }
  const operators = Array.isArray(access.allowFrom) ? access.allowFrom : []
  if (!operators.includes(hit.userId)) {
    return {
      ok: false,
      reason: `the requesting user ${hit.userId} is not an operator (top-level allowFrom). Ask an operator.`,
    }
  }
  return { ok: true, channel, mode, operatorId: hit.userId }
}

/** Return a copy of `access` with `channel` opted in at `mode`. An existing
 *  entry keeps all its other fields; only requireMention changes. */
export function withChannelOptIn(access: Access, channel: string, mode: ListenMode): Access {
  const channels = { ...(access.channels ?? {}) }
  const existing = Object.hasOwn(channels, channel) ? channels[channel] : undefined
  const entry: ChannelPolicy = {
    ...(existing ?? {}),
    requireMention: mode === 'mention',
    allowFrom: Array.isArray(existing?.allowFrom) ? existing.allowFrom : [],
  } as ChannelPolicy
  channels[channel] = entry
  return { ...access, channels }
}

/** Plain-language advice for the Slack errors a join can return. */
export function explainJoinError(code: string): string {
  switch (code) {
    case 'missing_scope':
      return 'the Slack app lacks the channels:join scope. An admin must add it under OAuth & Permissions and reinstall the app.'
    case 'method_not_supported_for_channel_type':
      return 'this is a private channel; a bot cannot join it on its own. Ask a member to /invite the bot.'
    case 'is_archived':
      return 'the channel is archived.'
    case 'channel_not_found':
      return 'no channel with that ID is visible to the bot.'
    default:
      return `Slack returned ${code}.`
  }
}
