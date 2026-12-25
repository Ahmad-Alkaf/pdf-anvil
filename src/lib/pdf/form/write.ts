// Writes the fields of a form, with pdf-lib. The rule: after this step, the
// form says and shows the values that the page of the editor showed. A field
// that does so already stays as it is.

import { PDFBool, PDFDict, PDFHexString, PDFName, type PDFDocument } from "pdf-lib";
import type { TextEngine } from "@/lib/text/engine";
import { isWinAnsi } from "../text-box";
import { FieldError } from "./field-error";
import { completeForm, currentLook, fieldName, fieldType, flattenFields, holderOf, inherited, isOn, isPassword, isPushButton, isVisible, onStates, rectOf, textToShow, type DrawnText, type FieldLooks, type WidgetDict } from "./look";
import { readLook } from "./look-content";
import { changedFields, fieldTitle, isEmpty, samePlace, shownValue, type ButtonWidget, type ChoiceWidget, type FieldValue, type FieldValues, type FormWidget, type PdfForm } from "./model";

const N = PDFName.of;
const TYPES: Record<FormWidget["type"], string> = { text: "Tx", check: "Btn", radio: "Btn", choice: "Ch", signature: "Sig" };

interface Pair extends WidgetDict {
  widget: FormWidget;
}

/** Find the widget of the editor for each dictionary: by its place in the file, then by its name, then by the order in the file. */
export function pairs(dicts: readonly WidgetDict[], form: PdfForm): Pair[] {
  const taken = new Set<FormWidget>();
  const pages = new Map<number, FormWidget[]>();
  for (const widget of form.widgets) {
    const list = pages.get(widget.page);
    if (list) list.push(widget);
    else pages.set(widget.page, [widget]);
  }
  return dicts.flatMap((entry) => {
    const { dict } = entry;
    if (!isVisible(dict)) return [];
    const rect = rectOf(dict);
    const type = fieldType(dict);
    const here = (pages.get(entry.pageIndex) ?? []).filter((w) => !taken.has(w) && samePlace(w.rect, rect) && TYPES[w.type] === type);
    const widget = here.length > 1 ? (here.find((w) => w.name === fieldName(dict)) ?? here[0]) : here[0];
    if (!widget) return [];
    taken.add(widget);
    return [{ ...entry, widget }];
  });
}

/** Set the value of a text field or a list. */
function writeText(dict: PDFDict, widget: FormWidget, value: FieldValue) {
  const holder = holderOf(dict);
  const texts = ([] as string[]).concat(value);
  const several = widget.type === "choice" && (texts.length > 1 || (widget.open && texts.length === 0));
  holder.set(N("V"), several ? dict.context.obj(texts.map((t) => PDFHexString.fromText(t))) : PDFHexString.fromText(texts[0] ?? ""));
  if (holder !== dict) dict.delete(N("V"));
  for (const at of [holder, dict]) {
    at.delete(N("RV")); // the old value as rich text
    at.delete(N("I")); // the selected rows
  }
  if (widget.type === "choice" && widget.open) {
    const rows = texts.map((t) => (widget as ChoiceWidget).options.findIndex((o) => o.value === t)).filter((i) => i >= 0);
    if (rows.length > 0) holder.set(N("I"), dict.context.obj(rows.sort((a, b) => a - b)));
  }
}

const isButton = ({ widget }: Pair) => widget.type === "check" || widget.type === "radio";

/** False for a button whose state is not the one that the page shows: the file can have a value and no state. */
const agrees = ({ dict, widget }: Pair, value: FieldValue) => isOn(dict) === (!isEmpty(value) && value === (widget as ButtonWidget).on);

