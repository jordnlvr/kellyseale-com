---
name: lathe
description: Build or restyle web UI with the Lathe design system (tactile, contrast-solved, dark and light). Use when a project links lathe.css, has data-world on <html>, or the user asks for Lathe.
---

# Lathe

1. Read `AGENTS.md` (rules and building blocks) and `contract.json` (every class, token, world and accent that exists). Do not use a class or token that is not in the contract.
2. Pick a world for the product's job from `contract.json` `worlds[].use`. Leave `data-accent` off unless the user asks for a specific accent.
3. Compose from the building blocks. Product CSS may only lay things out and reference tokens: no hex, `rgb()`, `hsl()` or named colors.
4. Keep the color budget (60/30/10) and one focal moment per screen: one primary button, one focal KPI, one hero.
5. Status badges always carry a word. Buttons name the outcome.
6. Verify before done: no raw colors in the diff, every `lt-` class is in the contract, dark and light both checked, no sideways scroll at 390px.

Quick start:

```html
<html lang="en" data-world="harbor" data-theme="system">
  <link rel="stylesheet" href="/dist/lathe.css">
  <script defer src="/dist/lathe.js"></script>
  <body class="lt"> … </body>
</html>
```
