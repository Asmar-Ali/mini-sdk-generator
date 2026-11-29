export class HttpError extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    message: string,
  ) {
    super(message);
  }
}

export const invalidRequest = (message: string) => new HttpError(400, "invalid_request", message);
export const notFound = (message: string) => new HttpError(404, "not_found", message);
export const conflict = (type: string, message: string) => new HttpError(409, type, message);
