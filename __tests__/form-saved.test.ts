// What a saved form shows in a reader. pdf.js draws the pages, and the tests
// compare the pictures: a value that is in the file but not on the page is lost.
import { decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFStream, PDFString } from "pdf-lib";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { EditOp } from "@/lib/pdf/edit";
import { lostWidgets } from "@/lib/pdf/form/check";
import { currentLook } from "@/lib/pdf/form/look";
import { readLook } from "@/lib/pdf/form/look-content";
import type { FieldValue, PdfForm } from "@/lib/pdf/form/model";
import { openForm } from "@/lib/pdf/form/open";
import { readForm } from "@/lib/pdf/form/read";
import { saveEditor, type SaveJob } from "@/lib/pdf/form/save";
import { QPDF_IN, QPDF_OUT } from "@/lib/pdf/qpdf-args";
import { restoreEncryptionWith, unlockWith, type RunQpdf } from "@/lib/pdf/qpdf-core";
import { drawPage } from "./helpers/draw";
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

const acroForm = (doc: PDFDocument) => doc.catalog.lookup(N("AcroForm"), PDFDict);
const text = (value: string) => PDFHexString.fromText(value);

/** The dictionary with the name and the value of the field. pdf-lib makes it the parent of the widget. */
const fieldOf = (widget: PDFDict) => (widget.has(N("T")) ? widget : widget.lookup(N("Parent"), PDFDict));

/** The widgets of a file by the name of the field. */
function dictsOf(doc: PDFDocument): Record<string, PDFDict[]> {
  const out: Record<string, PDFDict[]> = {};
  for (const page of doc.getPages()) {
    for (const ref of page.node.Annots()?.asArray() ?? []) {
      const dict = doc.context.lookup(ref, PDFDict);
      (out[(fieldOf(dict).lookup(N("T")) as PDFString).decodeText()] ??= []).push(dict);
    }
  }
  return out;
}

/** The form of the tests with a change, as another program would write it. */
async function formWith(change: (fields: Record<string, PDFDict[]>, doc: PDFDocument) => void, options?: FormOptions): Promise<Uint8Array> {
  const doc = await PDFDocument.load(await makeForm(options));
  change(dictsOf(doc), doc);
  return doc.save({ updateFieldAppearances: false });
}

const decrypt = (bytes: Uint8Array) => unlockWith(qpdf, bytes, "");

async function read(bytes: Uint8Array): Promise<PdfForm> {
  const doc = await openPdfjs(bytes);
  const form = await openForm(doc, bytes, { decrypt });
  await closePdf(doc);
  return form;
}

async function save(bytes: Uint8Array, values: Record<string, FieldValue>, more: Partial<SaveJob> = {}): Promise<Uint8Array> {
  return saveEditor({ bytes, form: await read(bytes), values: new Map(Object.entries(values)), edits: [], lock: false, ...more }, engine, {
    decrypt,
    restore: (data, original) => restoreEncryptionWith(qpdf, data, original),
  });
}

const encrypt = async (bytes: Uint8Array) => (await qpdf(bytes, ["--encrypt", "", "owner", "256", "--", QPDF_IN, QPDF_OUT])).output!;
const place = (form: PdfForm, field: string, i = 0) => form.widgets.filter((w) => w.field === field)[i];
const nameAt = (dict: PDFDict, key: string) => (dict.lookup(N(key)) as PDFName | undefined)?.decodeText();
const setValue = (widget: PDFDict, value: string) => fieldOf(widget).set(N("V"), text(value));

/** A line in an empty part of page 1 (points from the bottom left corner). */
const LINE: EditOp = { type: "path", page: 0, points: [[{ x: 20, y: 30 }, { x: 80, y: 30 }]], color: "#ff0000", width: 2 };
const LINE_AREA = { x: 18, y: 467, w: 64, h: 6 };
const stroke = (y: number, x1 = 130, x2 = 200): EditOp => ({ type: "path", page: 0, points: [[{ x: x1, y }, { x: x2, y }]], color: "#ff0000", width: 4 });
const RED = [255, 0, 0];

/** Everything that the form part of a file says, with the looks. */
function formPart(doc: PDFDocument): string {
  const seen = new Set<unknown>();
  const describeObject = (value: unknown): string => {
    const object = value instanceof PDFRef ? doc.context.lookup(value) : value;
    if (seen.has(object)) return "seen";
    if (object instanceof PDFStream) return `stream ${describeObject(object.dict)} ${object.getContentsString()}`;
    if (object instanceof PDFArray) return `[${object.asArray().map(describeObject).join(" ")}]`;
    if (!(object instanceof PDFDict)) return String(object);
    seen.add(object);
    if (object.lookup(N("Type")) === N("Page")) return "page";
    return `<<${object.entries().map(([key, entry]) => `${key} ${describeObject(entry)}`).join(" ")}>>`;
  };
  return describeObject(acroForm(doc)) + Object.values(dictsOf(doc)).flat().map(describeObject).join("\n");
}

