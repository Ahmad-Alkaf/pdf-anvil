import {
  decodePDFRawStream,
  PDFArray,
  PDFBool,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFRawStream,
  PDFRef,
  PDFString,
  StandardFonts,
} from "pdf-lib";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it, vi } from "vitest";
import { addCopiedPages, readPageSource } from "@/lib/pdf/copy-pages";
import { mergePdfs } from "@/lib/pdf/merge";
import { organizePdf } from "@/lib/pdf/organize";
import { splitPdf } from "@/lib/pdf/split";
import { openPdf } from "./helpers/fixtures";

const name = (s: string) => PDFName.of(s);

/** Document with one marker text ("MARKER-1", "MARKER-2", ...) per page. */
async function markedDoc(pages: number) {
  const doc = await PDFDocument.create();
  const font = await doc.embedFont(StandardFonts.Helvetica);
  for (let i = 1; i <= pages; i++) doc.addPage([200, 200]).drawText(`MARKER-${i}`, { x: 20, y: 100, size: 12, font });
  return doc;
}

/** Everything in the file as text, with the streams decoded: an object that no page shows is there too. */
function allText(doc: PDFDocument): string {
  const hex = (s: string) => s.replace(/<([0-9A-Fa-f\s]+)>/g, (_, h: string) => Buffer.from(h, "hex").toString("latin1"));
  return doc.context
    .enumerateIndirectObjects()
    .map(([, object]) => {
      let data = "";
      try {
        if (object instanceof PDFRawStream) data = Buffer.from(decodePDFRawStream(object).decode()).toString("latin1");
      } catch {
        // a stream with a filter that pdf-lib does not know
      }
      return hex(object.toString()) + hex(data);
    })
    .join("\n");
}

function refCount(doc: PDFDocument): number {
  return doc.catalog.getAcroForm()?.dict.lookup(name("Fields"), PDFArray).size() ?? 0;
}

function pageObjects(doc: PDFDocument): number {
  return doc.context
    .enumerateIndirectObjects()
    .filter(([, object]) => object instanceof PDFDict && object.get(name("Type")) === name("Page")).length;
}

function addLink(doc: PDFDocument, page: number, entry: Record<string, unknown>) {
  const link = doc.context.obj({ Type: "Annot", Subtype: "Link", Rect: [0, 0, 50, 50], ...entry } as never);
  doc.getPage(page).node.addAnnot(doc.context.register(link));
}

/** 0-based page that each link of `page` leads to. -1 = no page. */
function linkTargets(doc: PDFDocument, page: number): number[] {
  const refs = doc.getPages().map((p) => p.ref);
  const annots = doc.getPage(page).node.Annots()!;
  return annots.asArray().map((_, i) => {
    const link = annots.lookup(i, PDFDict);
    const target = link.lookup(name("Dest")) ?? link.lookup(name("A"), PDFDict).lookup(name("D"));
    return target instanceof PDFArray ? refs.indexOf(target.get(0) as PDFRef) : -1;
  });
}

