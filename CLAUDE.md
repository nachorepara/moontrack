# MoonTrack — contexto para Claude

- App web estática (sin build): `index.html`, `app.js`, `astro.js`. Se publica en Vercel desde `main`.
- Usuarios: Nacho y amigos, **todos con Android** (Chrome). Brújula vía `deviceorientationabsolute`.
- Nacho **no programa**: Claude hace el código y los deploys. Explicar en criollo.
- **Nunca** pedirle que toque configuraciones técnicas en dashboards (Vercel, GitHub, etc.). Arreglar todo por código (`vercel.json`).
- Probar con Playwright (Pixel 7, cámara falsa `--use-fake-device-for-media-stream`, eventos `deviceorientationabsolute` sintéticos) antes de pushear.
- Ideas para v2: marcar los bordes del balcón (paredes, edificio de enfrente) y avisar "la luna pasa por tu balcón de 23:40 a 02:10".
