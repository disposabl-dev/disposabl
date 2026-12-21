import { Environment, SignedDataVerifier } from "@apple/app-store-server-library";
import { ConvexError } from "convex/values";
import { iosBundleId } from "../../features";
import { isSubscription, type Receipt } from "../../payments";
import type { VerifiedPurchase } from "./autumn";

// Apple Root CA - G3 from https://www.apple.com/certificateauthority/AppleRootCA-G3.cer
const appleRoot =
  "MIICQzCCAcmgAwIBAgIILcX8iNLFS5UwCgYIKoZIzj0EAwMwZzEbMBkGA1UEAwwSQXBwbGUgUm9vdCBDQSAtIEczMSYwJAYDVQQLDB1BcHBsZSBDZXJ0aWZpY2F0aW9uIEF1dGhvcml0eTETMBEGA1UECgwKQXBwbGUgSW5jLjELMAkGA1UEBhMCVVMwHhcNMTQwNDMwMTgxOTA2WhcNMzkwNDMwMTgxOTA2WjBnMRswGQYDVQQDDBJBcHBsZSBSb290IENBIC0gRzMxJjAkBgNVBAsMHUFwcGxlIENlcnRpZmljYXRpb24gQXV0aG9yaXR5MRMwEQYDVQQKDApBcHBsZSBJbmMuMQswCQYDVQQGEwJVUzB2MBAGByqGSM49AgEGBSuBBAAiA2IABJjpLz1AcqTtkyJygRMc3RCV8cWjTnHcFBbZDuWmBSp3ZHtfTjjTuxxEtX/1H7YyYl3J6YRbTzBPEVoA/VhYDKX1DyxNB0cTddqXl5dvMVztK517IDvYuVTZXpmkOlEKMaNCMEAwHQYDVR0OBBYEFLuw3qFYM4iapIqZ3r6966/ayySrMA8GA1UdEwEB/wQFMAMBAf8wDgYDVR0PAQH/BAQDAgEGMAoGCCqGSM49BAMDA2gAMGUCMQCD6cHEFl4aXTQY2e3v9GwOAEZLuN+yRhHFD/3meoyhpmvOwgPUnPWTxnS4at+qIxUCMG1mihDK1A3UT82NQz60imOlM27jbdoXt2QfyFMm+YhidDkLF1vLUagM6BgD56KyKA==";

// A subscription transaction without our account UUID (from a legacy app purchase
// or a StoreKit renewal/upgrade on a pre-existing subscription group) requires
// device-held Apple-signed JWS proof before binding ownership to an account.
export async function verifyLegacyRestore(
  receipt: Receipt,
  purchase: VerifiedPurchase,
  sandbox: boolean,
) {
  const hasDeviceProof = Boolean(receipt.restore || receipt.signedTransaction);
  if (
    !hasDeviceProof ||
    receipt.store !== purchase.store ||
    !purchase.legacyOwnership ||
    !isSubscription(purchase.product) ||
    purchase.revoked ||
    !purchase.expires ||
    purchase.expires <= Date.now()
  ) {
    throw new ConvexError("Restore an active subscription from the original store account.");
  }

  // Play already authenticated the secret purchase token. Its SHA-256 digest
  // is stable across renewals. Do not retain the raw token in the database.
  if (purchase.store === "google") return;

  const proof = receipt.signedTransaction;
  if (!proof || proof.length > 32768) throw new ConvexError("Missing signed Apple transaction.");
  const effectiveSandbox = purchase.sandbox ?? sandbox;
  const verifier = new SignedDataVerifier(
    [Buffer.from(appleRoot, "base64")],
    true,
    effectiveSandbox ? Environment.SANDBOX : Environment.PRODUCTION,
    iosBundleId,
    6805446871,
  );
  const verified = await verifier.verifyAndDecodeTransaction(proof);
  if (
    verified.transactionId !== purchase.order ||
    verified.originalTransactionId !== purchase.account ||
    verified.productId !== purchase.product.id ||
    verified.inAppOwnershipType !== "PURCHASED"
  ) {
    throw new ConvexError("This receipt does not match the subscription.");
  }
}
