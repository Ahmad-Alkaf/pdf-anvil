import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

const root = join(__dirname, "..");
const cloudflareHeaders = readFileSync(join(root, "public/_headers"), "utf8");
const nginxConf = readFileSync(join(root, "docker/nginx.conf"), "utf8");

/** Headers of the `/*` rule in public/_headers, as name -> value. */
function siteHeaders(): Map<string, string> {
  const headers = new Map<string, string>();
  let inSiteRule = false;
  for (const line of cloudflareHeaders.split("\n")) {
    if (line.startsWith("#") || line.trim() === "") continue;
    if (!line.startsWith(" ")) {
      inSiteRule = line.trim() === "/*";
      continue;
    }
    if (!inSiteRule) continue;
    const at = line.indexOf(":");
    headers.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  return headers;
}

/** `add_header` values in docker/nginx.conf, as name -> value. */
function nginxHeaders(): Map<string, string> {
  const headers = new Map<string, string>();
  for (const match of nginxConf.matchAll(/^\s*add_header\s+(\S+)\s+"([^"]*)"/gm)) {
    headers.set(match[1], match[2]);
  }
  return headers;
}

describe("self-host nginx config (docker/nginx.conf)", () => {
  it("reads the site headers of public/_headers", () => {
    expect(siteHeaders().get("Content-Security-Policy")).toContain("default-src 'self'");
  });

  it("sends the same security headers as pdf-anvil.com, except HSTS and the beacon host", () => {
    const expected = siteHeaders();
    // HSTS needs HTTPS; a self-hosted copy can run on plain HTTP in a home network.
    expected.delete("Strict-Transport-Security");
    // Cloudflare adds its Web Analytics beacon only to pdf-anvil.com; a self-hosted copy has none.
    const csp = expected.get("Content-Security-Policy") ?? "";
    expect(csp).toContain(" https://static.cloudflareinsights.com;");
    expected.set("Content-Security-Policy", csp.replace(" https://static.cloudflareinsights.com", ""));
    expect(Object.fromEntries(nginxHeaders())).toEqual(Object.fromEntries(expected));
  });

  it("sets each header at server level, so no location drops them", () => {
    // nginx ignores the server-level add_header lines in a location that has its own.
    const locations = nginxConf.match(/^\s*location\b[^{]*\{[^}]*\}/gm) ?? [];
    expect(locations.length).toBeGreaterThan(0);
    for (const block of locations) expect(block).not.toMatch(/\badd_header\b/);
    // Each add_header value is quoted, so the parity check above reads all of them.
    expect(nginxConf.match(/^\s*add_header\b/gm)?.length).toBe(nginxHeaders().size);
  });

  it("serves the .html file of a clean URL", () => {
    expect(nginxConf).toMatch(/try_files \$uri \$uri\.html =404;/);
  });

  it("redirects a trailing slash only for the characters of the site paths", () => {
    // A wider pattern lets /%5Cevil.com/ redirect to /\evil.com, which a browser reads as //evil.com.
    const rewrites = [...nginxConf.matchAll(/^\s*rewrite\s+"([^"]+)"/gm)].map((m) => m[1]);
    expect(rewrites).toEqual(["^(/[A-Za-z0-9._~/-]+)/$"]);
    const pattern = new RegExp(rewrites[0]);
    expect(pattern.test("/merge-pdf/")).toBe(true);
    expect(pattern.test("/ar/merge-pdf/")).toBe(true);
    expect(pattern.test("/\\evil.com/")).toBe(false);
    expect(pattern.test("/\tevil.com/")).toBe(false);
  });

  it("lets the browser keep the files in a version folder, on Cloudflare and with nginx", () => {
    // /qpdf/ has no rule for Cloudflare.
    for (const folder of ["pdfjs", "fonts", "harfbuzz"]) {
      expect(cloudflareHeaders, folder).toContain(`/${folder}/*\n  Cache-Control: public, max-age=31536000, immutable`);
      expect(nginxConf, folder).toMatch(new RegExp(`location /${folder}/ \\{\\s*expires 1y;`));
    }
  });

  it("does not serve the Cloudflare header file", () => {
    expect(nginxConf).toMatch(/location = \/_headers \{\s*return 404;\s*\}/);
  });
});
