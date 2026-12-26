import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { test } from "node:test";
import { chromium } from "playwright-core";
import { handoff } from "./handoff.mjs";

test("the first check can finish or be cancelled before opening a route", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  await tab.goto("https://www.selenium.dev/selenium/web/web-form.html");
  const box = tab.getByRole("checkbox", { name: "Checked checkbox" });
  await handoff(box, () => box.isChecked(), { showLink: () => assert.fail("Already complete") });
  const stop = new AbortController();
  const check = Promise.withResolvers();
  const result = handoff(box, () => check.promise, { signal: stop.signal });
  stop.abort();
  check.resolve(true);
  await assert.rejects(result, { name: "AbortError" });
});

test("the original tab owns the result and the temporary route closes", async t => {
  const browser = await chromium.launch({ channel: "chrome" });
  t.after(() => browser.close());
  const tab = await browser.newPage();
  const phone = await browser.newPage({ viewport: { width: 390, height: 760 }, isMobile: true, hasTouch: true });
  phone.setDefaultTimeout(8000);
  await tab.goto("https://www.selenium.dev/selenium/web/web-form.html");
  const button = tab.getByRole("button", { name: "Submit" });
  const receipt = tab.getByText("Received!");
  const routes = () => execFileSync("tailscale", ["serve", "status", "--json"], { encoding: "utf8" });
  const step = async (control, done, showLink) => {
    let port;
    try {
      await handoff(control, done, {
        signal: AbortSignal.timeout(20_000),
        showLink(url) {
          port = new URL(url).port;
          return showLink(url);
        },
      });
    } finally {
      if (port) assert(!routes().includes(":" + port));
    }
  };

  await assert.rejects(step(button, () => false, () => { throw Error("Delivery failed"); }), /Delivery failed/);

  const box = tab.getByRole("checkbox", { name: "Default checkbox" });
  await step(box, () => box.isChecked(), async () => {
    await box.check();
    await new Promise(() => {});
  });
  assert(await box.isChecked());

  const tap = phone.getByRole("button", { name: "Tap to confirm" });
  await assert.rejects(step(box, () => receipt.isVisible(), async url => {
    await phone.goto(url);
    await tap.tap();
    await tab.waitForFunction(() => !document.querySelector("#my-check-2").checked);
    await phone.getByRole("button", { name: "End handoff" }).tap();
  }), /without confirmation/);

  await button.hover();
  const checking = Promise.withResolvers(), accepted = Promise.withResolvers();
  let phase = "waiting";
  await step(button, async () => {
    if (phase === "tap") {
      checking.resolve();
      await accepted.promise;
      phase = "change";
    } else if (phase === "change") {
      await button.evaluate(el => { el.textContent = "Submit now"; });
      phase = "changed";
    }
    return receipt.isVisible();
  }, async url => {
    await phone.goto(url);
    await tap.waitFor();
    const other = await browser.newPage();
    await other.goto(url);
    await other.getByText("This link is closed").waitFor({ timeout: 5000 });
    await other.close();
    phase = "tap";
    await checking.promise;
    const response = phone.waitForResponse(r => r.url().endsWith("/tap"));
    await tap.tap();
    await response;
    accepted.resolve();
    await phone.getByText("Control changed. Tap again").waitFor();
    phase = "confirmed";
    await tap.tap();
  });
  assert.equal(phase, "confirmed", "submitted without a fresh tap on the changed control");
  await phone.getByText("Step complete").waitFor();
  assert(await receipt.isVisible());
});