/** Turn each button of a field on or off. The value of the field is the state of the button that is on. */
function writeButtons(group: readonly Pair[], value: FieldValue) {
  const values = new Map<PDFDict, PDFName>();
  for (const { dict, widget } of group) {
    const { on } = widget as ButtonWidget;
    const state = !isEmpty(value) && value === on ? onState(dict, widget as ButtonWidget) : N("Off");
    dict.set(N("AS"), state);
    const holder = holderOf(dict);
    if (holder !== dict) dict.delete(N("V"));
    if (state !== N("Off") || !values.has(holder)) values.set(holder, state);
  }
  for (const [holder, state] of values) holder.set(N("V"), state);
}

/** The name of the "on" state. A form with export values (/Opt) has other names for the states. */
function onState(dict: PDFDict, { type, on }: ButtonWidget): PDFName {
  const states = onStates(dict);
  const now = [dict.lookup(N("AS")), inherited(dict, "V")].find((state) => state instanceof PDFName && states.includes(state)) as PDFName | undefined;
  return (type === "check" ? now : undefined) ?? states[0] ?? N(on);
}

/** True when the look shows text, with fonts that it has: then each reader can draw it. */
export function showsText(dict: PDFDict): boolean {
  const look = currentLook(dict);
  if (!look) return false;
  const content = readLook(look.stream);
  return content.text && !content.missingFont;
}

export interface NewLook extends DrawnText {
  dict: PDFDict;
}

/** Fields to make a part of their page. */
export interface Fixed {
  dicts: ReadonlySet<PDFDict>;
  /** The user hides these ones with something on top: their value does not have to fit. */
  hidden: ReadonlySet<PDFDict>;
  /** What to say when a value does not fit. */
  tooLong: "field-too-long" | "field-covered";
}

export interface WrittenForm {
  /** What the new looks show, by widget. */
  drawn: ReadonlyMap<FormWidget, NewLook>;
  /** The file tells the readers to draw the looks again, so pdf.js does not read ours. */
  redraw: boolean;
  /** Widgets that are a part of their page now. */
  locked: ReadonlySet<FormWidget>;
}

