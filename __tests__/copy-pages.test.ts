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
import { describe, expect, it } from "vitest";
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
      const data = object instanceof PDFRawStream ? Buffer.from(decodePDFRawStream(object).decode()).toString("latin1") : "";
      return hex(object.toString()) + hex(data);
    })
    .join("\n");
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

  it("adds no form to a file that has none", async () => {
    const out = await openPdf(await mergePdfs([await (await markedDoc(2)).save()]));
    expect(out.catalog.has(name("AcroForm"))).toBe(false);
  });
});
