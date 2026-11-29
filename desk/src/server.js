import http from "node:http";
import { config } from "./config.js";

export function startStatusServer(getState) {
  const server = http.createServer((req, res) => {
    if (req.url === "/status" && req.method === "GET") {
      res.writeHead(200, { "Content-Type": "application/json" });
      res.end(JSON.stringify(getState()));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  server.listen(config.statusPort, "127.0.0.1");
  return server;
}
