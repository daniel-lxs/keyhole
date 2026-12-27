import { chromium } from "playwright-core";
import { handoff } from "./handoff.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage({ viewport: { width: 390, height: 760 } });
  await page.goto("https://demo.playwright.dev/todomvc/");
  const list = page.locator(".todoapp");
  const input = list.getByPlaceholder("What needs to be done?");
  await input.fill("Pick up coffee");
  await input.press("Enter");
  console.log("Add tasks with Enter. Check them off, then clear the list to finish.");
  await handoff(list, async (event, close) => {
    console.log(event.type);
    if (event.type === "click" && !await list.locator(".todo-list li").count()) close();
  });
  console.log("The list is empty. The agent closed the connection and resumed.");
} finally {
  await browser.close();
}
