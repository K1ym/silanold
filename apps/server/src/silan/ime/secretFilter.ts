const PEM_PRIVATE_KEY_PATTERN = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----/i;

const SECRET_TOKEN_PATTERNS: ReadonlyArray<RegExp> = [
  // OpenAI, Anthropic, Stripe, DeepSeek, and compatible sk- keys.
  /(?<![A-Za-z0-9_-])sk-(?:proj-|ant-api\d+-|live_|test_|[A-Za-z0-9_-]{16,})[A-Za-z0-9_-]*/,
  // GitHub personal access, OAuth, and fine-grained tokens.
  /(?<![A-Za-z0-9_-])(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}(?![A-Za-z0-9_])/,
  /(?<![A-Za-z0-9_-])github_pat_[A-Za-z0-9_]{20,}(?![A-Za-z0-9_])/,
  // AWS access key IDs.
  /(?<![A-Za-z0-9])(?:AKIA|ASIA)[0-9A-Z]{16}(?![A-Za-z0-9])/,
  // Slack bot, user, and app tokens.
  /(?<![A-Za-z0-9_-])xox[baprs]-[A-Za-z0-9-]{10,}(?![A-Za-z0-9_-])/,
  // Google API keys.
  /(?<![A-Za-z0-9_-])AIza[0-9A-Za-z_-]{35}(?![A-Za-z0-9_-])/,
  // Stripe restricted keys.
  /(?<![A-Za-z0-9_-])rk_(?:live|test)_[A-Za-z0-9]{16,}(?![A-Za-z0-9_-])/,
  // Compact JWS/JWT credentials (three base64url segments starting with JSON header).
  /(?<![A-Za-z0-9_-])eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}(?![A-Za-z0-9_-])/,
];

// Matches 13-19 digit runs optionally separated by single spaces or hyphens, not embedded in a longer number.
const CARD_CANDIDATE_PATTERN = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;
const ALL_SAME_DIGIT_PATTERN = /^(\d)\1+$/;

function passesLuhn(digits: string): boolean {
  let sum = 0;
  let shouldDouble = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let digit = digits.charCodeAt(i) - 48;
    if (shouldDouble) {
      digit *= 2;
      if (digit > 9) digit -= 9;
    }
    sum += digit;
    shouldDouble = !shouldDouble;
  }
  return sum % 10 === 0;
}

function containsPaymentCardNumber(value: string): boolean {
  for (const match of value.matchAll(CARD_CANDIDATE_PATTERN)) {
    const digits = match[0].replace(/[ -]/g, "");
    if (digits.length < 13 || digits.length > 19) continue;
    if (ALL_SAME_DIGIT_PATTERN.test(digits)) continue;
    if (passesLuhn(digits)) return true;
  }
  return false;
}

function textContainsSensitiveSecret(value: string): boolean {
  if (PEM_PRIVATE_KEY_PATTERN.test(value)) return true;
  for (const pattern of SECRET_TOKEN_PATTERNS) {
    if (pattern.test(value)) return true;
  }
  return containsPaymentCardNumber(value);
}

function jsonContainsSensitiveSecret(value: unknown, depth = 0): boolean {
  if (depth > 4 || value === null || value === undefined) return false;
  if (typeof value === "string") return textContainsSensitiveSecret(value);
  if (Array.isArray(value)) {
    return value.some((item) => jsonContainsSensitiveSecret(item, depth + 1));
  }
  if (typeof value === "object") {
    return Object.values(value).some((entry) => jsonContainsSensitiveSecret(entry, depth + 1));
  }
  return false;
}

export function imeEventContainsSensitiveSecret(input: {
  readonly text: string;
  readonly meta?: unknown;
}): boolean {
  return textContainsSensitiveSecret(input.text) || jsonContainsSensitiveSecret(input.meta);
}
