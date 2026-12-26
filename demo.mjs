import { chromium } from "playwright-core";
import { handoff } from "./handoff.mjs";

const browser = await chromium.launch({ channel: "chrome" });
try {
  const page = await browser.newPage();
  await page.goto("https://www.selenium.dev/selenium/web/web-form.html");
  const box = page.getByRole("checkbox", { name: "Default checkbox" });
  await handoff(page.locator("label").filter({ has: box }), () => box.isChecked());
  await page.getByRole("button", { name: "Submit" }).click();
  await page.getByText("Received!").waitFor();
  console.log("Checkbox confirmed. The agent submitted the test form and saw the receipt.");
} finally {
  await browser.close();
}
