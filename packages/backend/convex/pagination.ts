import { ConvexError } from "convex/values";

export function validatePageSize(numItems: number) {
  if (!Number.isInteger(numItems) || numItems < 1 || numItems > 100) {
    throw new ConvexError("Choose a page size from 1 to 100.");
  }
}
