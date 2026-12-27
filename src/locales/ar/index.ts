import type { LocaleBundle } from "../types";
import { meta } from "./meta";
import { messages } from "./messages";
import { pages } from "./pages";
import { scan } from "./scan";

export const bundle: LocaleBundle = {
  meta,
  messages,
  pages,
  scan,
  suggestion: "هذه الصفحة متوفرة بالعربية أيضًا.",
};

export default bundle;
