# Silicon Express

A miniature railway living inside a glass desktop computer. Trains run to a timetable, commuters wait at crossings, and signals actually hold traffic — all generated live in the browser. There are no downloaded 3D models and no pre-rendered video. Everything you see and hear is built in real time.

![The computer on the desk](screenshots/01-exterior-desk.png)
![The railway inside the case](screenshots/02-interior-overview.png)
![Close-up of a train on the copper line](screenshots/03-signature-macro.png)

## Features

- Five trains on a live network, with signals, switches, and pedestrian crossings that hold approaching services
- Click a signal, switch, crossing, or train to inspect and control it
- Six service moods, from quiet night running to rush hour
- A short intro that flies from the desk into the case, plus a signature close-up and a brief camera film
- Procedural sound: case fans, rail clacks, crossing bells
- Presentation mode for widescreen or portrait screenshots and recordings

## Run it

You need [Node.js](https://nodejs.org/) 20 or later and a desktop browser with WebGL2 (Chrome, Edge, Firefox, or Safari).

```bash
npm install
npm run dev
```

Open the URL it prints, usually `http://localhost:5173`. Add `?skipIntro=1` to the URL if you want to skip the opening camera move.

If the scene feels heavy on integrated graphics, switch the on-screen quality to Medium or Low.

## Controls

**Mouse.** Left-drag to orbit, right-drag to pan, scroll or pinch to zoom. Click a signal, switch, crossing, or train to open its panel.

| Key | Action |
| --- | --- |
| `1`–`9` | Camera views: exterior, overview, junction, crossing, central station, follow a train, driver's cab, free orbit, cinematic director |
| `0` | Signature close-up |
| `F` / `Shift+F` | Play the close-up film / the same film with the east signal held at red |
| `Space` | Pause or resume |
| `R` | Replay the intro |
| `M` | Show or hide the live railway map |
| `H` | Show or hide the on-screen controls |
| `P` | Presentation mode |
| `Esc` | Stop the film, clear a selection, or leave presentation mode |

The on-screen panel also switches service modes: Normal, Rush Hour, Night, Maintenance, Computer Workload, and Quiet Observation. Workload is a visual effect only — it does not read your real CPU.

## Tech

TypeScript, Three.js, Vite, GSAP, and the Web Audio API, with Vitest and Playwright for tests.

```bash
npm run build
npm run test
npx playwright install chromium   # first time only
npm run test:e2e
```

## How it was built

Silicon Express was built with an 8-agent Neon High swarm on Antigravity, covering architecture, train simulation, world building, rolling stock, characters, cinematography, interaction and audio, and verification.
