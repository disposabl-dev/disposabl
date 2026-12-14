"use node";

import { createDecipheriv } from "node:crypto";
import { ConvexError } from "convex/values";
import type { Id } from "../_generated/dataModel";
import { env } from "../_generated/server";
import type { convex } from "../schema";
import { request } from "./http";

function convexToken(userId: Id<"users">, { teamId, sealedAccessToken }: typeof convex.type) {
  const key = Buffer.from(env.CONNECTIONS_ENCRYPTION_KEY ?? "", "base64");
  if (key.length !== 32) throw new ConvexError("The server cannot access saved Convex connections.");
  try {
    const packed = Buffer.from(sealedAccessToken, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, 12));
    decipher.setAAD(Buffer.from(`${userId}:convex:${teamId}`));
    decipher.setAuthTag(packed.subarray(-16));
    return Buffer.concat([decipher.update(packed.subarray(12, -16)), decipher.final()]).toString("utf8");
  } catch {
    throw new ConvexError("Reconnect Convex to create an app.");
  }
}

export async function verifyConvex(userId: Id<"users">, connection: typeof convex.type) {
  const token = convexToken(userId, connection);
  const scope = await request<{ type: string; teamId?: number }>("Convex", token, "/token_details");
  if (
    scope.type !== "teamToken" ||
    scope.teamId !== connection.teamId ||
    !Number.isSafeInteger(scope.teamId) ||
    scope.teamId < 1
  ) {
    throw new ConvexError("Reconnect Convex with a token for the selected team.");
  }
  return token;
}

export async function createProject(token: string, teamId: number, name: string) {
  const { id } = await request<{ id: number }>("Convex", token, `/teams/${teamId}/create_project`, {
    projectName: name,
    deploymentType: "prod",
  });
  if (!Number.isSafeInteger(id) || id < 1) throw new ConvexError("Convex did not return a project ID.");
  return id;
}
