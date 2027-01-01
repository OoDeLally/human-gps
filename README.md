# Human GPS

A browser game that trains your mental map of your own city. You drive a taxi to a named place with no map, no route and no arrow. Prague is the first city. The name is a placeholder.

## Run it

```sh
npm install
npm run dev
```

`npm test` runs the rules plus a bot that drives 150 random trips on the real road network. `npm run build` makes a static site in `dist/`.

## Debug tools

These only exist in the dev server.

Press ~ (the key left of 1) for the debug menu. Up and down walk through it, Escape closes it.

- **Switches**, such as driving the wrong way without the police (and reversing at full speed), or resuming the same trip after a page reload. "Show position" keeps the spot, the road and the view on screen, so a screenshot is enough to go back there. The switches stay on after a reload, and a badge shows which ones are active. New ones go in `OPTIONS` in `src/debug/menu.ts`.
- **Show data sources** draws what each source says around the car, each in its own bright colour: road lines and parking from OpenStreetMap, outlines, parking and barriers from the survey, and every height point of the ground models. This is the raw data from `data/raw`, so run `npm run city` once to have it. The white line is the road edge after our build, to compare. A legend switches everything, whole sources or single parts of them on and off. Every source has a short id in the legend, such as `rpo` or `bg2`, to talk about it. Sources without heights are drawn flat at the height of the car, height points float at the height they measured. To add a source, list it in `src/debug/source-list.ts` and load it in `scripts/debug-sources.ts`.
- **Teleport**, a list of saved spots. Pick one to jump there, paste GPS coordinates (the first line of "Show position" works too), or type a name to save the spot the car is at. The list is `debug/locations.json`, which belongs in git.

## Rules

- **Controls:** arrows or WASD, Space for the hand brake, M to mute. Nothing steers for you. The camera turns with the car. Drag with the left mouse button to look around it. After letting go, the view slowly comes back (`src/render/look.ts`). The mouse wheel zooms from 0.4 to 1.8 times the normal distance. The zoom comes back after 3 seconds without scrolling, because staying zoomed out would be a map.
- **Speed:** the top speed is the real speed limit, but the car covers ground twice as fast as the dial says (`WORLD_SPEED`). Slopes change the acceleration. A climb costs some speed at first, then the car recovers to the limit.
- **Steering:** the car only turns while it rolls, along the arc its front wheels point at. The turning circle is about 11 m, and wider at speed.
- **Road edges:** a white glow marks what you can bump into. It fades out away from the road, and gets stronger when you get close. It follows the real kerbs from the city's technical survey: the build measures the distance to them every 2 m along both sides of every road, and all around each junction (`scripts/measure-kerbs.ts`, `src/core/kerbs.ts`). Where only two pieces of road meet, the ones along the road count. Crash barriers, walls and railings count as kerbs too. Where a side road is not in the game, the edge goes straight across its mouth. Tram tracks are open where the street has the rails in its lanes and where a street crosses them, but not where it passes above them. Tracks that only trams and buses may use stay closed (`scripts/tram-tracks.ts`). Traffic islands up to about 2 m wide are left out, and the car can drive over them. The survey misses many barriers between both directions of a main highway, so the build puts one halfway. The survey draws some streets right across the way into a tunnel below, so they end where the ground drops, or at their lanes above such a road. About 1% of the streets are not in the survey. There the kerb is estimated from mapped kerbs, pavements, parking and lanes (`scripts/road-sides.ts`). The survey is split into levels, for example where a street goes onto a bridge. Where one level starts just as another ends and a connected road goes on there, the build treats them as one surface. The road through a short underpass is drawn on the ground level all the way, so the build ends it at the mouths, as long as the streets above have a surface of their own (`scripts/underpasses.ts`). Tunnels, and bridges that are not in the survey, go by their lanes. The edge is a smooth line along all that (`src/core/border.ts`). The car stops at that same curve.
- **Wrong lane:** use any lane you like on a two-way street, bridge or tunnel, also where the map splits it into two one-way lines up to 7 m apart. Not where one of them goes down into a tunnel behind a wall: those are separate roads (`walled` in `src/core/graph.ts`).
- **One-way streets:** you can enter them the wrong way, but a police car stops you and puts you back before the turn (-100).
- **U-turns and reversing:** fine wherever you can use both lanes. Main highways keep their barrier outside of bridges and tunnels.
- **Hints:** standing still for 3 seconds shows the direction and distance for 3 seconds (-50).
- **Score:** up to 700 for distance against the best route, up to 300 for time.

