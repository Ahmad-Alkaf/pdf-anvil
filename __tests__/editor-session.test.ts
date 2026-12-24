// The rules of the editor that need no browser: Undo, what is not saved yet,
// the first tool, the line of text above the page, and what a white box hides.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { coveredFields, coverOf, hides, isCut } from "@/components/tool/editor/covers";
import type { EditObj, ImageObj, Mode, PathObj, RectObj } from "@/components/tool/editor/model";
import { formNotices } from "@/components/tool/editor/notices";
import { closeSession, deliver, isUnsaved, keptSession, leaveSession, openSession, remember } from "@/components/tool/editor/session";
import { needsSignature, startMode, statusLine } from "@/components/tool/editor/start";
import { withNewObject, WorkHistory } from "@/components/tool/editor/use-work";
import { downloadBlob } from "@/lib/download";
import type { FormWidget, PdfForm, SignatureWidget, TextWidget } from "@/lib/pdf/form/model";
import { findPage, getLocaleBundle, toToolPage } from "@/locales";

vi.mock("@/lib/download", () => ({ downloadBlob: vi.fn() }));

const rect = (id: string, more: Partial<RectObj> = {}): RectObj => ({ id, type: "rect", kind: "whiteout", page: 0, x: 10, y: 20, w: 100, h: 50, ...more });
const image = (first: number): ImageObj => ({ ...rect("i"), type: "image", mime: "image/png", data: Object.assign(new Uint8Array(40), { 25: first }) }) as unknown as ImageObj;
const stroke: PathObj = { id: "p", type: "path", page: 0, x: 0, y: 0, w: 9, h: 9, points: [[{ x: 1, y: 1 }]], color: "#000000", width: 2 };
const typed = (field: string, value: string) => (work: { objects: readonly EditObj[]; values: ReadonlyMap<string, string | string[]> }) => ({ ...work, values: new Map(work.values).set(field, value) });

const text: TextWidget = {
  id: "1R", type: "text", field: "name", name: "name", page: 0, rect: [0, 0, 1, 1], x: 20, y: 30, w: 60, h: 20, turn: 0, label: "", readOnly: false, required: false,
  multiline: false, comb: 0, maxLength: 0, align: "start", fontSize: 0, font: "Helvetica" as TextWidget["font"], color: "#000000", hint: "", picture: false,
};
const signature: SignatureWidget = { ...text, id: "2R", field: "sign", name: "sign", type: "signature", signed: false };
const makeForm = (widgets: FormWidget[], more: Partial<PdfForm["permissions"]> = {}): PdfForm => ({
  widgets, initial: new Map(), dynamicXfa: false, calculates: false, signed: false, permissions: { encrypted: false, fill: true, modify: true, ...more },
});

describe("Undo", () => {
  it("goes back over all letters that the user typed in one field", () => {
    const history = new WorkHistory();
    const values = () => history.current().values.get("name") ?? "";
    history.begin();
    for (const value of ["S", "Sa", "Sar", "Sara"]) history.change(typed("name", value));
    history.begin();
    history.change(typed("city", "Oslo"));
    history.undo();
    expect([values(), history.current().values.has("city")]).toEqual(["Sara", false]);
    history.undo();
    expect(values()).toBe("");
    history.redo();
    expect(values()).toBe("Sara");
    // A new change after Undo has a step of its own, and nothing is left to redo.
    history.undo();
    history.change(typed("name", "Mona"));
    expect(history.getSteps().future).toHaveLength(0);
    history.undo();
    expect(values()).toBe("");
  });

  it("tells each change, and keeps 50 steps", () => {
    const history = new WorkHistory();
    const seen = vi.fn();
    const stop = history.subscribe(seen);
    for (let i = 0; i < 60; i++) history.commit(withNewObject(rect(`${i}`)));
    stop();
    history.undo();
    expect([seen.mock.calls.length, history.getSteps().past.length, history.current().objects.length]).toEqual([60, 49, 59]);
  });
});

