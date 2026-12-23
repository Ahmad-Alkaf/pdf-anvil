// Forms: read the fields, save the values, and read the saved file with pdf.js
// again. The form is our own (helpers/form.ts). pdf.js, qpdf, and HarfBuzz are
// the real ones.
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, type PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { QPDF_IN, QPDF_OUT } from "@/lib/pdf/qpdf-args";
import { restoreEncryptionWith, unlockWith, type RunQpdf } from "@/lib/pdf/qpdf-core";
import { changedFields, fieldTitle, innerSize, isFillable, typedTexts, type FieldValues, type FormWidget, type PdfForm, type TextWidget } from "@/lib/pdf/form/model";
import { hasDigitalSignature, readForm } from "@/lib/pdf/form/read";
import { saveEditor, type SaveJob } from "@/lib/pdf/form/save";
import { fieldFontSize, layoutFieldText, needsOwnLook, type FieldBox } from "@/lib/pdf/form/text-field";
import { lineExtent } from "@/lib/text/layout";
import { makeEngine } from "./helpers/engine";
import { openPdf } from "./helpers/fixtures";
import { makeForm, type FormOptions } from "./helpers/form";
import { closePdf, openPdf as openPdfjs } from "./helpers/pdfjs";
import { loadQpdf } from "./helpers/qpdf";

vi.mock("@/lib/pdf/pdfjs", () => import("./helpers/pdfjs"));

const N = PDFName.of;
const engine = makeEngine();
let qpdf: RunQpdf;
beforeAll(async () => {
  qpdf = await loadQpdf();
});

async function read(bytes: Uint8Array): Promise<PdfForm> {
  const doc = await openPdfjs(bytes);
  const form = await readForm(doc, bytes);
  await closePdf(doc);
  return form;
}

const save = (bytes: Uint8Array, form: PdfForm, values: FieldValues, more: Partial<SaveJob> = {}) =>
  saveEditor({ bytes, form, values: { ...form.initial, ...values }, edits: [], lock: false, ...more }, engine, {
    decrypt: (data) => unlockWith(qpdf, data, ""),
    restore: (data, original) => restoreEncryptionWith(qpdf, data, original),
  });

/** Fill in the form and read the result. */
async function fill(values: FieldValues, options?: FormOptions, more?: Partial<SaveJob>) {
  const bytes = await makeForm(options);
  const out = await save(bytes, await read(bytes), values, more);
  return { bytes, out, form: await read(out), doc: await openPdf(out) };
}

const byName = (form: PdfForm, field: string) => form.widgets.find((w) => w.field === field) as FormWidget;

/** The widget dictionaries of the file, by the name of the field. */
function widgetDicts(doc: PDFDocument): Map<string, PDFDict[]> {
  const out = new Map<string, PDFDict[]>();
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref, PDFDict);
      const holder = dict.has(N("T")) ? dict : dict.lookup(N("Parent"), PDFDict);
      const name = (holder.lookup(N("T")) as unknown as { decodeText(): string }).decodeText();
      out.set(name, [...(out.get(name) ?? []), dict]);
    }
  }
  return out;
}

/** The stream that draws a widget now, as text. */
function look(dict: PDFDict): string {
  let normal = dict.lookup(N("AP"), PDFDict).lookup(N("N")) as PDFStream | PDFDict;
  if (normal instanceof PDFDict) normal = normal.lookup(dict.lookup(N("AS"), PDFName)) as PDFStream;
  return new TextDecoder("latin1").decode(normal instanceof PDFRawStream ? decodePDFRawStream(normal).decode() : normal.getContents());
}

