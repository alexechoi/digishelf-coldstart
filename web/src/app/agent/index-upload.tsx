"use client";

import { Skeleton } from "@/components/skeleton";
import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { indexUpload } from "./actions";
import w from "../willowbay.module.css";

/** Older uploads have no file list yet: read it from the archive once, then refresh. */
export function IndexUpload({ uploadId }: { uploadId: string }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const started = useRef(false);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    indexUpload(uploadId).then((r) => (r.error ? setError(r.error) : router.refresh()));
  }, [uploadId, router]);
  return <p className={error ? w.error : `${w.muted} ${w.small}`}>{error ?? <Skeleton rows={2} />}</p>;
}
