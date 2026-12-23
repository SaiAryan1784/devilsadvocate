import { NextRequest, NextResponse } from 'next/server'
import { groq } from '@/lib/groq'
import { buildSystemPrompt } from '@/lib/systemPrompt'
import { validateInput } from '@/lib/guardrails'
import { checkRateLimit } from '@/lib/ratelimit'
import { createSingleReplyFilter } from '@/lib/singleReply'
import { Turn } from '@/types/debate'

// Hidden reasoning can take a while before the first word arrives
export const maxDuration = 60

// Primary first, then fallback. Token budgets cover hidden reasoning as well as
// the reply, and stay well under Groq's free-tier 8K tokens per minute.
// The primary never retries: when it is rate limited, the fallback is quicker.
const MODELS = [
  { id: 'openai/gpt-oss-120b', effort: 'high', maxTokens: 4096, maxRetries: 0 },
  { id: 'openai/gpt-oss-20b', effort: 'medium', maxTokens: 3072, maxRetries: 1 },
] as const

export async function POST(req: NextRequest) {
  const body = await req.json().catch(() => null)
  const topic = body?.topic
  const turns = body?.turns

  // Guardrails
  const validation = validateInput(topic, turns)
  if (!validation.ok) {
    return NextResponse.json({ error: validation.reason }, { status: 400 })
  }

  // Derived from the history, never taken from the client's `round` field
  const round = (turns as Turn[]).filter((t) => t.role === 'user').length
  const isNewDebate = !(turns as Turn[]).some((t) => t.role === 'devil')

  const ip = req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? '127.0.0.1'
  if (!(await checkRateLimit(ip, isNewDebate))) {
    return NextResponse.json({ error: 'rate_limit', remaining: 0 }, { status: 429 })
  }

  // Build message history for Groq
  const messages = (turns as Turn[]).map((t) => ({
    role: t.role === 'devil' ? ('assistant' as const) : ('user' as const),
    content: t.content,
  }))

  let lastStatus: number | undefined

  for (const { id: model, effort, maxTokens, maxRetries } of MODELS) {
    try {
      const stream = await groq.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: buildSystemPrompt(round) },
          ...messages,
        ],
        max_completion_tokens: maxTokens,
        reasoning_effort: effort,
        include_reasoning: false,
        temperature: 0.7,
        stream: true,
      }, { maxRetries })

      // Wait for the first words before answering. If reasoning used up the
      // whole budget there are none, and the next model gets a turn.
      const chunks = stream[Symbol.asyncIterator]()
      let first = ''
      while (!first.trim()) {
        const { done, value } = await chunks.next()
        if (done) break
        first += value.choices[0]?.delta?.content || ''
      }
      if (!first.trim()) {
        lastStatus = undefined
        console.error(`Groq returned no text (${model})`)
        continue
      }

      // Stream response back to client
      const encoder = new TextEncoder()
      const singleReply = createSingleReplyFilter()
      const readable = new ReadableStream({
        async start(controller) {
          try {
            controller.enqueue(encoder.encode(singleReply(first)))
            for (let next = await chunks.next(); !next.done; next = await chunks.next()) {
              const text = singleReply(next.value.choices[0]?.delta?.content || '')
              if (text) {
                controller.enqueue(encoder.encode(text))
              }
            }
            controller.close()
          } catch (streamError) {
            console.error(`Groq stream failed (${model})`, streamError)
            controller.error(streamError)
          }
        },
      })

      return new NextResponse(readable, {
        headers: { 'Content-Type': 'text/plain; charset=utf-8' },
      })
    } catch (err: unknown) {
      lastStatus = (err as { status?: number })?.status
      console.error(`Groq request failed (${model})`, err)
    }
  }

  // Groq being busy is not the visitor's daily limit, so don't answer 429
  if (lastStatus === 429) {
    return NextResponse.json(
      { error: 'The devil is busy. Try again in a minute.' },
      { status: 503 }
    )
  }
  return NextResponse.json({ error: 'inference_failed' }, { status: 500 })
}
