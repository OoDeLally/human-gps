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

Press ~ (the key left of 1) for switches, such as driving the wrong way without the police. They stay on after a reload, and a badge shows which ones are active. New ones go in `OPTIONS` in `src/debug/menu.ts`.

Press T for a list of saved spots. Pick one to jump there, or type a name to save the spot the car is at. The list is `debug/locations.json`, which belongs in git.

## Rules

- **Controls:** arrows or WASD, Space for the hand brake, M to mute. Nothing steers for you. The camera turns with the car and its zoom is locked, because zooming out would be a map.
- **Speed:** the top speed is the real speed limit, but the car covers ground twice as fast as the dial says (`WORLD_SPEED`). Slopes change the acceleration. A climb costs some speed at first, then the car recovers to the limit.
- **Road edges:** a faint glass wall marks what you can bump into. It turns orange when you get close.
- **One-way streets:** you can enter them the wrong way, but a police car stops you and puts you back before the turn (-100).
- **U-turns and reversing:** fine on any two-way street, including streets that the map splits into two one-way lines up to 7 m apart. Main highways and bridges keep their barrier.
- **Hints:** standing still for 3 seconds shows the direction and distance for 3 seconds (-50).
- **Score:** up to 700 for distance against the best route, up to 300 for time.

## City data

`npm run city -- prague` rebuilds `public/cities/prague/` from public sources. Add `--refresh` to download again. To add a city, write a config next to `src/cities/prague.ts` and register it in `src/cities/index.ts`. The elevation step expects an ArcGIS ImageServer, so cities outside Czechia may need another loader.

| Data | Source | Licence |
|---|---|---|
| Roads, names, places | OpenStreetMap | ODbL |
| Terrain | CUZK DMR 5G | CC BY 4.0 |
| Aerial photos | CUZK Ortofoto, streamed live | CC BY 4.0 |
| Engine | "The Dyno Sessions: 190E" by Chippy569 on Freesound | CC0 |

## Known gaps

- Photo tiles come straight from the CUZK server. Host them ourselves before any public launch.
- Signed turn bans are not in the road graph. The best route avoids U-turns but may use a banned left turn.
- The photo is flat, so buildings have no height. Tunnels are drawn as plain roads, bridges reuse the photo below them.
- Desktop only for now.

## City borders

`bbox` is where trips start and end. `margin` adds a ring of roads around it. The build only keeps roads you can legally drive back from, and big roads often have their first exit outside the city. Without the ring they get dropped as dead ends. The build prints the big roads it still loses inside the city. If that list is long, raise the margin and run `npm run city -- <id> --refresh`.
