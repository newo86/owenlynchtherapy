# Earth's history in 3D

A mobile-first 3D timeline of Earth's history. Plain HTML, CSS and ES modules. No framework, no build step to deploy. See DESIGN.md for the design.

## Run it locally

The page loads `data/timeline.json`, so it needs a web server (opening index.html from disk will not work):

    python3 -m http.server 8000

Then open http://localhost:8000.

## Publish on GitHub Pages

1. Put the contents of this folder at the root of a repository (or in `/docs`).
2. In the repository, open Settings, then Pages. Choose "Deploy from a branch", pick the branch and the root (or `/docs`) folder, and save.
3. After a minute the site is live at `https://<user>.github.io/<repo>/`.

All paths are relative, so the sub-path works. `.nojekyll` stops Pages from processing the files.

## Add an event

Open `data/timeline.json` and add an object to `events`, oldest first:

    {
      "id": "short-unique-id",
      "title": "Short title",
      "yearsAgo": 540000000,
      "endYearsAgo": null,
      "dateLabel": "540 million years ago",
      "caption": "Two or three plain sentences, under 45 words.",
      "earthState": "shallow-seas",
      "approximate": false
    }

`earthState` is one of: molten, ocean, rust, ice, shallow-seas, green, modern, lit. Use `endYearsAgo` only for spans. The scale, thread, beads, 2D list and progress rail all update from the file.

## Three.js

`vendor/three.custom.min.js` is a one-off tree-shaken build of three.js r188 (npm `three@0.188.0`, MIT licence in `vendor/LICENSE-three.txt`). That release no longer ships a pre-minified build, so it was made with esbuild from a file containing only the classes this app imports:

    export { WebGLRenderer, Scene, PerspectiveCamera, Mesh, SphereGeometry, ShaderMaterial, Color, Vector3, BufferGeometry, Float32BufferAttribute, Points, AdditiveBlending, BackSide } from 'three';

    npx esbuild entry.js --bundle --minify --format=esm --legal-comments=none --outfile=three.custom.min.js

If you import another three.js class, rebuild it the same way.

## Simple view

The "Simple view" button switches to a plain 2D timeline and remembers the choice in localStorage. The 2D timeline also appears automatically if WebGL is not available or the graphics context is lost.