describe("read", () => {
  it("knows the kind, the place, and the limits of each field", async () => {
    const form = await read(await makeForm());
    expect(form.widgets.map((w) => `${w.page} ${w.field} ${w.type}`)).toEqual([
      "0 person.name text",
      "0 notes text",
      "0 code text",
      "0 agree check",
      "0 size radio",
      "0 size radio",
      "0 city choice",
      "0 other choice",
      "0 colors choice",
      "0 locked text",
      "0 sign signature",
      "1 total text",
      "1 tight text",
    ]);
    expect(byName(form, "person.name")).toMatchObject({ multiline: false, comb: 0, label: "Full name" });
    expect(byName(form, "notes")).toMatchObject({ multiline: true });
    expect(byName(form, "code")).toMatchObject({ comb: 6, maxLength: 6 });
    expect(byName(form, "city")).toMatchObject({ open: false, editable: false, options: [{ value: "Rome", label: "Rome" }, { value: "Oslo", label: "Oslo" }, { value: "Lima", label: "Lima" }] });
    expect(byName(form, "other")).toMatchObject({ open: false, editable: true });
    expect(byName(form, "colors")).toMatchObject({ open: true, multiple: true });
    // The place on the page as shown, from its top left corner. pdf-lib adds half of the border (1 pt) on each side.
    expect(byName(form, "person.name")).toMatchObject({ x: 119.5, y: 19.5, w: 241, h: 21 });
    expect(form).toMatchObject({ dynamicXfa: false, calculates: false, signed: false, permissions: { encrypted: false, fill: true, modify: true } });
    expect(form.initial).toMatchObject({ locked: "Number 7", agree: "", size: "", "person.name": "" });
  });

  it("names a field by its tooltip or by the last part of its name", async () => {
    const form = await read(await makeForm());
    expect(fieldTitle(byName(form, "person.name"))).toBe("Full name");
    expect(fieldTitle({ ...byName(form, "code"), field: "form1[0].page1[0].First_Name[0]" })).toBe("First Name");
  });

  it("lets the user fill only the fields that the form permits", async () => {
    const form = await read(await makeForm());
    const closed = form.widgets.filter((w) => !isFillable(form, w)).map((w) => w.field);
    expect(closed).toEqual(["locked"]);
  });

  it("turns the fields with the page", async () => {
    const form = await read(await makeForm({ rotate: 90 }));
    const total = byName(form, "total");
    expect(total.turn).toBe(90);
    expect(total).toMatchObject({ w: 21, h: 121 });
    expect(innerSize(total)).toEqual({ width: 121, height: 21 });
  });

  it("knows a dynamic XFA form, and a form with calculated fields", async () => {
    expect(await read(await makeForm({ dynamicXfa: true }))).toMatchObject({ dynamicXfa: true, widgets: [] });
    expect((await read(await makeForm({ calculated: true }))).calculates).toBe(true);
  });

  it("does not take the usage rights of Adobe Reader for the signature of a person", () => {
    const bytes = (text: string) => new TextEncoder().encode(text);
    expect(hasDigitalSignature(bytes("/ByteRange [0 1 2 3] /TransformMethod/UR3"))).toBe(false);
    expect(hasDigitalSignature(bytes("/ByteRange [0 1 2 3]"))).toBe(true);
    expect(hasDigitalSignature(bytes("/ByteRange [0 1] /ByteRange [0 1] /TransformMethod /UR3"))).toBe(true);
  });
});

