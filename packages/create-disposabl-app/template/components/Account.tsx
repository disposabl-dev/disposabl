import { One, useKeyboardValues } from "one";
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
  const { height } = useKeyboardValues();
  const [create, setCreate] = useState(false);
  const { signIn, pending: signingIn } = useSignInWithUsernamePassword(login);
  const { signUp, pending: signingUp } = useSignUpWithUsernamePassword(register);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const pending = signingIn || signingUp;

  async function submit() {
    if (pending) return;
    One.Keyboard.dismiss();
    setError("");
    const result = await (create ? signUp : signIn)({ username: username.trim(), password });
    if (result.status === "error") {
      setError(result.userError.error === "PASSWORD_TOO_SHORT"
        ? "Use at least " + result.userError.minimumLength + " characters for your password."
        : "Check your username and password and try again.");
    }
  }

  return (
    <form motion={{ paddingBottom: height }} onSubmit={e => { e.preventDefault(); void submit(); }}>
      <button type="button" className="switch" disabled={pending}
        onClick={() => { setCreate(!create); setError(""); }}>
        {create ? "Already registered? Sign in" : "New here? Create account"}
      </button>
      <label htmlFor="username">Username</label>
      <input id="username" autoComplete="username" autoCapitalize="none" autoCorrect="off" value={username}
        onChange={e => setUsername(e.currentTarget.value)} required />
      <label htmlFor="password">Password</label>
      <input id="password" type="password" autoComplete={create ? "new-password" : "current-password"} value={password}
        onChange={e => setPassword(e.currentTarget.value)} required />
      {error && <p role="alert">{error}</p>}
      <button type="submit" disabled={pending}>{create ? "Create account" : "Sign in"}</button>
    </form>
  );
}
