# Controls

Back to the [README](../README.md).

| Key | Action |
| --- | --- |
| W A S D / arrows | Walk (hold Shift to run); on the ladder, W and S climb; in a car, W is the gas, S brakes and reverses, A and D steer |
| Space | Jump (you can land on desks, couches and the cars in the garage); in a car, brake |
| Mouse drag / wheel | Orbit / zoom the camera |
| E | Interact: hire a worker, open its terminal, read a board, take an issue's note off the board, prompt a board agent, call a meeting in the meeting room, draw on the whiteboard, read the docs at the bookshelf, watch the TV, sit down (or get up), ride the elevator, climb the ladder (or get off it), slide down a fire pole, grab a coffee, take a smoke break, tee off at the golf tee, pet the dog, pick up the basketball (then hold E and let go to shoot), order a drink at the rooftop bar, blow the DJ's air horn, step up to the dart board or the axe lane on the roof (then hold Space and let go to throw), get into one of the cars in the garage (behind the wheel, or beside whoever's driving) or out of it, knock through the north wall past the gong for 2 more desks (at the **🚧 Room to grow** sign). In the [castle](maps.md#the-castle): sit on the throne, where E is for whoever's first in line (or the Hand of the King, with nobody waiting), and speak to the Hand to send out a new worker. On the [space station](maps.md#the-space-station) it's the captain's chair and the First Officer |
| K | On the castle's throne (or in the station's captain's chair): speak to the Hand of the King (the First Officer), to send out a new worker |
| P | Prompt: give a task to a new worker, or to the one at this desk |
| C | Changes: the files the worker at this desk changed and their diff; commit, discard or open a PR. Anywhere else, the [commander view](#commander-view) |
| B | Open a shared shell at an empty desk |
| R | Resume a sleeping worker (or restart a shell) |
| X | Send a worker home (frees the desk; a worker with its own worktree asks what to do with it). In the [castle](maps.md#the-castle), the Kingsguard takes it down to the dungeon; on the [space station](maps.md#the-space-station), Security puts it out of the airlock |
| L | Hang a big sign over the desk you face (*Operations*, *Code cleanup*), in one of seven colors; again to change it or take it down |
| O | Open a pull request for a worker on its own branch, or see the one it has (a worker across several projects gets one in each) |
| N | Go to the worker that has waited longest on someone; again for the next one |
| U | How workers look, round and round: the classic workers; **Icathos units** (hooded figures that sit at their desks and type, rest, raise a hand when they need you, stand at the board agents' kiosks and walk in and out, their status glowing on their visor); or Icathos units in **lite** mode (no shadows from them, poses updated a few times a second, no easing). Remembered in this browser; until you press it, workers look the way the map has them (Icathos units on Icathos, the default; the classic workers elsewhere). With *reduce motion* asked for by your system, they don't bob, wave or breathe |
| F | Hang a picture from the web on a wall (scroll to size it, click to hang it) |
| Q | Put back the issue card you're carrying, or drop the basketball |
| H | These controls; in a car, honk the horn |
| T / Enter | Chat |
| G / 1–6 | Emote: hold G for the wheel (point and let go) or press 1–6 to wave, give a thumbs up, clap, dance, point or facepalm; everyone on your floor sees it |
| / | Search the chat and every terminal on your floor |
| Ctrl + K (⌘K on a Mac) | Command palette: find a worker, issue, PR, service, board, teammate or action; Enter opens it, Shift+Enter walks you there first |
| V | Join voice; in voice, hold to talk (you're muted when you let go) |
| M | Mute / unmute in voice |
| Ctrl + Space | Dictate, in a worker's terminal or a prompt box: hold it and talk, and what you said is typed in when you let go. A quick tap leaves it listening until the next tap. The **🎤** does the same |
| Tab | The ☰ menu: every window, and what shows on screen |
| Esc | Close any window and get back to looking around. In a terminal, **Hide**, **✕** and Esc only hide the terminal; the worker keeps running |
| Ctrl + [ | Send Esc to a terminal instead, to close a menu like Claude's `/skills` or interrupt Claude. **⎋ Esc** in the terminal's header does the same |

You can also click a nearby desk to interact with it, or click a worker in the Workers panel (**🤖 Workers**, top right) to open its terminal.

On a phone, use the 2D view at `/lite` instead: a terminal there has a row of keys under it (**1** **2** **3**, the arrows, Enter, Tab, Esc, Ctrl+C) and a box to send a prompt. See [Features](features.md).

## Commander view

**C** (anywhere but at a desk with a worker, where C is its changes) switches whichever map is up (the office, the castle, the space station or one of your own) to an angled top-down view, the way a strategy game looks at its map: an orthographic camera at the classic 2:1 isometric angle. **C** or **Esc** puts you back where you were, walking about as before.

| Key | In the commander view |
| --- | --- |
| W A S D / arrows, drag, the mouse at the screen's edge | Pan |
| Wheel | Zoom (toward the mouse) |
| Q / E | Turn the view a quarter, one way or the other |
| Click | Select a worker or a desk (a lavender ring marks it); the hint bar says what its keys do |
| Enter, P, R, X, B, O, L | What E, P, R, X, B, O and L do at a desk, done to the selected one from wherever you're looking |
| Space / Home | Centre on what's selected, or on you |
| [ / ] | Lower or raise the cutaway: everything higher than this over your floor (2.6 m to start; the ceiling, the roof, the floors above) is left out, so you see into the room. Raised past 12 m, nothing is cut |
| Z | Lite mode, remembered in this browser: shadows held still, one pixel per screen pixel and no easing, for slower computers |
| F | **All floors**: every floor of the building at once, each an island (see below). The wheel turned out past the farthest it zooms brings it up too |
| C / Esc | Back to walking about |

Your character stays put while you look about; N, T, H, Tab, voice and the emotes work as usual. With *reduce motion* asked for by your system, the view doesn't ease or pulse. The view is drawn without the toon outlines, which would otherwise show the ceiling it cuts away. Zoomed out (more than 40 m of the map top to bottom), the workers' name tags and the Icathos units' shadows are left out, as too small to read there; a worker waiting on you keeps its tag. Zoom in and they're back, for the workers nearest where you're looking (at most 8 tags and 6 shadows, however close the desks are packed).

### All floors

**F** in the commander view (or the wheel turned out past the farthest it zooms) shows every floor of the building at once, the way a strategy game shows its whole map: each project an island, floating in the dark, joined by dotted bridges of light.

- **Each island:** a figure for each of its workers, red for those waiting on you, cyan for those at work. Its beacon's crystal is the floor's state: red when someone is waiting on you, cyan at work, lavender with workers resting, grey when it's empty or still being cloned.
- **The labels and the floors panel** say the same in words, every number the office's own: how many workers, how many at work, how many waiting on you, for each floor and for the whole building.
- **The floor you're on** has a lavender ring round it.
- **Going to a floor:** click its island, its label or its row. The view flies down to it and you're there, standing where you were. With *reduce motion* asked for, you go straight there.
- **Back:** F, Esc or the wheel turned in goes back to the floor you're on. C leaves the commander view altogether.

### The code stack

A card at the top of the commander view (and over all floors) prints out every project: **Code stack: 3.3 ft · 99 lb · 9,900 pages**, and how much that changed today. Click it for each project's own.

- **What's counted:** every text file on each floor's main branch (origin's, as the office last fetched it), at 50 lines a printed page, 0.004 in a sheet and 5 lb a ream. Lock files, images, models, fonts, audio, video, archives, PDFs and other binaries are left out. The office counts with read-only git (no network), looks again every minute, and counts again when main has moved.
- **Today:** from the floor's count at the start of the day (the office's day), kept in the floor's `.agent-office/code-stack.json`.
- **On the Icathos map,** a stack of stone tablets stands beside the obelisk, as tall as the floor's own code printed out (six tablets a foot), with a cyan band at each whole foot and a burst of light as it passes another. Icathos lite shows the card only; with *reduce motion* there's no burst.

## In a terminal

The prompt edits the way it does in your own terminal (iTerm2's *Natural Text Editing*, or VS Code's), in Claude Code, Codex, OpenCode and a shell alike:

| Key | Action |
| --- | --- |
| Shift + Enter | A new line in an agent's prompt, without sending it (in a shell it runs the line, like Enter) |
| Ctrl + Space | Dictate: hold it and talk, and what you said is typed in at the cursor when you let go (see [Features](features.md)). **🎤 Dictate** in the terminal's header does the same |
| Ctrl + ⌫ / ⌥ + ⌫ | Delete the word before the cursor |
| ⌘ + ⌫ | Delete to the start of the line (Mac) |
| ⌘ + ⌦ | Delete to the end of the line (Mac) |
| ⌘ + ← / → | Jump to the start / end of the line (Mac) |
