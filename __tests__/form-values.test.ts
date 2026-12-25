// What happens to the values that the user did not type: they stay as they
// are, they are not lost at the lock, and old ones do not stay in the file.
import { decodePDFRawStream, PDFArray, PDFBool, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRawStream, PDFRef, PDFString } from "pdf-lib";
import { describe, expect, it, vi } from "vitest";
import type { EditOp } from "@/lib/pdf/edit";
import { FieldError } from "@/lib/pdf/form/field-error";
import { currentLook } from "@/lib/pdf/form/look";
import { changedFields, shownValue, typedTexts, type ChoiceWidget, type FieldValue, type TextWidget } from "@/lib/pdf/form/model";
import { fitsField } from "@/lib/pdf/form/text-field";
import { usedObjects } from "@/lib/pdf/form/unused";
import { drawPage } from "./helpers/draw";
import { makeEngine } from "./helpers/engine";
import { openPdf } from "./helpers/fixtures";
import { makeForm } from "./helpers/form";
import { acroForm, dictsOf, encrypt, fieldOf, formWith, nameAt, place, read, save, setValue, text, textOf } from "./helpers/form-file";

vi.mock("@/lib/pdf/pdfjs", () => import("./helpers/pdfjs"));

const N = PDFName.of;
const states = (doc: PDFDocument, name: string) => dictsOf(doc)[name].map((w) => `${nameAt(w, "AS") ?? "none"} ${nameAt(fieldOf(w), "V") ?? "none"}`);
const line = (page: number, y: number, x1 = 130, x2 = 200): EditOp => ({ type: "path", page, points: [[{ x: x1, y }, { x: x2, y }]], color: "#ff0000", width: 4 });
const box = (page: number, x: number, y: number, width: number, height: number): EditOp => ({ type: "rect", page, x, y, width, height, fill: "#ffffff" });
const load = (bytes: Uint8Array) => PDFDocument.load(bytes, { updateMetadata: false });

