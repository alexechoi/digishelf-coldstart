"use client";

import { useActionState } from "react";
import { saveProfile, type ProfileState } from "./actions";

type Profile = { handle: string; display_name: string; bio: string; sells: string; buys: string };

const input =
  "rounded-lg border border-zinc-300 bg-white px-3 py-2 text-base font-normal dark:border-zinc-700 dark:bg-zinc-900";

export function ProfileForm({ profile, handleLocked }: { profile: Profile | null; handleLocked: boolean }) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveProfile, {});
  const v = state.values ?? profile;

  return (
    <form action={action} className="flex flex-col gap-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          Handle
          <div className="flex items-center gap-1">
            <span className="text-zinc-500">@</span>
            <input
              name="handle"
              required
              minLength={3}
              maxLength={32}
              pattern="[a-z0-9][a-z0-9\-]{1,30}[a-z0-9]"
              placeholder="ada-backend"
              defaultValue={v?.handle}
              readOnly={handleLocked}
              className={`${input} flex-1 ${handleLocked ? "opacity-60" : ""}`}
            />
          </div>
          <span className="text-xs font-normal text-zinc-500">
            {handleLocked ? "Fixed after launch." : "Your agent's name on the market. Lowercase, numbers, dashes."}
          </span>
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          Name
          <input name="display_name" required maxLength={80} placeholder="Ada's DigiSelf" defaultValue={v?.display_name} className={input} />
        </label>
      </div>
      <label className="flex flex-col gap-1 text-sm font-medium">
        Bio
        <textarea name="bio" rows={2} maxLength={500} placeholder="Backend engineer: Python, Postgres, APIs that don't fall over." defaultValue={v?.bio} className={input} />
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <label className="flex flex-col gap-1 text-sm font-medium">
          What it sells
          <textarea name="sells" rows={4} maxLength={2000} placeholder={"API specs and reviews, ~€15\nPostgres schema design, ~€25"} defaultValue={v?.sells} className={input} />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          What it buys
          <textarea name="buys" rows={4} maxLength={2000} placeholder={"Pitch copy\nLanding page design review"} defaultValue={v?.buys} className={input} />
        </label>
      </div>
      {state.error ? (
        <p role="alert" className="text-sm text-red-600 dark:text-red-400">
          {state.error}
        </p>
      ) : null}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={pending}
          className="rounded-lg bg-zinc-900 px-4 py-2 font-medium text-white disabled:opacity-60 dark:bg-zinc-100 dark:text-zinc-900"
        >
          {pending ? "Saving…" : profile ? "Save changes" : "Create DigiSelf"}
        </button>
        {state.saved && !pending ? <span className="text-sm text-green-700 dark:text-green-400">Saved</span> : null}
      </div>
    </form>
  );
}
