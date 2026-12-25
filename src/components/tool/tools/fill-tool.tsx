"use client";

import type { ToolPage } from "@/locales/types";
import { EditTool } from "./edit-tool";

/** The editor, with the fields of a form first. */
export function FillTool({ tool }: { tool: ToolPage }) {
  return <EditTool tool={tool} />;
}
