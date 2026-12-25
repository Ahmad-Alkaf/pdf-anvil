// A small form with each kind of field, made by the tests: no file of another owner is in the repository.
import { degrees, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFString, rgb, StandardFonts, type PDFDict, type PDFRef } from "pdf-lib";

const N = PDFName.of;

export interface FormOptions {
  /** /Rotate of the second page. */
  rotate?: number;
  /** Add the script order that makes "total" a calculated field. */
  calculated?: boolean;
  /** Add the entry that Adobe writes for the usage rights of Adobe Reader. */
  usageRights?: boolean;
  /** Only XFA data, as in a dynamic form of Adobe LiveCycle. */
  dynamicXfa?: boolean;
}

/**
 * Page 1: name, notes (multi-line), code (comb, 6 cells), agree (check box),
 * size (radio: small, large), city (drop-down), other (drop-down with own
 * text), colors (list, more than one), locked (read-only), sign (signature).
 * Page 2: total, tight (a size of 12 that long text does not fit).
 */
export async function makeForm({ rotate = 0, calculated, usageRights, dynamicXfa }: FormOptions = {}): Promise<Uint8Array> {
  const doc = await PDFDocument.create();
  doc.setCreationDate(new Date(0));
  doc.setModificationDate(new Date(0));
  const font = await doc.embedFont(StandardFonts.Helvetica);
  const page = doc.addPage([400, 500]);
  const second = doc.addPage([400, 500]);
  second.setRotation(degrees(rotate));
  if (dynamicXfa) {
    page.drawText("Please wait...", { x: 40, y: 440, size: 14, font });
    doc.catalog.set(N("AcroForm"), doc.context.obj({ Fields: [], XFA: doc.context.register(doc.context.stream("<xdp/>")) }));
    return doc.save();
  }

  const form = doc.getForm();
  const line = { borderWidth: 1, borderColor: rgb(0.4, 0.4, 0.4) };
  const row = (label: string, y: number, on = page) => {
    on.drawText(label, { x: 20, y: y + 6, size: 10, font });
    return { x: 120, y, ...line };
  };

  const name = form.createTextField("person.name");
  name.addToPage(page, { ...row("Name", 460), width: 240, height: 20 });
  name.acroField.getWidgets()[0].dict.set(N("TU"), PDFHexString.fromText("Full name"));
  const notes = form.createTextField("notes");
  notes.enableMultiline();
  notes.addToPage(page, { ...row("Notes", 390), width: 240, height: 60 });
  const code = form.createTextField("code");
  code.setMaxLength(6);
  code.enableCombing();
  code.addToPage(page, { ...row("Code", 360), width: 120, height: 20 });
  form.createCheckBox("agree").addToPage(page, { ...row("I agree", 332), width: 14, height: 14 });
  const size = form.createRadioGroup("size");
  size.addOptionToPage("small", page, { ...row("Size", 304), width: 14, height: 14 });
  size.addOptionToPage("large", page, { x: 160, y: 304, width: 14, height: 14, ...line });
  const city = form.createDropdown("city");
  city.setOptions(["Rome", "Oslo", "Lima"]);
  city.addToPage(page, { ...row("City", 270), width: 120, height: 20 });
  const other = form.createDropdown("other");
  other.setOptions(["Red", "Green"]);
  other.enableEditing();
  other.addToPage(page, { ...row("Other", 240), width: 120, height: 20 });
  const colors = form.createOptionList("colors");
  colors.setOptions(["Red", "Green", "Blue"]);
  colors.enableMultiselect();
  colors.addToPage(page, { ...row("Colors", 170), width: 120, height: 60 });
  colors.setFontSize(12);
  const locked = form.createTextField("locked");
  locked.setText("Number 7");
  locked.enableReadOnly();
  locked.addToPage(page, { ...row("Locked", 140), width: 120, height: 20 });

  const total = form.createTextField("total");
  total.addToPage(second, { ...row("Total", 460, second), width: 120, height: 20 });
  const tight = form.createTextField("tight");
  tight.addToPage(second, { ...row("Tight", 420, second), width: 80, height: 20 });
  tight.setFontSize(12);
  form.updateFieldAppearances(font);

  row("Signature", 100);
  const { context } = doc;
  const sign = context.register(
    context.obj({ Type: "Annot", Subtype: "Widget", FT: "Sig", T: PDFString.of("sign"), Rect: [120, 90, 300, 120], F: 4, P: page.ref }),
  );
  page.node.Annots()!.push(sign);
  const acroForm = form.acroForm.dict;
  (acroForm.lookup(N("Fields")) as unknown as { push(ref: PDFRef): void }).push(sign);
  if (calculated) acroForm.set(N("CO"), context.obj([total.ref]));
  if (usageRights) doc.catalog.set(N("Perms"), context.obj({ UR3: context.obj({ Type: "Sig" }) }) as PDFDict);
  acroForm.set(N("SigFlags"), PDFNumber.of(0));
  return doc.save();
}
