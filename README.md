# WME Closure Sort

A [Waze Map Editor](https://www.waze.com/editor) userscript that sorts the **Segment Closures** list in the *Road Closures* tab.

WME lists segment closures in a fixed order. This adds a **Sort** dropdown to the top of the list with three modes:

- **Default** — Waze's native order (nothing changes).
- **Future** — "Not Started" & "Active" closures first (soonest first), then all other closures (most recent first).
- **Ended** — all other closures first (most recent first), then "Not Started" & "Active" (soonest first).

Your choice is saved and reused the next time you open the editor.

## Install

1. Install a userscript manager: [Tampermonkey](https://www.tampermonkey.net/) or [Violentmonkey](https://violentmonkey.github.io/).
2. **[Install from Greasy Fork »](https://greasyfork.org/en/scripts/585751-wme-closure-sort)**

## Usage

Open the [Waze Map Editor](https://www.waze.com/editor), select one or more segments, and open the **Road Closures** tab. Pick a mode from the **Sort** dropdown at the top of the closures list.

## Links

- **Greasy Fork:** https://greasyfork.org/en/scripts/585751-wme-closure-sort
- **GitHub:** https://github.com/SecuredUnderscore/WME-ClosureSort

## License

[MIT](https://github.com/SecuredUnderscore/WME-ClosureSort/blob/main/LICENSE)