const FILES: Record<string, () => Promise<Uint8Array>> = {
  "a normal form": () => makeForm(),
  "values that are newer than their looks": () =>
    formWith(({ locked, total }, doc) => {
      setValue(locked[0], "New number");
      setValue(total[0], "42");
      acroForm(doc).set(N("NeedAppearances"), PDFBool.True);
    }),
  "values with no look": () =>
    formWith(({ locked, name }, doc) => {
      setValue(name[0], "홍길동 😀");
      for (const dict of [locked[0], name[0]]) dict.delete(N("AP"));
      acroForm(doc).set(N("NeedAppearances"), PDFBool.True);
    }),
  "an XFA copy": () => formWith((_, doc) => acroForm(doc).set(N("XFA"), doc.context.register(doc.context.stream("<xdp/>")))),
};

describe("a save with only a drawing", () => {
  for (const [kind, make] of Object.entries(FILES)) {
    it(`leaves the form as it was: ${kind}`, async () => {
      const bytes = await make();
      const out = await save(bytes, {}, { edits: [LINE] });
      expect(formPart(await openPdf(out))).toBe(formPart(await openPdf(bytes)));
      for (const page of [0, 1]) {
        const [before, after] = [await drawPage(bytes, page), await drawPage(out, page)];
        const change = after.ink(undefined, before);
        if (page === 1) expect(change).toBeNull();
        else {
          expect(change!.x).toBeGreaterThanOrEqual(LINE_AREA.x);
          expect(change!.y).toBeGreaterThanOrEqual(LINE_AREA.y);
          expect(change!.x + change!.w).toBeLessThanOrEqual(LINE_AREA.x + LINE_AREA.w);
          expect(change!.y + change!.h).toBeLessThanOrEqual(LINE_AREA.y + LINE_AREA.h);
        }
      }
    });
  }
});

