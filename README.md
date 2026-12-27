# Keyhole

Share a live part of a Playwright tab with a phone. The phone shows only the selected area. Taps and typing act on the original tab, and the caller gets an event for each action. The view keeps updating until the caller closes the connection.

## Try it

Use Node 22+, Chrome and the Tailscale CLI. Enable HTTPS and Serve on the tailnet. Both devices must use the same Tailscale account. The phone needs access to a temporary HTTPS port on the agent’s machine.

```sh
npm ci
npm run demo
```

Open the printed link on the phone. Try adding a task to the live TodoMVC example with Enter. Check items off and watch the list change. This demo closes when a click leaves the list empty. Run `npm test` for live checks with Selenium’s test form and a second Chrome window acting as the phone.

## In the agent’s script

Import the helper from the script that owns the page. It uses Node built-ins and your existing Playwright session.

```js
import { handoff } from "./handoff.mjs";

const panel = page.getByRole("group", { name: "Attendance" });
let watching = false;
await handoff(panel, async (event, close, lifetime) => {
  if (watching || event.type !== "click") return;
  watching = true;
  await panel.getByText("Attendance recorded").waitFor({ signal: lifetime, timeout: 0 });
  close();
});
```

Choose a stable locator covering the controls and their result. The helper pins that element. Pass the Playwright `page` itself only when the whole document and subsequent pages on that origin are safe to show and operate. For a phone layout, open the tab with a 390px viewport. A phone can scroll through a tall image.

- Events arrive after Playwright acts, in dispatch order. A click gives `{ type: "click", x, y }` in CSS pixels from the shared area’s top left. Input gives `{ type: "input", text }` with inserted text, `"\b"` for Backspace or `"\n"` for Enter. Keep input private. Do not log it.
- Handlers receive `(event, close, lifetime)`. The lifetime signal cancels pending checks on disconnect. Handler return values are ignored. Async handlers can overlap so the page stays usable during a slow check. Keep the callback to close later if needed. Only call it after checking the actual result in the tab. The old polling predicate is no longer called.
- By default the one-use link prints to stdout. Keep it private. To deliver it directly, pass `{ showLink: (url, lifetime, close) => sendPrivately(url, lifetime), signal }` as the third argument. The invitation expires after 30 minutes. Once claimed it stays active until the agent closes, the caller cancels or the connection ends. Set `signal` to bound the session when needed.
- Clicking a stale image refreshes the view without applying that click. Changes can still occur between capture and dispatch. Avoid animated or sensitive areas. Leaving the phone page, losing the selected element, changing origin or interrupting delivery can end the session. On rejection check the tab before retrying. Already dispatched actions can still take effect.
