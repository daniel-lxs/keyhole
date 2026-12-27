# Keyhole

Share a live Playwright tab with your phone. You use the tab from the phone and the agent watches. Taps, swipes and typing act on the real tab, and the agent gets an event for each one. When the agent sees that the job is done it can tell itself right away, while the session stays open for you. The session closes 2 minutes after you leave the page, switch apps or lock the phone, or right away when you tell the agent you are done.

## Try it

Use Node 22+, Chrome and the Tailscale CLI. Enable HTTPS and Serve on the tailnet. Both devices must use the same Tailscale account. The phone needs access to a temporary HTTPS port on the agent's machine.

```sh
npm ci
npm run demo
```

Open the printed link on the phone. Try adding a task to the live TodoMVC example with Enter. Check items off and watch the list change. When the list is empty the demo prints that it noticed, and the session stays open until you leave. Run `npm test` for live checks with Selenium's test form and a second Chrome window acting as the phone.

## In the agent's script

Import the helper from the script that owns the page. It uses Node built-ins and your existing Playwright session.

```js
import { handoff } from "./handoff.mjs";

const recorded = page.getByText("Attendance recorded");
const session = handoff(page, async (event, lifetime) => {
  if (event.type === "click") console.log("The person tapped at", event.x, event.y);
});
await Promise.race([recorded.waitFor({ timeout: 0 }), session]);
console.log("Attendance recorded. Waiting for the person to finish.");
await session;
```

- The phone shows the tab's viewport as Chrome paints it, up to 60 frames per second, and nothing is sent while the page is still. On a slow connection it shows fewer frames instead of falling behind. It follows any popup or new tab the shown page opens, on any site. When that tab closes it goes back to the one before. A tap clicks the same spot, a one-finger swipe scrolls, touching and holding before you move drags (for sliders), and a pinch zooms the phone's view. Tapping a text field opens the keyboard. The Keyboard button under the view opens it for fields Keyhole can't detect, such as ones in frames. Typing goes to whatever has focus in the tab.
- Events arrive after Playwright acts, in dispatch order. A click gives `{ type: "click", x, y }`, and a swipe or drag gives `{ type: "scroll" or "drag", x, y, dx, dy }`, in CSS pixels from the viewport's top left. Input gives `{ type: "input", text }` with inserted text, `"\b"` for Backspace or `"\n"` for Enter. Keep input private. Do not log it.
- Handlers receive `(event, lifetime)`. The lifetime signal ends with the session, so pass it to pending checks. Async handlers can overlap so the page stays usable during a slow check. Watch the page itself for the result too: a page can change without a tap.
- `handoff` resolves when you stop using the session: 2 minutes after the phone stops showing it, 30 minutes after the link is offered if it is never opened, or right away when the process gets `SIGUSR2` (`kill -USR2 PID`). Coming back within those 2 minutes keeps it going. It rejects if the caller's `signal` aborts, Tailscale Serve stops or a handler throws. Do not drive the tab yourself until it settles.
- By default the link prints to stdout. Keep it private. To deliver it directly, pass `{ showLink: (url, lifetime) => sendPrivately(url, lifetime), signal }` as the third argument. The link works for the whole session, so the phone can reload, lock or switch apps and reconnect. Opening it somewhere else moves the view there, and the first screen says so. Only the same Tailscale account can open it.
- The phone sees the whole tab, including anything private on it. Changes can still occur between a frame and a tap, since a tap always acts on the live tab.