describe("a drawing on a field", () => {
  /** The signature field gets a yellow background, as in many forms. */
  const withColor = () =>
    formWith(({ sign }, doc) => {
      const look = doc.context.register(doc.context.stream("1 1 0 rg 0 0 180 30 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 180, 30] }));
      sign[0].set(N("AP"), doc.context.obj({ N: look }));
    });

  it("is above the color of the field, and the other fields stay", async () => {
    const bytes = await withColor();
    const out = await save(bytes, {}, { edits: [stroke(105)] });
    const picture = await drawPage(out);
    expect(picture.color(165, 395)).toEqual(RED);
    expect(picture.color(290, 395)).toEqual([255, 255, 0]);
    // pdf.js draws the fields under the new content if they are a part of the page.
    const fields = (form: PdfForm) => form.widgets.map((w) => w.field);
    expect(fields(await read(out))).toEqual(fields(await read(bytes)).filter((name) => name !== "sign"));
    const doc = await openPdf(out);
    expect(acroForm(doc).lookup(N("Fields"), PDFArray).asArray().map((ref) => doc.context.lookup(ref, PDFDict).lookup(N("T"))).some((t) => (t as PDFString).decodeText() === "sign")).toBe(false);
  });

  it("leaves the order of the calculations without the field that is gone", async () => {
    const bytes = await makeForm({ calculated: true });
    const { x, y, w, h } = place(await read(bytes), "total");
    const out = await openPdf(await save(bytes, {}, { edits: [{ type: "rect", page: 1, x, y: 500 - y - h, width: w, height: h, fill: "#ffffff" }] }));
    expect(acroForm(out).lookup(N("CO"), PDFArray).size()).toBe(0);
  });

  /** The read-only field has only letters: no background and no border. */
  const withLetters = () =>
    formWith(({ locked }, doc) => {
      const fonts = currentLook(locked[0])!.stream.dict.lookup(N("Resources"), PDFDict);
      const look = doc.context.stream("BT /Helvetica 10 Tf 2 6 Td (Number 7) Tj ET", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 121, 21], Resources: fonts });
      locked[0].set(N("AP"), doc.context.obj({ N: doc.context.register(look) }));
    });

  for (const [kind, make] of [["a background", makeForm], ["only letters", withLetters]] as const) {
    it(`covers an old value with a white box: field with ${kind}`, async () => {
      const bytes = await make();
      const { x, y, w, h } = place(await read(bytes), "locked");
      const out = await save(bytes, {}, { edits: [{ type: "rect", page: 0, x: x - 2, y: 500 - y - h - 2, width: w + 4, height: h + 4, fill: "#ffffff" }] });
      expect((await drawPage(bytes)).ink({ x, y, w, h })).not.toBeNull();
      expect((await drawPage(out)).ink({ x, y, w, h })).toBeNull();
      expect((await read(out)).widgets.map((f) => f.field)).not.toContain("locked");
    });
  }

  it("does not remove a field that has only letters: they do not hide a line", async () => {
    const out = await save(await withLetters(), {}, { edits: [stroke(150)] });
    expect((await read(out)).widgets).toHaveLength(13);
  });

  it("fixes all buttons of a group when one is covered, and they look as before", async () => {
    const bytes = await save(await makeForm(), { size: "large" });
    const { x, y, w, h } = place(await read(bytes), "size");
    const out = await save(bytes, {}, { edits: [{ type: "rect", page: 0, x: x - 2, y: 500 - y - h - 2, width: w + 4, height: h + 4, fill: "#ffffff" }] });
    expect((await read(out)).widgets).toHaveLength(11);
    const picture = await drawPage(out);
    expect(picture.ink({ x, y, w, h })).toBeNull();
    expect(picture.ink(place(await read(bytes), "size", 1), await drawPage(bytes))).toBeNull();
  });

  it("does not write into the other fields", async () => {
    const bytes = await formWith(({ locked, sign }, doc) => {
      setValue(locked[0], "New number");
      sign[0].set(N("MK"), doc.context.obj({ BG: [1, 1, 0] }));
      acroForm(doc).set(N("NeedAppearances"), PDFBool.True);
    });
    const out = await openPdf(await save(bytes, {}, { edits: [stroke(105)] }));
    expect(dictsOf(out).sign).toBeUndefined();
    expect(acroForm(out).lookup(N("NeedAppearances"))).toBe(PDFBool.True);
    const looksOf = (doc: PDFDocument) => (currentLook(dictsOf(doc).locked[0])!.stream as PDFStream).getContentsString();
    expect(looksOf(out)).toBe(looksOf(await openPdf(bytes)));
  });
});

