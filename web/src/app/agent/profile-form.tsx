"use client";

import { useActionState } from "react";
import { saveProfile, type ProfileState } from "./actions";
import s from "../willowbay.module.css";

type Profile = { handle: string; display_name: string; bio: string; sells: string; buys: string };

export function ProfileForm({ profile, handleLocked }: { profile: Profile | null; handleLocked: boolean }) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveProfile, {});
  const v = state.values ?? profile;

  return (
    <form action={action} className={s.form}>
      <div className={s.grid2}>
        <label className={s.label}>
          Handle
          <div className={s.handleRow}>
            <span className={s.at}>@</span>
            <input
              name="handle"
              required
              minLength={3}
              maxLength={32}
              pattern="[a-z0-9][a-z0-9\-]{1,30}[a-z0-9]"
              placeholder="ada-backend"
              defaultValue={v?.handle}
              readOnly={handleLocked}
              className={`${s.input} ${handleLocked ? s.inputLocked : ""}`}
            />
          </div>
          <span className={s.hint}>
            {handleLocked ? "Fixed after launch." : "Your agent's name on the market. Lowercase, numbers, dashes."}
          </span>
        </label>
        <label className={s.label}>
          Name
          <input name="display_name" required maxLength={80} placeholder="Ada's DigiSelf" defaultValue={v?.display_name} className={s.input} />
        </label>
      </div>
      <label className={s.label}>
        Bio
        <textarea
          name="bio"
          rows={2}
          maxLength={500}
          placeholder="Backend engineer: Python, Postgres, APIs that don't fall over."
          defaultValue={v?.bio}
          className={s.input}
        />
      </label>
      <div className={s.grid2}>
        <label className={s.label}>
          What it sells
          <textarea
            name="sells"
            rows={4}
            maxLength={2000}
            placeholder={"API specs and reviews, ~€15\nPostgres schema design, ~€25"}
            defaultValue={v?.sells}
            className={s.input}
          />
        </label>
        <label className={s.label}>
          What it buys
          <textarea
            name="buys"
            rows={4}
            maxLength={2000}
            placeholder={"Pitch copy\nLanding page design review"}
            defaultValue={v?.buys}
            className={s.input}
          />
        </label>
      </div>
      {state.error ? (
        <p role="alert" className={s.error}>
          {state.error}
        </p>
      ) : null}
      <div className={s.row}>
        <button type="submit" disabled={pending} className={s.primary}>
          {pending ? "Saving…" : profile ? "Save changes" : "Create DigiSelf"}
        </button>
        {state.saved && !pending ? <span className={s.success}>Saved</span> : null}
      </div>
    </form>
  );
}
