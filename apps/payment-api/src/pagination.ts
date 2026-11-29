import { invalidRequest } from "./errors.js";

export interface Page<T> {
  data: T[];
  nextCursor: string | null;
}

/** Cursor pagination over an append-only list. The cursor is opaque to clients. */
export function paginate<T extends { id: string }>(
  items: T[],
  { limit, cursor }: { limit: number; cursor?: string | undefined },
  matches: (item: T) => boolean = () => true,
): Page<T> {
  let start = 0;
  if (cursor !== undefined) {
    const lastId = Buffer.from(cursor, "base64url").toString("utf8");
    const index = items.findIndex((item) => item.id === lastId);
    if (index === -1) throw invalidRequest("cursor: invalid cursor");
    start = index + 1;
  }
  const remaining = items.slice(start).filter(matches);
  const data = remaining.slice(0, limit);
  const last = data.at(-1);
  return {
    data,
    nextCursor: last && remaining.length > limit ? Buffer.from(last.id).toString("base64url") : null,
  };
}