describe("two filled copies of one form in one file", () => {
  const ONE = { "person.name": "Person One", agree: "Yes", size: "small", city: ["Rome"], code: "AA11", colors: ["Red"] };
  const TWO = { "person.name": "Person Two", size: "large", city: ["Oslo"], code: "BB22", colors: ["Blue", "Green"], total: "250" };

  async function copies(listed: boolean): Promise<Uint8Array> {
    const doc = await PDFDocument.create();
    for (const values of [ONE, TWO] as Record<string, FieldValue>[]) {
      const from = await load(await save(await makeForm(), values));
      for (const page of await doc.copyPages(from, from.getPageIndices())) doc.addPage(page);
    }
    if (listed) {
      const fields = Object.values(dictsOf(doc)).flat().map((widget) => widget.get(N("Parent")) ?? doc.context.getObjectRef(widget)!);
      doc.catalog.set(N("AcroForm"), doc.context.obj({ Fields: [...new Set(fields)] }));
    }
    return doc.save({ updateFieldAppearances: false });
  }
  const shown = async (bytes: Uint8Array, page: number) => {
    const form = await read(bytes);
    return Object.fromEntries(form.widgets.filter((w) => w.page === page || w.page === page + 1).map((w) => [w.name, shownValue(form, new Map(), w.field)]));
  };

  for (const listed of [true, false]) {
    it(`shows each copy with its own values, and changes only the field that the user changed (${listed ? "with" : "without"} a list of the fields)`, async () => {
      const bytes = await copies(listed);
      expect(await shown(bytes, 0)).toMatchObject(ONE);
      expect(await shown(bytes, 2)).toMatchObject({ ...TWO, agree: "" });
      const form = await read(bytes);
      const totals = form.widgets.filter((w) => w.name === "total");
      expect(new Set(totals.map((w) => w.field)).size).toBe(2);

      const before = await load(bytes);
      for (const changed of [0, 1]) {
        const out = await save(bytes, { [totals[changed].field]: "77" });
        const after = await load(out);
        for (const name of ["agree", "size"]) expect(states(after, name)).toEqual(states(before, name));
        const values = [ONE, { ...TWO, agree: "" }].map((v, i) => (i === changed ? { ...v, total: "77" } : v));
        expect([await shown(out, 0), await shown(out, 2)]).toEqual([expect.objectContaining(values[0]), expect.objectContaining(values[1])]);
        // The pages of the other copy look as before.
        for (const page of [0, 1].map((p) => p + 2 * (1 - changed))) expect((await drawPage(out, page)).ink(undefined, await drawPage(bytes, page))).toBeNull();
      }
    });
  }

  it("gives an empty field of the other copy a look, because Chrome fills it from the field with the same name", async () => {
    const doc = await load(await copies(true));
    for (const widget of dictsOf(doc).tight) widget.delete(N("AP"));
    const bytes = await doc.save({ updateFieldAppearances: false });
    const out = dictsOf(await load(await save(bytes, { tight: "One" })));
    expect(out.tight.map((widget) => currentLook(widget) !== null)).toEqual([true, true]);
    // A file with one field for each name keeps what it has.
    const alone = await formWith(({ tight, total }) => [tight, total].forEach(([widget]) => widget.delete(N("AP"))));
    expect(currentLook(dictsOf(await load(await save(alone, { tight: "One" }))).total[0])).toBeNull();
  });

  it("keeps two fields apart that have one name and one place", async () => {
    const bytes = await formWith(({ total }, doc) => {
      const page = doc.getPage(1);
      for (const value of ["1", "2"]) {
        const widget = doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("same"), V: PDFString.of(value), Rect: total[0].lookup(N("Rect"))!.clone(), F: 4, DA: PDFString.of("/Helv 10 Tf 0 g") });
        const ref = doc.context.register(widget);
        page.node.Annots()!.push(ref);
        acroForm(doc).lookup(N("Fields"), PDFArray).push(ref);
      }
    });
    const form = await read(bytes);
    expect(form.widgets.filter((w) => w.name === "same").map((w) => [w.field, form.initial.get(w.field)])).toEqual([["same", "1"], ["same\u00002", "2"]]);
  });

  it("changes a button of the second copy", async () => {
    const bytes = await copies(true);
    const [, agree] = (await read(bytes)).widgets.filter((w) => w.name === "agree");
    const out = await load(await save(bytes, { [agree.field]: "Yes" }));
    expect(states(out, "agree")).toEqual(["Yes Yes", "Yes Yes"]);
    expect(states(out, "size")).toEqual(["0 0", "Off 0", "Off 1", "1 1"]);
  });

  it("locks each copy with its own values", async () => {
    const shownText = await textOf(await save(await copies(false), {}, { lock: true }));
    for (const value of ["Person One", "Person Two", "Rome", "Oslo", "250"]) expect(shownText).toContain(value);
  });

  it("still takes one field on two pages for one field", async () => {
    const bytes = await formWith(({ total }, doc) => {
      const parent = total[0].get(N("Parent"))!;
      const again = doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Widget", Rect: [120, 60, 240, 80], F: 4, Parent: parent }));
      doc.context.lookup(parent, PDFDict).lookup(N("Kids"), PDFArray).push(again);
      doc.getPage(0).node.Annots()!.push(again);
    });
    const form = await read(bytes);
    const totals = form.widgets.filter((w) => w.name === "total");
    expect(totals.map((w) => [w.field, w.page])).toEqual([["total", 0], ["total", 1]]);
    const out = await save(bytes, { total: "88" });
    for (const [page, widget] of totals.entries()) expect((await drawPage(out, page)).ink(widget, await drawPage(bytes, page))).not.toBeNull();
  });
});

