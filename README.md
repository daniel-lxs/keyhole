# Browser handoff

Pause a Node script at one Playwright control. The phone sees the site name and a picture of that control. A tap clicks it once in the original tab. The script resumes when its own check passes.

## Try it

Use Node 22+, Google Chrome and the Tailscale CLI. Enable HTTPS and Serve on the tailnet. Sign in to Tailscale on both devices with the same user account. The phone needs access to a temporary HTTPS port on the agent’s machine.

```sh
npm ci
npm run demo
```

Open the printed link on your phone and tap **Default checkbox**. The script submits Selenium’s public test form and prints the result. Run `npm test` for the live checks with a second Chrome window acting as the phone.

## Use your own tab

Import the file from the script that owns the page. Adjust the path to your checkout. The helper uses Node built-ins and your existing Playwright locator. It needs no separate daemon or browser connection.

```js
const { handoff } = await import("./handoff.mjs");
const box = page.getByRole("checkbox", { name: "Confirm attendance" });
await handoff(page.locator("label").filter({ has: box }), () => box.isChecked());
await page.getByRole("button", { name: "Continue" }).click();
```

The default prints the link once to stdout. Keep it private, including any logs. To deliver it directly, pass `{ showLink: (url, lifetime) => sendPrivately(url, lifetime), signal }` as the third argument. Use the caller’s AbortSignal to cancel. The delivery signal expires when the handoff ends.

- Choose one visible, stable control or its clickable label. Check that its entire rectangle is safe to share. Avoid private data, overlapping elements and groups of controls. A tap activates the element through Playwright. The phone cannot choose screen coordinates.
- Keep the tab open and leave it alone. Return true from a quick `done` check only when the expected result is visible in that tab. It runs before creating a link and while waiting, including during delivery. If the new screenshot differs from the preview, the phone asks for a fresh tap. The page can still change between capture and click, so avoid controls whose meaning can change in place.
- The invitation expires in 30 minutes. The first visible viewer claims it for up to five minutes. Finishing, leaving the page, choosing **End handoff**, cancelling or timing out closes the temporary Serve route. The phone clears the control. The browser may leave a closed-link page open.
- On rejection inspect the tab before retrying. A click already sent can still take effect.
