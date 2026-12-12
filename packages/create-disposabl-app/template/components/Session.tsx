import { useEffect, useState, type ReactNode } from "react";
import { ConvexReactClient } from "convex/react";
import { makeFunctionReference as ref } from "convex/server";
import { ConvexAuthProvider, type ConvexAuthApi } from "@convex-dev/auth/react";
import Account from "./Account";

const auth: ConvexAuthApi = {
  refreshSession: ref("auth:refreshSession"),
  signOut: ref("auth:signOut"),
  isAuthenticated: ref("auth:isAuthenticated"),
};

export default function Session({ children }: { children?: ReactNode }) {
  const url = process.env.VITE_CONVEX_URL;
  const [client, setClient] = useState<ConvexReactClient | null>(null);
  useEffect(() => {
    if (!url) return;
    const connection = new ConvexReactClient(url);
    setClient(connection);
    return () => { void connection.close(); };
  }, [url]);

  if (!url) return <p>Run bun run dev to connect Convex and enable sign-in.</p>;
  if (!client) return <p>Connecting…</p>;
  return (
    <ConvexAuthProvider client={client} api={auth} ambientSignIns={[]}>
      <Account>{children}</Account>
    </ConvexAuthProvider>
  );
}
