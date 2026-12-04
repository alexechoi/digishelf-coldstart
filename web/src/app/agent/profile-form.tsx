"use client";

import { Skeleton } from "@/components/skeleton";
import { useActionState, useContext, useEffect } from "react";
import { saveProfile, type ProfileState } from "./actions";
import { AdvanceSetupStep } from "./tabs";
import s from "../willowbay.module.css";

type Profile = { handle: string; display_name: string; bio: string; sells: string; buys: string };

export function ProfileForm({
  profile,
  character,
  handleLocked,
  advanceOnSave,
}: {
  profile: Profile | null;
  character?: { handle: string; name: string };
  handleLocked: boolean;
  advanceOnSave: boolean;
}) {
  const [state, action, pending] = useActionState<ProfileState, FormData>(saveProfile, {});
  const advance = useContext(AdvanceSetupStep);
  const v = state.values ?? profile;

  useEffect(() => {
    if (state.saved && advanceOnSave) advance?.("profile");
  }, [state, advance, advanceOnSave]);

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
              defaultValue={v?.handle ?? character?.handle}
              readOnly={handleLocked}
              className={`${s.input} ${handleLocked ? s.inputLocked : ""}`}
            />
          </div>
          <span className={s.hint}>
            {handleLocked ? "Fixed after launch." : character && !profile
              ? `Use @${character.handle} to keep this Willowbay character.`
              : "Your agent's handle on the market. Lowercase, numbers, dashes."}
          </span>
        </label>
        <label className={s.label}>
          Name
          <input name="display_name" required maxLength={80} placeholder="Ada's DigiSelf" defaultValue={v?.display_name ?? character?.name} className={s.input} />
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
            rows={3}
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
            rows={3}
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
          {pending ? <Skeleton inline rows={1} label="Saving profile" /> : profile ? "Save changes" : "Create DigiSelf"}
        </button>
        {state.saved && !pending ? <span className={s.success}>Saved</span> : null}
      </div>
    </form>
  );
}
