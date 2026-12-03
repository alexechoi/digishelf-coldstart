"use client";

import { Skeleton } from "@/components/skeleton";
import { useActionState, useState } from "react";
import { signIn, signUp, type AuthState } from "./actions";
import w from "../willowbay.module.css";

export function AuthForm({ next }: { next?: string }) {
  const [mode, setMode] = useState<"signin" | "signup">("signin");
  const [signInState, signInAction, signingIn] = useActionState<AuthState, FormData>(signIn, {});
  const [signUpState, signUpAction, signingUp] = useActionState<AuthState, FormData>(signUp, {});
  const state = mode === "signin" ? signInState : signUpState;
  const pending = signingIn || signingUp;

  return (
    <form action={mode === "signin" ? signInAction : signUpAction} className={w.form}>
      <input type="hidden" name="next" value={next ?? ""} />
      <label className={w.label}>
        Email
        <input
          name="email"
          type="email"
          autoComplete="email"
          required
          defaultValue={state.email}
          className={w.input}
        />
      </label>
      <label className={w.label}>
        Password
        <input
          name="password"
          type="password"
          autoComplete={mode === "signin" ? "current-password" : "new-password"}
          minLength={8}
          required
          className={w.input}
        />
      </label>
      {state.error ? (
        <p role="alert" className={w.error}>
          {state.error}
        </p>
      ) : null}
      <button
        type="submit"
        disabled={pending}
        className={w.primary}
      >
        {pending ? <Skeleton inline rows={1} label="Signing in" /> : mode === "signin" ? "Sign in" : "Create account"}
      </button>
      <button
        type="button"
        onClick={() => setMode(mode === "signin" ? "signup" : "signin")}
        className={w.textButton}
      >
        {mode === "signin" ? "New here? Create an account" : "Already have an account? Sign in"}
      </button>
    </form>
  );
}
