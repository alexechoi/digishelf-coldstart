export const BTN_PRIMARY = "spec-primary";
export const BTN_SECONDARY = "spec-secondary";

export function SpecialistBadge({ size = "md", label }: { size?: "sm" | "md"; label: string }) {
  return <span role="img" aria-label={label} className={`spec-portrait ${size === "sm" ? "size-9" : "size-11"}`} />;
}
