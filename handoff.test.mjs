import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { get } from "node:https";
import { mock, test } from "node:test";
import { chromium } from "playwright-core";
import { handoff } from "./handoff.mjs";

const routed = port => execFileSync("tailscale", ["serve", "status", "--json"], { encoding: "utf8" }).includes(":" + port);

test("a cancelled request never offers a link", async () => {
  await assert.rejects(handoff(null, assert.fail, { signal: AbortSignal.abort(), showLink: assert.fail }), { name: "AbortError" });
});

test("the session stays usable after the agent sees the result, and closes 2 minutes after the person leaves", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(6000);
  await tab.goto("https://www.selenium.dev/selenium/web/web-form.html");
  const box = tab.getByRole("checkbox", { name: "Default checkbox" });
  const image = phone.locator("img");
  const tap = async locator => {
    const target = await locator.boundingBox(), view = await image.boundingBox();
    const scale = view.width / await image.evaluate(i => i.naturalWidth);
    await image.tap({ position: { x: (target.x + target.width / 2) * scale, y: (target.y + target.height / 2) * scale } });
  };
  const done = Promise.withResolvers();
  let port;
  const session = handoff(tab, async () => {
    if (await box.isChecked()) done.resolve();
  }, {
    signal: AbortSignal.timeout(30_000),
    async showLink(url) {
      port = new URL(url).port;
      await phone.goto(url);
      await image.waitFor();
      await tap(box);
    },
  });
  await done.promise;
  const before = await image.getAttribute("src");
  await phone.waitForFunction(src => document.images[0]?.src !== src, before);
  await tap(box);
  await tab.waitForFunction(() => !document.querySelector("#my-check-2").checked);

  mock.timers.enable({ apis: ["Date"], now: Date.now() });
  t.after(() => mock.timers.reset());
  const state = () => Promise.race([session.then(() => "closed"), new Promise(resolve => setTimeout(resolve, 1000, "open"))]);
  mock.timers.tick(10 * 60_000);
  assert.equal(await state(), "open");
  await phone.goto("about:blank");
  assert.equal(await state(), "open");
  mock.timers.tick(2 * 60_000);
  assert.equal(await state(), "closed");
  assert(!routed(port));
});

test("the agent takes over at once when the person says they are done", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const phone = await browser.newPage();
  let port;
  await handoff(tab, assert.fail, {
    signal: AbortSignal.timeout(30_000),
    async showLink(url) {
      port = new URL(url).port;
      await phone.goto(url);
      await phone.locator("img").waitFor();
      process.report.reportOnSignal = false;
      process.kill(process.pid, "SIGUSR2");
    },
  });
  assert(!routed(port));
  await phone.getByText("This session is closed.").waitFor();
});

test("the person can reconnect, type anywhere, scroll, drag and follow a new tab", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage({ viewport: { width: 390, height: 600 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(6000);
  await tab.route("https://keyhole.test/form", route => route.fulfill({ contentType: "text/html", body: `<!doctype html>
    <form style="display:grid;gap:1000px;padding:120px 16px;font:16px system-ui">
      <label>Text input <input id="my-text-id"></label>
      <label>Example range <input type="range" min="0" max="10" value="5" style="width:100%"></label>
    </form>` }));
  await tab.goto("https://keyhole.test/form");
  const input = tab.getByLabel("Text input");
  const image = phone.locator("img");
  const tap = async (page, locator) => {
    const target = await locator.boundingBox(), view = await image.boundingBox();
    const scale = view.width / await image.evaluate(i => i.naturalWidth);
    await image.tap({ position: { x: (target.x + target.width / 2) * scale, y: (target.y + target.height / 2) * scale } });
  };
  const events = [];
  const stop = new AbortController();
  let port;
  const session = handoff(tab, event => { events.push(event); }, {
    signal: AbortSignal.any([stop.signal, AbortSignal.timeout(60_000)]),
    async showLink(url) {
      port = new URL(url).port;
      await phone.goto(url);
      await image.waitFor();
      await phone.goto("about:blank");
      await phone.goto(url);
      await image.waitFor();

      await tap(tab, input);
      await phone.keyboard.insertText("tea");
      await phone.keyboard.press("Backspace");
      await phone.keyboard.insertText("st");
      await tab.waitForFunction(() => document.querySelector("#my-text-id").value === "test");

      await tab.evaluate(() => {
        const link = document.createElement("a");
        link.href = "https://example.com/";
        link.target = "_blank";
        link.textContent = "Open another site";
        link.style = "position: fixed; top: 0; left: 0; font-size: 40px; background: white";
        document.body.append(link);
      });
      const opened = tab.waitForEvent("popup");
      await phone.waitForTimeout(500);
      await tap(tab, tab.getByText("Open another site"));
      const popup = await opened;
      await popup.waitForLoadState();
      await popup.evaluate(() => addEventListener("click", () => { window.tapped = true; }));
      await phone.waitForTimeout(1000);
      await tap(popup, popup.locator("body"));
      await popup.waitForFunction(() => window.tapped);
      await popup.close();
      await phone.waitForTimeout(1000);
      await tap(tab, input);
      await phone.keyboard.insertText("!");
      await tab.waitForFunction(() => document.querySelector("#my-text-id").value === "test!");

      const cdp = await phone.context().newCDPSession(phone);
      const swipe = async (from, to, hold = 0) => {
        const view = await image.boundingBox(), scale = view.width / await image.evaluate(i => i.naturalWidth);
        const at = ([x, y]) => [{ x: view.x + x * scale, y: view.y + y * scale }];
        await cdp.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: at(from) });
        await phone.waitForTimeout(hold);
        await cdp.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: at(to) });
        await cdp.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      };
      await swipe([195, 500], [195, 150]);
      await tab.waitForFunction(() => scrollY > 100);

      const range = tab.locator("input[type=range]");
      await range.scrollIntoViewIfNeeded();
      await phone.waitForTimeout(1000);
      const box = await range.boundingBox();
      await swipe([box.x + box.width / 2, box.y + box.height / 2], [box.x + box.width - 2, box.y + box.height / 2], 600);
      await tab.waitForFunction(() => document.querySelector("input[type=range]").value === "10");
      while (events.at(-1).type !== "drag") await phone.waitForTimeout(50);
      stop.abort();
    },
  });
  await assert.rejects(session, { name: "AbortError" });
  assert(!routed(port));
  await phone.getByText("This session is closed.").waitFor();
  assert.deepEqual(events.map(e => e.type === "input" ? e.text : e.type), ["click", "tea", "\b", "st", "click", "click", "click", "!", "scroll", "drag"]);
});