## City data

`npm run city -- prague` rebuilds `public/cities/prague/` from public sources. Add `--refresh` to download again. To add a city, write a config next to `src/cities/prague.ts` and register it in `src/cities/index.ts`. The elevation step expects an ArcGIS ImageServer, so cities outside Czechia may need another loader.

| Data | Source | Licence |
|---|---|---|
| Roads, pavements, names, places | OpenStreetMap | ODbL |
| Kerbs | Digital Technical Map of Czechia (DMVS), CUZK and the City of Prague | public, no conditions |
| Terrain, bridge heights | CUZK DMR 5G, DMP 1G | CC BY 4.0 |
| Aerial photos | CUZK Ortofoto, streamed live | CC BY 4.0 |
| Engine | "The Dyno Sessions: 190E" by Chippy569 on Freesound | CC0 |

The terrain grid has a point every 8 m, which turns the wall above a tunnel into a ramp. So the build loads the ground around tunnel mouths again at 2 m, and cuts the road in at the level it has further out (`scripts/tunnel-mouths.ts`). The cut goes on past the start of the tunnel on the map, up to its real portal, so no ground is left above the lanes there. The height data also smears hillsides and walls over the lanes, but real lanes are flat across. So the build works out one height per spot along every street from all the ground across it, leans it by 3% at most, and moves the ground under the lanes to that. Junctions go smoothly from street to street (`scripts/level-roads.ts`). Kerbs that reach across a wall onto a road at another level are moved back to the wall. A wall that runs across the grid at an angle climbs it in steps, so steep ground beside a street gets the average of the ground at the same distance from that street, as long as no lane starts to lean (`scripts/smooth-walls.ts`). The photo shows walls from straight above, so they get the plain colour of the photo around them. Green slopes keep the photo. The ground from before that cut is kept too: it is drawn as a bank hanging over the road (`src/core/banks.ts`), and has no effect on driving. The scan is noisy there, so the edge of a bank and its height are smooth curves fitted to the data (`src/core/smooth.ts`).

## Known gaps

- Photo tiles come straight from the CUZK server. Host them ourselves before any public launch.
- Signed turn bans are not in the road graph. The best route avoids U-turns but may use a banned left turn.
- Footbridges are listed by hand in the city config (`src/cities/prague.ts`), because the map rarely knows their shape. The build finds the height of both ends, and `src/render/footbridges.ts` draws the deck and repaints the road below it. They are only for show.
- The photo is flat, so buildings have no height. Tunnels are drawn as plain roads. The road takes its colour from the photo in front of each mouth. Tunnels fade in over a few metres, so they merge with the photo. The two directions of a bridge are separate lines on the map with different ends, so `src/core/decks.ts` brings them to one height. Where two decks part at a fork, the surface between them goes evenly from one height to the other. The height data has no bridges and smears the bank below them over the end of the street, so the build raises those last metres to the level the street has further out (`scripts/bridge-ends.ts`). Many streets run on a deck that the map does not mark as a bridge. The build finds them with a second height model that has bridges, trees and houses on it: a road that leaves the bare ground there without a step, and is smooth, is raised (`scripts/raised-roads.ts`). They are drawn like bridges, and bridges take their heights from that model too. This covers main roads and what joins them. Bridges are solid slabs with the photo on top, and their sides take the colour of the edge of the lanes. Up to 6.5 m above dry ground they stand on a wall in the colours of their parapet, which hides the copy of the bridge that the photo shows on the ground. There is no wall where a road passes below. Above water the copy of the bridge that the photo shows on the ground is painted over (`src/render/below.ts`). Near a mouth the game draws both the view from outside and the one from inside, and blends them by how deep the car is (`insideness` in `src/core/portals.ts`, `src/render/blend.ts`). Inside a tunnel the photo stays faintly visible at ground level, at 5% around the road and 10% above it. Their entrance is the real bank above the road, or a simple concrete frame where the terrain has none, bridges reuse the photo below them.
- Desktop only for now.

## City borders

`bbox` is where trips start and end. `margin` adds a ring of roads around it. The build only keeps roads you can legally drive back from, and big roads often have their first exit outside the city. Without the ring they get dropped as dead ends. The build prints the big roads it still loses inside the city. If that list is long, raise the margin and run `npm run city -- <id> --refresh`.
