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
  suggestion: "Esta página também está disponível em português",
};

export default bundle;
