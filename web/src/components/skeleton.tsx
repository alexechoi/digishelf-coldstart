/** Layout-preserving placeholder shared by async pages, forms and account data. */
export function Skeleton({ rows = 3, inline = false, label = "Loading" }: { rows?: number; inline?: boolean; label?: string }) {
  return <span className={`ds-skeleton ${inline ? "ds-skeleton-inline" : ""}`} role="status" aria-label={label}>
    {Array.from({ length: rows }, (_, i) => <span className="ds-skeleton-line" aria-hidden="true" key={i} />)}
  </span>;
}
