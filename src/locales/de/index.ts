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
  suggestion: "Diese Seite gibt es auch auf Deutsch",
};

export default bundle;
