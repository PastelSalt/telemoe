// Font and text colour come from the page, and greys are mixed from the text colour, so light and dark follow.
export default `
:host { display: block; font: inherit; color: inherit;
  --accent: var(--telemoe-accent, #257de0);
  --muted: var(--telemoe-muted, color-mix(in srgb, currentColor 68%, transparent));
  --line: var(--telemoe-border, color-mix(in srgb, currentColor 16%, transparent));
  --surface: var(--telemoe-surface, transparent); }
* { box-sizing: border-box; }
h2 { font-size: 1.25em; margin: 0; }
h3 { font-size: 1em; margin: 0 0 .5em; }
header, .row { display: flex; flex-wrap: wrap; gap: .5em; align-items: center; justify-content: space-between; }
.group { display: flex; flex-wrap: wrap; gap: .25em; }
button { font: inherit; color: inherit; background: var(--surface); border: 1px solid var(--line);
  border-radius: 6px; padding: .3em .7em; cursor: pointer; }
button[aria-pressed="true"] { border-color: var(--accent); box-shadow: inset 0 -2px var(--accent); }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.warning { border: 1px solid var(--line); border-left: 4px solid #fbb315; border-radius: 6px; padding: .5em .8em;
  margin: .75em 0; }
.tiles, .cards { display: grid; gap: .75em; margin: .75em 0; }
.tiles { grid-template-columns: repeat(auto-fit, minmax(9em, 1fr)); }
.cards { grid-template-columns: repeat(auto-fit, minmax(min(16em, 100%), 1fr)); align-items: start; }
.tile, .card { background: var(--surface); border: 1px solid var(--line); border-radius: 8px; padding: .75em;
  min-width: 0; }
.tile strong { display: block; font-size: 1.6em; }
.tile small { color: var(--muted); font-variant-numeric: tabular-nums; }
.muted, .tile span, footer, summary, th { color: var(--muted); }
.plot { display: flex; align-items: flex-end; gap: 2px; height: 10em; border-bottom: 1px solid var(--line);
  margin-top: .5em; }
.plot.dense { gap: 1px; }
section { margin-top: .75em; }
.cards > section { margin-top: 0; }
.slot { flex: 1 1 0; min-width: 0; height: 100%; display: flex; flex-direction: column; justify-content: flex-end;
  align-items: center; }
.bar { width: 100%; max-width: 24px; background: var(--accent); border-radius: 4px 4px 0 0; }
.slot:hover .bar, .slot:focus .bar { filter: brightness(1.25); }
.axis { display: flex; justify-content: space-between; font-size: .8em; color: var(--muted); }
.readout { min-height: 1.5em; font-variant-numeric: tabular-nums; }
ol { list-style: none; margin: 0; padding: 0; }
li { position: relative; display: flex; justify-content: space-between; gap: 1em; padding: .2em .4em; }
li i { position: absolute; inset: 1px auto 1px 0; background: var(--accent); opacity: .18; border-radius: 4px; }
li span:first-of-type { overflow-wrap: anywhere; }
li span { position: relative; }
li span:last-child { font-variant-numeric: tabular-nums; white-space: nowrap; }
.week { display: grid; grid-template-columns: 3em repeat(24, minmax(0, 1fr)); gap: 1px; font-size: .75em; }
.week > * { min-width: 0; }
.week b { font-weight: normal; color: var(--muted); }
.week div { aspect-ratio: 1; border-radius: 2px; border: 1px solid var(--line); position: relative; }
.week div i { position: absolute; inset: 0; background: var(--accent); border-radius: inherit; }
table { border-collapse: collapse; width: 100%; font-variant-numeric: tabular-nums; }
td, th { border-bottom: 1px solid var(--line); padding: .2em .4em; text-align: right; }
td:first-child, th:first-child { text-align: left; }
.scroll { max-height: 16em; overflow: auto; }
footer { font-size: .85em; }
/* older numbers, waiting for newer ones */
[aria-busy="true"] :is(.tiles, .cards, .card) { opacity: .6; }
ol + button { margin-top: .4em; font-size: .85em; }
`;
