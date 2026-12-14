# CARD

![CARD workflow overview: desktop workbench and mobile full-screen note header](docs/hero.png)

When you capture a quick thought, a meal, or something you read, deciding which folder it belongs in slows you down — and one note often spans multiple topics.

**CARD** (*Capture, Attribute, Relate, Discover*) turns your vault into a folder-free memo and note stream built entirely on plain Markdown files, standard YAML frontmatter, native `#tags`, and `[[wikilinks]]`.

## Features

- **Real-time full-screen capture (no modal, no Save button).** Tap **New** (or run the command / hotkey) to create a real Markdown note and start typing immediately in Obsidian's native editor.
- **Automatic monthly filing.** New records are saved into `Records/YYYY-MM/` automatically. Change the `date` later and CARD moves the note into the matching month folder and updates all links across your vault.
- **Automatic naming for untitled notes.** Leave the title alone and just write: when you switch away from the note (or background the app on mobile), CARD names the file `YYYYMMDD-<first N characters>.md` from your opening text, while hiding the repeated title in card previews. Empty untouched drafts are automatically cleaned up.
- **Compact 2-row inline header bar.** Replaces bulky raw Properties on record notes (toggleable anytime) with a slim bar for origin type (`Mine` / `Seen` or your own custom list with color dots), date, `#tags`, and `@people`, with on-demand tag and person pickers.
- **Pinned CARD Workbench (Stream, Topics, Relations):**
  - **Stream:** Always-on calendar (single dot on active days, click a day or whole month to filter, click **New** to create a record on the selected date), origin filter, and instant full-text search.
  - **Topics:** Split-pane tag explorer with counts, latest date, origin breakdown, and quick date/origin filters.
  - **Relations:** Browse all linked `@people` (lazy grouping without forcing empty profile files; create a note in `People/` on demand) and inspect bidirectional document relations (outgoing links, vault-wide backlinks, and records sharing the same people) with breadcrumb drill-down.
- **Desktop, iPhone, iPad, and Android.** Zero Node.js dependencies; adapts cleanly from ultra-wide desktop monitors and narrow split panes to mobile screens.
- **English and Chinese UI**, following Obsidian's language setting.

## How a record is stored

Every record is a plain `.md` file with standard Obsidian frontmatter:

```yaml
---
type: record
source: Mine
date: 2026-12-14
created: "2026-12-14 11:30"
tags:
  - food
people:
  - "[[Alex]]"
---
```

External URLs and `[[wikilinks]]` written directly in the note body are automatically indexed for card previews and bidirectional document relations — nothing is locked in a proprietary database.

## Use cases

- Keep a folder-free memo and thought stream on desktop and iPhone without extra plugins.
- Log meals, ideas, reading highlights, and encounters by date, then review "what I ate this month" under `#food`.
- Track every note connected to a person (`@Alex`) or trace how notes link to each other across your vault.
- Convert existing notes into the stream anytime using **CARD: Convert current note to CARD record**.

## Install

Search for **CARD** in Settings → Community plugins, or copy `main.js`, `manifest.json`, and `styles.css` from the latest release into `<vault>/.obsidian/plugins/card-workflow/`.

## License

MIT