describe("save", () => {
  const values: Record<string, FieldValues> = {
    English: { "person.name": "Jane Smith", notes: "First\nSecond", code: "AB12", other: ["Grey"] },
    Arabic: { "person.name": "سارة Smith (12)", notes: "السطر الأول\nالسطر الثاني", code: "سعد١٢", other: ["بنفسجي"] },
    Vietnamese: { "person.name": "Nguyễn Thị Ánh", notes: "Đường số 5", code: "ĐƯỜNG", other: ["Tím"] },
    Thai: { "person.name": "สมชาย ใจดี", notes: "ที่อยู่", code: "กขค", other: ["ม่วง"] },
    Japanese: { "person.name": "山田 太郎", notes: "東京都\n千代田区", code: "ヤマダ", other: ["紫"] },
  };
  for (const [language, texts] of Object.entries(values)) {
    it(`writes each kind of field: ${language}`, async () => {
      const all = { ...texts, agree: "Yes", size: "large", city: ["Oslo"], colors: ["Red", "Blue"], total: "100" };
      const { form, doc } = await fill(all);
      expect(form.initial).toMatchObject(all);
      expect(form.initial.locked).toBe("Number 7");
      // Each field that the user filled in has a look that draws text or a mark, and no reader has to make it.
      const widgets = widgetDicts(doc);
      for (const field of ["name", "notes", "code", "other", "city", "colors", "total"]) expect(look(widgets.get(field)![0]), field).toMatch(/T[jJ]/);
      expect(doc.catalog.lookup(N("AcroForm"), PDFDict).has(N("NeedAppearances"))).toBe(false);
    });
  }

  it("turns on the one button of a group that the user selected, and the group has its value", async () => {
    const { doc, form } = await fill({ size: "large" });
    expect(form.initial.size).toBe("large");
    // pdf-lib names the states 0 and 1, and keeps the words in /Opt.
    const buttons = widgetDicts(doc).get("size")!;
    expect(buttons.map((b) => String(b.lookup(N("AS"))))).toEqual(["/Off", "/1"]);
    expect(String(buttons[0].lookup(N("Parent"), PDFDict).lookup(N("V")))).toBe("/1");
  });

  it("changes a value that is in the form, also back to nothing", async () => {
    const first = await fill({ "person.name": "منى", agree: "Yes", city: ["Lima"] });
    const again = await read(await save(first.out, first.form, { "person.name": "", agree: "", city: ["Rome"] }));
    expect(again.initial).toMatchObject({ "person.name": "", agree: "", city: ["Rome"] });
  });

  it("changes nothing in the fields when the user only draws", async () => {
    const { form, doc } = await fill({}, {}, { edits: [{ type: "rect", page: 0, x: 0, y: 0, width: 9, height: 9, fill: "#ffffff" }] });
    expect(form.initial.locked).toBe("Number 7");
    expect(form.widgets).toHaveLength(13);
    expect(doc.getPage(0).node.Contents()).toBeInstanceOf(PDFArray);
  });

  it("refuses a character that no font has, in a field too", async () => {
    await expect(fill({ notes: "ok 😀" })).rejects.toMatchObject({ code: "unsupported-characters", message: expect.stringContaining("😀") });
  });

  it("removes the usage rights entry, which each change makes invalid", async () => {
    expect((await openPdf(await makeForm({ usageRights: true }))).catalog.has(N("Perms"))).toBe(true);
    expect((await fill({ total: "1" }, { usageRights: true })).doc.catalog.has(N("Perms"))).toBe(false);
  });

  it("locks the fields: the values stay on the page, and no field is left", async () => {
    const { doc, form, out } = await fill({ "person.name": "سارة", code: "AB12", agree: "Yes" }, {}, { lock: true });
    expect(form.widgets).toEqual([]);
    expect(doc.catalog.has(N("AcroForm"))).toBe(false);
    const page = await (await openPdfjs(out)).getPage(1);
    const text = ((await page.getTextContent()).items as { str: string }[]).map((i) => i.str).join(" ");
    expect(text).toContain("سارة");
    expect(text).toContain("Number 7");
    expect(text.replace(/\s/g, "")).toContain("AB12");
  });
});

