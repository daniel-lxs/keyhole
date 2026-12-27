import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { promisify } from "node:util";

const phone = readFileSync(new URL("phone.html", import.meta.url));
const secret = () => randomBytes(32).toString("base64url");
const unopened = 30 * 60_000, idle = 2 * 60_000;
const sessions = new Set();
process.on("SIGUSR2", () => sessions.forEach(end => end()));

export async function handoff(page, onEvent, { showLink = url => console.log(url), signal } = {}) {
  signal?.throwIfAborted();
  const stop = new AbortController();
  const lifetime = signal ? AbortSignal.any([signal, stop.signal]) : stop.signal;
  const stopped = once(lifetime, "abort");
  const ended = new Error("The session ended.");
  const end = () => stop.abort(ended);
  const fail = error => stop.abort(error);
  const interrupt = () => fail(new Error("Handoff interrupted."));
  let timer, expires, expire;
  function deadline(ms, action = end) {
    clearTimeout(timer);
    expires = Date.now() + ms;
    expire = action;
    timer = setTimeout(action, ms);
  }
  let pending, wake;
  const pages = [];
  const follow = p => {
    pages.push(p);
    p.on("popup", follow);
    wake?.();
  };
  follow(page);
  function check() {
    page = pages.findLast(p => !p.isClosed());
    if (!page || Date.now() >= expires) (page ? expire : end)();
    lifetime.throwIfAborted();
  }

  let host, login, viewer, key, screencast;
  const invite = secret();
  async function receive(req, res) {
    const from = key;
    let body = "";
    req.setEncoding("utf8");
    for await (const chunk of req) body += chunk;
    if (from !== key || pending) return res.writeHead(409).end();
    pending = { action: JSON.parse(body), res };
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
    if (req.method === "GET" && req.url === "/view?" + invite) {
      viewer?.end("event: moved\ndata:\n\n");
      viewer = res;
      key = secret();
      clearTimeout(timer);
      expires = Infinity;
      res.once("close", () => {
        if (viewer !== res) return;
        viewer = undefined;
        if (!lifetime.aborted) deadline(idle);
      });
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.flushHeaders();
      return wake?.();
    }
    if (req.method !== "POST" || h.origin !== "https://" + host) return res.writeHead(403).end();
    if (req.url.startsWith("/seen?") && viewer && h["x-handoff"] === key) {
      if (screencast?.viewer === viewer) screencast.show(+req.url.slice(6));
      return res.writeHead(204).end();
    }
    if (req.url === "/event" && viewer && h["x-handoff"] === key) {
      return receive(req, res).catch(() => res.writeHead(400).end());
    }
    res.writeHead(403).end();
  });

  const fields = () => page.evaluate(() => {
    const selector = 'textarea, input:not([type]), input:is([type=text],[type=search],[type=email],[type=tel],[type=number],[type=password],[type=url]), [contenteditable]:not([contenteditable=false])';
    return [...document.querySelectorAll(selector)].filter(el => !el.disabled && !el.readOnly).map(el => {
      const rect = el.getBoundingClientRect();
      return [rect.x, rect.y, rect.width, rect.height];
    });
  }).catch(() => []);

  async function cast() {
    if (screencast?.page === page && screencast.viewer === viewer) return;
    const old = screencast, target = page, out = viewer;
    const session = out && await target.context().newCDPSession(target);
    old?.session.detach().catch(() => {});
    let sent = 0, seen = 0, chrome;
    const show = n => {
      for (; seen < Math.min(n, sent); seen++) session.send("Page.screencastFrameAck", { sessionId: chrome }).catch(() => {});
    };
    screencast = session && !lifetime.aborted && { page: target, viewer: out, session, show };
    if (!screencast) return session?.detach().catch(() => {});
    session.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
      const found = await fields();
      const out = screencast?.session === session && screencast.viewer;
      if (out !== viewer || out.writableEnded) return;
      const { width, height } = target.viewportSize() ?? { width: metadata.deviceWidth, height: metadata.deviceHeight };
      chrome = sessionId;
      const frame = { width, height, fields: found, key, seq: ++sent, frameWidth: metadata.deviceWidth, image: data };
      out.write("data: " + JSON.stringify(frame) + "\n\n");
    });
    await target.bringToFront();
    await session.send("Page.startScreencast", { format: "jpeg", quality: 80 });
  }

  async function apply({ type, x, y, dx, dy, text }) {
    if (type === "click" && [x, y].every(Number.isFinite)) {
      await page.mouse.click(x, y);
      return { type, x, y };
    }
    if ((type === "scroll" || type === "drag") && [x, y, dx, dy].every(Number.isFinite)) {
      await page.mouse.move(x, y);
      if (type === "scroll") await page.mouse.wheel(dx, dy);
      else {
        await page.mouse.down();
        await page.mouse.move(x + dx, y + dy, { steps: 20 });
        await page.mouse.up();
      }
      return { type, x, y, dx, dy };
    }
    if (type !== "input" || typeof text !== "string" || !text) return;
    if (text === "\b" || text === "\n") await page.keyboard.press(text === "\b" ? "Backspace" : "Enter");
    else await page.keyboard.insertText(text);
    return { type, text };
  }

  async function watch() {
    while (true) {
      check();
      await cast().catch(error => { if (!page.isClosed()) throw error; });
      if (pending) {
        const { action, res } = pending;
        let event;
        try {
          event = await apply(action);
        } catch (error) {
          if (!page.isClosed()) throw error;
        }
        pending = undefined;
        res.writeHead(event ? 204 : 409).end();
        lifetime.throwIfAborted();
        if (event) Promise.resolve(onEvent(event, lifetime)).catch(fail);
      } else {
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
      deadline(unopened);
      await showLink(link + "#" + invite, lifetime);
      return stopped;
    }
    throw new Error("Tailscale Serve did not start.");
  }

  deadline(15_000, () => fail(new Error("Tailscale Serve did not start in time.")));
  try {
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
    exited = once(route, "close").then(() => fail(new Error("Tailscale Serve stopped.")));
    process.on("exit", closeRoute);
    sessions.add(end);
    for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.on(event, interrupt);
    try {
      await Promise.race([watch(), publish(), stopped]);
    } catch (error) {
      if (!lifetime.aborted) throw error;
    }
    if (lifetime.reason !== ended) throw lifetime.reason;
  } finally {
    end();
    wake?.();
    clearTimeout(timer);
    viewer?.end("event: closed\ndata:\n\n");
    screencast?.session.detach().catch(() => {});
    server.close();
    server.closeAllConnections();
    closeRoute();
    await exited;
    process.off("exit", closeRoute);
    sessions.delete(end);
    for (const event of ["SIGHUP", "SIGINT", "SIGTERM"]) process.off(event, interrupt);
    for (const p of pages) p.off("popup", follow);
  }
}
