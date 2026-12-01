# Accessibility

Orquel aims for **WCAG 2.2 AA**, applied to a desktop app and to the website.

- Everything works with the keyboard only, with a visible focus indicator.
- Tested with Windows Narrator and NVDA each milestone; the website with axe and a screen reader.
- Respects Windows text scaling (up to 200 %), high-contrast mode and *reduce motion*.
- Status is never shown by colour alone: every glyph (`✓ ▶ ○ [!] ×`) comes with words.
- Contrast ≥ 4.5:1 for text and 3:1 for interface elements in both themes.
- Streaming answers and approvals are announced politely; errors assertively.
- Optional setting to show long messages in the system font for easier reading.

Known limitations are listed in each release's notes. Found a barrier? Open an issue with the
`accessibility` label or write to git.swogvex@gmail.com. We treat accessibility bugs as bugs, not features.
