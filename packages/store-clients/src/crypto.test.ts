import { describe, expect, test } from "bun:test";
import { bytesToBase64, md5Hex, normalizePemPrivateKey, verifyAppleWebhookSignature } from "./crypto";
import { parsePlayServiceAccountJson } from "./play/index";

describe("crypto", () => {
  test("verifyAppleWebhookSignature validates HMAC-SHA256 hex headers", async () => {
    const secret = "whsec_test_secret_123";
    const payload = JSON.stringify({ data: { type: "appStoreVersionAppVersionStateUpdated" } });
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const mac = new Uint8Array(
      await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload)),
    );
    const hex = Array.from(mac)
      .map((b) => b.toString(16).padStart(2, "0"))
      .join("");

    expect(await verifyAppleWebhookSignature(payload, secret, `hmacsha256=${hex}`)).toBe(true);
    expect(await verifyAppleWebhookSignature(payload, secret, hex)).toBe(true);
    expect(await verifyAppleWebhookSignature(payload, "wrong", `hmacsha256=${hex}`)).toBe(false);
    expect(await verifyAppleWebhookSignature(payload, secret, "hmacsha256=deadbeef")).toBe(false);
  });

  test("md5Hex computes standard RFC 1321 digests", () => {
    const enc = new TextEncoder();
    expect(md5Hex(enc.encode(""))).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(md5Hex(enc.encode("abc"))).toBe("900150983cd24fb0d6963f7d28e17f72");
    expect(md5Hex(enc.encode("hello world"))).toBe("5eb63bbbe01eeed093cb22bb8f5acdc3");
  });

  test("normalizePemPrivateKey handles escaped newlines, outer quotes, and base64 PEMs", () => {
    const rawPem =
      "-----BEGIN PRIVATE KEY-----\nMIGHAgEAMBMGByqGSM49AgEGCCqGSM49AwEH\n-----END PRIVATE KEY-----";
    const escaped = `"${rawPem.replace(/\n/g, "\\n")}"`;
    const base64Pem = bytesToBase64(new TextEncoder().encode(rawPem));
    expect(normalizePemPrivateKey(escaped)).toBe(rawPem);
    expect(normalizePemPrivateKey(base64Pem)).toBe(rawPem);
  });

  test("parsePlayServiceAccountJson handles raw and base64-encoded service accounts", () => {
    const json = JSON.stringify({
      type: "service_account",
      project_id: "demo-project",
      client_email: "svc@demo-project.iam.gserviceaccount.com",
      private_key: "-----BEGIN PRIVATE KEY-----\\nMIGH\\n-----END PRIVATE KEY-----",
    });
    const base64Json = bytesToBase64(new TextEncoder().encode(json));
    expect(parsePlayServiceAccountJson(json).client_email).toBe(
      "svc@demo-project.iam.gserviceaccount.com",
    );
    expect(parsePlayServiceAccountJson(base64Json).project_id).toBe("demo-project");
  });
});
