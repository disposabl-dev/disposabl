"use node";

import { createHash } from "node:crypto";
import { ConvexError, v } from "convex/values";
import forge from "node-forge";
import { internalAction } from "../../_generated/server";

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

    const certBags = pkcs12.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag] ?? [];
    const cert = certBags.find((bag) => bag.cert)?.cert;
    if (!cert) {
      throw new ConvexError("No X.509 certificate found inside the .p12 bundle.");
    }

    const certDer = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes();
    const sha1 = createHash("sha1").update(Buffer.from(certDer, "binary")).digest("hex").toUpperCase();
    const cnAttr = cert.subject.getField("CN");
    const identity =
      (typeof cnAttr?.value === "string" && cnAttr.value.trim()) || sha1;
    const expiresAt = cert.validity.notAfter.getTime();
    if (!Number.isFinite(expiresAt)) {
      throw new ConvexError("Certificate does not have a valid expiration date.");
    }

    return { sha1, identity, expiresAt };
  },
});
