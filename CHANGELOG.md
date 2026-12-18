# Changelog

## 0.1.2

- Quick delete button on workbench record and todo cards (top-right on hover on desktop, visible on mobile), respecting Obsidian's deletion and trash preferences.
- Attribute-driven Todos & Projects workflow: unified `+ New` entry, `Project` source type, on-demand Todo & Project status/date bars in the note header, dedicated Todos and Projects workbench tabs, highlight stars, progress tracking, related-docs retrospective filter, and year/month time-scope filtering.
- On-this-day quick filter below the calendar: view past-year records for today or any calendar-selected month & day, with relative year badges.
- Calendar quick year/month switcher: click the calendar title to drill down into a 12-month grid and 12-year grid with record indicators.
- Per-topic pinned notes in the Topics view: pin/unpin notes to the top of any topic, persisted in note frontmatter (`pinned_topics`).
- Settings page reorganized into groups: Folders, Origin types, Quick tags, Auto filing, Interface & startup.
- Origin type rows: round color dot, name field, "Default" pill (other rows show "Set default" on hover); drag to reorder and delete via native list controls.
- "Opening text length" slider shows its value live and only appears when auto-naming is on.
- Removed internal jargon ("方案 B") from labels; duplicate type names and duplicate preset tags are ignored.

## 0.1.1

Polish for Community Plugins automated review (0 Errors, 0 Warnings):

- Replaced all `!important` CSS declarations with higher-specificity selectors and Obsidian's native `--inline-title-*` CSS variables.
- Updated manifest display name from all-caps `CARD` to title-case `Card Workflow`.

## 0.1.0

First release of CARD (Capture, Attribute, Relate, Discover):

- Full-screen real-time note creation with automatic monthly folder filing (`Records/YYYY-MM/`) and automatic file relocation when changing a record's date.
- Automatic file naming from opening text for untitled records, quiet inline title styling, and automatic cleanup of untouched empty drafts.
- Compact 2-row inline header bar for customizable origin types (`Mine` / `Seen`), date, `#tags`, and `@people`, hiding raw Properties by default with a one-click toggle.
- Pinned CARD Workbench (auto-opens by default) with three views: calendar-driven Stream, split-pane Topics, and bidirectional People & Document Relations.
- Responsive layout across wide monitors, narrow desktop split panes, and mobile (iPhone/iPad/Android), with English and Chinese UI.
