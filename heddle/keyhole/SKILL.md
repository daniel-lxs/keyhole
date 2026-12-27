---
name: keyhole
description: Optional remote action in an agent's existing Playwright tab when the person needs to tick a box, complete sign-in or approve a specific step from their phone.
---

# Keyhole

Use Keyhole only for a specific browser action the person needs to take. Continue routine browsing and testing normally. If a decision alone is enough, ask in the conversation.

## Prepare the tab

Keep the original Node script, Chrome tab and Playwright page running. Use the Keyhole checkout on the machine that owns the tab. It needs Node 22+, the Tailscale CLI, Serve with HTTPS, and a phone on the same Tailscale account that can reach the temporary port. Heddle distributes this guide separately from the local checkout. If the helper or private connection is unavailable, explain which step needs attention and use the existing handoff channel.

Identify the site's success condition before offering the link. Share the smallest stable locator that includes the action, enough context to understand it, and its visible result. Pass the page itself only if the whole document and subsequent same-origin pages are appropriate to share. A new origin ends the handoff. For sign-in, prefer a device approval or a passkey prompt. The agent process can see typed text. Keep passwords, recovery codes and unrelated private content out of the shared area.

## Offer one private link

Use the contact's authorized private reply channel. Say which site, which action and what it authorizes. Include the full link once, including the fragment. Keep the URL and typed values out of logs, screenshots, public channels and durable queues. Keep the script alive while waiting. The first viewer claims the link. An unopened link expires in 30 minutes.

Adjust the import path to the Keyhole checkout relative to your script. Adapt the example to the actual tab. Supply the private delivery function and the task's cancellation signal.

```js
const { handoff } = await import("./handoff.mjs");
const panel = page.getByRole("group", { name: "Attendance" });
const recorded = page.getByText("Attendance recorded", { exact: true });
let watching = false;
if (!await recorded.isVisible()) {
  await handoff(panel, async (event, close, lifetime) => {
    if (watching || (event.type !== "click" && event.text !== "\n")) return;
    watching = true;
    await recorded.waitFor({ state: "visible", timeout: 0, signal: lifetime });
    close();
  }, { showLink: (url, lifetime) => sendPrivately(url, lifetime), signal });
}
```

## Resume the task

Keyhole already applies the action in the tab. Never replay it from the event. Clicks carry coordinates relative to the shared area. Input carries inserted text, Backspace or Enter. The phone stays usable while an async check runs. Pass the handoff lifetime to the check so it stops on disconnect. A tap alone cannot confirm success. Check the actual result, call `close()` and resume the original task only after the handoff resolves. A return value does not close the connection.

If the phone leaves, delivery fails or the task is cancelled, inspect the tab before offering a new link. A submitted action may already have succeeded. Never repeat a purchase or approval to check whether it worked.