describe("links in copied pages", () => {
  const linked = async () => {
    const doc = await markedDoc(3);
    addLink(doc, 0, { Dest: [doc.getPage(2).ref, "Fit"] });
    addLink(doc, 0, { A: { S: "GoTo", D: [doc.getPage(1).ref, "Fit"] } });
    addLink(doc, 2, { Dest: [doc.getPage(0).ref, "Fit"] });
    return doc.save();
  };

  it("lead to the copied pages after a merge", async () => {
    const input = await linked();
    const out = await openPdf(await mergePdfs([input, input]));
    expect(out.getPageCount()).toBe(6);
    expect(pageObjects(out)).toBe(6);
    expect(linkTargets(out, 0)).toEqual([2, 1]);
    expect(linkTargets(out, 2)).toEqual([0]);
    expect(linkTargets(out, 3)).toEqual([5, 4]);
    expect(linkTargets(out, 5)).toEqual([3]);
  });

  it("follow the new page order", async () => {
    const out = await openPdf(await organizePdf(await linked(), { order: [2, 1, 0] }));
    expect(linkTargets(out, 2)).toEqual([0, 1]);
    expect(linkTargets(out, 0)).toEqual([2]);
  });

  it("do not bring a deleted page back into the file", async () => {
    const out = await openPdf(await organizePdf(await linked(), { order: [0, 1] }));
    expect(pageObjects(out)).toBe(2);
    expect(allText(out)).toContain("MARKER-1");
    expect(allText(out)).not.toContain("MARKER-3");
    expect(linkTargets(out, 0)).toEqual([-1, 1]);
  });

  it("do not put the other pages into each split part", async () => {
    const parts = await splitPdf(await linked(), { mode: "each" });
    for (const [i, part] of parts.entries()) {
      const out = await openPdf(part.bytes);
      expect(pageObjects(out)).toBe(1);
      expect(allText(out).match(/MARKER-\d/g)).toEqual([`MARKER-${i + 1}`]);
    }
  });

  it("do not copy a page that is not in the page tree of the source", async () => {
    const doc = await markedDoc(2);
    addLink(doc, 0, { Dest: [doc.getPage(1).ref, "Fit"] });
    doc.removePage(1);
    const input = await doc.save();
    expect(allText(await openPdf(input))).toContain("MARKER-2");
    expect(allText(await openPdf(await mergePdfs([input])))).not.toContain("MARKER-2");
  });

  it("keep named destinations", async () => {
    const doc = await markedDoc(3);
    addLink(doc, 0, { Dest: PDFString.of("chapter") });
    addLink(doc, 0, { A: { S: "GoTo", D: "old" } });
    addLink(doc, 0, { Dest: PDFString.of("unknown") });
    const leaf = doc.context.register(
      doc.context.obj({ Names: [PDFHexString.of("63686170746572"), { D: [doc.getPage(2).ref, "Fit"] }] }),
    );
    doc.catalog.set(name("Names"), doc.context.obj({ Dests: { Kids: [leaf] } }));
    doc.catalog.set(name("Dests"), doc.context.obj({ old: [doc.getPage(1).ref, "Fit"] }));
    const input = await doc.save();
    expect(linkTargets(await openPdf(await mergePdfs([input])), 0)).toEqual([2, 1, -1]);
    expect(pageObjects(await openPdf((await splitPdf(input, { mode: "each" }))[0].bytes))).toBe(1);
  });

  it("lead to a page, not to the structure of the source document", async () => {
    const doc = await markedDoc(2);
    const { context } = doc;
    const root = context.nextRef();
    const element = (page: number, text: string) =>
      context.register(context.obj({ Type: "StructElem", S: "P", P: root, Pg: doc.getPage(page).ref, ActualText: PDFString.of(text) }));
    const elements = [element(0, "TAG-1"), element(1, "TAG-2")];
    context.assign(root, context.obj({ Type: "StructTreeRoot", K: elements }));
    doc.catalog.set(name("StructTreeRoot"), root);
    addLink(doc, 0, { Dest: [elements[0], "Fit"] });
    addLink(doc, 0, { A: { S: "GoTo", D: [elements[1], "Fit"] } });
    const input = await doc.save();
    expect(linkTargets(await openPdf(await mergePdfs([input])), 0)).toEqual([0, 1]);
    const one = await openPdf(await organizePdf(input, { order: [0] }));
    expect(linkTargets(one, 0)).toEqual([0, -1]);
    expect(allText(one)).not.toMatch(/TAG-|MARKER-2/);
  });

  it.each(["no type", "Template"])("do not bring back a deleted page object with %s", async (type) => {
    const doc = await markedDoc(2);
    if (type === "Template") doc.getPage(1).node.set(name("Type"), name(type));
    else doc.getPage(1).node.delete(name("Type"));
    addLink(doc, 0, { Dest: [doc.getPage(1).ref, "Fit"] });
    const out = await openPdf(await organizePdf(await doc.save(), { order: [0] }));
    expect(allText(out)).not.toContain("MARKER-2");
  });

  it("do not bring an article of the source document", async () => {
    const doc = await markedDoc(2);
    const { context } = doc;
    const [thread, bead1, bead2] = [context.nextRef(), context.nextRef(), context.nextRef()];
    context.assign(thread, context.obj({ F: bead1, I: { Title: PDFString.of("ARTICLE") } }));
    context.assign(bead1, context.obj({ T: thread, N: bead2, V: bead2, P: doc.getPage(0).ref, R: [0, 0, 1, 1] }));
    context.assign(bead2, context.obj({ T: thread, N: bead1, V: bead1, P: doc.getPage(1).ref, R: [0, 0, 1, 1] }));
    doc.getPage(0).node.set(name("B"), context.obj([bead1]));
    doc.getPage(1).node.set(name("B"), context.obj([bead2]));
    expect(allText(await openPdf(await organizePdf(await doc.save(), { order: [0] })))).not.toContain("ARTICLE");
  });

  it("does not overflow the stack when each of many pages links to the next one", async () => {
    const doc = await PDFDocument.create();
    for (let i = 0; i < 3000; i++) doc.addPage([10, 10]);
    for (let i = 0; i + 1 < 3000; i++) addLink(doc, i, { Dest: [doc.getPage(i + 1).ref, "Fit"] });
    const out = await openPdf(await mergePdfs([await doc.save()]));
    expect(out.getPageCount()).toBe(3000);
    expect(linkTargets(out, 2998)).toEqual([2999]);
  }, 30_000);
});

