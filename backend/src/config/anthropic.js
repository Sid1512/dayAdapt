const Anthropic = require('@anthropic-ai/sdk').default;

// Override with ANTHROPIC_MODEL (e.g. claude-sonnet-5-6 for harder reasoning).
const CLAUDE_MODEL = process.env.ANTHROPIC_MODEL || 'claude-haiku-5-5';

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
 */
async function askClaude({ content, effort = 'medium', schema = null }) {
  const response = await getAnthropic().beta.messages.create({
    model: CLAUDE_MODEL,
    max_tokens: 16000,
    // With a schema, the API holds the reply to it (structured outputs).
    output_config: schema ? { effort, format: { type: 'json_schema', schema } } : { effort },
    messages: [{ role: 'user', content }],
  });

  if (response.stop_reason === 'refusal') {
    throw new Error(`Claude declined the request (${response.stop_details?.category || 'no category'})`);
  }
  if (response.stop_reason === 'max_tokens') {
    throw new Error('Claude response was cut off (max_tokens reached)');
  }
  if (response.stop_reason === 'schema_enforcement_failed') {
    throw new Error('Claude reply did not match the schema');
  }
  // Structured output puts the JSON in the last text block.
  const text = response.content.filter((b) => b.type === 'text').pop()?.text;
  if (!text) throw new Error('No text in Claude response');
  return text;
}

module.exports = { askClaude, CLAUDE_MODEL };
