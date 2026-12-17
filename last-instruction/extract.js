/**
 * Pick the newest message the user actually sent.
 *
 * Everything else DSH appends as a user-role message (goal rounds, scheduled
 * prompts, time/runtime reminders, skill catalogs, compaction checkpoints,
 * model notices) carries a different `source.kind`, so the filter is exact
 * rather than heuristic.
 */

/** Text blocks joined, or the attachment kind when the message has no text. */
export function describeContent(content) {
  if (typeof content === 'string') return { text: content.trim(), hasImage: false, hasFile: false }
  if (!Array.isArray(content)) return { text: '', hasImage: false, hasFile: false }
  const parts = []
  let hasImage = false
  let hasFile = false
  for (const block of content) {
    if (!block || typeof block !== 'object') continue
    if (block.type === 'text' && typeof block.text === 'string') parts.push(block.text)
    else if (block.type === 'image') hasImage = true
    else if (block.type === 'file') hasFile = true
  }
  return { text: parts.join('\n').trim(), hasImage, hasFile }
}

/**
 * Fold one raw log into the last instruction that belongs to the user.
 * @param events - Session events in ascending seq order.
 * @returns `{ empty: true }` or the message text plus its source coordinates.
 */
export function lastUserInstruction(events) {
  if (!Array.isArray(events)) return { empty: true }
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (!event || event.type !== 'user/message') continue
    const source = event.data?.source
    if (!source || source.kind !== 'user') continue
    const described = describeContent(event.data?.content)
    // Belt and braces: an old log or a future writer could mislabel a goal round.
    if (described.text.startsWith('<goal_round>')) continue
    if (described.text === '' && !described.hasImage && !described.hasFile) continue
    return {
      empty: false,
      text: described.text,
      hasImage: described.hasImage,
      hasFile: described.hasFile,
      time: typeof event.time === 'number' ? event.time : null,
      seq: typeof event.seq === 'number' ? event.seq : null,
    }
  }
  return { empty: true }
}
