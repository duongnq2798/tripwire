// Wraps the static export in out/ as a Vercel Build Output (v3), so `vercel deploy --prebuilt` uploads plain files
// and nothing is built or run on Vercel. /alert/X is served from /alert/X.html; unknown paths get the 404 page.
import { cpSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";

rmSync(".vercel/output", { recursive: true, force: true });
mkdirSync(".vercel/output", { recursive: true });
cpSync("out", ".vercel/output/static", { recursive: true });

// Detail pages (alert, pool, run) are ~2 MB of HTML each; their client-navigation payloads (.txt and __next.*)
// would double that. Without them a link to such a page simply loads the HTML.
// The demo video (16 MB) is served from the repository on GitHub instead of being uploaded again.
rmSync(".vercel/output/static/demo.mp4", { force: true });
let dropped = 0;
for (const dir of ["alert", "pool", "run"]) {
  const base = `.vercel/output/static/${dir}`;
  for (const name of readdirSync(base)) {
    if (name.endsWith(".html")) continue;
    rmSync(`${base}/${name}`, { recursive: true, force: true });
    dropped++;
  }
}
console.log(`dropped ${dropped} navigation payloads`);
writeFileSync(
  ".vercel/output/config.json",
  JSON.stringify(
    {
      version: 3,
      routes: [
        { src: "^/(opengraph-image|twitter-image)$", headers: { "content-type": "image/png" }, continue: true },
        { src: "^/demo\\.mp4$", status: 302, headers: { location: "https://raw.githubusercontent.com/duongnq2798/tripwire/main/public/demo.mp4" } },
        { handle: "filesystem" },
        { src: "^/(.+?)/?$", dest: "/$1.html", check: true },
        { handle: "error" },
        { status: 404, src: "^/.*$", dest: "/404.html" },
      ],
    },
    null,
    2,
  ),
);
console.log("wrote .vercel/output (static only)");
