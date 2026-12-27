import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { handoff } from "./handoff.mjs";

test("a cancelled request never offers a link", async () => {
  await assert.rejects(handoff(null, assert.fail, { signal: AbortSignal.abort(), showLink: assert.fail }), { name: "AbortError" });
});

test("only one viewer can edit the tab, and the agent controls when to stop", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(6000);
  await tab.goto("https://www.selenium.dev/selenium/web/web-form.html");
  const step = async (onEvent, showLink, target = tab) => {
    let port;
    try {
      await handoff(target, onEvent, {
        signal: AbortSignal.timeout(20_000),
        showLink(url, signal, close) {
          port = new URL(url).port;
          return showLink(url, close);
        },
      });
    } finally {
      const routes = execFileSync("tailscale", ["serve", "status", "--json"], { encoding: "utf8" });
      assert(port && !routes.includes(":" + port));
    }
  };
  await assert.rejects(step(assert.fail, () => { throw Error("Delivery failed"); }), /Delivery failed/);
  await step(assert.fail, (url, close) => {
    close();
    return new Promise(() => {});
  });
  const image = phone.locator("img");
  await step(assert.fail, async (url, close) => {
    await phone.goto(url);
    const response = phone.waitForResponse(r => r.url().endsWith("/event"));
    await image.tap();
    assert.equal((await response).status(), 409);
    assert(await image.isVisible());
    close();
  }, tab.getByLabel("Disabled input"));
  await assert.rejects(step(assert.fail, async url => {
    await phone.goto(url);
    await image.waitFor();
    await phone.goto("about:blank");
  }), /disconnected/);

  const input = tab.getByLabel("Text input");
  const button = tab.getByRole("button", { name: "Submit" });
  const receipt = tab.getByText("Received!");
  const tap = async locator => {
    const box = await locator.boundingBox(), view = await image.boundingBox();
    const scale = view.width / tab.viewportSize().width;
    await image.tap({ position: { x: (box.x + box.width / 2) * scale, y: (box.y + box.height / 2) * scale } });
  };
  const events = [];
  const release = Promise.withResolvers();
  await step(async (event, close) => {
    events.push(event);
    if (events.length === 1) await release.promise;
    else if (event.type === "click") {
      await receipt.waitFor({ timeout: 5000 });
      release.resolve();
      close();
    }
  }, async url => {
    await phone.goto(url);
    await image.waitFor();
    const other = await browser.newPage();
    const claim = other.waitForResponse(r => r.url().endsWith("/view"), { timeout: 5000 });
    await other.goto(url);
    assert.equal((await claim).status(), 403);
    await other.close();

    await tap(input);
    await phone.keyboard.insertText("tea");
    await phone.keyboard.press("Backspace");
    await phone.keyboard.insertText("st");
    await tab.waitForFunction(() => document.querySelector("#my-text-id").value === "test");

    await phone.route("**/event", async route => {
      await button.evaluate(el => { el.textContent = "Submit now"; });
      await route.continue();
    }, { times: 1 });
    const stale = phone.waitForResponse(r => r.url().endsWith("/event"));
    const before = await image.getAttribute("src");
    await tap(button);
    assert.equal((await stale).status(), 409);
    assert.equal(await input.inputValue(), "test");
    await phone.waitForFunction(src => document.images[0].src !== src, before);
    await tap(button);
  });
  assert.deepEqual(events.map(e => e.type === "input" ? e.text : e.type), ["click", "tea", "\b", "st", "click"]);
  assert(await receipt.isVisible());
  await image.waitFor({ state: "hidden" });
});

test("the phone stays usable across taps until the agent closes", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
  await tab.goto("https://www.selenium.dev/selenium/web/web-form.html");
  const box = tab.getByRole("checkbox", { name: "Default checkbox" });
  const states = [];
  await handoff(box, async (event, close) => {
    if (!event) return;
    assert.equal(event.type, "click");
    states.push(await box.isChecked());
    if (states.length === 2) close();
  }, {
    signal: AbortSignal.timeout(15000),
    async showLink(url) {
      await phone.goto(url);
      const image = phone.locator("img");
      await image.waitFor({ timeout: 5000 });
      const before = await image.getAttribute("src");
      await image.tap({ timeout: 5000 });
      await tab.waitForFunction(() => document.querySelector("#my-check-2").checked);
      assert(await image.isVisible(), "the view disappeared after the first tap");
      await phone.waitForFunction(src => document.images[0].naturalWidth && document.images[0].src !== src, before);
      await image.tap({ timeout: 5000 });
    },
  });
  assert.deepEqual(states, [true, false]);
});
