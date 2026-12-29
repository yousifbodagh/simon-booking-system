// The pages are bundled into the Worker itself, so a deploy is a single script upload.
// A new file in public/ needs a line here.
// @ts-ignore bundled as text (see "rules" in wrangler.jsonc)
import indexHtml from "../public/index.html";
// @ts-ignore
import adminHtml from "../public/admin.html";
// @ts-ignore
import styles from "../public/styles.css";
// @ts-ignore
import adminCss from "../public/admin.css";
// @ts-ignore
import appJs from "../public/app.js";
// @ts-ignore
import adminJs from "../public/admin.js";
// @ts-ignore
import commonJs from "../public/common.js";
// @ts-ignore
import contactsJs from "../public/contacts.js";
// @ts-ignore
import swJs from "../public/sw.js";
// @ts-ignore
import calendarJs from "../public/calendar.js";
// @ts-ignore
import manifest from "../public/admin.webmanifest";
// @ts-ignore bundled as binary
import icon192 from "../public/icons/icon-192.png";
// @ts-ignore
import icon512 from "../public/icons/icon-512.png";
// @ts-ignore
import appleIcon from "../public/icons/apple-touch-icon.png";

const HTML = "text/html; charset=utf-8";
const CSS = "text/css; charset=utf-8";
const JS = "text/javascript; charset=utf-8";

const FILES: Record<string, [body: string | ArrayBuffer, type: string]> = {
  "/": [indexHtml, HTML],
  "/admin": [adminHtml, HTML],
  "/styles.css": [styles, CSS],
  "/admin.css": [adminCss, CSS],
  "/app.js": [appJs, JS],
  "/admin.js": [adminJs, JS],
  "/common.js": [commonJs, JS],
  "/contacts.js": [contactsJs, JS],
  "/sw.js": [swJs, JS],
  "/calendar.js": [calendarJs, JS],
  "/admin.webmanifest": [manifest, "application/manifest+json"],
  "/icons/icon-192.png": [icon192, "image/png"],
  "/icons/icon-512.png": [icon512, "image/png"],
  "/icons/apple-touch-icon.png": [appleIcon, "image/png"],
};

export function staticFile(req: Request, path: string): Response {
  const file = FILES[path];
  if (!file || (req.method !== "GET" && req.method !== "HEAD")) return new Response("Not found", { status: 404 });
  const headers: Record<string, string> = {
    "content-type": file[1],
    "cache-control": "no-cache",
    "content-security-policy": "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    "x-content-type-options": "nosniff",
    "referrer-policy": "same-origin",
  };
  if (path.startsWith("/admin")) headers["x-robots-tag"] = "noindex";
  return new Response(file[0], { headers });
}
