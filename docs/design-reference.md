# UI design reference

The user asked for a frontend visually close to https://www.sihbuddy.in/ but with AapdaSetu content.
We reproduce the *design language* (tokens below, observed via computed styles on 2026-12-10),
not the site's code, copy, logo or assets.

| Token | Value | Use |
|---|---|---|
| bone (page bg) | `rgb(240 241 236)` | page background |
| paper (card bg) | `rgb(250 250 247)` | cards, panels |
| ink | `rgb(20 23 28)` | text, 2px card borders, active nav fill |
| slate | `rgb(92 102 114)` | secondary text |
| rule | `rgb(210 213 205)` | hairlines, dividers |
| ultramarine | `rgb(34 51 214)` | primary accent, links, "strong" spine |
| ochre | `rgb(169 106 5)` | caution (DELAYED) |
| magenta | `rgb(192 22 107)` | risk |
| moss | `rgb(31 107 78)` | success (LIVE) |
| rust | `rgb(163 34 25)` | danger (STALE/DISCONNECTED, emergency) |

Typography (all OFL, self-hosted via @fontsource):
- Headings: **Archivo** 800, tight tracking.
- Body: **Newsreader** 400 serif, 16–19px.
- Labels/eyebrows/nav/buttons: **IBM Plex Mono** 11px, UPPERCASE, letter-spacing ~0.1em.

Shape: 0 border-radius everywhere, 2px ink borders on cards, offset "stamp" shadow `rgba(20,23,28,.12)`,
left colour "spine" bar on cards to encode status, light/dark theme toggle.
