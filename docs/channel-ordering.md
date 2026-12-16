# Ordering

The catalogue is ordered by region first, then by a fixed reference order inside each region:

1. Region A
2. Region B
3. Region C
4. Everything else, grouped by type

Inside a region, entries follow a published reference lineup rather than alphabetical order. Entries missing from the reference are kept and sorted alphabetically at the end of their region.

## Numbering

Output numbers are assigned by JustOne itself and never collide, even when reference lineups reuse numbers:

- Region A: `1000+`
- Region B: `2000+`
- Region C: `3000+`
- Everything else: `4000+`
- Time-limited entries: `90000+`

## Reference data

Reference lineups are cached under `/data` for 24 hours. A failed fetch never breaks a refresh: the cached copy is used, and otherwise built-in defaults apply.
