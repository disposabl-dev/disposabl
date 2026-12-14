import { ConvexError } from "convex/values";

export class HttpError extends ConvexError<string> {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

export function ensure(value: unknown, message: string, status?: number): asserts value {
  if (!value) throw status ? new HttpError(message, status) : new ConvexError(message);
}