describe("the look of a field", () => {
  /** Each look with text has its fonts, so a reader that has no other font also shows it. */
  async function expectOwnFonts(out: Uint8Array, fields: string[]) {
    const dicts = dictsOf(await openPdf(out));
    for (const field of fields) expect(readLook(currentLook(dicts[field][0])!.stream), field).toMatchObject({ text: true, missingFont: false });
  }

  it("never uses a font of the form", async () => {
    // One font has no letters for the text, and the others are not in the file.
    const bytes = await formWith(({ name, notes, total }, doc) => {
      const own = doc.context.obj({ Type: "Font", Subtype: "Type0", BaseFont: "AAAAAA+Own", Encoding: "Identity-H", DescendantFonts: [] });
      acroForm(doc).set(N("DR"), doc.context.obj({ Font: { Own: own } }));
      name[0].set(N("DA"), PDFString.of("/Own 9 Tf 0 g"));
      notes[0].set(N("DA"), PDFString.of("/HelveticaLTStd-Bold 9 Tf 0 g"));
      total[0].delete(N("DA"));
      acroForm(doc).delete(N("DA"));
    });
    const out = await save(bytes, { "person.name": "سارة", notes: "Bold text", total: "Łucja 12" });
    await expectOwnFonts(out, ["name", "notes", "total"]);
    const doc = await openPdf(out);
    const fonts = currentLook(dictsOf(doc).name[0])!.stream.dict.lookup(N("Resources"), PDFDict).lookup(N("Font"), PDFDict);
    expect(fonts.keys().map((key) => String(fonts.lookup(key, PDFDict).lookup(N("BaseFont"))))).not.toContain("/AAAAAA+Own");
    // The Arabic letters are joined, as in the same field of a normal form.
    const normal = await save(await formWith(({ name }) => name[0].set(N("DA"), PDFString.of("/Helv 9 Tf 0 g"))), { "person.name": "سارة", notes: "Bold text", total: "Łucja 12" });
    const area = place(await read(out), "person.name");
    expect((await drawPage(out)).ink(area, await drawPage(normal))).toBeNull();
  });

  it("counts as good only when it shows something with fonts that it has", async () => {
    const doc = await PDFDocument.create();
    const font = doc.context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "Helvetica" });
    const content = (operators: string) => {
      const { text: shown, missingFont, area } = readLook(doc.context.stream(operators, { Resources: { Font: { Helv: font, "a#b": font } } }));
      return [shown && "text", missingFont && "missing font", area && "area"].filter(Boolean).join(", ");
    };
    expect(content("")).toBe("");
    expect(content("/Tx BMC q BT /Helv 9 Tf 2 5 Td () Tj ( ) Tj <20> Tj ET Q EMC")).toBe("");
    expect(content("1 1 0 rg 0 0 100 20 re f 0 G 0 0 100 20 re S")).toBe("area");
    expect(content("BT /Helv 9 Tf (A) Tj ET")).toBe("text");
    expect(content("BT /Helv 9 Tf [(\\)\\(x) -20 (b)] TJ ET")).toBe("text");
    expect(content("BT /a#23b 9 Tf <0041> Tj ET")).toBe("text");
    expect(content("BT /Arial,Bold 9 Tf (A f (b) Do) Tj ET")).toBe("missing font");
    expect(content("% /Im0 Do\nBT /Helv 9 Tf (A) ' ET")).toBe("text");
    expect(content("q 1 0 0 1 0 0 cm /Im0 Do Q")).toBe("text, area");
    // The bars of a bar code
    expect(content("0 g " + Array.from({ length: 40 }, (_, i) => `${i * 3} 0 2 20 re f`).join(" "))).toBe("text, area");
  });

  it("is drawn again when it cannot show its value", async () => {
    const bytes = await formWith(({ locked }) => {
      const { stream } = currentLook(locked[0])!;
      stream.dict.delete(N("Resources"));
    });
    await expectOwnFonts(await save(bytes, { total: "1" }), ["total", "locked"]);
  });

  it("follows a new value, also in fields that the user did not change", async () => {
    const bytes = await FILES["values that are newer than their looks"]();
    const out = await save(bytes, { "person.name": "A" });
    const doc = await openPdf(out);
    expect(acroForm(doc).has(N("NeedAppearances"))).toBe(false);
    const wanted = await save(await makeForm(), { "person.name": "A", total: "42" });
    const area = place(await read(out), "total");
    expect((await drawPage(out, 1)).ink(area, await drawPage(wanted, 1))).toBeNull();
    expect(await textOf(out)).toContain("New number");
  });

  it("has letters of the size that the form asks for", async () => {
    const heights: number[] = [];
    for (const size of [6, 12]) {
      const bytes = await formWith(({ total }) => total[0].set(N("DA"), PDFString.of(`/Helv ${size} Tf 0 g`)));
      const [before, out] = [await drawPage(bytes, 1), await save(bytes, { total: "HHH" })];
      heights.push((await drawPage(out, 1)).ink(place(await read(out), "total"), before)!.h);
    }
    expect(heights[0]).toBeCloseTo(6 * 0.72, -0.3);
    expect(heights[1] / heights[0]).toBeCloseTo(2, 0);
  });

  for (const turn of [90, 180, 270]) {
    it(`turns with a field that is turned by ${turn} degrees`, async () => {
      const bytes = await formWith(({ total }, doc) => {
        total[0].set(N("MK"), doc.context.obj({ R: turn }));
        total[0].set(N("Rect"), doc.context.obj(turn === 180 ? [120, 300, 240, 320] : [120, 200, 140, 320]));
        total[0].delete(N("AP"));
      });
      const area = place(await read(bytes), "total");
      const [before, after] = [await drawPage(bytes, 1), await drawPage(await save(bytes, { total: "Hello" }), 1)];
      const ink = after.ink(undefined, before)!;
      // All ink is in the field, and the text starts at the end where a reader starts.
      expect(ink.x).toBeGreaterThanOrEqual(area.x);
      expect(ink.y).toBeGreaterThanOrEqual(area.y);
      expect(ink.x + ink.w).toBeLessThanOrEqual(area.x + area.w);
      expect(ink.y + ink.h).toBeLessThanOrEqual(area.y + area.h);
      if (turn === 180) expect(area.x + area.w - (ink.x + ink.w)).toBeLessThan(5);
      if (turn === 90) expect(area.y + area.h - (ink.y + ink.h)).toBeLessThan(5);
      if (turn === 270) expect(ink.y - area.y).toBeLessThan(5);
      // The letters are turned and not mirrored: the matrix of the text on the page.
      const doc = await openPdfjs(await save(bytes, { total: "Hello" }, { lock: true }));
      const items = (await (await doc.getPage(2)).getTextContent()).items as { str: string; transform: number[]; height: number }[];
      await closePdf(doc);
      const [cos, sin] = { 90: [0, 1], 180: [-1, 0], 270: [0, -1] }[turn]!;
      const { transform, height } = items.find((item) => item.str === "Hello")!;
      [cos, sin, -sin, cos].forEach((n, i) => expect(transform[i] / height).toBeCloseTo(n, 2));
    });
  }

  it("shows stars for a password, and the old rich text goes away", async () => {
    const bytes = await formWith(({ total, name }) => {
      total[0].set(N("Ff"), PDFNumber.of(1 << 13));
      fieldOf(name[0]).set(N("RV"), text("<body><p>Old</p></body>"));
    });
    const out = await save(bytes, { total: "secret", "person.name": "New" });
    expect(await textOf(out)).toContain("******");
    expect(await textOf(out)).not.toContain("secret");
    expect(fieldOf(dictsOf(await openPdf(out)).name[0]).has(N("RV"))).toBe(false);
  });
});

