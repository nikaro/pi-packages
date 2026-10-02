# pi-auto-name

Names the session after the first submitted prompt.

On the first real prompt of a session (one that does not start with `/`), a
one-shot model call turns the prompt into a short title, which is set the same
way the built-in `/name` command sets it. The call runs in the background, so it
never delays the agent's answer. Sessions the user named manually are never
touched, and a failed call just leaves the session unnamed until the next
prompt.

The prompt excerpt sent to the naming model goes to the same provider as the
session itself.

Part of the [pi-packages](../../README.md) monorepo.