describe("form fields in copied pages", () => {
  /** `person.first` on page 1, `person.last` on page 3, a radio group on pages 1 and 2. */
  const formDoc = async (first = "Amina") => {
    const doc = await markedDoc(3);
    const form = doc.getForm();
    const at = { x: 10, y: 10, width: 80, height: 16 };
    const text = form.createTextField("person.first");
    text.setText(first);
    text.addToPage(doc.getPage(0), at);
    const last = form.createTextField("person.last");
    last.setText("SECRET-3");
    last.addToPage(doc.getPage(2), at);
    const radio = form.createRadioGroup("pick");
    radio.addOptionToPage("a", doc.getPage(0), { ...at, y: 40 });
    radio.addOptionToPage("b", doc.getPage(1), { ...at, y: 40 });
    radio.select("b");
    return doc;
  };

  it("stay fields with their values", async () => {
    const out = await openPdf(await mergePdfs([await (await formDoc()).save()]));
    const form = out.getForm();
    expect(form.getFields().map((f) => f.getName())).toEqual(["person.first", "person.last", "pick"]);
    expect(form.getTextField("person.first").getText()).toBe("Amina");
    expect(form.getRadioGroup("pick").getSelected()).toBe("b");
    // The fonts that the fields name are in the form too, so a viewer can show a new value.
    form.getTextField("person.first").setText("Changed");
    expect((await openPdf(await out.save())).getForm().getTextField("person.first").getText()).toBe("Changed");
  });

  it("get their own name when two files use the same one", async () => {
    const files = await Promise.all(["Amina", "Badr"].map(async (first) => (await formDoc(first)).save()));
    const form = (await openPdf(await mergePdfs(files))).getForm();
    expect(form.getFields().map((f) => f.getName())).toEqual([
      "person.first",
      "person.last",
      "pick",
      "person_2.first",
      "person_2.last",
      "pick_2",
    ]);
    expect(form.getTextField("person.first").getText()).toBe("Amina");
    expect(form.getTextField("person_2.first").getText()).toBe("Badr");
  });

  it("leave the file with their page", async () => {
    const parts = await splitPdf(await (await formDoc()).save(), { mode: "each" });
    const [one, two, three] = await Promise.all(parts.map((p) => openPdf(p.bytes)));
    expect(one.getForm().getFields().map((f) => f.getName())).toEqual(["person.first", "pick"]);
    expect(allText(one)).not.toContain("SECRET-3");
    expect(two.getForm().getFields().map((f) => f.getName())).toEqual(["pick"]);
    expect(two.getForm().getRadioGroup("pick").getOptions()).toEqual(["b"]);
    expect(two.getForm().getRadioGroup("pick").getSelected()).toBe("b");
    expect(allText(two)).not.toMatch(/SECRET-3|Amina/);
    expect(three.getForm().getTextField("person.last").getText()).toBe("SECRET-3");
    for (const part of [one, two, three]) expect(pageObjects(part)).toBe(1);
  });

  it("leave the file with their page, also when the file has no form", async () => {
    const doc = await formDoc();
    doc.catalog.delete(name("AcroForm"));
    const [one] = await splitPdf(await doc.save(), { mode: "each" });
    expect(allText(await openPdf(one.bytes))).toContain("Amina");
    expect(allText(await openPdf(one.bytes))).not.toContain("SECRET-3");
  });

  it("keep the request to draw the values", async () => {
    const doc = await formDoc();
    doc.getForm().acroForm.dict.set(name("NeedAppearances"), PDFBool.True);
    const out = await openPdf(await mergePdfs([await doc.save()]));
    expect(out.catalog.getAcroForm()?.dict.get(name("NeedAppearances"))).toBe(PDFBool.True);
  });

  it("drop a signature, because it covers only the source file", async () => {
    const doc = await markedDoc(1);
    const value = doc.context.register(doc.context.obj({ Type: "Sig", Contents: PDFString.of("SIGNED") }));
    const field = doc.context.register(
      doc.context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of("sign"), Rect: [0, 0, 9, 9], V: value }),
    );
    doc.getPage(0).node.addAnnot(field);
    doc.catalog.getOrCreateAcroForm().addField(field);
    const out = await openPdf(await mergePdfs([await doc.save()]));
    expect(out.getForm().getFields()).toHaveLength(1);
    expect(allText(out)).not.toContain("SIGNED");
  });

  it("drop a signature that is in the widget of the field", async () => {
    const doc = await markedDoc(1);
    const field = doc.context.nextRef();
    const widget = doc.context.register(
      doc.context.obj({ Subtype: "Widget", Parent: field, Rect: [0, 0, 9, 9], V: { Contents: PDFString.of("SIGNED") } }),
    );
    doc.context.assign(field, doc.context.obj({ FT: "Sig", T: PDFString.of("sign"), Kids: [widget] }));
    doc.getPage(0).node.addAnnot(widget);
    doc.catalog.getOrCreateAcroForm().addField(field);
    expect(allText(await openPdf(await mergePdfs([await doc.save()])))).not.toContain("SIGNED");
  });

  /** Radio group or check boxes "yes", "no", "maybe" on pages 1 to 3. The names of the states are 0, 1, 2. */
  const optionDoc = async (kind: "radio" | "check", selected: number) => {
    const doc = await markedDoc(3);
    const { context } = doc;
    const field = context.nextRef();
    const look = context.register(context.stream("", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] }));
    const kids = [0, 1, 2].map((i) => {
      const states = { [i]: look, Off: look };
      const state = i === selected ? String(i) : "Off";
      const widget = context.register(
        context.obj({ Type: "Annot", Subtype: "Widget", Parent: field, Rect: [0, 0, 9, 9], AS: state, AP: { N: states } }),
      );
      doc.getPage(i).node.addAnnot(widget);
      return widget;
    });
    const Opt = ["yes", "no", "maybe"].map((s) => PDFString.of(s));
    const Ff = kind === "radio" ? 1 << 15 : 0;
    const value = name(String(selected));
    context.assign(field, context.obj({ FT: "Btn", Ff, T: PDFString.of("pick"), Kids: kids, Opt, V: value, DV: value }));
    doc.catalog.getOrCreateAcroForm().addField(field);
    return doc.save();
  };
  /** The value of the field, and the value of each button that a viewer shows as selected. */
  const shown = async (pdf: Uint8Array) => {
    const task = getDocument({ data: pdf.slice(), verbosity: 0 });
    const doc = await task.promise;
    const selected: string[] = [];
    for (let i = 1; i <= doc.numPages; i++) {
      for (const a of await (await doc.getPage(i)).getAnnotations()) {
        const value = a.radioButton ? a.buttonValue : a.exportValue;
        if (a.fieldValue === value || a.defaultFieldValue === value) selected.push(value);
      }
    }
    await task.destroy();
    return selected;
  };

  it.each(["radio", "check"] as const)("show no other %s button as selected when the selected one is deleted", async (kind) => {
    expect(await shown(await optionDoc(kind, 0))).toEqual(["yes"]);
    expect(await shown(await organizePdf(await optionDoc(kind, 0), { order: [1, 2] }))).toEqual([]);
    expect(await shown(await organizePdf(await optionDoc(kind, 2), { order: [0, 1] }))).toEqual([]);
    expect(await shown(await organizePdf(await optionDoc(kind, 1), { order: [0, 2] }))).toEqual([]);
  });

  it.each(["radio", "check"] as const)("keep the selected %s button when another one is deleted", async (kind) => {
    expect(await shown(await organizePdf(await optionDoc(kind, 1), { order: [1, 2] }))).toEqual(["no"]);
    expect(await shown(await organizePdf(await optionDoc(kind, 2), { order: [2, 1] }))).toEqual(["maybe"]);
    const parts = await splitPdf(await optionDoc(kind, 1), { mode: "each" });
    expect(await Promise.all(parts.map((part) => shown(part.bytes)))).toEqual([[], ["no"], []]);
  });

  it.each([PDFString.of("no"), name("no")])("keep the selected button when the field has its value, not its state (%s)", async (value) => {
    const doc = await PDFDocument.load(await optionDoc("radio", 1));
    const field = doc.catalog.getAcroForm()!.dict.lookup(name("Fields"), PDFArray).lookup(0, PDFDict);
    field.set(name("V"), value);
    field.delete(name("DV"));
    const input = await doc.save();
    expect(await shown(input)).toEqual(["no"]);
    expect(await shown(await organizePdf(input, { order: [1, 2] }))).toEqual(["no"]);
    const without = await organizePdf(input, { order: [0, 2] });
    expect(await shown(without)).toEqual([]);
    expect(allText(await openPdf(without))).toMatch(/\/V \/Off/);
  });

  it("stay when the widget has an empty list of kids", async () => {
    const doc = await markedDoc(1);
    const field = doc.context.register(
      doc.context.obj({ Subtype: "Widget", FT: "Tx", T: PDFString.of("x"), V: PDFString.of("Amina"), Rect: [0, 0, 9, 9], Kids: [] }),
    );
    doc.getPage(0).node.addAnnot(field);
    doc.catalog.getOrCreateAcroForm().addField(field);
    const out = await openPdf(await mergePdfs([await doc.save()]));
    expect(out.getPage(0).node.Annots()!.lookup(0)).toBeInstanceOf(PDFDict);
    expect(allText(out)).toContain("Amina");
  });

  it("stay with a widget that is written in the page itself", async () => {
    const doc = await markedDoc(1);
    const field = doc.context.register(doc.context.obj({ FT: "Tx", T: PDFString.of("x"), V: PDFString.of("Amina") }));
    doc.getPage(0).node.set(name("Annots"), doc.context.obj([{ Subtype: "Widget", Rect: [0, 0, 9, 9], Parent: field }]));
    doc.catalog.getOrCreateAcroForm().addField(field);
    const out = await openPdf(await mergePdfs([await doc.save()]));
    const widget = out.getPage(0).node.Annots()!.lookup(0, PDFDict);
    expect(widget.lookup(name("Parent"), PDFDict).lookup(name("V"), PDFString).asString()).toBe("Amina");
    expect(refCount(out)).toBe(1);
  });

  it("leave the file with their page when they are not separate objects", async () => {
    const doc = await markedDoc(2);
    const { context } = doc;
    const parent = context.nextRef();
    const last = { Subtype: "Widget", FT: "Tx", T: PDFString.of("last"), V: PDFString.of("SECRET-2"), Rect: [0, 0, 9, 9], Parent: parent };
    const first = { Subtype: "Widget", FT: "Tx", T: PDFString.of("first"), Rect: [0, 0, 9, 9], Parent: parent };
    context.assign(parent, context.obj({ T: PDFString.of("person"), Kids: [last] }));
    doc.getPage(0).node.set(name("Annots"), context.obj([first]));
    doc.getPage(1).node.set(name("Annots"), context.obj([last]));
    expect(allText(await openPdf(await organizePdf(await doc.save(), { order: [0] })))).not.toContain("SECRET-2");
  });

  it("do not come back through an action that hides them", async () => {
    const doc = await markedDoc(2);
    const widget = doc.context.obj({ Subtype: "Widget", FT: "Tx", T: PDFString.of("x"), V: PDFString.of("SECRET-2") });
    addLink(doc, 0, { A: { S: "Hide", T: doc.context.register(widget) } });
    expect(allText(await openPdf(await organizePdf(await doc.save(), { order: [0] })))).not.toContain("SECRET-2");
  });

  it("keep one name when it is there two times in one file", async () => {
    const doc = await markedDoc(2);
    for (const page of doc.getPages()) {
      const field = doc.context.register(
        doc.context.obj({ Subtype: "Widget", FT: "Tx", T: PDFString.of("name"), V: PDFString.of("Amina"), Rect: [0, 0, 9, 9] }),
      );
      page.node.addAnnot(field);
      doc.catalog.getOrCreateAcroForm().addField(field);
    }
    const input = await doc.save();
    const names = (await openPdf(await mergePdfs([input, input]))).getForm().getFields().map((f) => f.getName());
    expect(names).toEqual(["name", "name", "name_2", "name_2"]);
  });

  it("adds no form to a file that has none", async () => {
    const out = await openPdf(await mergePdfs([await (await markedDoc(2)).save()]));
    expect(out.catalog.has(name("AcroForm"))).toBe(false);
  });
});