/** The text of all pages and of the looks of the fields. */
async function textOf(bytes: Uint8Array): Promise<string> {
  const doc = await openPdfjs(bytes);
  const parts: string[] = [];
  for (let i = 1; i <= doc.numPages; i++) {
    const page = await doc.getPage(i);
    for (const a of (await page.getAnnotations()) as { textContent?: string[] }[]) parts.push(...(a.textContent ?? []));
    for (const item of (await page.getTextContent()).items) if ("str" in item) parts.push(item.str);
  }
  await closePdf(doc);
  return parts.join(" ");
}

describe("locked fields", () => {
  const values = { "person.name": "سارة", notes: "Two\nlines", code: "AB12", agree: "Yes", size: "small", city: ["Oslo"], colors: ["Green"], total: "100" };

  for (const rotate of [0, 90]) {
    it(`look the same as the fields before, at the same place (page turned by ${rotate})`, async () => {
      const bytes = await makeForm({ rotate });
      const [open, locked] = [await save(bytes, values), await save(bytes, values, { lock: true })];
      expect((await read(locked)).widgets).toEqual([]);
      for (const page of [0, 1]) expect((await drawPage(locked, page)).ink(undefined, await drawPage(open, page))).toBeNull();
    });
  }

  it("refuses a text that would be cut, but keeps it in an open form", async () => {
    const long = "A long sentence. ".repeat(20).trim();
    await expect(save(await makeForm(), { total: long }, { lock: true })).rejects.toMatchObject({ code: "field-too-long", message: expect.stringContaining("total") });
    expect((await read(await save(await makeForm(), { total: long }))).initial.get("total")).toBe(long);
  });

  it("refuses to lock an old value with letters that no font has", async () => {
    const bytes = await FILES["values with no look"]();
    await expect(save(bytes, {}, { lock: true })).rejects.toMatchObject({ code: "unsupported-characters", message: expect.stringMatching(/Full name.*😀/) });
  });
});

