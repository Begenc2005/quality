// Serves ui/dist and the test pictures. Used by the tests only.
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import path from "node:path";

const root = fileURLToPath(new URL("..", import.meta.url));
const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".jpg": "image/jpeg", ".png": "image/png", ".md": "text/plain; charset=utf-8" };

export function serve() {
  const server = createServer(async (request, response) => {
    const name = decodeURIComponent(new URL(request.url, "http://x").pathname);
    if (request.method === "POST" && name === "/upload") {
      for await (const _ of request);
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ id: "shot", name: "Photo 14.32.jpg", width: 451, height: 300, hasAlpha: false, preview: "/fixtures/cat.jpg" }));
      return;
    }
    const file = name.startsWith("/fixtures/") ? path.join(root, "tests", name) : name === "/THIRD_PARTY_LICENSES.md" ? path.join(root, "..", name) : path.join(root, "dist", name === "/" ? "index.html" : name);
    try {
      const body = await readFile(file);
      response.writeHead(200, { "content-type": types[path.extname(file)] ?? "application/octet-stream" });
      response.end(body);
    } catch {
      response.writeHead(404);
      response.end();
    }
  });
  return new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve({ url: `http://127.0.0.1:${server.address().port}/`, close: () => server.close() })));
}