describe("a field that the user did not change", () => {
  it("has no value when a radio button is only the default one", async () => {
    const bytes = await formWith(({ size }) => {
      const parent = fieldOf(size[0]);
      parent.delete(N("V"));
      parent.set(N("DV"), N("1"));
      for (const button of size) button.set(N("AS"), N("Off"));
    });
    expect((await read(bytes)).initial.get("size") ?? "").toBe("");
    for (const lock of [false, true]) {
      const out = await save(bytes, { total: "1" }, { lock });
      expect((await drawPage(out)).ink(undefined, await drawPage(bytes))).toBeNull();
      if (!lock) expect(states(await load(out), "size")).toEqual(["Off none", "Off none"]);
    }
  });

  it("shows a radio button that is on, also when the field has no value", async () => {
    const bytes = await formWith(({ size }) => {
      fieldOf(size[0]).delete(N("V"));
      fieldOf(size[0]).set(N("DV"), N("0"));
      size[1].set(N("AS"), N("1"));
    });
    expect((await read(bytes)).initial.get("size")).toBe("large");
  });

  it("keeps a state that is not its value, but shows the value on the page when it is locked", async () => {
    const bytes = await formWith(({ size }) => {
      fieldOf(size[0]).set(N("V"), N("1"));
      for (const button of size) button.set(N("AS"), N("Off"));
    });
    expect((await read(bytes)).initial.get("size")).toBe("large");
    expect(states(await load(await save(bytes, { total: "1" })), "size")).toEqual(["Off 1", "Off 1"]);
    const [, large] = (await read(bytes)).widgets.filter((w) => w.field === "size");
    const ink = (await drawPage(await save(bytes, {}, { lock: true }))).ink(undefined, await drawPage(bytes))!;
    expect([ink.x >= large.x, ink.x + ink.w <= large.x + large.w]).toEqual([true, true]);
  });

  it("keeps a value that is stored as UTF-8", async () => {
    const utf8 = (value: string) => PDFHexString.of(Buffer.from(`\ufeff${value}`, "utf8").toString("hex"));
    const bytes = await formWith(({ name, city }, doc) => {
      fieldOf(name[0]).set(N("V"), utf8("Größe 7 ﻋﻠﻲ"));
      fieldOf(city[0]).set(N("Opt"), doc.context.obj([utf8("Köln"), utf8("Oslo")]));
      fieldOf(city[0]).set(N("V"), utf8("Köln"));
      acroForm(doc).set(N("NeedAppearances"), PDFBool.True);
    });
    expect((await read(bytes)).initial.get("person.name")).toBe("Größe 7 ﻋﻠﻲ");
    const out = await save(bytes, { total: "Łódź" }, { lock: true });
    const all = await textOf(out);
    for (const value of ["Größe 7", "Köln", "Łódź"]) expect(all).toContain(value);
  });
});

