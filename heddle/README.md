# Optional remote action

Use Heddle’s Weave guide to add this single cue to the installed entry, separate from the main workflows.

```md
* [Remote action with Keyhole](workflows/remote-action.md) only when a person needs to act in an agent’s browser tab.
```

The new `workflows/remote-action.md` owns this optional decision.

```md
# Remote action with Keyhole

When the person needs to tick a box, complete sign-in or approve one step on a page, offer [Keyhole](../references/woven/keyhole.md) if a private phone handoff is useful. Otherwise continue the current workflow. Return to it after checking the result in the original tab.
```

Merge only the Keyhole instructions into this optional workflow. Keep feature, testing, writing, review and other routine workflows unchanged. Preserve the same-account Tailscale requirement, private delivery, event handling and agent-controlled closure. No contact gets a new default step. If the workflow is absent, leave the existing workflows alone.

From the Keyhole checkout, use `heddle merge heddle/keyhole --context heddle/README.md`. The CLI can extend an existing workflow. Weave owns adding the new workflow and entry cue. Check the result with `heddle sync --check`. Heddle sync distributes the Markdown to enrolled contacts. The helper remains in the local Keyhole checkout.
