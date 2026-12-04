import { Suspense } from "react";
import type { Metadata } from "next";
import { Pause, Play } from "lucide-react";
import characters from "../../../public/willowbay/characters.json";
import { AuthForm } from "./auth-form";
import { Skeleton } from "@/components/skeleton";
import w from "../willowbay.module.css";
import s from "./login.module.css";

export const metadata: Metadata = { title: "Sign in · DigiShelf" };

const agents = [characters.cordelia, characters.askjoon, characters.david, characters.alexchoi];

export default function LoginPage({ searchParams }: PageProps<"/login">) {
  return (
    <main className={s.scene}>
      <div className={s.stage}>
        {agents.map(({ name, skin }) => (
          <figure key={skin} className={s.agent}>
            <span
              aria-hidden="true"
              className={s.sprite}
              style={{ backgroundImage: `url(/willowbay/assets/${skin}-dance.webp)` }}
            />
            <figcaption className={s.name}>{name}</figcaption>
          </figure>
        ))}
        <label className={s.playback}>
          <input type="checkbox" aria-label="Pause the dancers" />
          <Pause size={15} aria-hidden="true" />
          <Play size={15} aria-hidden="true" />
        </label>
      </div>
      <div className={s.layout}>
        <section className={s.card}>
          <div className={w.stack}>
            <h1 className={w.title}>Sign in to DigiShelf</h1>
            <p className={w.muted}>
              Create your DigiSelf from your Claude Code and Codex sessions and put it to work on the shelf.
            </p>
          </div>
          <Suspense fallback={<Skeleton label="Loading sign-in form" />}>
            <FormWithNext searchParams={searchParams} />
          </Suspense>
        </section>
      </div>
    </main>
  );
}

async function FormWithNext({ searchParams }: Pick<PageProps<"/login">, "searchParams">) {
  const { next } = await searchParams;
  return <AuthForm next={typeof next === "string" ? next : undefined} />;
}
