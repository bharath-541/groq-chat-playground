const contextBudget = 24_000;
const recentTurnLimit = 12;
const scanLimit = 200;
const recalledTurnLimit = 3;
const commonWords = new Set([
  'about', 'after', 'again', 'also', 'and', 'are', 'been', 'before', 'but', 'can', 'could', 'did',
  'does', 'earlier', 'for', 'from', 'had', 'has', 'have', 'how', 'into', 'its', 'just', 'like',
  'more', 'now', 'our', 'please', 'said', 'should', 'some', 'tell', 'than', 'that', 'the', 'their',
  'them', 'then', 'there', 'these', 'they', 'this', 'those', 'was', 'were', 'what', 'when', 'where',
  'which', 'who', 'why', 'will', 'with', 'would', 'you', 'your',
]);

function words(text) {
  return text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
}

async function recallTurns(db, userId, conversationId, beforeSequence, prompt, budget) {
  const terms = [...new Set(words(prompt).filter(word => word.length >= 3 && !commonWords.has(word)))].slice(0, 12);
  if (!terms.length || budget <= 0 || beforeSequence === undefined) return [];

  const older = await db.all(`SELECT sequence, prompt, reply FROM turns
    WHERE user_id = $1 AND conversation_id = $2 AND state = 'complete' AND sequence < $3
    ORDER BY sequence DESC LIMIT $4`, userId, conversationId, beforeSequence, scanLimit);
  const matches = [];
  for (const turn of older) {
    const size = turn.prompt.length + turn.reply.length;
    if (size > budget) continue;
    const vocabulary = new Set(words(`${turn.prompt} ${turn.reply}`));
    const score = terms.filter(term => vocabulary.has(term)).length;
    if (score) matches.push({ turn, size, score });
  }
  matches.sort((left, right) => right.score - left.score || right.turn.sequence - left.turn.sequence);

  let remaining = budget;
  const recalled = [];
  for (const match of matches) {
    if (match.size > remaining) continue;
    recalled.push(match.turn);
    remaining -= match.size;
    if (recalled.length === recalledTurnLimit) break;
  }
  return recalled.sort((left, right) => left.sequence - right.sequence);
}

export async function conversationContext(db, userId, conversationId, currentPrompt) {
  const recent = await db.all(`SELECT sequence, prompt, reply FROM turns
    WHERE user_id = $1 AND conversation_id = $2 AND state = 'complete'
    ORDER BY sequence DESC LIMIT $3`, userId, conversationId, recentTurnLimit);

  let remaining = contextBudget - currentPrompt.length;
  const included = [];
  for (const turn of recent) {
    const size = turn.prompt.length + turn.reply.length;
    if (size > remaining) break;
    included.push(turn);
    remaining -= size;
  }

  const beforeSequence = included.at(-1)?.sequence ?? recent[0]?.sequence;
  const recalled = await recallTurns(db, userId, conversationId, beforeSequence, currentPrompt, remaining);
  const history = [...recalled, ...included.reverse()];

  return [...history.flatMap(turn => [
    { role: 'user', content: turn.prompt },
    { role: 'assistant', content: turn.reply },
  ]), { role: 'user', content: currentPrompt }];
}