describe("values", () => {
  it("keeps an old value with letters that no font has, and the readers draw it", async () => {
    const bytes = await FILES["values with no look"]();
    const out = await save(bytes, { total: "5" });
    expect(Object.fromEntries((await read(out)).initial)).toMatchObject({ "person.name": "홍길동 😀", total: "5", locked: "Number 7" });
    const doc = await openPdf(out);
    expect(acroForm(doc).lookup(N("NeedAppearances"))).toBe(PDFBool.True);
    expect(dictsOf(doc).name[0].has(N("AP"))).toBe(false);
  });

  it("refuses a form where some readers show the old value and others the new one", async () => {
    // With the order to draw all looks again, Chrome shows no Arabic. Without it, nobody shows the emoji.
    const bytes = await FILES["values with no look"]();
    await expect(save(bytes, { total: "سارة" })).rejects.toMatchObject({ code: "unsupported-characters", message: expect.stringMatching(/Full name.*😀/) });
    const out = await openPdf(await save(bytes, { total: "سارة", "person.name": "" }));
    expect(acroForm(out).has(N("NeedAppearances"))).toBe(false);
  });

  it("does not leave an Arabic text to the readers because of a button with no look", async () => {
    const bytes = await formWith(({ agree }, doc) => {
      fieldOf(agree[0]).set(N("Ff"), PDFNumber.of(1 << 16));
      agree[0].delete(N("AP"));
      acroForm(doc).set(N("NeedAppearances"), PDFBool.True);
    });
    const flag = async (total: string) => acroForm(await openPdf(await save(bytes, { total }))).has(N("NeedAppearances"));
    expect([await flag("Sara"), await flag("سارة")]).toEqual([true, false]);
  });

  describe("a value that is not the value of the field", () => {
    const noValue = (widget: PDFDict) => {
      fieldOf(widget).delete(N("V"));
      widget.delete(N("AP"));
    };
    /** The second copy of the form for Adobe programs, with values that the fields do not have. */
    const xfa = (doc: PDFDocument, data: string) => {
      const stream = doc.context.register(doc.context.stream(`<xfa:datasets xmlns:xfa="http://www.xfa.org/schema/xfa-data/1.0/"><xfa:data>${data}</xfa:data></xfa:datasets>`));
      acroForm(doc).set(N("XFA"), doc.context.obj([text("datasets"), stream]));
    };

    it("does not show or write a default value", async () => {
      const bytes = await formWith(({ name }) => {
        noValue(name[0]);
        fieldOf(name[0]).set(N("DV"), text("Default name"));
      });
      expect((await read(bytes)).initial.has("person.name")).toBe(false);
      const [name] = dictsOf(await openPdf(await save(bytes, { total: "1" }))).name;
      expect([fieldOf(name).has(N("V")), name.has(N("AP"))]).toEqual([false, false]);
    });

    it("shows a default value that the look shows, and leaves it", async () => {
      const filled = await save(await makeForm(), { "person.name": "Mona Haddad" });
      const doc = await PDFDocument.load(filled);
      const [name] = dictsOf(doc).name;
      fieldOf(name).set(N("DV"), text("Mona Haddad"));
      fieldOf(name).delete(N("V"));
      const bytes = await doc.save({ updateFieldAppearances: false });
      expect((await read(bytes)).initial.get("person.name")).toBe("Mona Haddad");
      const out = await save(bytes, { total: "1" });
      expect(fieldOf(dictsOf(await openPdf(out)).name[0]).has(N("V"))).toBe(false);
      expect((await drawPage(out, 0)).ink(undefined, await drawPage(bytes, 0))).toBeNull();
    });

    for (const encrypted of [false, true]) {
      it(`does not take a value from the XFA copy${encrypted ? " of an encrypted file" : ""}`, async () => {
        const plain = await formWith(({ name, notes, agree }, doc) => {
          // pdf.js looks for the last part of a name only, anywhere in the copy.
          for (const [widget, part] of [[name[0], "first"], [agree[0], "mark"], [notes[0], "long"]] as const) widget.set(N("T"), text(part));
          noValue(name[0]);
          fieldOf(agree[0]).delete(N("V"));
          agree[0].delete(N("AS"));
          notes[0].delete(N("AP"));
          setValue(notes[0], "Own text"); // a value with no look is a value
          xfa(doc, "<other><first>0</first><mark>Yes</mark><long>Other</long></other>");
          acroForm(doc).set(N("NeedAppearances"), PDFBool.True);
        });
        const bytes = encrypted ? await encrypt(plain) : plain;
        const pdfjs = await openPdfjs(bytes);
        expect(Object.fromEntries((await readForm(pdfjs, bytes)).initial)).toMatchObject({ "person.name.first": "0", "agree.mark": "Yes" }); // what pdf.js finds
        await closePdf(pdfjs);

        const { initial } = await read(bytes);
        expect(["person.name.first", "agree.mark", "notes.long"].map((field) => initial.get(field))).toEqual([undefined, undefined, "Own text"]);
        const out = await save(bytes, { total: "1" });
        const { first, mark, long } = dictsOf(await openPdf(encrypted ? await decrypt(out) : out));
        expect([first[0].has(N("V")), nameAt(mark[0], "AS"), (fieldOf(long[0]).lookup(N("V")) as PDFHexString).decodeText()]).toEqual([false, undefined, "Own text"]);
        expect((await read(out)).initial.get("person.name.first")).toBe("");
      });
    }
  });

  it("writes a field that is not an object of its own", async () => {
    const bytes = await formWith(({ total }, doc) => {
      // The field and its widget are one dictionary, written into both lists.
      const field = fieldOf(total[0]);
      for (const key of ["T", "FT"]) total[0].set(N(key), field.get(N(key))!);
      total[0].delete(N("Parent"));
      for (const list of [doc.getPage(1).node.Annots()!, acroForm(doc).lookup(N("Fields"), PDFArray)]) {
        const i = list.asArray().findIndex((ref) => [field, total[0]].includes(doc.context.lookup(ref) as PDFDict));
        list.set(i, total[0]);
      }
    });
    const out = await save(bytes, { total: "Direct" });
    expect((await read(out)).initial.get("total")).toBe("Direct");
    expect(await textOf(out)).toContain("Direct");
  });

  it("finds each field, also when the numbers of its place have many digits", async () => {
    // 94.6 + (474.45 - 94.6) is not 474.45 for a computer.
    const bytes = await formWith(({ total, tight }, doc) => {
      total[0].set(N("Rect"), doc.context.obj([94.6, 460.467, 374.45, 473.968]));
      tight[0].set(N("Rect"), doc.context.obj([374.35, 420.15, 94.6, 400.05]));
    });
    expect(Object.fromEntries((await read(await save(bytes, { total: "1", tight: "2" }))).initial)).toMatchObject({ total: "1", tight: "2" });
  });

  it("fills fields that are only on the pages, because another program left the form behind", async () => {
    for (const change of [
      (doc: PDFDocument) => doc.catalog.delete(N("AcroForm")),
      (doc: PDFDocument) => acroForm(doc).set(N("Fields"), doc.context.obj([acroForm(doc).lookup(N("Fields"), PDFArray).get(0)])),
    ]) {
      const bytes = await formWith((_, doc) => void change(doc));
      const out = await save(bytes, { total: "12", "person.name": "منى", agree: "Yes" });
      expect(Object.fromEntries((await read(out)).initial)).toMatchObject({ total: "12", "person.name": "منى", agree: "Yes" });
      // 12 fields, each one time.
      const fields = acroForm(await openPdf(out)).lookup(N("Fields"), PDFArray).asArray().map(String);
      expect([fields.length, new Set(fields).size]).toEqual([12, 12]);
      expect((await read(await save(bytes, { total: "12" }, { lock: true }))).widgets).toEqual([]);
    }
  });

  it("writes fields with the names of parts of JavaScript", async () => {
    const names = ["constructor", "__proto__", "toString"];
    const bytes = await formWith(({ total, tight, code }) => [total, tight, code].forEach(([dict], i) => fieldOf(dict).set(N("T"), text(names[i]))));
    const form = await read(bytes);
    expect(names.map((name) => form.initial.get(name) ?? "")).toEqual(["", "", ""]);
    const out = await saveEditor({ bytes, form, values: new Map(names.map((name, i) => [name, `v${i}`])), edits: [], lock: false }, engine, { decrypt: async (b) => b, restore: async (b) => b });
    const after = await read(out);
    expect(names.map((name) => after.initial.get(name))).toEqual(["v0", "v1", "v2"]);
  });

  /** Gives the state "Yes" or "1" of a button another name. */
  function rename(dict: PDFDict, name: string) {
    const looks = dict.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict);
    const [old] = looks.keys().filter((key) => key !== N("Off"));
    looks.set(N(name), looks.get(old)!);
    looks.delete(old);
  }

  for (const secret of [false, true]) {
    it(`keeps the names of the states of a check box${secret ? " in an encrypted form" : ""}`, async () => {
      for (const state of secret ? ["N#2FA"] : ["N#2FA", "S#ED", "#D9#86#D8#B9#D9#85", "a#20b#23c"]) {
        const plain = await formWith(({ agree }) => rename(agree[0], state));
        const bytes = secret ? await encrypt(plain) : plain;
        const { on } = place(await read(bytes), "agree") as { on: string };
        if (state === "N#2FA") expect(on).toBe("N/A");
        // The user changes the box, or only another field.
        for (const values of [{ agree: on }, { total: "1" }] as Record<string, string>[]) {
          const out = await save(bytes, values);
          const form = await read(out);
          expect((place(form, "agree") as { on: string }).on).toBe(on);
          expect(form.initial.get("agree")).toBe("agree" in values ? on : "");
          const doc = await openPdf(secret ? await unlockWith(qpdf, out, "") : out);
          const [box] = dictsOf(doc).agree;
          expect(box.lookup(N("AS"))).toBe("agree" in values ? N(state) : N("Off"));
          if ("agree" in values) expect([fieldOf(box).lookup(N("V")), currentLook(box)]).toEqual([N(state), expect.anything()]);
        }
      }
    });
  }

  it("turns on one of several check boxes with one name, and the field has its value", async () => {
    // Two boxes with the states "a" and "b", as in "yes / no" questions of official forms.
    const bytes = await formWith(({ size }) => {
      const parent = size[0].lookup(N("Parent"), PDFDict);
      parent.set(N("Ff"), PDFNumber.of(0));
      parent.delete(N("Opt"));
      rename(size[0], "a");
      rename(size[1], "b");
    });
    const form = await read(bytes);
    expect(form.widgets.filter((w) => w.field === "size").map((w) => [w.type, (w as { on: string }).on])).toEqual([["check", "a"], ["check", "b"]]);
    let file = bytes;
    for (const on of ["a", "b", ""]) {
      file = await save(file, { size: on });
      const boxes = dictsOf(await openPdf(file)).size;
      expect(boxes.map((box) => nameAt(box, "AS"))).toEqual([on === "a" ? "a" : "Off", on === "b" ? "b" : "Off"]);
      expect(nameAt(boxes[0].lookup(N("Parent"), PDFDict), "V")).toBe(on || "Off");
      expect((await read(file)).initial.get("size")).toBe(on);
    }
  });

  it("shows a mark in a button that has no look for it", async () => {
    const bytes = await formWith(({ agree, size }) => {
      agree[0].delete(N("AP"));
      size[1].delete(N("AP"));
    });
    const form = await read(bytes);
    const { on } = place(form, "agree") as { on: string };
    const before = await drawPage(bytes);
    const out = await save(bytes, { agree: on });
    expect((await drawPage(out)).ink(place(form, "agree"), before)).not.toBeNull();
    // pdf.js can draw a mark itself. Other readers need the look: with a mark for "on", and without one for "off".
    const [box] = dictsOf(await openPdf(out)).agree;
    expect(new TextDecoder().decode(decodePDFRawStream(currentLook(box)!.stream as PDFRawStream).decode())).toMatch(/ l S/);
    expect(box.lookup(N("AP"), PDFDict).lookup(N("N"), PDFDict).has(N("Off"))).toBe(true);
    expect((await read(out)).initial.get("agree")).toBe(on);
  });

  it("turns on a box that has a value but no state, as the page shows it", async () => {
    const bytes = await formWith(({ agree }) => {
      fieldOf(agree[0]).set(N("V"), N("Yes"));
      agree[0].delete(N("AS"));
    });
    expect((await read(bytes)).initial.get("agree")).toBe("Yes");
    expect(nameAt(dictsOf(await openPdf(await save(bytes, { total: "1" }))).agree[0], "AS")).toBe("Yes");
  });

  it("removes the XFA copy, which has the old values, when a value changes", async () => {
    const bytes = await FILES["an XFA copy"]();
    expect(acroForm(await openPdf(bytes)).has(N("XFA"))).toBe(true);
    expect(acroForm(await openPdf(await save(bytes, { total: "1" }))).has(N("XFA"))).toBe(false);
  });
});

