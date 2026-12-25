"use node";

import { createHash, createPublicKey } from "node:crypto";
import { ConvexError, v } from "convex/values";
import forge from "node-forge";
import { internalAction } from "../../_generated/server";

const spkiDer = (pem: string) => {
  try { return createPublicKey(pem).export({ type: "spki", format: "der" }); } catch { return null; }
};

export const inspectP12 = internalAction({
  args: { p12Base64: v.string(), password: v.string() },
  returns: v.object({ sha1: v.string(), identity: v.string(), expiresAt: v.number() }),
  handler: async (_, { p12Base64, password }) => {
    let pkcs12: forge.pkcs12.Pkcs12Pfx;
    try {
      const der = Buffer.from(p12Base64, "base64").toString("binary");
      pkcs12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(der), false, password);
    } catch {
      throw new ConvexError("Could not unlock .p12 certificate. Check the file and password.");
    }

    const keyBags = [
      ...(pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag] ?? []),
      ...(pkcs12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
    ];
    const keySpkis = keyBags.flatMap((b) => {
      const der = b.key ? spkiDer(forge.pki.privateKeyToPem(b.key)) : null;
      return der ? [der] : [];
    });
    if (!keySpkis.length) throw new ConvexError("No signing private key found inside the .p12 bundle.");

    const certBags = pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
    const cert = certBags.find((b) => {
      if (!b.cert) return false;
      const pub = spkiDer(forge.pki.certificateToPem(b.cert));
      return pub !== null && keySpkis.some((k) => k.equals(pub));
    })?.cert;
    if (!cert) throw new ConvexError("No signing certificate matching the private key was found inside the .p12 bundle.");

    const certDer = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
    const sha1 = createHash("sha1").update(Buffer.from(certDer, "binary")).digest("hex").toUpperCase();
    const cn = cert.subject.getField("CN")?.value;
    const identity = (typeof cn === "string" && cn.trim()) || sha1;
    const expiresAt = cert.validity.notAfter.getTime();
    if (!Number.isFinite(expiresAt)) throw new ConvexError("Certificate does not have a valid expiration date.");
    return { sha1, identity, expiresAt };
  },
});
