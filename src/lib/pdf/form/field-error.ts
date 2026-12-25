import { PdfError } from "../errors";
import { fieldTitle, type FormWidget } from "./model";

/** An error about fields: the page takes the user to them. */
export class FieldError extends PdfError {
  constructor(
    code: "field-too-long" | "field-covered" | "field-lost" | "unsupported-characters",
    readonly widgets: readonly FormWidget[],
    /** `field-lost`: the saved file. The user can take it and check these fields. */
    readonly file?: Uint8Array,
    detail?: string,
  ) {
    super(code, detail ?? [...new Set(widgets.map(fieldTitle))].slice(0, 5).join(", "));
  }
}
