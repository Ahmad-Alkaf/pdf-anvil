import { BookOpen, ClipboardPen, Combine, FileDown, ImagePlus, Images, LayoutGrid, Lock, LockOpen, PenLine, RotateCw, Scissors } from "lucide-react";
import type { ToolIcon } from "@/lib/tools";

const ICONS = { Combine, Scissors, RotateCw, LayoutGrid, ImagePlus, Images, BookOpen, FileDown, LockOpen, Lock, PenLine, ClipboardPen } as const;

export function ToolIconGlyph({ icon, className }: { icon: ToolIcon; className?: string }) {
  const Icon = ICONS[icon];
  return <Icon className={className} aria-hidden="true" />;
}
