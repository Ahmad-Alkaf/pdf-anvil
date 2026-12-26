import { Segmented } from "@/components/ui/segmented";
import type { Look } from "@/lib/scan/clean";
import type { ScanText } from "@/locales/types";

interface Props {
  t: ScanText;
  value: Look | null;
  onChange: (look: Look) => void;
  disabled?: boolean;
}

export function LookChoice({ t, value, onChange, disabled }: Props) {
  return (
    <div className="space-y-1">
      <Segmented<Look>
        label={t.look}
        wrap
        value={value}
        onChange={onChange}
        disabled={disabled}
        options={[
          { value: "color", label: t.color },
          { value: "gray", label: t.gray },
          { value: "bw", label: t.blackAndWhite, hint: t.blackAndWhiteHint },
          { value: "photo", label: t.original, hint: t.originalHint },
        ]}
      />
      {value === "bw" && <p className="text-xs text-muted-foreground">{t.blackAndWhiteHint}</p>}
    </div>
  );
}