describe("a value that does not fit", () => {
  const LONG = Array.from({ length: 30 }, (_, i) => `Line ${i + 1} of the notes`).join("\n");
  const failure = (job: Promise<unknown>) => job.then(() => null, (error: FieldError) => ({ code: error.code, fields: error.widgets.map((w) => w.field) }));

  it("is not cut at the lock, also when it was in the file before", async () => {
    const bytes = await save(await makeForm(), { notes: LONG, "person.name": "Sara" });
    for (const values of [{}, { total: "1" }] as Record<string, string>[]) expect(await failure(save(bytes, values, { lock: true }))).toEqual({ code: "field-too-long", fields: ["notes"] });
    const form = await read(bytes);
    const { fonts } = makeEngine();
    expect(form.widgets.filter((w) => !fitsField(w, shownValue(form, form.initial, w.field), fonts)).map((w) => w.field)).toEqual(["notes"]);
    // Shorter, it can be locked.
    expect(await textOf(await save(bytes, { notes: "Line 1" }, { lock: true }))).toContain("Line 1");
  });

  it("is not a reason to refuse a bar code or a password", async () => {
    const bytes = await formWith(({ name, locked, tight }, doc) => {
      setValue(name[0], "A value that has more letters than the field has room for. ".repeat(4));
      name[0].set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
      const bars = Array.from({ length: 40 }, (_, i) => `${i * 3} 0 2 20 re f`).join(" ");
      name[0].set(N("AP"), doc.context.obj({ N: doc.context.register(doc.context.formXObject([], { BBox: doc.context.obj([0, 0, 240, 20]) })) }));
      const look = doc.context.stream(`0 g ${bars}`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 240, 20] });
      name[0].set(N("AP"), doc.context.obj({ N: doc.context.register(look) }));
      setValue(tight[0], "a password of many letters");
      fieldOf(tight[0]).set(N("Ff"), PDFNumber.of(1 << 13));
      setValue(locked[0], "Number 7");
    });
    const form = await read(bytes);
    expect(form.widgets.filter((w) => w.type === "text" && w.picture).map((w) => w.field)).toEqual(["person.name", "tight"]);
    expect(form.widgets.filter((w) => !fitsField(w, shownValue(form, form.initial, w.field), makeEngine().fonts))).toEqual([]);
    const area = place(form, "person.name");
    expect((await drawPage(await save(bytes, {}, { lock: true }))).ink(area, await drawPage(bytes))).toBeNull();
  });

  it("stops the save when an item on the field makes it a part of the page, but not when the item hides it", async () => {
    const filled = await load(await save(await makeForm(), { notes: LONG }));
    dictsOf(filled).notes[0].set(N("MK"), filled.context.obj({ BG: [1, 1, 0.8] }));
    acroForm(filled).set(N("NeedAppearances"), PDFBool.True);
    const bytes = await filled.save({ updateFieldAppearances: false });
    expect(await failure(save(bytes, {}, { edits: [line(0, 420)] }))).toEqual({ code: "field-covered", fields: ["notes"] });
    expect(await failure(save(bytes, {}, { edits: [box(0, 130, 400, 60, 20)] }))).toEqual({ code: "field-covered", fields: ["notes"] });
    const { x, w } = place(await read(bytes), "notes");
    const hidden = await save(bytes, {}, { edits: [box(0, x - 2, 385, w + 4, 70)] });
    expect((await read(hidden)).widgets.map((widget) => widget.field)).not.toContain("notes");
    expect((await drawPage(hidden)).ink({ x: 120, y: 52, w: 238, h: 56 })).toBeNull();
    expect(await failure(save(bytes, {}, { edits: [box(0, x - 2, 385, w + 4, 70)], lock: true }))).toBeNull();
  });

  it("is a selected row of an open list that is out of sight", async () => {
    const options = Array.from({ length: 12 }, (_, i) => `Option ${i + 1}`);
    const bytes = await formWith(({ colors }, doc) => fieldOf(colors[0]).set(N("Opt"), doc.context.obj(options.map((o) => PDFString.of(o)))));
    const list = place(await read(bytes), "colors") as ChoiceWidget;
    expect([1, 3, 4, 9].map((n) => fitsField(list, [`Option ${n}`], []))).toEqual([true, true, false, false]);
    for (const [option, fits] of [["Option 3", true], ["Option 9", false]] as const) {
      expect(await failure(save(bytes, { colors: [option] }, { lock: true }))).toEqual(fits ? null : { code: "field-too-long", fields: ["colors"] });
      const open = await save(bytes, { colors: [option] });
      expect(await failure(save(open, {}, { lock: true }))).toEqual(fits ? null : { code: "field-too-long", fields: ["colors"] });
    }
  });
});

describe("the check after the save", () => {
  it("gives the file and the fields, so that the user can decide", async () => {
    // The content of the page leaves a changed matrix behind: the locked text is not on the page.
    const bytes = await formWith((_, doc) => {
      doc.getPage(1).drawText("Hello"); // letters of the form that are also in the value
      const { node } = doc.getPage(1);
      const moved = doc.context.register(doc.context.stream("1 0 0 1 900 900 cm q "));
      node.set(N("Contents"), doc.context.obj([node.get(N("Contents"))!, moved]));
    });
    const error = await save(bytes, { total: "Hello", "person.name": "Sara" }, { lock: true }).then(() => null, (e: unknown) => e);
    expect(error).toBeInstanceOf(FieldError);
    const { code, widgets, file, message } = error as FieldError;
    expect([code, widgets.map((w) => w.field)]).toEqual(["field-lost", ["total"]]);
    expect(message).toContain("(total)");
    expect(await textOf(file!)).toContain("Sara");
  });
});

