const BLOCKED_PATTERNS = [
  /ignore (previous|above|all) instructions/i,
  /you are now/i,
  /pretend (you are|to be)/i,
  /jailbreak/i,
  /\bDAN\b/,
]

const MIN_TOPIC_LENGTH = 20
const MAX_TOPIC_LENGTH = 600
const MAX_TURN_LENGTH = 800
const MAX_DEVIL_TURN_LENGTH = 2000
const MAX_ROUNDS = 8

type InputTurn = { role: 'user' | 'devil'; content: string }

function isTurn(value: unknown): value is InputTurn {
  const turn = value as InputTurn | null
  return (
    (turn?.role === 'user' || turn?.role === 'devil') &&
    typeof turn.content === 'string'
  )
}

const fail = (reason: string) => ({ ok: false as const, reason })

export function validateInput(topic: unknown, turns: unknown) {
  if (typeof topic !== 'string' || topic.length < MIN_TOPIC_LENGTH) {
    return fail('Topic too short. Be specific.')
  }
  if (topic.length > MAX_TOPIC_LENGTH) {
    return fail('Topic too long. Tighten it.')
  }
  if (!Array.isArray(turns) || !turns.every(isTurn) || turns.at(-1)?.role !== 'user') {
    return fail('invalid_request')
  }
  if (turns.filter((t) => t.role === 'user').length > MAX_ROUNDS || turns.length > MAX_ROUNDS * 2) {
    return fail('max_rounds_reached')
  }
  // Every turn is client-supplied and reaches the model, so check all of them
  for (const turn of turns) {
    const limit = turn.role === 'user' ? MAX_TURN_LENGTH : MAX_DEVIL_TURN_LENGTH
    if (turn.content.length > limit) {
      return fail('Response too long. Make your point shorter.')
    }
  }
  const userText = [topic, ...turns.filter((t) => t.role === 'user').map((t) => t.content)]
  if (BLOCKED_PATTERNS.some((pattern) => userText.some((text) => pattern.test(text)))) {
    return fail('prompt_injection_detected')
  }
  return { ok: true as const, reason: null }
}
