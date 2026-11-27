# MoonTrack

Apuntás el celular al cielo desde el balcón y la app dibuja sobre la cámara por dónde va a pasar la luna, con la hora en cada punto.

- Página estática: `index.html`, `app.js`, `astro.js`. No necesita servidor ni build.
- Usa cámara trasera, ubicación (GPS) y brújula (`deviceorientationabsolute`, Android/Chrome). Necesita HTTPS.
- Sin brújula: modo manual, se arrastra el cielo con el dedo.
- Cálculo de la luna: fórmulas de Meeus de baja precisión. Comparado con PyEphem: error < 0,5° (el tamaño de la luna).
- Ajustes: corrección de brújula (a mano o tocando la luna real) y zoom de la cámara. Se guardan en el celular.
- Se instala como app (botón "Instalar"): `manifest.webmanifest`, `sw.js` (funciona sin señal) e `icons/`. En navegadores sin instalación directa (Edge, Samsung, Firefox) muestra los pasos y un botón para abrir en Chrome.
