// Draws edits on a file with no form fields, through the save of the editor.
import type { EditOp } from "@/lib/pdf/edit";
import type { PdfForm } from "@/lib/pdf/form/model";
import { saveEditor } from "@/lib/pdf/form/save";
import type { Progress } from "@/lib/pdf/progress";
import { makeEngine } from "./engine";

const engine = makeEngine();
const form: PdfForm = { widgets: [], initial: new Map(), dynamicXfa: false, calculates: false, signed: false, permissions: { encrypted: false, fill: true, modify: true } };
const notEncrypted = () => Promise.reject(new Error("the file is not encrypted"));

export const applyEdits = (bytes: Uint8Array, edits: readonly EditOp[], onProgress?: Progress) =>
  saveEditor({ bytes, form, values: new Map(), edits, lock: false }, engine, { decrypt: notEncrypted, restore: notEncrypted }, onProgress);