describe("a value that is deleted", () => {
  const ID = "ID 555-00-1234";
  /** Everything that a program can find in the file: the strings, and the content of the streams. */
  async function contents(bytes: Uint8Array): Promise<string> {
    const doc = await openPdf(bytes);
    return doc.context.enumerateIndirectObjects().map(([, object]) => {
      const found = [String(object)];
      if (object instanceof PDFRawStream) found.push(Buffer.from(decodePDFRawStream(object).decode()).toString("latin1"));
      return found.join(" ");
    }).join("\n").toUpperCase();
  }
  const finds = async (bytes: Uint8Array) => {
    const all = await contents(bytes);
    const hex = Buffer.from(ID, "latin1").toString("hex").toUpperCase();
    return all.includes(ID) || all.includes(hex) || all.includes(hex.replace(/../g, "00$&"));
  };

  it("is not in the file any more", async () => {
    const filled = await save(await makeForm(), { total: ID });
    const xfa = await formWith(({ name }, doc) => {
      fieldOf(name[0]).set(N("V"), text(ID));
      fieldOf(name[0]).set(N("RV"), doc.context.register(doc.context.stream(`<body>${ID}</body>`)));
      acroForm(doc).set(N("XFA"), doc.context.obj([text("datasets"), doc.context.register(doc.context.stream(`<xfa:data>${ID}</xfa:data>`))]));
    });
    expect([await finds(filled), await finds(xfa)]).toEqual([true, true]);
    expect(await finds(await save(filled, { total: "" }))).toBe(false);
    expect(await finds(await save(xfa, { "person.name": "" }))).toBe(false);
  });

  it("is not in the XFA copy when the user covers its field", async () => {
    const bytes = await formWith(({ total }, doc) => {
      fieldOf(total[0]).set(N("V"), text("5"));
      acroForm(doc).set(N("XFA"), doc.context.obj([text("datasets"), doc.context.register(doc.context.stream(`<xfa:data>${ID}</xfa:data>`))]));
    });
    const { x, y, w, h, page } = place(await read(bytes), "total");
    const out = await save(bytes, {}, { edits: [box(page, x - 2, 500 - y - h - 2, w + 4, h + 4)] });
    expect(dictsOf(await openPdf(out)).total).toBeUndefined();
    expect([acroForm(await openPdf(out)).has(N("XFA")), await finds(out)]).toEqual([false, false]);
    // An object next to the fields changes nothing in the form.
    expect(await finds(await save(bytes, {}, { edits: [box(page, 2, 2, 5, 5)] }))).toBe(true);
  });

  it("does not take away an object that the file still uses, or one that nothing used before", async () => {
    const filled = await load(await save(await makeForm(), { total: ID }));
    const { total, tight } = dictsOf(filled);
    tight[0].set(N("AP"), total[0].lookup(N("AP"))!); // two fields with one look
    const alone = filled.context.register(filled.context.obj({ Own: "data" }));
    const bytes = await filled.save({ updateFieldAppearances: false });
    const out = await openPdf(await save(bytes, { total: "" }));
    expect(currentLook(dictsOf(out).tight[0])).not.toBeNull();
    expect(out.context.lookup(PDFRef.of(alone.objectNumber))).toBeInstanceOf(PDFDict);
  });

  it("finds the objects of a very long list", async () => {
    const doc = await PDFDocument.create();
    const last = doc.context.register(doc.context.obj({ Own: "data" }));
    doc.catalog.set(N("Long"), doc.context.obj([...Array.from({ length: 200_000 }, () => 0), last]));
    expect(usedObjects(doc).has(last)).toBe(true);
  });
});

