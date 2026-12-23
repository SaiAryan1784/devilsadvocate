// gpt-oss sometimes writes a second reply straight after the first, joined with
// no space ("...saves you.That's not"). A real sentence break always has one.
const SECOND_REPLY = /[a-z]{2}[.!?](?=[A-Z])/

// Names like "Node.JS" look the same, so ignore matches before a full reply
const MIN_REPLY_LENGTH = 250

/** Returns a function that takes streamed text and gives back what to send. */
export function createSingleReplyFilter() {
  let sent = ''
  let done = false

  return (text: string): string => {
    if (done) return ''
    const full = sent + text
    const from = Math.max(MIN_REPLY_LENGTH, sent.length - 3)
    const match = SECOND_REPLY.exec(full.slice(from))
    let out = text
    if (match) {
      done = true
      out = full.slice(sent.length, from + match.index + match[0].length)
    }
    sent += out
    return out
  }
}
