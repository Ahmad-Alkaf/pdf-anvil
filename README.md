# PDF Anvil

**PDF tools that run in your browser. Your files never leave your device.**

Merge, split, compress, edit, fill in, sign, protect, and convert PDFs with no upload, no account, and no watermark.
A [KafLabs](https://kaflabs.com) product.

[Open PDF Anvil](https://pdf-anvil.com) · [Self-host it](#self-host) · [Add a tool](#add-a-tool)

![PDF Anvil home page with its PDF tools and source code link](docs/screenshots/home.jpg)

If PDF Anvil is useful to you, please star this repository. A star helps other people find it.

## Tools

| Tool | What it does |
|---|---|
| [Merge PDF](https://pdf-anvil.com/merge-pdf) | Combine two or more PDFs into one file, in the order you choose. |
| [Split PDF](https://pdf-anvil.com/split-pdf) | Save each page as its own file, or extract the page ranges you type. |
| [Organize PDF](https://pdf-anvil.com/organize-pdf) | Reorder pages by dragging them, and delete the pages you do not need. |
| [Rotate PDF](https://pdf-anvil.com/rotate-pdf) | Rotate the whole document or only the pages you pick. |
| [Compress PDF](https://pdf-anvil.com/compress-pdf) | Make a PDF smaller: lossless, balanced, or smallest. |
| [Edit PDF](https://pdf-anvil.com/edit-pdf) | Add text in your language, whiteout, highlights, check marks, and images on top of the pages. |
| [Sign PDF](https://pdf-anvil.com/sign-pdf) | Draw your signature or add an image of it, then put it on the page. |
| [Fill PDF form](https://pdf-anvil.com/fill-pdf-form) | Fill in the fields of a PDF form, or type on a form that has no fields. |
| [Protect PDF](https://pdf-anvil.com/protect-pdf) | Add a password. The file is encrypted with AES-256 in your browser. |
| [Unlock PDF](https://pdf-anvil.com/unlock-pdf) | Remove the password from a PDF when you know the password. |
| [Image to PDF](https://pdf-anvil.com/image-to-pdf) | Combine JPG, PNG, and WebP images into one PDF. |
| [Scan to PDF](https://pdf-anvil.com/scan-to-pdf) | Take a photo of a paper with your phone. The tool finds the paper, makes the page straight, and removes most shadows. Two sides of an ID card fit on one page. |
| [PDF to Image](https://pdf-anvil.com/pdf-to-image) | Turn PDF pages into JPG or PNG files at the resolution you choose. |
| [PDF Viewer](https://pdf-anvil.com/pdf-viewer) | Read, zoom, and print a PDF. |

The interface is available in 11 languages: English, Arabic, German, Spanish, French, Indonesian,
Italian, Japanese, Portuguese, Thai, and Vietnamese.

## How it works

- Each tool runs in your browser with [pdf-lib](https://github.com/Hopding/pdf-lib),
  [pdf.js](https://github.com/mozilla/pdf.js), and [qpdf](https://github.com/qpdf/qpdf) compiled to WebAssembly.
- Text that you type is shaped with [HarfBuzz](https://github.com/harfbuzz/harfbuzzjs), so Arabic, Hindi,
  Thai, and Vietnamese letters are correct in the file. The fonts are parts of
  [Noto](https://github.com/notofonts) and [Vazirmatn](https://github.com/rastikerdar/vazirmatn) under the
  SIL Open Font License (`public/fonts/`), and the file gets only the letters that you use.
- The site is a static export. It has no upload endpoint, no database, and no account system.
- You can check it: open the developer tools of your browser, go to the Network tab, and use a tool.
  No request sends your file.
- After each tool run, the page requests one small static file from the same site, for example
  `/c/run/merge-pdf` (`/c/print/pdf-viewer` for a print). The path names only the tool. The request
  has no file data, no cookie, and no query string. The server log counts the tool use
  (`src/lib/count.ts`).

## Self-host

PDF Anvil is a set of static files, so it runs on any web server. The container has no processing
server and needs no volume or environment variable.

### Docker

Each release from v0.1.1 has a prebuilt image for amd64 and arm64 on the GitHub Container Registry:

```
docker run -d --name pdf-anvil -p 8080:80 --restart unless-stopped ghcr.io/ahmad-alkaf/pdf-anvil
```

Then open http://localhost:8080. The tags are `latest`, the release version (for example `0.1.1`), and
its minor line (for example `0.1`); the versions are on the
[releases page](https://github.com/Ahmad-Alkaf/pdf-anvil/releases). The image holds only nginx and the
static files (about 70 MB).

To build the image yourself, for example for your own address (below), build it from the Git URL:

```
docker build -t pdf-anvil https://github.com/Ahmad-Alkaf/pdf-anvil.git
docker run -d --name pdf-anvil -p 8080:80 --restart unless-stopped pdf-anvil
```

The build needs `git` and Internet access to download the npm packages and the Google fonts. It takes
a few minutes.

For the prebuilt image and for your own build:

- The image serves the files with nginx (`docker/nginx.conf`). It sends the same security headers as
  pdf-anvil.com, except HSTS and the Cloudflare Web Analytics host in the CSP (pdf-anvil.com only).
  If you serve it over HTTPS, add HSTS at your reverse proxy.
- Canonical links, `robots.txt`, and `sitemap.xml` point to https://pdf-anvil.com. The prebuilt image
  always uses this address. To use your own address, build the image and add
  `--build-arg NEXT_PUBLIC_APP_URL=https://pdf.example.com` to `docker build`.
- The image has no analytics script. The tool use requests (`/c/...`, see "How it works") go to your
  own server, and its access log shows them.
- The footer keeps the links to the KafLabs privacy and terms pages and to support@kaflabs.com, and
  each output PDF names PDF Anvil as its producer. These values are in `src/lib/site.ts`.

### Docker Compose

Put this `compose.yaml` in an empty folder, and run `docker compose up -d`:

```yaml
services:
  pdf-anvil:
    image: ghcr.io/ahmad-alkaf/pdf-anvil:latest
    ports:
      - "8080:80"
    restart: unless-stopped
```

To stay on one release line, use a version tag, for example `ghcr.io/ahmad-alkaf/pdf-anvil:0.1`. It gets
each new 0.1.x release until 0.2.0, and after that it does not change.

Docker Compose can also build from the Git URL, so you do not need a clone:

```yaml
services:
  pdf-anvil:
    build:
      context: https://github.com/Ahmad-Alkaf/pdf-anvil.git
      # args:
      #   NEXT_PUBLIC_APP_URL: https://pdf.example.com
    ports:
      - "8080:80"
    restart: unless-stopped
```

Then run `docker compose up -d --build`. To build your own changes, clone the repository and set
`context` to the folder of the clone.

### TrueNAS

PDF Anvil is in the community train of the
[TrueNAS app catalog](https://apps.truenas.com/catalog/pdf-anvil/). In TrueNAS, open Apps > Discover
Apps, search for "PDF Anvil", and select Install. The default port is 30697.

### Update

Prebuilt image: get the newest image and replace the container.

```
docker pull ghcr.io/ahmad-alkaf/pdf-anvil
docker rm -f pdf-anvil
docker run -d --name pdf-anvil -p 8080:80 --restart unless-stopped ghcr.io/ahmad-alkaf/pdf-anvil
```

With Docker Compose and the `image:` line: `docker compose pull`, then `docker compose up -d`.

A build from the Git URL uses the newest commit of `master`. To update, build again and replace the
container. `--pull` also gets the newest builds of the base images: Node 22 and the nginx stable line
that the `Dockerfile` names. Add the same `--build-arg` options as in the first build. If the base
images did not change, Docker can use its build cache for the step that adds the Alpine package fixes;
to also get the newest of these fixes, add `--no-cache`.

```
docker build --pull -t pdf-anvil https://github.com/Ahmad-Alkaf/pdf-anvil.git
docker rm -f pdf-anvil
docker run -d --name pdf-anvil -p 8080:80 --restart unless-stopped pdf-anvil
```

With Docker Compose and the `build:` section: `docker compose build --pull`, then `docker compose up -d`.

To build a release in place of the newest commit, add its tag to the URL, also in `context:` of
`compose.yaml`: `https://github.com/Ahmad-Alkaf/pdf-anvil.git#<tag>` (the tags are on the
[releases page](https://github.com/Ahmad-Alkaf/pdf-anvil/releases)). A build of a tag keeps the code
of that release until you change the tag; `--pull` still updates the base images.

### Any static web server

```
npm ci
npm run build
```

The site is in `out/`. A page such as `/merge-pdf` is the file `out/merge-pdf.html`, so the server must
try `<path>.html` when `<path>` is not a file. In nginx: `try_files $uri $uri.html =404;`
(see `docker/nginx.conf`). The server must send `.mjs` files with a JavaScript MIME type, and
`/icon` and `/apple-icon` (PNG files with no extension) as `image/png`. `out/_headers` holds the
Cloudflare header rules and is not a page.
For the offline mode, send a long `Cache-Control` for `/pdfjs/` (a version folder; `docker/nginx.conf`
uses one year): each tool page loads pdf.js into the browser cache after the page load and reads it
from there when you add a file. `/qpdf/`, `/harfbuzz/`, and `/fonts/` are version folders too.

Set `NEXT_PUBLIC_APP_URL` before the build if you want canonical links and the sitemap to use your own address.

## Development

```
npm install
npm run dev
```

`npm run dev` and `npm run build` first run `scripts/copy-pdf-assets.mjs`, which copies the pdf.js
worker, cmaps, fonts, and wasm files into `public/pdfjs/<version>/`, and the wasm files of qpdf and
HarfBuzz into `public/qpdf/` and `public/harfbuzz/`. These folders are git-ignored.

The fonts for typed text are in the repository (`public/fonts/<version>/`). `scripts/build-fonts.py`
makes them again from the original files.

Other scripts:

```
npm run typecheck
npm run lint
npm test
npm run icons
```

`npm run icons` regenerates `public/icons/*.png` and `src/app/favicon.ico` from the SVG mark in
`src/lib/brand.ts`. Commit the outputs.

## Environment variables

All variables are inlined at build time. See `.env.example`.

| Variable | Purpose |
|---|---|
| `NEXT_PUBLIC_APP_URL` | Public site URL for canonical links, sitemap, and Open Graph |
| `NEXT_PUBLIC_UMAMI_SRC` | Optional Umami `script.js` URL. Empty disables the script |
| `NEXT_PUBLIC_UMAMI_WEBSITE_ID` | Optional Umami website id |

## Add a tool

1. Add an entry to `src/lib/tools.ts` (slug, copy, steps, FAQ, related tools).
2. Add a pure function in `src/lib/pdf/` that takes bytes and options and returns output bytes.
3. Add a tool component in `src/components/tool/tools/` that uses the shared pieces (dropzone, file list, page grid, action bar, result panel).
4. Map the slug in `src/components/tool/tool-registry.client.ts`.

The route, metadata, sitemap, header, footer, and related-tools links update from the registry.

## Checks and license

Run `npm run typecheck`, `npm run lint`, and `npm test` before submitting a change.
Vitest checks the PDF operations, text shaping, form fields, tool registry, locale contracts, and the self-host nginx headers.
Run `npm run build` to check the static export.

Copyright (C) KafLabs (https://kaflabs.com). PDF Anvil is open source under the [GNU Affero General Public License v3.0](LICENSE) (`AGPL-3.0-only`). If you change it and run it as a network service, you must offer the changed source to its users. See the license for the conditions.