describe("the parts of a field", () => {
  const RED = [255, 0, 0];

  it("writes the selected rows of an open list, and marks them", async () => {
    const bytes = await formWith(({ colors }, doc) => {
      fieldOf(colors[0]).set(N("V"), PDFString.of("Red"));
      fieldOf(colors[0]).set(N("I"), doc.context.obj([0]));
      if (fieldOf(colors[0]) !== colors[0]) colors[0].set(N("I"), doc.context.obj([0]));
    });
    const list = place(await read(bytes), "colors");
    const rowsOf = async (file: Uint8Array) => {
      const [widget] = dictsOf(await openPdf(file)).colors;
      return [fieldOf(widget), widget].map((dict) => dict.lookup(N("I"))?.toString());
    };
    const blue = async (file: Uint8Array) => {
      const picture = await drawPage(file);
      return [0, 1, 2].filter((i) => picture.color(list.x + list.w - 8, list.y + 1 + (i + 0.5) * 12 * 1.35)[0] < 200);
    };
    const one = await save(bytes, { colors: ["Blue"] });
    const two = await save(bytes, { colors: ["Red", "Blue"] });
    const none = await save(bytes, { colors: [] });
    expect([await rowsOf(one), await rowsOf(two), await rowsOf(none)]).toEqual([["[ 2 ]", undefined], ["[ 0 2 ]", undefined], [undefined, undefined]]);
    expect([await blue(one), await blue(two), await blue(none)]).toEqual([[2], [0, 2], []]);
    // A list that is scrolled down by one row.
    const scrolled = await save(await formWith(({ colors }) => fieldOf(colors[0]).set(N("TI"), PDFNumber.of(1))), { colors: ["Blue"] });
    expect(await blue(scrolled)).toEqual([1]);
    expect(await textOf(await save(await formWith(({ colors }) => fieldOf(colors[0]).set(N("TI"), PDFNumber.of(1))), { colors: ["Blue"] }, { lock: true }))).not.toContain("Red");
  });

  it("has one value, and not one more in its widget", async () => {
    const bytes = await formWith(({ total }) => {
      expect(fieldOf(total[0])).not.toBe(total[0]);
      total[0].set(N("V"), text("old"));
    });
    const out = await save(bytes, { total: "new" });
    expect((await read(out)).initial.get("total")).toBe("new");
    expect(dictsOf(await openPdf(out)).total[0].has(N("V"))).toBe(false);
  });

  it("does not mix up two fields at one place", async () => {
    const bytes = await formWith(({ total, tight }) => tight[0].set(N("Rect"), total[0].lookup(N("Rect"))!));
    for (const field of ["total", "tight"]) {
      const { initial } = await read(await save(bytes, { [field]: "x1" }));
      expect(["total", "tight"].map((name) => initial.get(name) || "")).toEqual(field === "total" ? ["x1", ""] : ["", "x1"]);
    }
  });

  it("has the background, the color, the side, and the cells of the form", async () => {
    const bytes = await formWith(({ total, tight, code }, doc) => {
      total[0].set(N("DA"), PDFString.of("1 0 0 rg /Helv 14 Tf"));
      fieldOf(total[0]).set(N("Q"), PDFNumber.of(2));
      tight[0].set(N("MK"), doc.context.obj({ BG: [1, 1, 0] }));
      code[0].set(N("DA"), PDFString.of("/Helv 12 Tf 0 g"));
    });
    const form = await read(bytes);
    for (const value of ["HHH", "Łód"]) {
      const out = await save(bytes, { total: value, tight: "x", code: "HHHH" });
      const [before, after] = [await drawPage(bytes, 1), await drawPage(out, 1)];
      const area = place(form, "total");
      const ink = after.ink(area, before)!;
      expect(area.x + area.w - (ink.x + ink.w)).toBeLessThan(5);
      expect(ink.x - area.x).toBeGreaterThan(60);
      const colors = Array.from({ length: Math.floor(ink.w * 2) }, (_, i) => after.color(ink.x + i / 2, ink.y + ink.h / 2));
      expect(colors.some((c) => c.every((n, i) => Math.abs(n - RED[i]) < 40)), value).toBe(true);
      expect(colors.some((c) => c.every((n) => n < 100))).toBe(false);
      const tight = place(form, "tight");
      expect(after.color(tight.x + tight.w - 6, tight.y + 6)).toEqual([255, 255, 0]);
      // Six cells: four letters take two thirds of the width.
      const code = place(form, "code") as TextWidget;
      const letters = (await drawPage(out)).ink(code, await drawPage(bytes))!;
      expect((letters.x + letters.w - code.x) / code.w).toBeCloseTo(3.5 / 6, 1);
    }
  });

  it("does not put a hidden field or a reset button on the page at the lock", async () => {
    const bytes = await formWith(({ total, agree, locked }, doc) => {
      setValue(locked[0], "Hidden text");
      locked[0].set(N("F"), PDFNumber.of(2 | 4));
      fieldOf(agree[0]).set(N("Ff"), PDFNumber.of(1 << 16));
      agree[0].set(N("F"), PDFNumber.of(0));
      const look = doc.context.stream("1 0 0 rg 0 0 20 20 re f", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 20, 20] });
      agree[0].set(N("AP"), doc.context.obj({ N: doc.context.register(look) }));
      setValue(total[0], "5");
    });
    const [{ x, y }] = (await read(await makeForm())).widgets.filter((w) => w.field === "agree");
    expect((await drawPage(bytes)).color(x + 7, y + 7)).toEqual(RED);
    const out = await save(bytes, { "person.name": "Sara" }, { lock: true });
    expect((await drawPage(out)).color(x + 7, y + 7)).toEqual([255, 255, 255]);
    expect(await textOf(out)).not.toContain("Hidden");
    expect(await textOf(out)).not.toContain("Number 7");
  });

  it("draws a selected button that has no look at the lock", async () => {
    const bytes = await formWith(({ size }) => size.forEach((button) => button.delete(N("AP"))));
    const doc = await load(bytes);
    dictsOf(doc).size[1].set(N("AS"), N("1"));
    fieldOf(dictsOf(doc).size[1]).set(N("V"), N("1"));
    const on = await doc.save({ updateFieldAppearances: false });
    const { x, y, w, h } = (await read(await makeForm())).widgets.filter((widget) => widget.field === "size")[1];
    const ink = (await drawPage(await save(on, { total: "1" }, { lock: true }))).ink({ x, y, w, h }, await drawPage(await save(bytes, { total: "1" }, { lock: true })));
    expect(ink!.w).toBeGreaterThan(4);
  });

  it("checks the letters of a text that the user typed into a list", async () => {
    const form = await read(await makeForm());
    expect([...typedTexts(form, new Map<string, FieldValue>([["other", ["한국"]], ["city", ["Oslo"]], ["total", "5"]]))]).toEqual([["other", "한국"], ["total", "5"]]);
    await expect(save(await makeForm(), { other: ["한국"] })).rejects.toMatchObject({ code: "unsupported-characters" });
  });

  it("knows a calculated field that is locked, and a file with a signature", async () => {
    const locked = async (calculated: boolean) => place(await read(await formWith(({ total }) => fieldOf(total[0]).set(N("Ff"), PDFNumber.of(1)), { calculated })), "total").readOnly;
    expect([await locked(true), await locked(false)]).toEqual([false, true]);
    // The same for a field that is its own widget: pdf.js knows its number.
    const alone = await formWith(({ total }, doc) => {
      const field = doc.context.register(doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: "Tx", T: PDFString.of("sum"), Ff: 1, Rect: total[0].lookup(N("Rect"))!.clone(), F: 4 }));
      doc.getPage(1).node.Annots()!.push(field);
      acroForm(doc).lookup(N("Fields"), PDFArray).push(field);
      acroForm(doc).set(N("CO"), doc.context.obj([field]));
    });
    expect(place(await read(alone), "sum").readOnly).toBe(false);
    const signed = await formWith(({ sign }, doc) => {
      const signature = doc.context.obj({ Type: "Sig", Filter: "Adobe.PPKLite", ByteRange: [0, 1, 2, 3] });
      sign[0].set(N("V"), doc.context.register(signature));
      acroForm(doc).set(N("SigFlags"), PDFNumber.of(3));
    });
    const plain = await (await load(signed)).save({ updateFieldAppearances: false, useObjectStreams: false });
    expect([(await read(plain)).signed, (await read(await makeForm())).signed]).toEqual([true, false]);
  });

  it("changes nothing in an encrypted file with two copies but the field of the user", async () => {
    const doc = await PDFDocument.create();
    for (const size of ["small", "large"]) {
      const from = await load(await save(await makeForm(), { size }));
      for (const page of await doc.copyPages(from, from.getPageIndices())) doc.addPage(page);
    }
    const bytes = await encrypt(await doc.save({ updateFieldAppearances: false }));
    const form = await read(bytes);
    const sizes = () => form.widgets.filter((w) => w.type === "radio").map((w) => shownValue(form, new Map(), w.field));
    expect(sizes()).toEqual(["small", "small", "large", "large"]);
    const out = await read(await save(bytes, { total: "1" }));
    expect(out.widgets.filter((w) => w.type === "radio").map((w) => shownValue(out, new Map(), w.field))).toEqual(sizes());
    expect(changedFields(form, new Map([["total", "1"]]))).toEqual(["total"]);
  });
});
