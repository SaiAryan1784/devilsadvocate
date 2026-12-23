import { Ratelimit } from '@upstash/ratelimit'
import { Redis } from '@upstash/redis'

const DEBATES_PER_DAY = 2
// Two full 8-round debates plus a few retries. Caps callers who fake a history
// to look like they are mid-debate.
const REQUESTS_PER_DAY = 20

function createLimiters() {
  const url = process.env.UPSTASH_REDIS_REST_URL
  const token = process.env.UPSTASH_REDIS_REST_TOKEN

  if (!url || !token) {
    return null
  }

  const redis = new Redis({ url, token, retry: { retries: 1 } })
  const limiter = (tokens: number, prefix: string) =>
    new Ratelimit({
      redis,
      limiter: Ratelimit.slidingWindow(tokens, '24 h'),
      prefix,
      timeout: 2000,
    })

  return {
    debates: limiter(DEBATES_PER_DAY, 'devil:debate'),
    requests: limiter(REQUESTS_PER_DAY, 'devil:request'),
  }
}

const limiters = createLimiters()

export async function checkRateLimit(ip: string, isNewDebate: boolean) {
  if (!limiters) return true

  try {
    if (!(await limiters.requests.limit(ip)).success) return false
    if (isNewDebate && !(await limiters.debates.limit(ip)).success) return false
    return true
  } catch (err) {
    // Fail open: an unreachable Redis should not take the app down
    console.error('Rate limiter unavailable, allowing request', err)
    return true
  }
}
