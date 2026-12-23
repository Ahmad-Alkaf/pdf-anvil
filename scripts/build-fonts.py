#!/usr/bin/env python3
"""Makes the font files of the text engine in public/fonts/<version>/.

The files are in the repository: run this only to change a font. It downloads
the original fonts (SIL Open Font License) from a fixed commit of
github.com/google/fonts, checks each file against its SHA-256, takes the
regular weight, and removes what the tools do not use: hinting, other weights,
small capitals, vertical writing.

    pip install fonttools==4.60.1
    python3 scripts/build-fonts.py public/fonts/1

A changed font needs a new folder number, also in FONTS_VERSION in
src/lib/text/fonts.ts: browsers keep these files for one year.
"""

import hashlib
import io
import pathlib
import sys
import urllib.parse
import urllib.request

from fontTools import merge, subset
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer

SOURCE = "https://raw.githubusercontent.com/google/fonts/ba5b6e57f9ba58c967fbe54dafb5eaa12fcc77c9/ofl/"
FONTS = {
    "notosans": ("NotoSans[wdth,wght].ttf", "bfb7bb691513f12e734dc346c03a03f784912432d7e3fa8e56efcf906fe86b3d"),
    "vazirmatn": ("Vazirmatn[wght].ttf", "696249a2c74b39ffdef55de4df2809c5b639d3ff80d618d8160a095d2fd49dca"),
    "notosansthai": ("NotoSansThai[wdth,wght].ttf", "5a1c559bb539583c8a1fd99d1c5b9491e5e14478c9cd2bd0970d5c3096cc9ef8"),
    "notosansjp": ("NotoSansJP[wght].ttf", "c2f3b4d463500a2ddcd3849cded1fceeb9fd6d1c32e6cbecd568453ba50fc68f"),
    "notosanssymbols2": ("NotoSansSymbols2-Regular.ttf", "7d5fb73b7ca67a6798101741f5d280a3d016a56a197afcd4199dbb57b4b82a21"),
    "notosansmath": ("NotoSansMath-Regular.ttf", "3f495fe933c06786e4d5f6d86b8ee70b6753a68ee3b9d87528726de0f6e2c47d"),
}

CREATED = 3786912000  # 2024-01-01, in seconds since 1904

# The features that writing a language needs. Not here: small capitals, other number shapes, vertical writing.
SHAPING = (
    "ccmp locl rlig calt liga clig kern mark mkmk "
    "isol init medi fina rclt curs "  # Arabic
    "nukt akhn rphf rkrf pref blwf abvf half pstf vatu cjct pres abvs blws psts haln dist abvm blwm"  # Devanagari
).split()

# Check marks and boxes, shapes, and other signs that people write into forms.
SYMBOLS = "✓✔✕✖✗✘☐☑☒■□▪▫▲△▶▷▼▽◀◁◆◇○◎●◯★☆☎✉✂✏❤♥♦♣♠♀♂"
SIGNS = "←↑→↓↔↕⇐⇑⇒⇓⇔∀∂∃∅∆∇∈∉∋∏∑−√∝∞∠∧∨∩∪∫∴∵∼≅≈≠≡≤≥≪≫⊂⊃⊆⊇⊕⊗⊥⋅⌀"


def download(path):
    with urllib.request.urlopen(SOURCE + urllib.parse.quote(path)) as response:
        return response.read()


def licenses():
    """One license file: the copyright line of each font, then the text of the license, which is the same for all."""
    texts = [download(f"{name}/OFL.txt").decode() for name in FONTS]
    return "\n".join(sorted({text.splitlines()[0].strip() for text in texts})) + "\n" + "\n".join(line.rstrip() for line in texts[0].splitlines()[1:]) + "\n"


def original(name):
    file, sha256 = FONTS[name]
    data = download(f"{name}/{file}")
    if hashlib.sha256(data).hexdigest() != sha256:
        sys.exit(f"{file}: not the expected file")
    font = TTFont(io.BytesIO(data))
    if "fvar" in font:
        font = instancer.instantiateVariableFont(font, {axis.axisTag: 400 if axis.axisTag == "wght" else 100 for axis in font["fvar"].axes})
    return font


