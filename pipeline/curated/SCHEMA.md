# Curated hike candidates

What a research agent writes for job 2.4, one file per research group, before any routing. Lane D merges the files into `pipeline/curated/norcal.yml`, routes each hike along the trail graph and keeps the entries whose routed distance is within 10% of the agency's figure.

## Rules

- **Sources.** Only the agency pages in `parks.yml`, and pages on the same agency site that those pages link to. Never alltrails.com or any other hiking, review or blog site, never Wikipedia for a distance. Never pick hikes because a hiking site ranks them.
- **Which hikes.** Day hikes the agency itself features for the park, in the agency's order, up to the park's `target` in `parks.yml`. Round trips from 0.5 to 30 km. No overnight routes.
- **One distance.** Each hike needs one stated distance and its basis (one way, round trip or loop). A page that gives only a range ("2 to 3 miles"), several routes with no single figure, or no distance at all: put the hike under `skipped` with the reason, and move on.
- **Names as written.** The hike's name, trailhead and places exactly as the agency spells them.
- **No copied text,** except from the National Park Service, whose pages are public domain. `facts` are short phrases in your own words. NPS sentences may go in `quote`, word for word.
- **Points.** Give coordinates only when the agency page itself prints them. Otherwise give names; lane D finds the points in OpenStreetMap.
- **Unknown stays unknown.** Leave out any field the page does not state. Never fill one from memory.

## File

`$SP/research/<group>.yml`, where `<group>` is A, B, C or D from `parks.yml`:

```yaml
group: A
read: 2026-11-28            # the date the pages were read
hikes:
  - name: "Vernal Fall Footbridge"
    park: yose              # parks.yml id
    url: "https://www.nps.gov/yose/planyourvisit/vernalnevadatrail.htm"
    distance: { value: 1.6, unit: mi, basis: round trip }
    shape: out-and-back
    trailhead: { name: "Happy Isles", point: null }
    end: "Vernal Fall Footbridge"
    trails: ["Mist Trail"]
    via: []
    gain: { value: 400, unit: ft }
    time: "1 to 1.5 hours"
    difficulty: "Moderate"
    dogs: no
    facts:
      - "First mile is paved"
      - "View of Vernal Fall from the footbridge"
    quote: null
    notes: null
skipped:
  - name: "Panorama Trail"
    park: yose
    url: "https://www.nps.gov/yose/planyourvisit/..."
    reason: "only a range of distances"
```

## Fields

| Field | Required | Meaning |
|---|---|---|
| `name` | yes | the hike as the agency names it |
| `park` | yes | the `parks.yml` id it belongs to |
| `url` | yes | the agency page that states the distance |
| `distance.value` | yes | the number as printed |
| `distance.unit` | yes | `mi` or `km`, as printed |
| `distance.basis` | yes | `one way`, `round trip` or `loop`, as the page says it. When the page does not say, use `round trip` only if the page describes returning the same way, else skip the hike |
| `shape` | yes | `loop`, `lollipop`, `out-and-back` or `point-to-point`, as the page describes the walk |
| `trailhead.name` | yes | where the page says the hike starts: trailhead, parking area, visitor centre or road junction |
| `trailhead.point` | no | `[lon, lat]`, only if the page prints coordinates |
| `end` | out-and-back and point-to-point | the named turnaround or end point (a lake, peak, falls, viewpoint, beach or trailhead) |
| `trails` | no | trail names the walk uses, in order, as the page names them ("Mist Trail", "John Muir Trail"); the router prefers these |
| `via` | no | named places the walk passes, in order: lakes, peaks, bridges, junctions; for a loop, the places that set its direction |
| `gain` | no | stated elevation gain, `{ value, unit }` (`ft` or `m`) |
| `time` | no | stated time, as printed |
| `difficulty` | no | the agency's own word for it |
| `dogs` | no | `yes`, `leashed` or `no`, only when the page says so |
| `facts` | yes | two to five short phrases from the page's facts, in your own words: what the hike passes, what it is known for, surface, seasons and closures |
| `quote` | no | NPS pages only: one or two sentences copied exactly, for a credited description |
| `notes` | no | what the router needs to know: a variant ("via the Mist Trail, not the John Muir Trail"), a seasonal closure, a shuttle |
| `skipped[]` | | hikes looked at and left out, with `name`, `park`, `url` and `reason` |

## Points overlay

The pointing pass pins points without touching the candidate files: `$SP/research/points-<group>.yml`, one entry per candidate that needs points, keyed by `park` and `name` (the candidate's name exactly). `pipeline/curate.mjs` prefers these points over looking names up. Lane D never writes these files.

Find each point with `node pipeline/curate-lookup.mjs "<words from the agency page>" --park <id>`, which lists OSM features with ids and coordinates and never routes. Choose a point from the agency's words alone: what the page names, what its map shows. Never from a routed distance. `node pipeline/curate.mjs <research-dir> --sheet <group>` lists what each candidate still lacks, with no distances.

```yaml
group: A
points:
  - park: yose
    name: "Top of Nevada Fall"
    trailhead: { osm: n1742208425, source: "page: begin at Happy Isles; OSM trailhead node" }
    end: { osm: n243671720, source: "page: top of Nevada Fall; the waterfall node" }
    via:
      - { osm: n243671668, name: "Vernal Fall", source: "page: Mist Trail passes the top of Vernal Fall" }
  - park: yose
    name: "Four Mile Trail"
    trailhead: { point: [-119.601786, 37.733859], source: "page: trailhead on Southside Drive; lower end of OSM way w162384001" }
    end: { osm: "j:-119.573892,37.728960", source: "page: ends at Glacier Point; junction printed by the lookup" }
```

| Field | Meaning |
|---|---|
| `park`, `name` | which candidate, exactly as in the group file |
| `trailhead`, `end` | one reference each; `end` only for out-and-back and point-to-point |
| `via` | references in walking order; for a loop, two or more places that set its direction |
| reference | `{ osm: <id> }` with an id the lookup printed (`n123`, `w123`, `r123`, or `j:<lon>,<lat>` for a junction), or `{ point: [lon, lat] }` printed on the agency's page or map |
| `source` | one line: where the point comes from ("agency PDF map", "page names the Glacier Point parking") |
