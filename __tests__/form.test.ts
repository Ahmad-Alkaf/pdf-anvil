// Forms: read the fields, save the values, and read the saved file with pdf.js
// again. The form is our own (helpers/form.ts). pdf.js, qpdf, and HarfBuzz are
// the real ones.
import { decodePDFRawStream, PDFArray, PDFDict, PDFName, PDFRawStream, PDFStream, StandardFonts, type PDFDocument } from "pdf-lib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { QPDF_IN, QPDF_OUT } from "@/lib/pdf/qpdf-args";
import { restoreEncryptionWith, unlockWith, type RunQpdf } from "@/lib/pdf/qpdf-core";
import { changedFields, fieldTitle, innerSize, isFillable, typedTexts, type FieldValue, type FormWidget, type PdfForm, type TextWidget } from "@/lib/pdf/form/model";
import { openForm } from "@/lib/pdf/form/open";
import { hasDigitalSignature } from "@/lib/pdf/form/read";
import { saveEditor, type SaveJob } from "@/lib/pdf/form/save";
import { layoutFieldText, standardFont, type FieldBox, type FieldLine } from "@/lib/pdf/form/text-field";
import { metricsOf } from "@/lib/pdf/text-box";
import { lineExtent, type TextLine } from "@/lib/text/layout";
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

const decrypt = (bytes: Uint8Array) => unlockWith(qpdf, bytes, "");

async function read(bytes: Uint8Array): Promise<PdfForm> {
  const doc = await openPdfjs(bytes);
  const form = await openForm(doc, bytes, { decrypt });
  await closePdf(doc);
  return form;
}

type Values = Record<string, FieldValue>;
/** The values of the file as a plain object, for toMatchObject. */
const initialOf = (form: PdfForm): Values => Object.fromEntries(form.initial);

const save = (bytes: Uint8Array, form: PdfForm, values: Values, more: Partial<SaveJob> = {}) =>
  saveEditor({ bytes, form, values: new Map(Object.entries(values)), edits: [], lock: false, ...more }, engine, {
    decrypt,
    restore: (data, original) => restoreEncryptionWith(qpdf, data, original),
  });

