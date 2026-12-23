import { NextRequest, NextResponse } from 'next/server'
import { groq } from '@/lib/groq'
import { buildSystemPrompt } from '@/lib/systemPrompt'
import { validateInput } from '@/lib/guardrails'
import { checkRateLimit } from '@/lib/ratelimit'
import { Turn } from '@/types/debate'

// Primary first, then fallback
const MODELS = ['openai/gpt-oss-120b', 'openai/gpt-oss-20b']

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

  for (const model of MODELS) {
    try {
      const stream = await groq.chat.completions.create({
        model,
        messages: [
          { role: 'system', content: buildSystemPrompt(topic, round) },
          ...messages,
        ],
        // These are reasoning models: the budget has to cover hidden reasoning
        // as well as the reply. Reply length is held down by the system prompt.
        max_completion_tokens: 1024,
        reasoning_effort: 'low',
        include_reasoning: false,
        temperature: 0.85,
        stream: true,
      })

      // Stream response back to client
      const encoder = new TextEncoder()
      const readable = new ReadableStream({
        async start(controller) {
          try {
            for await (const chunk of stream) {
              const text = chunk.choices[0]?.delta?.content || ''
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
