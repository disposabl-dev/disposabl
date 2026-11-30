import { reply } from "../../../disposabl-kit/server/requests";
import { internal } from "../_generated/api";
import { httpAction } from "../_generated/server";

async function readBundle(request: Request) {
  const reader = request.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  if (reader) {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 4_000_000) {
        await reader.cancel();
        return null;
      }
      chunks.push(next.value);
    }
  }
  const body = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.length;
  }
  return body.buffer;
}

export const convexRelay = httpAction(async (ctx, request) => {
  const token = request.headers.get("Authorization")?.match(/^Bearer ([a-zA-Z0-9._-]{1,16000})$/)?.[1];
  if (!token) return reply({ message: "Deployment authentication is required." }, 401);
  const operation = request.headers.get("X-Disposabl-Operation") ?? "authorize";
  if (operation.length > 80) return reply({ message: "Invalid deployment operation." }, 400);
  try {
    let result;
    if (operation === "authorize") {
      result = await ctx.runAction(internal.deployments.convexRelay.authorize, { token });
    } else {
      const body = await readBundle(request);
      if (!body) return reply({ message: "Deployment request exceeds 4 MB." }, 413);
      result = await ctx.runAction(internal.deployments.convexRelay.forward, {
        token, operation, body, compressed: request.headers.get("X-Disposabl-Encoding") === "br",
      });
    }
    return new Response(result.body || null, {
      status: result.status, headers: { "Content-Type": "application/json", "Cache-Control": "no-store" },
    });
  } catch {
    return reply({ message: "Convex could not complete the deployment request." }, 502);
  }
});