describe("resources of copied pages", () => {
  /** Pages with the given contents that share one resource dictionary. Each form XObject has its name as its content. */
  const shared = async (contents: string[], extra: (doc: PDFDocument, form: (text: string, entry?: object) => PDFRef) => object, inherit = false) => {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const form = (text: string, entry: object = {}) =>
      context.register(context.stream(`% ${text}\n`, { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], ...entry } as never));
    const resources = context.register(context.obj(extra(doc, form) as never));
    for (const content of contents) {
      const page = doc.addPage([200, 200]);
      page.node.set(name("Contents"), context.register(context.flateStream(content)));
      if (inherit) page.node.delete(name("Resources"));
      else page.node.set(name("Resources"), resources);
    }
    if (inherit) doc.catalog.Pages().set(name("Resources"), resources);
    return doc.save();
  };
  const images = (_: PDFDocument, form: (text: string) => PDFRef) => ({
    XObject: { Im1: form("IMAGE-1"), Im2: form("IMAGE-2"), "Im 3": form("IMAGE-3") },
  });
  const imagesIn = (doc: PDFDocument) => [...new Set(allText(doc).match(/IMAGE-\w+/g))].sort();
  const keep = async (input: Uint8Array, order: number[]) => imagesIn(await openPdf(await organizePdf(input, { order })));

  it.each([false, true])("leave the file with the deleted pages (inherited: %s)", async (inherit) => {
    const input = await shared(["/Im1 Do", "q /Im2 Do Q", "/Im#203 Do"], images, inherit);
    expect(await keep(input, [0, 1, 2])).toEqual(["IMAGE-1", "IMAGE-2", "IMAGE-3"]);
    expect(await keep(input, [2, 0])).toEqual(["IMAGE-1", "IMAGE-3"]);
    const parts = await splitPdf(input, { mode: "each" });
    expect(await Promise.all(parts.map(async (part) => imagesIn(await openPdf(part.bytes))))).toEqual([["IMAGE-1"], ["IMAGE-2"], ["IMAGE-3"]]);
  });

  it("count only when an operator uses them", async () => {
    const input = await shared(
      ["% /Im2 Do\n(\\) /Im2 Do (a)) Tj <2F> Tj /F1 12Tf /Im2 gs [(/Im2)] TJ /Im1 Do", "/Im2 Do"],
      images,
    );
    expect(await keep(input, [0])).toEqual(["IMAGE-1"]);
  });

  it("stay when a part of the content without its own resources uses them", async () => {
    const input = await shared(["/Nested Do /GS1 gs /T3 9 Tf /Pattern cs /P1 scn", "/Im2 Do"], (doc, form) => {
      const { context } = doc;
      const content = (text: string, entry: object) => context.register(context.stream(text, entry as never));
      const nested = { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9] };
      return {
        XObject: {
          Nested: content("/A Do", nested),
          ...Object.fromEntries("ABCDE".split("").map((c) => [c, form(`IMAGE-${c}`)])),
          Im2: form("IMAGE-2"),
        },
        ExtGState: { GS1: { SMask: { S: "Alpha", G: content("/B Do", nested) } } },
        Font: { T3: { Type: "Font", Subtype: "Type3", CharProcs: { a: content("9 0 d0 /C Do", {}) } } },
        Pattern: { P1: content("/D Do", { PatternType: 1, BBox: [0, 0, 9, 9] }) },
      };
    });
    expect(await keep(input, [0])).toEqual(["IMAGE-A", "IMAGE-B", "IMAGE-C", "IMAGE-D"]);
  });

  it("stay when a part of the content does not have them in its own resources", async () => {
    const input = await shared(["/Nested Do", "/Im2 Do"], (doc, form) => {
      const Resources = { XObject: { Im1: form("IMAGE-A") } };
      const nested = doc.context.stream("/Im1 Do /Im3 Do", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], Resources } as never);
      return { XObject: { Nested: doc.context.register(nested), Im1: form("IMAGE-1"), Im2: form("IMAGE-2"), Im3: form("IMAGE-3") } };
    });
    expect(await keep(input, [0])).toEqual(["IMAGE-3", "IMAGE-A"]);
  });

  it("leave the glyphs of a font that has the shared resources too", async () => {
    const input = await shared(["/T3 9 Tf", "/Im2 Do"], (doc, form) => {
      const XObject = { Im1: form("IMAGE-1"), Im2: form("IMAGE-2") };
      const a = doc.context.register(doc.context.stream("9 0 d0 /Im1 Do"));
      return { XObject, Font: { T3: { Type: "Font", Subtype: "Type3", CharProcs: { a }, Resources: { XObject } } } };
    });
    expect(await keep(input, [0])).toEqual(["IMAGE-1"]);
  });

  it("stay when only an annotation uses them", async () => {
    const doc = await PDFDocument.load(await shared(["", "/Im2 Do"], images));
    const look = doc.context.register(doc.context.stream("/Im1 Do", { Subtype: "Form", BBox: [0, 0, 9, 9] } as never));
    addLink(doc, 0, { AP: { N: look } });
    expect(await keep(await doc.save(), [0])).toEqual(["IMAGE-1"]);
  });

  it("leave a form that has the shared resources too", async () => {
    const input = await shared(["/Nested Do", "/Im2 Do"], (doc, form) => {
      const all = doc.context.obj({ XObject: { Im1: form("IMAGE-1"), Im2: form("IMAGE-2") } });
      const nested = doc.context.stream("/Im1 Do", { Type: "XObject", Subtype: "Form", BBox: [0, 0, 9, 9], Resources: all } as never);
      return { XObject: { Nested: doc.context.register(nested), Im2: form("IMAGE-2") } };
    });
    expect(await keep(input, [0])).toEqual(["IMAGE-1"]);
  });

  it("stay after an inline image, with the color space of that image", async () => {
    const input = await shared(["BI /W 1 /H 1 /CS /CS0 /IM true ID \x01(\x02 EI Q\n/Im1 Do", "/Im2 Do"], (doc, form) => ({
      ...images(doc, form),
      ColorSpace: { CS0: ["Indexed", "DeviceRGB", 0, PDFString.of("IMAGE-CS0")], CS1: ["Indexed", "DeviceRGB", 0, PDFString.of("IMAGE-CS1")] },
    }));
    expect(await keep(input, [0])).toEqual(["IMAGE-1", "IMAGE-CS0"]);
  });

  it("stay when the content is not correct or cannot be read", async () => {
    expect(await keep(await shared(["/Im1 Do (open /Im1 Do", "/Im2 Do"], images), [0])).toEqual(["IMAGE-1"]);
    expect(await keep(await shared(["wrong /Im1 Do", "/Im2 Do"], images), [0])).toEqual(["IMAGE-1"]);
    for (const entry of [{ Filter: "Unknown" }, { DecodeParms: { Predictor: 12 } }]) {
      const doc = await PDFDocument.load(await shared(["/Im1 Do", "/Im2 Do"], images));
      const contents = doc.getPage(0).node.lookup(name("Contents")) as PDFRawStream;
      for (const [key, value] of Object.entries(entry)) contents.dict.set(name(key), doc.context.obj(value));
      expect(await keep(await doc.save(), [0])).toEqual(["IMAGE-1", "IMAGE-2", "IMAGE-3"]);
    }
  });

  it.each([
    ["/Im#2e1 Do", "Im#2E1"],
    ["/Im#2E1 Do", "Im.1"],
    ["/Im.1 Do", "Im#2E1"],
    ["/#49m1 Do", "Im1"],
    ["/Im#c3 Do", "Im#C3"],
  ])("stay when their name is written in another way: %s", async (content, key) => {
    const input = await shared([content, "/Im2 Do"], (_, form) => ({ XObject: { [key]: form("IMAGE-1"), Im2: form("IMAGE-2") } }));
    expect(await keep(input, [0])).toEqual(["IMAGE-1"]);
  });

  it("stay when their name starts in one stream and ends in the next one", async () => {
    const cases = [["q /Im", "1 Do Q"], ["/I", "m1 Do"], ["/", "Im1 Do"], ["/Im1 D", "o"], ["/Im1", "Do"], ["/Im", "", "1 Do"]];
    for (const parts of cases) {
      const doc = await PDFDocument.load(await shared(["", "/Im2 Do"], images));
      const streams = parts.map((part) => doc.context.register(doc.context.stream(part)));
      doc.getPage(0).node.set(name("Contents"), doc.context.obj(streams));
      expect(await keep(await doc.save(), [0]), parts.join("|")).toEqual(["IMAGE-1"]);
    }
  });

  it.each(["0 EI 5%aaaaaaaaaaaaaaaaaaaa", "0 EI 5<222222222222222222", "0 EI (5222222222222222222"])(
    "stay after inline image data that looks like content: %s",
    async (data) => {
      const input = await shared([`BI /W 5 /H 5 /BPC 8 /CS /G ID ${data} EI Q /Im1 Do <41> Tj`, "/Im2 Do"], images);
      expect(await keep(input, [0])).toEqual(["IMAGE-1"]);
    },
  );

  it("stay when an image, a shading, or another color space names them", async () => {
    const input = await shared(["/Im1 Do /S1 sh /CI cs", "/Im2 Do"], (doc, form) => {
      const space = (text: string) => ["Indexed", "DeviceRGB", 0, PDFString.of(`IMAGE-${text}`)];
      const image = doc.context.stream("0", { Subtype: "Image", Width: 1, Height: 1, BitsPerComponent: 8, ColorSpace: "CA" } as never);
      return {
        XObject: { Im1: doc.context.register(image), Im2: form("IMAGE-2") },
        Shading: { S1: { ShadingType: 2, ColorSpace: "CB" } },
        ColorSpace: { CA: space("A"), CB: space("B"), CC: space("C"), CD: space("D"), CI: ["Indexed", "CC", 0, PDFString.of("x")] },
      };
    });
    expect(await keep(input, [0])).toEqual(["IMAGE-A", "IMAGE-B", "IMAGE-C"]);
  });

  it("stay when a font of a graphics state uses them", async () => {
    const input = await shared(["/G gs", "/Im2 Do"], (doc, form) => {
      const a = doc.context.register(doc.context.stream("9 0 d0 /Im1 Do"));
      const font = doc.context.register(doc.context.obj({ Type: "Font", Subtype: "Type3", CharProcs: { a } }));
      return { ...images(doc, form), ExtGState: { G: { Font: [font, 9] } } };
    });
    expect(await keep(input, [0])).toEqual(["IMAGE-1"]);
  });

  // A program can give a resource any name: also one that has a meaning in another dictionary.
  it.each(
    ("V DV Dest D SD S A B P T Parent Kids Opt FT Fields Annots Type Subtype " +
      "Resources CharProcs SMask Font Contents constructor __proto__").split(" "),
  )("stay when their name is %s", async (key) => {
    const doc = await PDFDocument.create();
    const { context } = doc;
    const values = {
      Font: context.obj({ Type: "Font", Subtype: "Type1", BaseFont: "KEEP-Font" }),
      ExtGState: context.obj({ ca: 0.5, Name: "KEEP-ExtGState" }),
      Pattern: context.obj({ PatternType: 2, Name: "KEEP-Pattern" }),
      Shading: context.obj({ ShadingType: 2, Name: "KEEP-Shading" }),
      Properties: context.obj({ Type: "OCG", Name: "KEEP-Properties" }),
      ColorSpace: context.obj(["Separation", "KEEP-ColorSpace", "DeviceGray", {}]),
      XObject: context.register(context.stream("", { Subtype: "Form", BBox: [0, 0, 9, 9], Name: "KEEP-XObject" } as never)),
    };
    const all = context.obj({});
    for (const [kind, value] of Object.entries(values)) {
      const entries = context.obj({});
      entries.set(name(key), value);
      all.set(name(kind), entries);
    }
    const content = ["9 Tf", "gs", "scn", "sh", "BDC EMC", "cs", "Do"].map((operator) => `/${key} ${operator}`).join("\n");
    for (const text of [content, ""]) {
      const page = doc.addPage([200, 200]);
      page.node.set(name("Contents"), context.register(context.stream(text)));
      page.node.set(name("Resources"), all);
    }
    const input = await doc.save();
    for (const output of [await mergePdfs([input]), await organizePdf(input, { order: [0] })]) {
      const copied = (await openPdf(output)).getPage(0).node.lookup(name("Resources"), PDFDict);
      for (const kind of Object.keys(values)) {
        expect(String(copied.lookup(name(kind), PDFDict).lookup(name(key))), kind).toContain(`KEEP-${kind}`);
      }
    }
  });

  /** Forms that draw each other and have one resource dictionary. */
  const manyForms = (doc: PDFDocument, count: number, more = "") => {
    const { context } = doc;
    const forms = Array.from({ length: count }, () => context.nextRef());
    const all = context.register(context.obj({ XObject: Object.fromEntries(forms.map((ref, i) => [`X${i}`, ref])) }));
    forms.forEach((ref, i) => {
      const content = Array.from({ length: 10 }, (_, j) => `/X${(i * 3 + j + 1) % count} Do`).join(" ");
      context.assign(ref, context.stream(content + more, { Subtype: "Form", BBox: [0, 0, 9, 9], Resources: all } as never));
    });
    return forms[0];
  };

  it("are found fast in large contents and in many forms", async () => {
    const drawing = "/X0 Do " + "1.25 2.5 m 3.75 4 l /G gs S\n".repeat(400_000);
    const input = await shared([drawing, "/Im2 Do"], (doc, form) => ({ XObject: { X0: manyForms(doc, 1500), Im2: form("IMAGE-2") } }));
    const start = performance.now();
    expect(await keep(input, [0])).toEqual([]);
    expect(performance.now() - start).toBeLessThan(10_000);
  }, 60_000);

  it("all stay when the file is too complex", async () => {
    // Each form needs a name that is only in the page, so the reader must look into all forms again for each form.
    const input = await shared(["/X0 Do", "/Im2 Do"], (doc, form) => ({
      XObject: { X0: manyForms(doc, 2500, " /Im1 Do"), Im1: form("IMAGE-1"), Im2: form("IMAGE-2") },
    }));
    const start = performance.now();
    expect(await keep(input, [0])).toContain("IMAGE-1");
    expect(performance.now() - start).toBeLessThan(20_000);
  }, 60_000);
});

it("copies a very deep field tree", async () => {
  const doc = await markedDoc(1);
  const { context } = doc;
  const refs = Array.from({ length: 5000 }, () => context.nextRef());
  refs.forEach((ref, i) => {
    const up = i > 0 ? { Parent: refs[i - 1] } : {};
    const down = i + 1 < refs.length ? { Kids: [refs[i + 1]] } : { FT: "Tx", Subtype: "Widget", Rect: [0, 0, 9, 9], V: PDFString.of("DEEP") };
    context.assign(ref, context.obj({ T: PDFString.of("t"), ...up, ...down } as never));
  });
  doc.getPage(0).node.addAnnot(refs[refs.length - 1]);
  doc.catalog.getOrCreateAcroForm().addField(refs[0]);
  expect(allText(await openPdf(await mergePdfs([await doc.save()])))).toContain("DEEP");
});

it("reads the source one time for all parts of a split", async () => {
  const doc = await markedDoc(3);
  const source = readPageSource(doc);
  const lookups = vi.spyOn(doc.getPage(2).node, "lookup");
  for (const index of [0, 1]) addCopiedPages(await PDFDocument.create(), source, [index]);
  expect(lookups).not.toHaveBeenCalled();
});
