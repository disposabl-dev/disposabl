"use node";

import { createHash, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { ConvexError, v } from "convex/values";
import sodium from "libsodium-wrappers";
import forge from "node-forge";
import { internalAction } from "../../_generated/server";

const spkiDer = (pem: string) => {
  try {
    return createPublicKey(pem).export({ type: "spki", format: "der" });
  } catch {
    return null;
  }
};

export const inspectP12 = internalAction({
  args: { p12Base64: v.string(), password: v.string() },
  returns: v.object({ sha1: v.string(), identity: v.string(), expiresAt: v.number() }),
  handler: async (_, { p12Base64, password }) => {
    let pfx: forge.pkcs12.Pkcs12Pfx;
    try {
      pfx = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(Buffer.from(p12Base64, "base64").toString("binary")), false, password);
    } catch {
      throw new ConvexError("Could not unlock .p12 certificate. Check the file and password.");
    }
    const keys = [forge.pki.oids.pkcs8ShroudedKeyBag, forge.pki.oids.keyBag]
      .flatMap((t) => pfx.getBags({ bagType: t })[t] ?? [])
      .flatMap((b) => {
        const d = b.key ? spkiDer(forge.pki.privateKeyToPem(b.key)) : null;
        return d ? [d] : [];
      });
    if (!keys.length) throw new ConvexError("No signing private key found inside the .p12 bundle.");

    const cert = (pfx.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? []).find((b) => {
      const pub = b.cert ? spkiDer(forge.pki.certificateToPem(b.cert)) : null;
      return pub !== null && keys.some((k) => k.equals(pub));
    })?.cert;
    if (!cert) throw new ConvexError("No signing certificate matching the private key was found inside the .p12 bundle.");

    const sha1 = createHash("sha1").update(Buffer.from(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes(), "binary")).digest("hex").toUpperCase();
    const cn = cert.subject.getField("CN")?.value;
    const expiresAt = cert.validity.notAfter.getTime();
    if (!Number.isFinite(expiresAt)) throw new ConvexError("Certificate does not have a valid expiration date.");
    return { sha1, identity: (typeof cn === "string" && cn.trim()) || sha1, expiresAt };
  },
});

function generateAndroidKeystore() {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const priv = forge.pki.privateKeyFromPem(privateKey.export({ type: "pkcs1", format: "pem" }).toString());
  const cert = forge.pki.createCertificate();
  cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
  const serial = randomBytes(16);
  serial[0] = (serial[0] & 0x7f) | 0x01;
  cert.serialNumber = serial.toString("hex");
  cert.validity.notBefore = new Date();
  cert.validity.notAfter = new Date(Date.now() + 10_000 * 86_400_000);
  const attrs = [{ name: "commonName", value: "Disposabl Upload Key" }];
  cert.setSubject(attrs);
  cert.setIssuer(attrs);
  cert.sign(priv, forge.md.sha256.create());
  const password = randomBytes(24).toString("base64url");
  const asn1 = forge.pkcs12.toPkcs12Asn1(priv, [cert], password, {
    friendlyName: "upload",
    algorithm: "3des",
    generateLocalKeyId: true,
  });
  return {
    keystoreBase64: Buffer.from(forge.asn1.toDer(asn1).getBytes(), "binary").toString("base64"),
    password,
    alias: "upload",
  };
}

export const sealGithubSecrets = internalAction({
  args: {
    publicKey: v.string(),
    entries: v.array(v.object({ name: v.string(), value: v.string() })),
  },
  returns: v.array(v.object({ name: v.string(), encryptedValue: v.string() })),
  handler: async (_, { publicKey, entries }) => {
    await sodium.ready;
    const enc = sodium.base64_variants.ORIGINAL;
    const recipient = sodium.from_base64(publicKey, enc);
    return entries.map(({ name, value }) => ({
      name,
      encryptedValue: sodium.to_base64(sodium.crypto_box_seal(value, recipient), enc),
    }));
  },
});

export const generateAppKeys = internalAction({
  args: { ota: v.boolean(), androidKeystore: v.boolean() },
  returns: v.object({
    otaPem: v.optional(v.string()),
    androidKeystore: v.optional(v.object({ alias: v.string(), base64: v.string(), password: v.string() })),
  }),
  handler: async (_, { ota, androidKeystore }) => ({
    ...(ota
      ? { otaPem: generateKeyPairSync("ed25519").privateKey.export({ type: "pkcs8", format: "pem" }).toString() }
      : {}),
    ...(androidKeystore
      ? (() => {
          const { keystoreBase64: base64, password, alias } = generateAndroidKeystore();
          return { androidKeystore: { alias, base64, password } };
        })()
      : {}),
  }),
});
