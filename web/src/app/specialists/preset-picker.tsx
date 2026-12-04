import { Check } from "lucide-react";

interface Preset {
  id: string;
  label: string;
  shortDesc: string;
}

export function PresetPicker<T extends Preset>({
  presets, activeId, onSelect,
}: {
  presets: T[];
  activeId: string;
  onSelect: (id: T["id"]) => void;
}) {
  return (
    <div className="spec-presets">
      {presets.map((preset) => (
        <button type="button" key={preset.id} aria-pressed={preset.id === activeId} onClick={() => onSelect(preset.id)}>
          <span className="spec-choice-title">
            <span className="spec-choice-mark" aria-hidden="true">{preset.id === activeId && <Check size={12} />}</span>
            {preset.label}
          </span>
          <span className="spec-choice-detail">{preset.shortDesc}</span>
        </button>
      ))}
    </div>
  );
}
