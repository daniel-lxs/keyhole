---
name: keyhole
description: Optional remote action in an agent's existing Playwright tab when the person needs to use the page themselves from their phone, such as a captcha, a sign-in or an approval.
---

# Keyhole

Use Keyhole when the person needs to use a page in your browser themselves. Continue routine browsing and testing normally. If a decision alone is enough, ask in the conversation.

## Prepare the tab

Keep the original Node script, Chrome tab and Playwright page running. Use the Keyhole checkout on the machine that owns the tab. It needs Node 22+, the Tailscale CLI, Serve with HTTPS, and a phone on the same Tailscale account that can reach the temporary port. Heddle distributes this guide separately from the local checkout. If the helper or private connection is unavailable, explain which step needs attention and use the existing handoff channel.

Identify the site's success condition before offering the link. Keyhole shares the whole tab and any popup or new tab it opens, on any site. The person can tap, swipe to scroll, touch and hold to drag, zoom and type. The phone shows the tab as Chrome paints it, up to 60 frames per second, and nothing is sent while the page is still. Chrome only streams a tab it is drawing, so when the phone connects Keyhole brings the shared tab to the front; in a visible Chrome window that switches tabs. The agent process can see typed text, so for sign-in prefer a device approval or a passkey prompt where one exists.

## Offer one private link

Use the contact's authorized private reply channel. Say which site and what you need them to do. Include the full link once, including the fragment. Keep the URL and typed values out of logs, screenshots, public channels and durable queues. Keep the script alive while waiting. The link works for the whole session, so the person can reload or come back to it. An unopened link expires in 30 minutes.

Adjust the import path to the Keyhole checkout relative to your script. Adapt the example to the actual tab. Supply the private delivery function and the task's cancellation signal.

```js
const { handoff } = await import("./handoff.mjs");
const recorded = page.getByText("Attendance recorded", { exact: true });
if (!await recorded.isVisible()) {
  const session = handoff(page, () => {}, { showLink: (url, lifetime) => sendPrivately(url, lifetime), signal });
  await Promise.race([recorded.waitFor({ state: "visible", timeout: 0, signal }), session]);
  if (await recorded.isVisible()) console.log("Attendance recorded. The person can keep using the tab.");
  await session;
}
```

## Resume the task

Keyhole already applies every action in the tab. Never replay it from an event. Watch the page for the success condition and report it as soon as you see it, in a place you are already watching, such as a log line you wait for. Do not close the session when the condition passes: the person may still be finishing, for example a captcha's image challenge. The session closes by itself 2 minutes after the person leaves the page, switches apps or locks the phone, and `handoff` then resolves. Do not act in the tab until it does.

When the person tells you they are done, take over right away instead of waiting: send `SIGUSR2` to the script's own process with `kill -USR2 PID`. The session closes, the phone shows that it ended and `handoff` resolves. Do this only on the person's word, never because the success condition passed.

If delivery fails or the task is cancelled, inspect the tab before offering a new link. A submitted action may already have succeeded. Never repeat a purchase or approval to check whether it worked.
