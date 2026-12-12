import { useState } from "react";
import { makeFunctionReference } from "convex/server";
import { useAction } from "convex/react";
import { ConvexError } from "convex/values";

const checkout = makeFunctionReference<"action", {}, string>("billing:checkout");

export default function Checkout() {
  const start = useAction(checkout);
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  async function prepare() {
    setPending(true);
    setError("");
    try {
      setUrl(await start({}));
    } catch (e) {
      setError(e instanceof ConvexError ? String(e.data) : "Checkout unavailable.");
    } finally {
      setPending(false);
    }
  }
  if (url) return <a href={url}>Continue to secure checkout</a>;
  return (
    <>
      <button disabled={pending} onClick={() => void prepare()}>Start checkout</button>
      {error && <p role="alert">{error}</p>}
    </>
  );
}
