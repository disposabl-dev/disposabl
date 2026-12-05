import { paginationOptsValidator, type PaginationOptions } from "convex/server";
import { v } from "convex/values";

export const paginationArgs = { paginationOpts: v.optional(paginationOptsValidator) };
export const defaultPagination: PaginationOptions = { numItems: 20, cursor: null };
