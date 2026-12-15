# Managed feature flags

Standalone Desktop uses its built-in defaults and sends no flag requests. On a managed machine,
place a private JSON file at `~/.config/vertile-flags/noop-desktop.json` with an `endpoint` and
`apiKey` scoped to that installation's Noop Desktop flag set. Restart the daemon after provisioning.
Never put these values in a release, renderer, or child agent environment.

The OpenFeature client evaluates `recap.model` before model-generated recaps. The default is true.
Disabling it retains native summaries and deterministic local digests. No thread content, identifiers
or user data are included in evaluation requests. The process caches each decision for five seconds.
