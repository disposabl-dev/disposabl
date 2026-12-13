import { defineSchema } from "convex/server";
import { authTables } from "@disposabl/kit/server/auth/schema";

export default defineSchema({ ...authTables });