describe("work that is not saved", () => {
  const listeners = new Set<unknown>();
  const style = { overscrollBehaviorY: "" };
  beforeEach(() => {
    vi.stubGlobal("window", { addEventListener: (_: string, f: unknown) => listeners.add(f), removeEventListener: (_: string, f: unknown) => listeners.delete(f) });
    vi.stubGlobal("document", { documentElement: { style } });
    closeSession();
  });
  /** The listeners for "beforeunload" and for the mail links. */
  const asks = () => [listeners.size, style.overscrollBehaviorY];
  const file = new File(["%PDF-1.7"], "form.pdf");

  it("is there after a change, and not after an open, a save, or Undo", () => {
    const session = openSession(file);
    remember(session, { initial: new Map([["name", "Sara"]]), page: 3 });
    expect([isUnsaved(session), asks()]).toEqual([false, [0, ""]]);
    session.history.begin();
    session.history.change(typed("name", "Sar"));
    expect([isUnsaved(session), asks()]).toEqual([true, [2, "none"]]);
    session.history.change(typed("name", "Sara")); // the value of the file again
    expect([isUnsaved(session), asks()]).toEqual([false, [0, ""]]);

    session.history.commit(withNewObject(rect("a")));
    expect(isUnsaved(session)).toBe(true);
    session.history.undo();
    expect(isUnsaved(session)).toBe(false);
    session.history.redo();
    remember(session, { saved: session.history.current() });
    expect([isUnsaved(session), asks()]).toEqual([false, [0, ""]]);
    // To take back what is in the saved file is a change too.
    session.history.undo();
    expect([isUnsaved(session), asks()]).toEqual([true, [2, "none"]]);
  });

  it("stays for the next page of the editor, with its page, until the user deletes it", () => {
    const session = openSession(file);
    session.history.commit(typed("name", "Mona"));
    remember(session, { page: 2, lock: true });
    leaveSession();
    expect(keptSession()).toBe(session);
    expect(keptSession()).toMatchObject({ page: 2, lock: true, file: { name: "form.pdf", size: 8 } });
    closeSession();
    expect([keptSession(), asks()]).toEqual([null, [0, ""]]);
  });

  it("is saved only when the user got the file, also on another page of the site", () => {
    const session = openSession(file);
    const made = { name: "form.pdf", blob: new Blob(["new"]) };
    session.history.commit(typed("name", "Sara"));
    const first = session.history.current();
    // The page is there: it shows the file, and tells the session when the download starts.
    expect(deliver(session, first, made, true)).toEqual([made]);
    expect([vi.mocked(downloadBlob).mock.calls.length, isUnsaved(session)]).toEqual([0, true]);
    // The user is on another page, where they changed a value during the save.
    leaveSession();
    session.history.commit(typed("name", "Sara Ali"));
    expect(deliver(session, first, made, false)).toEqual([]);
    expect(vi.mocked(downloadBlob).mock.calls).toEqual([[made.blob, made.name]]);
    expect([keptSession(), asks()]).toEqual([session, [2, "none"]]);
    deliver(session, session.history.current(), made, false);
    expect([keptSession(), asks()]).toEqual([null, [0, ""]]);
  });

  it("does not need the file on the disk again", async () => {
    const once = vi.fn().mockResolvedValueOnce(new Uint8Array([1, 2, 3]).buffer).mockRejectedValue(new DOMException("The file changed", "NotReadableError"));
    const session = openSession(Object.assign(new File([], "form.pdf"), { arrayBuffer: once }));
    const forPdfjs = await session.file.arrayBuffer();
    structuredClone(forPdfjs, { transfer: [forPdfjs] }); // pdf.js takes it away
    expect(new Uint8Array(await session.file.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
    const bytes = await session.file.bytes();
    expect(bytes).toEqual(new Uint8Array([1, 2, 3]));
    expect(await session.file.bytes()).toBe(bytes); // one copy, and not one for each save
    expect(once).toHaveBeenCalledTimes(1);
    closeSession();
    expect(await session.file.bytes()).toHaveLength(0); // a large file does not stay in memory
  });

  it("does not keep a file with no work, or with work that is saved", () => {
    const session = openSession(file);
    expect(keptSession()).toBeNull();
    session.history.commit(withNewObject(rect("a")));
    remember(session, { saved: session.history.current() });
    leaveSession();
    session.history.commit(withNewObject(rect("b"))); // the page is gone: nothing of it counts
    expect([keptSession(), asks()]).toEqual([null, [0, ""]]);
  });
});

describe("the start of the editor", () => {
  const [edit, sign, fill] = ["edit-pdf", "sign-pdf", "fill-pdf-form"].map((id) => toToolPage(findPage("en", id)!));
  const { messages } = getLocaleBundle("en");
  const m = messages.edit;
  const flat = makeForm([]);
  const readOnly = makeForm([{ ...text, readOnly: true }]);
  const fields = makeForm([text, signature]);
  const onlyFill = makeForm([text], { modify: false });
  const locked = makeForm([], { modify: false });

  it("selects the tool that the file needs", () => {
    const modes = (form: PdfForm) => [edit, sign, fill].map((tool) => startMode(tool, form));
    expect(modes(flat)).toEqual(["select", "draw", "text"]);
    expect(modes(readOnly)).toEqual(["select", "draw", "text"]);
    for (const form of [fields, onlyFill, locked, makeForm([signature])]) expect(modes(form)).toEqual(["select", "select", "select"]);
  });

  it("offers the signature on the page to sign until there is one", () => {
    expect([needsSignature(sign, flat, []), needsSignature(sign, fields, [rect("a")]), needsSignature(sign, fields, [{ ...stroke, mark: true }])]).toEqual([true, true, true]);
    expect([needsSignature(sign, fields, [stroke]), needsSignature(sign, fields, [image(2)]), needsSignature(sign, onlyFill, []), needsSignature(edit, fields, []), needsSignature(fill, fields, [])]).toEqual([false, false, false, false, false]);
  });

  it("says what to do: fill in, sign, or draw", () => {
    const line = (tool: typeof edit, form: PdfForm, mode: Mode, objects: EditObj[] = []) => statusLine(messages, tool, form, mode, objects).mouse;
    expect(line(sign, fields, "select")).toBe("This form has 2 fields on 1 page. Click a field to fill it in. To sign, click Signature.");
    expect(statusLine(messages, sign, fields, "select", []).touch).toBe("This form has 2 fields on 1 page. Tap a field to fill it in. To sign, tap Signature.");
    expect(line(fill, fields, "select")).toContain("The Tab key goes to the next field.");
    expect(line(sign, onlyFill, "select")).not.toContain("Signature");
    expect(line(sign, fields, "select", [stroke])).toBe(m.hints.select);
    for (const mode of ["draw", "highlight", "whiteout"] as const) {
      expect(statusLine(messages, edit, fields, mode, [])).toEqual({ mouse: `${m.hints[mode]} To fill in the fields, click Select.`, touch: expect.stringMatching(/To fill in the fields, tap Select\.$/) });
      expect(line(edit, readOnly, mode)).toBe(m.hints[mode]);
    }
    expect(line(edit, fields, "text")).toBe(m.hints.text);
    expect(line(fill, flat, "text")).toBe(m.noFields);
  });

  it("warns about a signature that a change breaks, and about a file that permits only its fields", () => {
    expect(formNotices(m, { ...fields, signed: true })).toEqual([m.notices.signed]);
    expect(formNotices(m, onlyFill)).toEqual([m.notices.onlyFill]);
    expect(formNotices(m, fields)).toEqual([]);
  });
});

describe("a white box or a photo on a field", () => {
  it("turns the field off when it is on its middle", () => {
    const off = (...objects: EditObj[]) => coveredFields([text, signature, { ...text, id: "3R", page: 1 }], objects);
    expect([...off(rect("a"))]).toEqual(["1R", "2R"]);
    expect([...off(rect("a", { x: 55 }))]).toEqual([]);
    expect([...off(rect("a", { kind: "highlight" }), stroke)]).toEqual([]);
    expect([...off(image(6))]).toEqual(["1R", "2R"]);
  });

  it("is what the user can change then: the one on top", () => {
    const objects = [rect("a"), rect("b"), rect("c", { x: 55 }), rect("d", { page: 1 }), stroke];
    expect([coverOf(text, objects)?.id, coverOf(text, [stroke])]).toEqual(["b", undefined]);
  });

  it("hides the value when it covers the full field and has no transparent part", () => {
    expect([hides([rect("a")], text), hides([rect("a", { page: 1 })], text), hides([rect("a", { w: 60 })], text), hides([rect("a", { kind: "highlight" })], text)]).toEqual([true, false, false, false]);
    expect([hides([image(2)], text), hides([image(6)], text)]).toEqual([true, false]);
  });
});

describe("a pasted text", () => {
  it("is cut when the field has no room for all of it", () => {
    const field = (value: string, maxLength: number, from = value.length, to = from) => ({ value, maxLength, selectionStart: from, selectionEnd: to });
    expect([isCut(field("", 5), "12345"), isCut(field("", 5), "123456"), isCut(field("ab", 5), "1234"), isCut(field("abc", 5, 0, 3), "12345")]).toEqual([false, true, true, false]);
    expect([isCut(field("", -1), "a long text"), isCut(field("", 3), "a\r\nb")]).toEqual([false, false]);
  });
});