test("a phone on a slow link sees its tap within 3 seconds while the page animates", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage({ viewport: { width: 390, height: 760 } });
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
  await tab.setContent(`<body style="margin:0;padding-left:30px;height:100vh;background:red" onclick="this.style.background='blue'">
    <div style="width:200px;height:200px;margin:auto;background:linear-gradient(45deg,#08f,#f80);animation:s 1s linear infinite"></div>
    <p>${"Text that keeps each frame as large as a real page. ".repeat(80)}</p>
    <style>@keyframes s { to { transform: rotate(1turn) } }</style>`);
  const cdp = await phone.context().newCDPSession(phone);
  await cdp.send("Network.enable");
  await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: 3e6 / 8, uploadThroughput: 3e6 / 8 });
  let elapsed;
  await handoff(tab, () => {}, {
    signal: AbortSignal.timeout(60_000),
    async showLink(url) {
      await phone.goto(url);
      await phone.locator("img").waitFor();
      await phone.waitForTimeout(3000);
      const start = Date.now();
      await phone.locator("img").tap({ position: { x: 10, y: 400 } });
      await phone.waitForFunction(() => {
        const canvas = new OffscreenCanvas(1, 1).getContext("2d");
        canvas.drawImage(document.images[0], 10, 400, 1, 1, 0, 0, 1, 1);
        const [red, , blue] = canvas.getImageData(0, 0, 1, 1).data;
        return blue > red;
      }, null, { timeout: 40_000, polling: "raf" });
      elapsed = Date.now() - start;
      process.report.reportOnSignal = false;
      process.kill(process.pid, "SIGUSR2");
    },
  });
  assert(elapsed < 3000, `The tap showed after ${elapsed} ms`);
});

test("moving the session off a screen that has stopped reading keeps it running", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const screen = await browser.newPage();
  await tab.setContent(`<div style="width:300px;height:300px;background:linear-gradient(45deg,#08f,#f80,#0c4);animation:s 1s linear infinite"></div>
    <p>${"Text that keeps each frame as large as a real page. ".repeat(300)}</p>
    <style>@keyframes s { to { transform: rotate(1turn) } }</style>
    <script>setInterval(() => { const end = performance.now() + 100; while (performance.now() < end); }, 120)</script>`);
  await handoff(tab, () => {}, {
    signal: AbortSignal.timeout(60_000),
    async showLink(url) {
      const { origin, hash } = new URL(url);
      const stalled = await new Promise((resolve, reject) => get(origin + "/view?" + hash.slice(1), res => {
        let text = "";
        res.setEncoding("utf8").on("data", chunk => {
          text += chunk;
          const end = text.indexOf("\n\n");
          if (end < 0) return;
          res.pause().removeAllListeners("data");
          resolve({ res, key: JSON.parse(text.slice(6, end)).key });
        });
      }).on("error", reject));
      const flood = setInterval(() => fetch(origin + "/seen?1000000", { method: "POST", headers: { Origin: origin, "X-Handoff": stalled.key } }).catch(() => {}), 20);
      await screen.waitForTimeout(3000);
      await screen.goto(url);
      await screen.locator("img").waitFor();
      clearInterval(flood);
      await screen.waitForTimeout(1000);
      stalled.res.destroy();
      process.report.reportOnSignal = false;
      process.kill(process.pid, "SIGUSR2");
    },
  });
});
