# UI in this project uses Lathe

Read `AGENTS.md` in this folder before writing any HTML, CSS or component code, and treat its ten hard rules as requirements. `contract.json` is the source of truth for which classes, tokens, worlds and accents exist.

Before you report a UI change as done:

1. Grep your diff for raw colors (`#[0-9a-f]{3,8}`, `rgb(`, `hsl(`). Replace each with a token.
2. Check every `lt-` class you used against `contract.json` `classes`.
3. Look at the page in dark and light, and at 390px wide.
