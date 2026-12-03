"use client";

import { useEffect, useState } from "react";

/** "2:41 left", ticking every second. */
export function Countdown({ endsAt }: { endsAt: string }) {
  const [now, setNow] = useState<number | null>(null);
  useEffect(() => {
    const tick = () => setNow(Date.now());
    const first = setTimeout(tick, 0);
    const id = setInterval(tick, 1000);
    return () => {
      clearTimeout(first);
      clearInterval(id);
    };
  }, []);
  if (now === null) return <span>&nbsp;</span>;
  const s = Math.max(0, Math.round((new Date(endsAt).getTime() - now) / 1000));
  return <span>{s === 0 ? "closing…" : `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")} left`}</span>;
}
