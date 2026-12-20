import http from "node:http";
import { ConflictError, NotFoundError, ValidationError } from "@blanket-run/core";
import { route } from "./handler";
import { AuthError } from "./auth";

const port = Number(process.env.PORT || 3001);

const server = http.createServer(async (req, res) => {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  const url = new URL(req.url || "/", `http://localhost:${port}`);
  const method = req.method || "GET";

  let body: unknown;
  try {
    body = raw ? JSON.parse(raw) : undefined;
  } catch {
    res.writeHead(400, {
      "Content-Type": "application/json",
      "Access-Control-Allow-Origin": "*",
    });
    res.end(JSON.stringify({ error: "Request body must be valid JSON." }));
    return;
  }

  try {
    const query = Object.fromEntries(url.searchParams.entries());
    const result = await route(method, url.pathname, body, query, req.headers as Record<string, string | undefined>);
    const status = typeof result === "object" && result && "statusCode" in result ? result.statusCode || 200 : 200;
    const headers =
      typeof result === "object" && result && "headers" in result && result.headers
        ? (result.headers as Record<string, string>)
        : { "Content-Type": "application/json" };
    const payload = typeof result === "object" && result && "body" in result ? result.body || "" : "";
    res.writeHead(status, headers);
    res.end(payload);
  } catch (error) {
    if (
      error instanceof ValidationError ||
      error instanceof ConflictError ||
      error instanceof NotFoundError ||
      error instanceof AuthError
    ) {
      res.writeHead(error.status, {
        "Content-Type": "application/json",
        "Access-Control-Allow-Origin": "*",
      });
      res.end(JSON.stringify({ error: error.message }));
      return;
    }
    console.error(error);
    res.writeHead(500, { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" });
    res.end(JSON.stringify({ error: "Something went wrong while updating the board." }));
  }
});

server.listen(port, () => {
  console.log(`Blanket Run API listening on http://localhost:${port}`);
});
