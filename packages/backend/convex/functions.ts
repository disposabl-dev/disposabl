import { createExposedBuilders } from "@disposabl/kit/server/lib/functions";
import { internalAction, query } from "./_generated/server";
import { machines } from "./machines";

export const { mutation, internalMutation, internalQuery } = machines;
export { internalAction, query };

export const platform = createExposedBuilders({
  internalQuery,
  internalMutation,
  internalAction,
});