describe("the check after the save", () => {
  const nothing = { drawn: new Map(), redraw: false, locked: new Set<never>() };

  it("finds a value that is not in the file", async () => {
    const bytes = await makeForm();
    const form = await read(bytes);
    const lost = async (values: [string, FieldValue][]) => (await lostWidgets(bytes, form, new Map(values), nothing)).map((w) => w.field);
    expect(await lost([])).toEqual([]);
    expect(await lost([["total", "7"], ["agree", "Yes"], ["locked", "Number 7"], ["city", ["Rome"]]])).toEqual(["agree", "city", "total"]);
  });

  it("finds a text that is not in the look, or not on the page of a locked form", async () => {
    const bytes = await makeForm();
    const form = await read(bytes);
    const { locked: dicts } = dictsOf(await openPdf(bytes));
    const widget = place(form, "locked");
    const look = (shown: string) => new Map([[widget, { dict: dicts[0], text: shown }]]);
    expect(await lostWidgets(bytes, form, new Map(), { ...nothing, drawn: look("Number 7") })).toEqual([]);
    expect(await lostWidgets(bytes, form, new Map(), { ...nothing, drawn: look("Number 77") })).toEqual([widget]);
    expect(await lostWidgets(bytes, form, new Map(), { ...nothing, drawn: look("Size City"), locked: new Set([widget]) })).toEqual([]);
    expect(await lostWidgets(bytes, form, new Map(), { ...nothing, drawn: look("Qatar"), locked: new Set([widget]) })).toEqual([widget]);
  });

  it("finds a look whose font is not in the file", async () => {
    const bytes = await makeForm();
    const form = await read(bytes);
    const { locked: dicts } = dictsOf(await openPdf(bytes));
    const widget = place(form, "locked");
    currentLook(dicts[0])!.stream.dict.delete(N("Resources"));
    expect(await lostWidgets(bytes, form, new Map(), { ...nothing, drawn: new Map([[widget, { dict: dicts[0], text: "Number 7" }]]) })).toEqual([widget]);
  });
});
