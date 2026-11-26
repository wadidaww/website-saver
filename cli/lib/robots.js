'use strict';

const ROBOTS_TIMEOUT_MS = 8000;
const OUR_AGENT = 'website-keeper';

const MAX_ROBOTS_CHARACTERS = 500000;
const MAX_RULES = 5000;
const DISALLOW_ALL = [{ allow: false, path: '/', matches: () => true }];

/** Bring percent-encoding to one form so "/a b", "/a%20b" and "%c3" vs "%C3" compare equal. */
function normalizePath(value) {
  try {
    return encodeURI(decodeURI(value));
  } catch {
    return value;
  }
}

/**
 * Compile a robots.txt path ("*" wildcards, optional "$" end anchor) into a matcher.
 * Matching is a single left-to-right scan, so a hostile rule cannot make it slow.
 */
function compileRule(rulePath) {
  const anchored = rulePath.endsWith('$');
  const parts = (anchored ? rulePath.slice(0, -1) : rulePath).split(/\*+/);
  const [prefix] = parts;
  const last = parts[parts.length - 1];
  const middle = parts.slice(1, -1);
  return (target) => {
    if (!target.startsWith(prefix)) return false;
    if (parts.length === 1) return !anchored || target.length === prefix.length;
    let position = prefix.length;
    for (const part of middle) {
      const found = target.indexOf(part, position);
      if (found < 0) return false;
      position = found + part.length;
    }
    if (!anchored) return target.indexOf(last, position) >= 0;
    return target.length - last.length >= position && target.endsWith(last);
  };
}

/**
 * Parse robots.txt into rules for our user agent, falling back to the "*" group.
 * Returns [{ allow: boolean, path: string, matches: (target) => boolean }].
 */
function parseRobots(text) {
  const groups = new Map();
  let ruleCount = 0;
  let agents = [];
  let lastWasAgent = false;
  for (const rawLine of String(text).slice(0, MAX_ROBOTS_CHARACTERS).split(/\r?\n/)) {
    const line = rawLine.replace(/#.*$/, '').trim();
    const separator = line.indexOf(':');
    if (separator < 0) continue;
    const field = line.slice(0, separator).trim().toLowerCase();
    const value = line.slice(separator + 1).trim();
    if (field === 'user-agent') {
      agents = lastWasAgent ? [...agents, value.toLowerCase()] : [value.toLowerCase()];
      agents.forEach((agent) => groups.has(agent) || groups.set(agent, []));
      lastWasAgent = true;
      continue;
    }
    lastWasAgent = false;
    if ((field !== 'allow' && field !== 'disallow') || !value || ruleCount >= MAX_RULES) continue;
    ruleCount += 1;
    const rulePath = normalizePath(value);
    const rule = { allow: field === 'allow', path: rulePath, matches: compileRule(rulePath) };
    agents.forEach((agent) => groups.get(agent).push(rule));
  }
  return groups.get(OUR_AGENT) || groups.get('*') || [];
}

/** Longest matching rule wins; ties go to Allow. No matching rule means allowed. */
function isAllowed(rules, url) {
  const parsed = new URL(url);
  const target = normalizePath(parsed.pathname + parsed.search);
  const matches = rules.filter((rule) => rule.matches(target));
  if (matches.length === 0) return true;
  const best = matches.reduce((winner, rule) => {
    if (rule.path.length > winner.path.length) return rule;
    if (rule.path.length === winner.path.length && rule.allow) return rule;
    return winner;
  });
  return best.allow;
}

/**
 * Fetch and parse robots.txt for an origin. A missing or unreachable file allows everything;
 * a server error means "do not crawl" (RFC 9309).
 */
async function fetchRobots(origin) {
  try {
    const response = await fetch(new URL('/robots.txt', origin), { signal: AbortSignal.timeout(ROBOTS_TIMEOUT_MS) });
    if (response.status >= 500) return DISALLOW_ALL;
    return response.ok ? parseRobots(await response.text()) : [];
  } catch {
    return [];
  }
}

module.exports = { parseRobots, isAllowed, fetchRobots };
