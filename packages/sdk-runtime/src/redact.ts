/** Values shorter than this would shred ordinary messages and are not treated as sensitive. */
const MINIMUM_LENGTH = 4;
/** Rotated access tokens kept for scrubbing; bounds memory in long-running processes. */
const MAX_ROTATING = 20;
const MASK = "[redacted]";

function encodings(value: string): string[] {
  const forms = [value, new URLSearchParams({ v: value }).toString().slice(2)];
  try {
    forms.push(encodeURIComponent(value));
  } catch {
    // A lone surrogate has no URI encoding. Redaction must never replace the real error.
  }
  return forms;
}

/** Removes known sensitive strings from text that ends up in errors. */
export class Redactor {
  readonly #fixed = new Set<string>();
  #rotating: string[] = [];

  constructor(secrets: Iterable<string> = []) {
    for (const secret of secrets) this.add(secret);
  }

  add(secret: string): void {
    if (secret.length < MINIMUM_LENGTH) return;
    for (const form of encodings(secret)) this.#fixed.add(form);
  }

  addRotating(secret: string): void {
    this.#rotating = [...this.#rotating, secret].slice(-MAX_ROTATING);
  }

  scrub(text: string, extra: Iterable<string> = []): string {
    const secrets = [...this.#fixed, ...this.#rotating.flatMap(encodings)];
    for (const value of extra) {
      if (value.length >= MINIMUM_LENGTH) secrets.push(...encodings(value));
    }
    // Longest first, so a secret containing another secret is removed whole.
    secrets.sort((a, b) => b.length - a.length);
    return secrets.reduce((result, secret) => result.replaceAll(secret, MASK), text);
  }
}

/** The strings and numbers inside a request body, so that an echoing server cannot leak them. */
export function leafValues(value: unknown, found: string[] = []): string[] {
  if (typeof value === "string" || typeof value === "number") found.push(String(value));
  else if (typeof value === "object" && value !== null) {
    for (const child of Object.values(value)) leafValues(child, found);
  }
  return found;
}
