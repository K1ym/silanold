export interface RedactableSecret {
  readonly name: string;
  readonly value: string;
}

/**
 * Every persisted spelling of a secret we know how to find: raw, URL-encoded,
 * Base64 / Base64URL, and the JSON string escape (PEM keys carry newlines).
 */
export function secretValueVariants(value: string): ReadonlyArray<string> {
  if (!value) return [];
  const candidates = new Set<string>([value]);
  if (value.length >= 4) candidates.add(encodeURIComponent(value));
  if (value.length >= 6) {
    const base64 = Buffer.from(value, "utf8").toString("base64");
    candidates.add(base64);
    candidates.add(base64.replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/u, ""));
  }
  candidates.add(JSON.stringify(value).slice(1, -1));
  candidates.delete("");
  return [...candidates];
}

export function redactCredentialValues<T>(input: T, secrets: ReadonlyArray<RedactableSecret>): T {
  const replacements: Array<{ readonly needle: string; readonly label: string }> = [];
  const seen = new Set<string>();
  for (const secret of secrets) {
    if (!secret.value) continue;
    const label = `[REDACTED:${secret.name}]`;
    for (const needle of secretValueVariants(secret.value)) {
      if (seen.has(needle)) continue;
      seen.add(needle);
      replacements.push({ needle, label });
    }
  }
  if (replacements.length === 0) return input;
  replacements.sort((a, b) => b.needle.length - a.needle.length);

  const redactString = (text: string): string => {
    let out = text;
    for (const { needle, label } of replacements) {
      if (out.includes(needle)) {
        out = out.replaceAll(needle, label);
      }
    }
    return out;
  };

  const walk = (value: unknown): unknown => {
    if (typeof value === "string") return redactString(value);
    if (Array.isArray(value)) return value.map(walk);
    if (value !== null && typeof value === "object") {
      const proto: unknown = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) return value;
      const out: Record<string, unknown> = {};
      for (const [key, entry] of Object.entries(value)) {
        out[key] = walk(entry);
      }
      return out;
    }
    return value;
  };

  return walk(input) as T;
}
