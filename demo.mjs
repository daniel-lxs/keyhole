import { chromium } from "playwright-core";
import { handoff } from "./handoff.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
  await page.goto("https://demo.playwright.dev/todomvc/");
  const input = page.getByPlaceholder("What needs to be done?");
  await input.fill("Pick up coffee");
  await input.press("Enter");
  console.log("Add tasks with Enter. Check them off, then clear the list.");
  await handoff(page, async event => {
    console.log(event.type);
    if (event.type === "click" && !await page.locator(".todo-list li").count()) {
      console.log("The list is empty. Keep going if you like. The session closes 2 minutes after you leave the page.");
    }
  });
  console.log("You stopped using the session. The agent resumed.");
} finally {
  await browser.close();
}