export async function writeForm(doc: PDFDocument, dicts: readonly WidgetDict[], form: PdfForm, values: FieldValues, { dicts: lock, hidden, tooLong }: Fixed, engine: TextEngine, looks: FieldLooks): Promise<WrittenForm> {
  const changed = new Set(changedFields(form, values));
  const found = pairs(dicts, form);
  const acroForm = changed.size > 0 ? completeForm(doc, found) : doc.catalog.lookupMaybe(N("AcroForm"), PDFDict);
  // The file can say that its looks are not up to date: each reader must draw them again from the values.
  const stale = acroForm?.lookup(N("NeedAppearances")) === PDFBool.True;
  // With no new value, only the fields that become a part of the page are written. The others stay as they are.
  const inScope = new Set(found.filter(({ dict }) => lock.has(dict)).map((p) => p.widget.field));
  const all = changed.size > 0 ? found : found.filter((p) => inScope.has(p.widget.field));
  const fields = new Map<string, Pair[]>();
  for (const pair of all) {
    const group = fields.get(pair.widget.field);
    if (group) group.push(pair);
    else fields.set(pair.widget.field, [pair]);
  }

  // 1. Values.
  const written = new Set<string>();
  for (const [field, group] of fields) {
    const value = shownValue(form, values, field);
    const buttons = group.filter(isButton);
    // A field that the user did not touch keeps its value and its state. But a button with no state, or one
    // whose look the readers must draw again or that becomes a part of the page, must show its value.
    const isOpen = (pair: Pair) => stale || lock.has(pair.dict) || !pair.dict.has(N("AS"));
    if (!changed.has(field) && buttons.every((pair) => !isOpen(pair) || agrees(pair, value))) continue;
    written.add(field);
    writeButtons(buttons, value);
    for (const { dict, widget } of group) if (widget.type === "text" || widget.type === "choice") writeText(dict, widget, value);
  }

  // 2. Looks.
  // Chrome gives an empty field with no look the value of another field with the same name.
  const names = new Map(form.widgets.map((w) => [w.field, w.name]));
  const twins = new Set([...names].flatMap(([field, name]) => (field === name ? [] : [name])));
  const texts = all.flatMap(({ dict, widget }) => {
    if (widget.type !== "text" && widget.type !== "choice") return [];
    const text = textToShow(dict);
    if (text === null) return [];
    return [{ dict, widget, text, isNew: written.has(widget.field) || stale || (twins.has(widget.name) && !currentLook(dict)) || (text.trim() !== "" && !showsText(dict)) }];
  });
  // On the page nobody can scroll in a field, so its value must fit, also in a look that stays as it is.
  const mustFit = ({ dict, text }: { dict: PDFDict; text: string }) => lock.has(dict) && !hidden.has(dict) && text.trim() !== "" && !isPassword(dict);
  const foreign = texts.filter((t) => (t.isNew || mustFit(t)) && !isWinAnsi(t.text));
  if (foreign.length > 0) await engine.prepare(foreign.map((t) => t.text).join("\n"));
  const drawn = new Map<FormWidget, NewLook>();
  const unwritable: [FormWidget, string][] = []; // fields that only another program can draw
  const cut: FormWidget[] = [];
  for (const entry of texts) {
    const { dict, widget, text } = entry;
    if (!entry.isNew && !(mustFit(entry) && !readLook(currentLook(dict)!.stream).picture)) continue;
    const missing = isWinAnsi(text) ? [] : engine.missing(text);
    if (!entry.isNew) {
      if (missing.length === 0 && !looks.fits(dict, text)) cut.push(widget);
      continue;
    }
    if (missing.length > 0) {
      // The value was in the file already. It stays there, as it is, but a page cannot get it.
      const place = `${fieldTitle(widget)}: ${missing.join(" ")}`;
      if (lock.has(dict)) throw new FieldError("unsupported-characters", [widget], undefined, place);
      unwritable.push([widget, place]);
      continue;
    }
    const look = looks.drawText(dict, text);
    if (!look.fits && mustFit(entry)) cut.push(widget);
    drawn.set(widget, { dict, ...look });
  }
  if (cut.length > 0) throw new FieldError(tooLong, cut);
  for (const pair of all.filter(isButton)) {
    const { dict } = pair;
    if (isOn(dict) ? !currentLook(dict) : stale && !dict.has(N("AP"))) looks.drawButton(dict, isOn(dict) ? (dict.lookup(N("AS")) as PDFName) : N((pair.widget as ButtonWidget).on));
  }

  // 3. The form as a whole. A reader that draws the looks again uses simple fonts: an Arabic text would not be there.
  const needsOurLooks = changed.size > 0 && [...drawn.values()].some(({ text }) => !isWinAnsi(text));
  if (stale && needsOurLooks && unwritable.length > 0) throw new FieldError("unsupported-characters", [unwritable[0][0]], undefined, unwritable[0][1]);
  const noLook = dicts.some(({ dict }) => isPushButton(dict) && isVisible(dict) && !currentLook(dict));
  const redraw = stale && !needsOurLooks && (all.length < found.length || unwritable.length > 0 || noLook);
  if (stale && !redraw) acroForm?.delete(N("NeedAppearances"));
  // The second copy of the form for Adobe programs. Adobe Reader shows it first, with the old values and with
  // the fields that are a part of their page now.
  acroForm?.delete(N("XFA"));
  const locked = dicts.filter(({ dict }) => lock.has(dict));
  // A button that the editor does not know, because it has no look: a reader draws one for the state "on".
  for (const { dict } of locked) if (fieldType(dict) === "Btn" && !isPushButton(dict) && isOn(dict) && !dict.has(N("AP"))) looks.drawButton(dict, dict.lookup(N("AS")) as PDFName);
  if (locked.length > 0) flattenFields(doc, locked);
  return { drawn, redraw, locked: new Set(all.filter(({ dict }) => lock.has(dict)).map((p) => p.widget)) };
}
