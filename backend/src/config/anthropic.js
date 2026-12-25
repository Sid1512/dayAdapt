const Anthropic = require('@anthropic-ai/sdk').default;

// Override with ANTHROPIC_MODEL (e.g. claude-sonnet-5-6 or claude-haiku-5-5 to cut cost).
const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || 'claude-opus-5-6';

let client = null;

function getAnthropic() {
  if (client) return client;
  const apiKey = process.env.ANTHROPIC_API_KEY || process.env.CLAUDE_API_KEY;
  if (!apiKey) throw new Error('ANTHROPIC_API_KEY or CLAUDE_API_KEY is required');
  client = new Anthropic({ apiKey });
  return client;
}

/**
 * Send one Messages request and return the reply's text.
 * Thinking is always on for current models and its tokens count toward
 * max_tokens, so the cap is generous; `effort` controls how hard it thinks.
 * If the model declines on safety grounds, the API retries on a fallback model.
 */
async function askClaude({ content, effort = 'medium' }) {
  const response = await getAnthropic().beta.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    output_config: { effort },
    betas: ['server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    messages: [{ role: 'user', content }],
  });

  if (response.stop_reason === 'refusal') {
    throw new Error(`Claude declined the request (${response.stop_details?.category || 'no category'})`);
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('Claude response was cut off (max_tokens reached)');
  }
  const text = response.content.find((b) => b.type === 'text')?.text;
  if (!text) throw new Error('No text in Claude response');
  return text;
}

module.exports = { askClaude, CLAUDE_MODEL };
