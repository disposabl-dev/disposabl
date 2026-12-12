import { useState, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";
import { makeFunctionReference as ref } from "convex/server";
import { useAuthActions } from "@convex-dev/auth/react";
import {
  useSignInWithUsernamePassword,
  useSignUpWithUsernamePassword,
} from "@convex-dev/auth/methods/username-password/react";

const login = { signInWithUsernamePassword: ref<"mutation">("auth:signInWithUsernamePassword") };
const register = { signUpWithUsernamePassword: ref<"mutation">("auth:signUpWithUsernamePassword") };

export default function Account({ children }: { children: ReactNode }) {
  const { isAuthenticated, isLoading } = useConvexAuth();
  const { signOut } = useAuthActions();
  if (isLoading) return <p>Connecting…</p>;
  if (!isAuthenticated) return <SignIn />;
  return (
    <>
      <p>Signed in</p>
      {children}
      <button onClick={() => void signOut()}>Sign out</button>
    </>
  );
}

function SignIn() {
  const { signIn, pending: signingIn } = useSignInWithUsernamePassword(login);
  const { signUp, pending: signingUp } = useSignUpWithUsernamePassword(register);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const pending = signingIn || signingUp;

  async function submit(create: boolean) {
    if (pending) return;
    setError("");
    const result = await (create ? signUp : signIn)({ username: username.trim(), password });
    if (result.status === "error") {
      setError(result.userError.error === "PASSWORD_TOO_SHORT"
        ? "Use at least " + result.userError.minimumLength + " characters for your password."
        : "Check your username and password and try again.");
    }
  }

  return (
    <form onSubmit={e => { e.preventDefault(); void submit(false); }}>
      <label htmlFor="username">Username</label>
      <input id="username" autoComplete="username" value={username}
        onChange={e => setUsername(e.currentTarget.value)} required />
      <label htmlFor="password">Password</label>
      <input id="password" type="password" autoComplete="current-password" value={password}
        onChange={e => setPassword(e.currentTarget.value)} required />
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={pending}>Sign in</button>
      <button type="button" disabled={pending} onClick={() => void submit(true)}>Create account</button>
    </form>
  );
}