def reduce(font, unicodes, features=SHAPING):
    options = subset.Options(
        hinting=False,
        layout_features=features,
        glyph_names=False,
        name_IDs=[0, 1, 2, 3, 4, 5, 6, 13, 14],  # with the copyright and the license
        notdef_outline=True,
        drop_tables=["DSIG", "STAT", "MVAR", "HVAR", "VVAR", "BASE", "vhea", "vmtx", "VORG", "gasp", "meta"],
    )
    tool = subset.Subsetter(options)
    tool.populate(unicodes=unicodes)
    tool.subset(font)
    return font


def rows(codec, first, last, prefix=b""):
    """The characters of rows (ku) of a Japanese character set, from its EUC form. The prefix 8F selects the second plane."""
    out = set()
    for row in range(first, last + 1):
        for cell in range(1, 95):
            try:
                out.update(map(ord, (prefix + bytes([0xA0 + row, 0xA0 + cell])).decode(codec)))
            except UnicodeDecodeError:
                pass
    return out


def japanese():
    """Three parts: kana, signs, and the most used kanji (JIS level 1); JIS level 2 and the kanji
    that Windows added (names such as 髙橋); the other kanji of JIS X 0213."""
    common = rows("euc_jp", 1, 8) | rows("euc_jp", 16, 47) | set(range(0x20, 0x7F)) | set(range(0x3000, 0x3100)) | set(range(0xFF01, 0xFFA0))
    more = rows("euc_jp", 48, 84)
    for lead in [*range(0x81, 0xA0), *range(0xE0, 0xFD)]:
        for trail in range(0x40, 0xFD):
            try:
                more.update(map(ord, bytes([lead, trail]).decode("cp932")))
            except UnicodeDecodeError:
                pass
    rare = rows("euc_jis_2004", 1, 94) | rows("euc_jis_2004", 1, 94, b"\x8f")
    return common, more - common, rare - more - common


def main(folder):
    folder.mkdir(parents=True, exist_ok=True)
    (folder / "OFL.txt").write_text(licenses())

    def save(font, file):
        # The same input gives the same file. The merged font has no date of its own.
        font["head"].created = font["head"].modified = CREATED
        font.recalcTimestamp = False
        font.save(folder / file)
        print(f"{file}: {(folder / file).stat().st_size:,} bytes, {len(font.getBestCmap()):,} characters")

    every = set(original("notosans").getBestCmap())
    hindi = {c for c in every if 0x0900 <= c <= 0x097F or 0xA8E0 <= c <= 0xA8FF or 0x1CD0 <= c <= 0x1CFF}
    save(reduce(original("notosans"), every - hindi), "NotoSans.ttf")
    # The joiners, the dotted circle, and the Indian signs go with the Devanagari letters.
    save(reduce(original("notosans"), hindi | {0x20, 0xA0, 0x200C, 0x200D, 0x25CC, 0x20B9}), "NotoSansDevanagari.ttf")
    font = original("vazirmatn")
    save(reduce(font, font.getBestCmap()), "Vazirmatn.ttf")
    font = original("notosansthai")
    save(reduce(font, font.getBestCmap()), "NotoSansThai.ttf")

    parts = []
    for name, characters in (("notosanssymbols2", SYMBOLS), ("notosansmath", SIGNS)):
        part = reduce(original(name), [ord(c) for c in characters], [])
        for tag in ("GSUB", "GPOS", "GDEF", "MATH"):
            if tag in part:
                del part[tag]
        path = folder / f".{name}.ttf"
        part.save(path)
        parts.append(path)
    save(merge.Merger().merge([str(path) for path in parts]), "NotoSansSymbols.ttf")
    for path in parts:
        path.unlink()

    for number, characters in enumerate(japanese(), 1):
        save(reduce(original("notosansjp"), characters, ["ccmp"]), f"NotoSansJP-{number}.ttf")


if __name__ == "__main__":
    main(pathlib.Path(sys.argv[1]))