describe("encrypted forms", () => {
  /** The form with an owner password, and `flags` for what a reader can do without it. */
  async function encrypted(...flags: string[]) {
    const run = await qpdf(await makeForm(), ["--encrypt", "", "owner", "256", ...flags, "--", QPDF_IN, QPDF_OUT]);
    return run.output!;
  }
  const info = async (bytes: Uint8Array) => (await qpdf(bytes, ["--show-encryption", QPDF_IN])).stdout;

  it("fills a form that permits only that, and keeps its encryption and its limits", async () => {
    const bytes = await encrypted("--modify=form");
    const form = await read(bytes);
    expect(form.permissions).toEqual({ encrypted: true, fill: true, modify: false });
    const out = await save(bytes, form, { "person.name": "Łucja منى", agree: "Yes" });
    const after = await read(out);
    expect(after.initial).toMatchObject({ "person.name": "Łucja منى", agree: "Yes" });
    expect(after.permissions).toEqual(form.permissions);
    expect(await info(out)).toBe(await info(bytes));
  });

  it("does not draw on it and does not lock its fields", async () => {
    const bytes = await encrypted("--modify=form");
    const form = await read(bytes);
    const edits: SaveJob["edits"] = [{ type: "rect", page: 0, x: 0, y: 0, width: 9, height: 9, fill: "#ffffff" }];
    await expect(save(bytes, form, {}, { edits })).rejects.toMatchObject({ code: "not-permitted" });
    await expect(save(bytes, form, { total: "1" }, { lock: true })).rejects.toMatchObject({ code: "not-permitted" });
  });

  it("does not fill a form that does not permit it", async () => {
    const bytes = await encrypted("--modify=none");
    const form = await read(bytes);
    expect(form.permissions).toEqual({ encrypted: true, fill: false, modify: false });
    expect(form.widgets.some((w) => isFillable(form, w))).toBe(false);
    await expect(save(bytes, form, { total: "1" })).rejects.toMatchObject({ code: "not-permitted" });
  });
});

describe("text in a field", () => {
  const box: FieldBox = { width: 120, height: 20, multiline: false, comb: 0, align: "start", fontSize: 0 };

  it("gets smaller when it does not fit, and never larger than the size of the field", async () => {
    await engine.prepare("س");
    const long = "اسم طويل جدا لا يدخل في هذا الحقل الصغير";
    const { size, lines } = layoutFieldText(long, box, engine.fonts);
    expect(size).toBeLessThan(10);
    expect(lines[0].line.width * size).toBeLessThanOrEqual(116.01);
    expect(fieldFontSize("اسم", { ...box, fontSize: 9 }, engine.fonts)).toBe(9);
    expect(fieldFontSize("Jane", { ...box, fontSize: 9 }, [])).toBe(9);
  });

  it("stays inside of the field with its lowest and highest letters", async () => {
    await engine.prepare("يẤ");
    for (const text of ["بنفسجي", "ẤẬ", "gjpqy ł"]) {
      for (const fontSize of [0, 16]) {
        const { size, lines } = layoutFieldText(text, { ...box, fontSize }, engine.fonts);
        const [low, high] = lineExtent(lines[0].line, engine.fonts);
        expect(lines[0].y + low * size, text).toBeGreaterThanOrEqual(1 - 1e-6);
        expect(lines[0].y + high * size, text).toBeLessThanOrEqual(19 + 1e-6);
      }
    }
  });

  it("puts one letter in the middle of each cell, from the right for Arabic", () => {
    const comb = { ...box, comb: 6 };
    const middles = (text: string) => {
      const { size, lines } = layoutFieldText(text, comb, engine.fonts);
      return lines.map(({ line, x }) => Math.round(x + (line.width * size) / 2));
    };
    expect(middles("AB1")).toEqual([10, 30, 50]);
    expect(middles("سعد")).toEqual([110, 90, 70]);
  });

  it("writes the look itself where pdf.js does not do it well", () => {
    expect(needsOwnLook("Jane", box)).toBe(false);
    expect(needsOwnLook("A long text that does not fit", { ...box, fontSize: 12 })).toBe(true);
    expect(needsOwnLook("AB", { ...box, comb: 6 })).toBe(true);
  });
});

describe("values", () => {
  it("lists the changed fields and the typed texts", async () => {
    const form = await read(await makeForm());
    const values = { ...form.initial, "person.name": "A", agree: "Yes", city: ["Rome"], notes: "" };
    expect(changedFields(form, values).sort()).toEqual(["agree", "city", "person.name"]);
    expect([...typedTexts(form, values).values()]).toContain("A");
    expect((byName(form, "code") as TextWidget).hint).toBe("");
  });
});
