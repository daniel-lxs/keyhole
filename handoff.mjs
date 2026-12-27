import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const phone = readFileSync(new URL("phone.html", import.meta.url));
const secret = () => randomBytes(32).toString("base64url");

export async function handoff(control, onEvent, { showLink = url => console.log(url), signal } = {}) {
  signal?.throwIfAborted();
  const page = control.page?.() ?? control;
  const origin = new URL(page.url()).origin;
  const stop = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const stopped = once(lifetime, "abort");
  const complete = Promise.withResolvers();
  const close = () => complete.resolve();
  const cancel = () => stop.abort(new Error("Handoff disconnected."));
  const fail = error => stop.abort(error);
  let timer, expires;
  function deadline(ms) {
    clearTimeout(timer);
    expires = Date.now() + ms;
    timer = setTimeout(cancel, ms);
  }
  function check() {
    if (Date.now() >= expires) cancel();
    lifetime.throwIfAborted();
    if (page.isClosed() || new URL(page.url()).origin !== origin) throw new Error("The browser left the expected page.");
  }

  let host, login, viewer, target, frame, field;
  let invite = secret(), revision = 0, sequence = 0;
  const key = secret();
  let pending, wake;
  async function receive(req, res) {
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    const action = JSON.parse(body);
    if (pending || action.sequence !== sequence + 1) return res.writeHead(409).end();
    sequence++;
    pending = { action, res };
    wake?.();
  }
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
      clearTimeout(timer);
      expires = Infinity;
      viewer = res;
      wake?.();
      res.once("close", cancel);
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      return res.flushHeaders();
    }
    if (req.url === "/event" && viewer && h["x-handoff"] === key) {
      return receive(req, res).catch(() => res.writeHead(400).end());
    }
    res.writeHead(403).end();
  });

  async function capture() {
    check();
    const png = await target.screenshot({ scale: "css", timeout: 5000, signal: lifetime });
    check();
    if (frame?.equals(png)) return;
    const fields = await target.evaluate(root => {
      const box = root.getBoundingClientRect();
      const selector = 'textarea, input:not([type]), input:is([type=text],[type=search],[type=email],[type=tel],[type=number],[type=password],[type=url]), [contenteditable]:not([contenteditable=false])';
      return [root, ...root.querySelectorAll(selector)].filter(el => el.matches(selector) && !el.disabled && !el.readOnly).map(el => {
        const rect = el.getBoundingClientRect();
        return [rect.x - box.x, rect.y - box.y, rect.width, rect.height];
      });
    });
    check();
    frame = png;
    viewer.write(JSON.stringify({ key, revision: ++revision, fields, png: png.toString("base64") }) + "\n");
  }

  async function apply(action) {
    const { type, x, y, text } = action;
    if (type === "click") {
      await field?.dispose().catch(() => {});
      field = undefined;
      const box = await target.evaluate(el => {
        const { width, height } = el.getBoundingClientRect();
        return { width, height, left: el.clientLeft, top: el.clientTop, disabled: el.matches(":disabled") };
      });
      if (box.disabled || !Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x >= box.width || y >= box.height) return;
      await capture();
      if (action.revision !== revision) return;
      check();
      try {
        await target.click({ position: { x: x - box.left, y: y - box.top }, noWaitAfter: true, timeout: 1500, signal: lifetime });
      } catch (error) {
        if (error.name === "TimeoutError") return;
        throw error;
      }
      field = await target.evaluateHandle(root => {
        const el = root.ownerDocument.activeElement;
        return root.contains(el) && (el.isContentEditable || el.matches("input,textarea")) ? el : null;
      }).catch(() => undefined);
      return { type, x, y };
    }
    if (type !== "input" || typeof text !== "string" || !field) return;
    const focused = await target.evaluate((root, el) =>
      el && root.contains(el) && el.ownerDocument.hasFocus() && el.ownerDocument.activeElement === el, field).catch(() => false);
    if (!focused) return;
    check();
    if (text === "\b" || text === "\n") await page.keyboard.press(text === "\b" ? "Backspace" : "Enter");
    else await page.keyboard.insertText(text);
    return { type, text };
  }

  async function watch() {
    while (true) {
      check();
      if (viewer && !viewer.writableNeedDrain) {
        if (pending) {
          const { action, res } = pending;
          const event = await apply(action);
          pending = undefined;
          res.writeHead(event ? 204 : 409).end();
          lifetime.throwIfAborted();
          if (event) Promise.resolve(onEvent(event, close, lifetime)).catch(fail);
        }
        lifetime.throwIfAborted();
        await capture();
      }
      if (!pending || viewer?.writableNeedDrain) {
        await new Promise(resolve => {
          const refresh = setTimeout(resolve, 250);
          wake = () => { clearTimeout(refresh); resolve(); };
        });
      }
    }
  }

  let route, exited;
  const closeRoute = () => route?.kill("SIGINT");
  async function publish() {
    const lines = createInterface({ input: route.stdout, signal: lifetime });
    const link = "https://" + host + "/";
    for await (const line of lines) {
      if (line.trim() !== link) continue;
      check();
      deadline(30 * 60_000);
      await showLink(link + "#" + invite, lifetime, close);
      return stopped;
    }
    throw new Error("Tailscale Serve did not start.");
  }

  deadline(15_000);
  try {
    target = control === page ? page.locator("html") : await control.elementHandle({ timeout: 5000, signal: lifetime });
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
    await Promise.race([watch(), publish(), stopped, complete.promise]);
    lifetime.throwIfAborted();
  } finally {
    cancel();
    wake?.();
    clearTimeout(timer);
    viewer?.end();
    server.close();
    server.closeAllConnections();
    closeRoute();
    await exited;
    process.off("exit", closeRoute);
    for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.off(event, cancel);
    await field?.dispose().catch(() => {});
    if (control !== page) await target?.dispose().catch(() => {});
  }
}
