export const BTN_PRIMARY =
  "inline-flex items-center justify-center gap-2 rounded-lg border-2 border-black bg-[#333333] text-[#fafafa] shadow-[0_4px_0_0_#000] hover:bg-[#404040] active:translate-y-1 active:shadow-none active:duration-0 transition-[translate,box-shadow,background-color] duration-200 h-12 px-6 text-base font-medium select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:opacity-45 disabled:pointer-events-none";

export const BTN_SECONDARY =
  "inline-flex items-center justify-center gap-2 rounded-lg border-2 border-black bg-white text-[#171717] shadow-[0_4px_0_0_#000] hover:bg-[#f5f5f5] active:translate-y-1 active:shadow-none active:duration-0 transition-[translate,box-shadow,background-color] duration-200 h-12 px-6 text-base font-medium select-none cursor-pointer focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-black disabled:opacity-45 disabled:pointer-events-none";

export function SpecialistBadge({
  size = "md",
  ring = "blue",
  label = "Hosted Specialist Capsule",
}: {
  size?: "sm" | "md" | "lg" | "full";
  ring?: "blue" | "white";
  label?: string;
}) {
  const sizeClass =
    size === "sm"
      ? "size-9"
      : size === "md"
        ? "size-11"
        : size === "lg"
          ? "size-14"
          : "size-full";
  const ringClass =
    ring === "white"
      ? "ring-2 ring-white shadow-md"
      : "ring-2 ring-inset ring-[#2f78dc] shadow-sm";

  return (
    <span
      role="img"
      aria-label={label}
      className={`grid place-items-center overflow-hidden rounded-full bg-[#5099f9] text-white shrink-0 ${sizeClass} ${ringClass}`}
    >
      <svg
        viewBox="0 0 36 36"
        className="size-[68%]"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.4"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <path d="M18 4.5 29.5 11v14L18 31.5 6.5 25V11L18 4.5Z" fill="rgba(255,255,255,0.14)" />
        <path d="M12.5 18.5 16.3 22.3 24 14.2" />
        <circle cx="18" cy="10" r="1.4" fill="currentColor" stroke="none" />
      </svg>
    </span>
  );
}
