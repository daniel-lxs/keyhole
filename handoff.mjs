import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";

const phone = readFileSync(new URL("phone.html", import.meta.url));
const secret = () => randomBytes(32).toString("base64url");

export async function handoff(control, done, { showLink = url => console.log(url), signal } = {}) {
  signal?.throwIfAborted();
  const page = control.page(), url = page.url();
  const site = new URL(url).hostname;
  const stop = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const stopped = once(lifetime, "abort");
  const cancel = () => stop.abort(new Error("Handoff ended without confirmation. Check the tab before retrying."));
  let timer, expires;
  function deadline(ms) {
    clearTimeout(timer);
    expires = Date.now() + ms;
    timer = setTimeout(cancel, ms);
  }
  function check() {
    if (Date.now() >= expires) cancel();
    lifetime.throwIfAborted();
    if (page.isClosed() || (!sent && page.url() !== url)) throw new Error("The browser left the expected page.");
  }

  let host, login, viewer, target, frame, key;
  let invite = secret(), tapped = false, sent = false;
  const server = createServer((req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "same-origin");
    res.setHeader("Content-Security-Policy", "default-src 'none'; connect-src 'self'; img-src data:; script-src 'unsafe-inline'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    const h = req.headers;
    if (lifetime.aborted || Date.now() >= expires || !host || h.host !== host ||
        h["x-forwarded-proto"] !== "https" || h["tailscale-user-login"] !== login) return res.writeHead(403).end();
    if (req.method === "GET" && req.url === "/") return res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(phone);
    if (req.method !== "POST" || h.origin !== "https://" + host) return res.writeHead(403).end();
    if (req.url === "/view" && invite && h["x-handoff"] === invite) {
      invite = "";
      deadline(5 * 60_000);
      viewer = res;
      res.once("close", cancel);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.flushHeaders();
    }
    if (req.url === "/tap" && key && h["x-handoff"] === key) {
      key = "";
      tapped = true;
      return res.writeHead(204).end();
    }
    res.writeHead(403).end();
  });

  async function watch() {
    while (!await done()) {
      check();
      if (viewer && !sent && (!frame || tapped)) {
        await target.click({ trial: true, timeout: 1500, signal: lifetime });
        if (await done()) return;
        check();
        const png = await target.screenshot({ scale: "css", timeout: 5000, signal: lifetime });
        check();
        if (tapped && frame.equals(png)) {
          sent = true;
          await target.click({ noWaitAfter: true, timeout: 1500, signal: lifetime });
          continue;
        }
        tapped = false;
        frame = png;
        key = secret();
        viewer.write(JSON.stringify({ site, key, remaining: expires - Date.now(), png: png.toString("base64") }) + "\n");
      }
      await delay(viewer ? 200 : 500, undefined, { signal: lifetime });
    }
  }

  let route, exited;
  const closeRoute = () => route?.kill("SIGINT");
  async function publish() {
    const lines = createInterface({ input: route.stdout, signal: lifetime });
    const origin = "https://" + host + "/";
    for await (const line of lines) {
      if (line.trim() !== origin) continue;
      check();
      deadline(30 * 60_000);
      await showLink(origin + "#" + invite, lifetime);
      return stopped;
    }
    throw new Error("Tailscale Serve did not start.");
  }

  deadline(15_000);
  try {
    const complete = await Promise.race([done(), stopped]);
    lifetime.throwIfAborted();
    if (complete) return;
    check();
    target = await control.elementHandle({ timeout: 5000, signal: lifetime });
    const { stdout } = await promisify(execFile)("tailscale", ["status", "--json"], { timeout: 5000, signal: lifetime });
    const status = JSON.parse(stdout);
    const name = status.Self?.DNSName?.replace(/\.$/, "");
    login = status.User?.[status.Self?.UserID]?.LoginName;
    if (status.BackendState !== "Running" || !login || !status.CertDomains?.includes(name)) {
      throw new Error("Sign in to Tailscale and enable HTTPS on the tailnet.");
    }
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    check();
    const port = server.address().port;
    host = name + ":" + port;
    route = spawn("tailscale", ["serve", "--https=" + port, "http://127.0.0.1:" + port], { stdio: ["ignore", "pipe", "ignore"] });
    exited = once(route, "close").then(cancel, cancel);
    process.on("exit", closeRoute);
    for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(event, cancel);
    await Promise.race([watch(), publish(), stopped]);
    lifetime.throwIfAborted();
    viewer?.write('{"done":true}\n');
  } finally {
    cancel();
    clearTimeout(timer);
    viewer?.end();
    server.close();
    server.closeAllConnections();
    closeRoute();
    await exited;
    process.off("exit", closeRoute);
    for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.off(event, cancel);
    await target?.dispose().catch(() => {});
  }
}
