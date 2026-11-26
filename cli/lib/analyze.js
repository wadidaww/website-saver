'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const guides = require('./guide');

const DEFAULT_MODEL = 'claude-opus-5-5';
const DEFAULT_EFFORT = 'medium';
const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'];
const MAX_ANSWER_TOKENS = 32000;
// Lets the API retry on another model when the first declines a page, instead of failing it.
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';
const GUIDE_FILES = { json: 'guide.json', markdown: 'guide.md' };

class AnalysisError extends Error {}
/** A problem that will fail every page the same way: missing credentials, an unknown model. */
class SetupError extends AnalysisError {}

async function readJson(file, what) {
  try {
    return JSON.parse(await fs.readFile(file, 'utf8'));
  } catch (error) {
    throw new AnalysisError(`Cannot read ${what} at ${file}: ${error.message}`);
  }
}

/** Load what the analysis needs from one kept page folder. */
async function readPage(pageDir) {
  const meta = await readJson(path.join(pageDir, 'meta.json'), 'the page metadata');
  if (typeof meta.url !== 'string') throw new AnalysisError(`${pageDir} is not a kept page: meta.json has no url.`);
  const elements = await readJson(path.join(pageDir, 'elements.json'), 'the element inventory');
  if (elements === null || typeof elements !== 'object' || Array.isArray(elements)) {
    throw new AnalysisError(`${path.join(pageDir, 'elements.json')} is not an element inventory.`);
  }
  const markdown = await fs.readFile(path.join(pageDir, 'page.md'), 'utf8').catch(() => '');
  return { meta, elements, markdown };
}

function promptFor(page) {
  return guides.buildPrompt(page, crypto.randomBytes(6).toString('hex'));
}

/** Check an answer against the capture and write guide.json and guide.md next to the page. */
async function writeGuide(pageDir, page, answer, generator) {
  const guide = guides.resolveGuide(answer, page, { generatedAt: new Date().toISOString(), ...generator });
  await fs.writeFile(path.join(pageDir, GUIDE_FILES.json), `${JSON.stringify(guide, null, 2)}\n`);
  await fs.writeFile(path.join(pageDir, GUIDE_FILES.markdown), guides.renderGuide(guide));
  return guide;
}

async function hasGuide(pageDir) {
  return fs.access(path.join(pageDir, GUIDE_FILES.json)).then(() => true, () => false);
}

/** Read an AI's answer from a file. One Markdown code fence around the JSON is tolerated. */
async function readAnswer(file) {
  const body = await fs.readFile(file, 'utf8').catch((error) => {
    throw new AnalysisError(`Cannot read the answer at ${file}: ${error.message}`);
  });
  const fenced = /^\s*```[a-z]*\n([\s\S]*?)\n```\s*$/.exec(body);
  try {
    return JSON.parse(fenced ? fenced[1] : body);
  } catch (error) {
    throw new AnalysisError(`${file} is not JSON (${error.message}). Save only the JSON object the AI answered with.`);
  }
}

/** Ask the model about one page and save its guide. `ask` takes { system, user } and resolves to { answer, model }. */
async function analyzePage(pageDir, ask) {
  const page = await readPage(pageDir);
  const prompt = promptFor(page);
  const reply = await ask(prompt);
  return writeGuide(pageDir, page, reply.answer, { model: reply.model, notes: prompt.notes });
}

function loadSdk() {
  try {
    return require('@anthropic-ai/sdk');
  } catch {
    throw new AnalysisError('The Anthropic SDK is not installed. Run "npm install".');
  }
}

function explainSetupError(Anthropic, error) {
  if (error instanceof Anthropic.AuthenticationError) return 'the API key was rejected. Check ANTHROPIC_API_KEY.';
  if (error instanceof Anthropic.PermissionDeniedError) return `this API key may not use the requested model (${error.message}).`;
  if (error instanceof Anthropic.NotFoundError) return `the model was not found (${error.message}). Check --model.`;
  if (error instanceof Anthropic.APIError || !(error instanceof Anthropic.AnthropicError)) return null;
  return `${error.message}. Set ANTHROPIC_API_KEY, or use "keeper analyze --prompt" to analyse with an AI you already have.`;
}

function explainApiError(Anthropic, error) {
  if (error instanceof Anthropic.RateLimitError) return 'rate limited. Wait a little and run the command again; finished pages are skipped.';
  if (error instanceof Anthropic.APIConnectionError) return `could not reach the API (${error.message}).`;
  if (error instanceof Anthropic.APIError) return `the API answered ${error.status}: ${error.message}`;
  return null;
}

/** An `ask` function backed by the Claude API. Credentials come from the environment. */
function createClaudeAsker(options = {}) {
  const Anthropic = loadSdk();
  const model = options.model || DEFAULT_MODEL;
  const client = new Anthropic();
  return async ({ system, user }) => {
    let message;
    try {
      message = await client.beta.messages
        .stream({
          model,
          max_tokens: MAX_ANSWER_TOKENS,
          betas: [FALLBACK_BETA],
          fallbacks: 'default',
          thinking: { type: 'adaptive' },
          output_config: { effort: options.effort || DEFAULT_EFFORT, format: { type: 'json_schema', schema: guides.ANSWER_SCHEMA } },
          system,
          messages: [{ role: 'user', content: user }]
        })
        .finalMessage();
    } catch (error) {
      const setup = explainSetupError(Anthropic, error);
      if (setup) throw new SetupError(`Claude request failed: ${setup}`);
      const explained = explainApiError(Anthropic, error);
      if (explained) throw new AnalysisError(`Claude request failed: ${explained}`);
      throw error;
    }
    if (message.stop_reason === 'refusal') {
      const category = message.stop_details && message.stop_details.category;
      throw new AnalysisError(`Claude declined to analyse this page${category ? ` (category: ${category})` : ''}.`);
    }
    if (message.stop_reason === 'max_tokens') throw new AnalysisError('The guide was cut off before it was complete. The page may be too large.');
    const body = message.content.filter((block) => block.type === 'text').map((block) => block.text).join('');
    try {
      return { answer: JSON.parse(body), model: message.model };
    } catch {
      throw new AnalysisError('Claude did not return a readable guide.');
    }
  };
}

module.exports = {
  ANSWER_SCHEMA: guides.ANSWER_SCHEMA, DEFAULT_MODEL, DEFAULT_EFFORT, EFFORTS, GUIDE_FILES, AnalysisError, SetupError,
  readPage, readAnswer, promptFor, writeGuide, hasGuide, analyzePage, createClaudeAsker
};