/** Fill in the form and read the result. */
async function fill(values: Values, options?: FormOptions, more?: Partial<SaveJob>) {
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
    expect(initialOf(form)).toMatchObject({ locked: "Number 7", agree: "", size: "", "person.name": "" });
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
  const values: Record<string, Values> = {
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
      expect(initialOf(form)).toMatchObject(all);
      expect(form.initial.get("locked")).toBe("Number 7");
      // Each field that the user filled in has a look that draws text or a mark, and no reader has to make it.
      const widgets = widgetDicts(doc);
      for (const field of ["name", "notes", "code", "other", "city", "colors", "total"]) expect(look(widgets.get(field)![0]), field).toMatch(/T[jJ]/);
      expect(doc.catalog.lookup(N("AcroForm"), PDFDict).has(N("NeedAppearances"))).toBe(false);
    });
  }

  it("turns on the one button of a group that the user selected, and the group has its value", async () => {
    const { doc, form } = await fill({ size: "large" });
    expect(form.initial.get("size")).toBe("large");
    // pdf-lib names the states 0 and 1, and keeps the words in /Opt.
    const buttons = widgetDicts(doc).get("size")!;
    expect(buttons.map((b) => String(b.lookup(N("AS"))))).toEqual(["/Off", "/1"]);
    expect(String(buttons[0].lookup(N("Parent"), PDFDict).lookup(N("V")))).toBe("/1");
  });

  it("changes a value that is in the form, also back to nothing", async () => {
    const first = await fill({ "person.name": "منى", agree: "Yes", city: ["Lima"] });
    const again = await read(await save(first.out, first.form, { "person.name": "", agree: "", city: ["Rome"] }));
    expect(initialOf(again)).toMatchObject({ "person.name": "", agree: "", city: ["Rome"] });
  });

  it("changes nothing in the fields when the user only draws", async () => {
    const { form, doc } = await fill({}, {}, { edits: [{ type: "rect", page: 0, x: 0, y: 0, width: 9, height: 9, fill: "#ffffff" }] });
    expect(form.initial.get("locked")).toBe("Number 7");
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
    expect(initialOf(after)).toMatchObject({ "person.name": "Łucja منى", agree: "Yes" });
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
  const box: FieldBox = { width: 120, height: 20, multiline: false, comb: 0, align: "start", fontSize: 0, font: StandardFonts.Helvetica };
  const widthOf = (line: FieldLine) => ("glyphs" in line ? line.glyphs.width : metricsOf(StandardFonts.Helvetica).widthOfTextAtSize(line.text, 1));

  it("gets smaller when it does not fit, and never larger than the size of the field", async () => {
    await engine.prepare("س");
    for (const long of ["اسم طويل جدا لا يدخل في هذا الحقل الصغير", "A long name that does not fit into this small field"]) {
      const { size, fits, lines } = layoutFieldText(long, box, engine.fonts);
      expect(size).toBeLessThan(10);
      expect(widthOf(lines[0]) * size).toBeLessThanOrEqual(116.01);
      expect(fits).toBe(true);
    }
    expect(layoutFieldText("اسم", { ...box, fontSize: 9 }, engine.fonts).size).toBe(9);
    expect(layoutFieldText("Jane", { ...box, fontSize: 9 }, []).size).toBe(9);
  });

  it("knows when a field is too small, also with the smallest letters", async () => {
    await engine.prepare("س山");
    const notes = { ...box, multiline: true, height: 60, fontSize: 10 };
    for (const word of ["word ", "كلمة ", "山田太郎"]) {
      expect(layoutFieldText(word.repeat(3).trim(), box, engine.fonts).fits, word).toBe(true);
      expect(layoutFieldText(word.repeat(100).trim(), box, engine.fonts), word).toMatchObject({ size: 4, fits: false });
      const some = layoutFieldText(word.repeat(30).trim(), notes, engine.fonts);
      expect(some.fits, word).toBe(true);
      expect(some.lines.length * some.size * 1.35, word).toBeLessThanOrEqual(58.01);
      // The next larger size does not fit: the letters are not smaller than necessary.
      if (some.size < 10) expect(layoutFieldText(word.repeat(30).trim(), { ...notes, height: 1000, fontSize: some.size + 0.5 }, engine.fonts).lines.length * (some.size + 0.5) * 1.35, word).toBeGreaterThan(58);
      expect(layoutFieldText(word.repeat(2000).trim(), notes, engine.fonts), word).toMatchObject({ size: 4, fits: false });
    }
  });

  it("stays inside of the field with its lowest and highest letters", async () => {
    await engine.prepare("يẤ");
    for (const text of ["بنفسجي", "ẤẬ", "gjpqy ł"]) {
      for (const fontSize of [0, 16]) {
        const { size, lines } = layoutFieldText(text, { ...box, fontSize }, engine.fonts);
        const [low, high] = lineExtent((lines[0] as { glyphs: TextLine }).glyphs, engine.fonts);
        expect(lines[0].y + low * size, text).toBeGreaterThanOrEqual(1 - 1e-6);
        expect(lines[0].y + high * size, text).toBeLessThanOrEqual(19 + 1e-6);
      }
    }
  });

  it("puts one letter in the middle of each cell, from the right for Arabic", () => {
    const middles = (text: string) => {
      const { size, lines } = layoutFieldText(text, { ...box, comb: 6 }, engine.fonts);
      return lines.map((line) => Math.round(line.x + (widthOf(line) * size) / 2));
    };
    expect(middles("AB1")).toEqual([10, 30, 50]);
    expect(middles("سعد").sort((a, b) => a - b)).toEqual([70, 90, 110]);
  });

  it("keeps the order of a number in the cells of an Arabic text", () => {
    const cells = (text: string, more: Partial<FieldBox> = {}) => {
      const out = Array<string>(6).fill("");
      const { size, lines } = layoutFieldText(text, { ...box, comb: 6, ...more }, engine.fonts);
      for (const line of lines) out[Math.floor((line.x + (widthOf(line) * size) / 2) / 20)] = "glyphs" in line ? line.glyphs.glyphs[0].text : line.text;
      return out.join("|");
    };
    expect(cells("سعد")).toBe("|||د|ع|س");
    expect(cells("سعد123")).toBe("1|2|3|د|ع|س");
    expect(cells("س12")).toBe("|||1|2|س");
    expect(cells("س12", { align: "center" })).toBe("||1|2|س|");
    expect(cells("AB1", { align: "end" })).toBe("|||A|B|1");
  });

  it("takes the standard font that is nearest to the font of the form", () => {
    expect(["Helv", "HelveticaLTStd-Bold", "ArialMT", "TiRo", "TimesNewRomanPS-BoldMT", "Cour", "CoBo", "OpenSans-Regular", "F1"].map(standardFont)).toEqual([
      StandardFonts.Helvetica, StandardFonts.HelveticaBold, StandardFonts.Helvetica, StandardFonts.TimesRoman, StandardFonts.TimesRomanBold, StandardFonts.Courier, StandardFonts.CourierBold, StandardFonts.Helvetica, StandardFonts.Helvetica,
    ]);
  });
});

describe("values", () => {
  it("lists the changed fields and the typed texts", async () => {
    const form = await read(await makeForm());
    const values = new Map<string, FieldValue>([...form.initial, ["person.name", "A"], ["agree", "Yes"], ["city", ["Rome"]], ["notes", ""]]);
    expect(changedFields(form, values).sort()).toEqual(["agree", "city", "person.name"]);
    expect([...typedTexts(form, values).values()]).toContain("A");
    expect((byName(form, "code") as TextWidget).hint).toBe("");
  });
});
