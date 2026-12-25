"use node";

import { createHash, createPublicKey } from "node:crypto";
import { ConvexError, v } from "convex/values";
import forge from "node-forge";
import { internalAction } from "../../_generated/server";

function spkiDerFromPem(pem: string): Buffer | null {
  try {
    return createPublicKey(pem).export({ type: "spki", format: "der" });
  } catch {
    return null;
  }
}

export const inspectP12 = internalAction({
  args: {
    p12Base64: v.string(),
    password: v.string(),
  },
  returns: v.object({
    sha1: v.string(),
    identity: v.string(),
    expiresAt: v.number(),
  }),
  handler: async (_, { p12Base64, password }) => {
    let der: string;
    try {
      der = Buffer.from(p12Base64, "base64").toString("binary");
    } catch {
      throw new ConvexError("Certificate .p12 is not valid base64.");
    }
    let pkcs12: forge.pkcs12.Pkcs12Pfx;
    try {
      const asn1 = forge.asn1.fromDer(der);
      pkcs12 = forge.pkcs12.pkcs12FromAsn1(asn1, false, password);
    } catch {
      throw new ConvexError("Could not unlock .p12 certificate. Check the file and password.");
    }

    const keyBags = [
      ...(pkcs12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[
        forge.pki.oids.pkcs8ShroudedKeyBag
      ] ?? []),
      ...(pkcs12.getBags({ bagType: forge.pki.oids.keyBag })[forge.pki.oids.keyBag] ?? []),
    ];
    const keySpkis: Buffer[] = [];
    for (const bag of keyBags) {
      if (!bag.key) continue;
      const pem = forge.pki.privateKeyToPem(bag.key);
      const spki = spkiDerFromPem(pem);
      if (spki) keySpkis.push(spki);
    }
    if (keySpkis.length === 0) {
      throw new ConvexError("No signing private key found inside the .p12 bundle.");
    }

    const certBags = pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
    const matchedCert = certBags.find((bag) => {
      if (!bag.cert) return false;
      const certSpki = spkiDerFromPem(forge.pki.certificateToPem(bag.cert));
      return certSpki !== null && keySpkis.some((keySpki) => keySpki.equals(certSpki));
    })?.cert;

    if (!matchedCert) {
      throw new ConvexError("No signing certificate matching the private key was found inside the .p12 bundle.");
    }

    const certDer = forge.asn1.toDer(forge.pki.certificateToAsn1(matchedCert)).getBytes();
    const sha1 = createHash("sha1").update(Buffer.from(certDer, "binary")).digest("hex").toUpperCase();
    const cnAttr = matchedCert.subject.getField("CN");
    const identity = (typeof cnAttr?.value === "string" && cnAttr.value.trim()) || sha1;
    const expiresAt = matchedCert.validity.notAfter.getTime();
    if (!Number.isFinite(expiresAt)) {
      throw new ConvexError("Certificate does not have a valid expiration date.");
    }

    return { sha1, identity, expiresAt };
  },
});
