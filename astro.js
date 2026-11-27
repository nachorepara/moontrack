/* MoonTrack — posición de la Luna y el Sol.
 * Fórmulas de baja precisión (Meeus, "Astronomical Algorithms", términos principales).
 * Error típico: menos de 0,5° en posición, ±2 min en salida/puesta. Sobra para mirar por el balcón.
 * Azimut en grados desde el Norte, sentido horario (N=0, E=90, S=180, O=270).
 */
(function (root) {
  const rad = Math.PI / 180;
  const dayMs = 86400000;
  const J1970 = 2440588;
  const J2000 = 2451545;
  const obliquity = rad * 23.4397;

  const toDays = (date) => date.valueOf() / dayMs - 0.5 + J1970 - J2000;

  function rightAscension(l, b) {
    return Math.atan2(Math.sin(l) * Math.cos(obliquity) - Math.tan(b) * Math.sin(obliquity), Math.cos(l));
  }
  function declination(l, b) {
    return Math.asin(Math.sin(b) * Math.cos(obliquity) + Math.cos(b) * Math.sin(obliquity) * Math.sin(l));
  }
  function siderealTime(d, lw) {
    return rad * (280.16 + 360.9856235 * d) - lw;
  }

  function sunCoords(d) {
    const M = rad * (357.5291 + 0.98560028 * d);
    const C = rad * (1.9148 * Math.sin(M) + 0.02 * Math.sin(2 * M) + 0.0003 * Math.sin(3 * M));
    const L = M + C + rad * 102.9372 + Math.PI;
    return { ra: rightAscension(L, 0), dec: declination(L, 0), dist: 149598000 };
  }

  function moonCoords(d) {
    const L = rad * (218.316 + 13.176396 * d); // longitud media
    const M = rad * (134.963 + 13.064993 * d); // anomalía media de la Luna
    const F = rad * (93.272 + 13.22935 * d); // argumento de latitud
    const D = rad * (297.850 + 12.190749 * d); // elongación media
    const Ms = rad * (357.529 + 0.98560028 * d); // anomalía media del Sol

    const l =
      L +
      rad *
        (6.289 * Math.sin(M) +
          1.274 * Math.sin(2 * D - M) +
          0.658 * Math.sin(2 * D) +
          0.214 * Math.sin(2 * M) -
          0.186 * Math.sin(Ms) -
          0.114 * Math.sin(2 * F));
    const b =
      rad *
      (5.128 * Math.sin(F) +
        0.28 * Math.sin(M + F) +
        0.277 * Math.sin(M - F) +
        0.173 * Math.sin(2 * D - F));
    const dist = 385001 - 20905 * Math.cos(M) - 3699 * Math.cos(2 * D - M) - 2956 * Math.cos(2 * D);
    return { ra: rightAscension(l, b), dec: declination(l, b), dist };
  }

  function toHorizontal(date, lat, lng, c) {
    const lw = rad * -lng;
    const phi = rad * lat;
    const H = siderealTime(toDays(date), lw) - c.ra;
    const h = Math.asin(Math.sin(phi) * Math.sin(c.dec) + Math.cos(phi) * Math.cos(c.dec) * Math.cos(H));
    const azSouth = Math.atan2(Math.sin(H), Math.cos(H) * Math.sin(phi) - Math.tan(c.dec) * Math.cos(phi));
    return { h, az: (((azSouth / rad + 180) % 360) + 360) % 360 };
  }

  function refraction(h) {
    if (h < 0) h = 0;
    return 0.0002967 / Math.tan(h + 0.00312536 / (h + 0.08901179));
  }

  /** Luna vista desde la ubicación (con paralaje y refracción). */
  function moonPosition(date, lat, lng) {
    const c = moonCoords(toDays(date));
    let { h, az } = toHorizontal(date, lat, lng, c);
    h -= Math.asin((6378.14 / c.dist) * Math.cos(h)); // paralaje: la Luna está cerca
    h += refraction(h);
    return { alt: h / rad, az, dist: c.dist };
  }

  function sunPosition(date, lat, lng) {
    const c = sunCoords(toDays(date));
    let { h, az } = toHorizontal(date, lat, lng, c);
    h += refraction(h);
    return { alt: h / rad, az };
  }

  /** fraction: 0 nueva … 1 llena. phase: 0 nueva, .25 cuarto creciente, .5 llena, .75 cuarto menguante. */
  function moonIllumination(date) {
    const d = toDays(date);
    const s = sunCoords(d);
    const m = moonCoords(d);
    const phi = Math.acos(
      Math.sin(s.dec) * Math.sin(m.dec) + Math.cos(s.dec) * Math.cos(m.dec) * Math.cos(s.ra - m.ra)
    );
    const inc = Math.atan2(s.dist * Math.sin(phi), m.dist - s.dist * Math.cos(phi));
    const angle = Math.atan2(
      Math.cos(s.dec) * Math.sin(s.ra - m.ra),
      Math.sin(s.dec) * Math.cos(m.dec) - Math.cos(s.dec) * Math.sin(m.dec) * Math.cos(s.ra - m.ra)
    );
    return {
      fraction: (1 + Math.cos(inc)) / 2,
      phase: 0.5 + (0.5 * inc * (angle < 0 ? -1 : 1)) / Math.PI,
    };
  }

  function phaseName(phase) {
    const p = ((phase % 1) + 1) % 1;
    if (p < 0.03 || p > 0.97) return "Luna nueva";
    if (p < 0.22) return "Creciente";
    if (p < 0.28) return "Cuarto creciente";
    if (p < 0.47) return "Gibosa creciente";
    if (p < 0.53) return "Luna llena";
    if (p < 0.72) return "Gibosa menguante";
    if (p < 0.78) return "Cuarto menguante";
    return "Menguante";
  }

  const DIRS = ["N", "NNE", "NE", "ENE", "E", "ESE", "SE", "SSE", "S", "SSO", "SO", "OSO", "O", "ONO", "NO", "NNO"];
  const DIR_NAMES = {
    N: "Norte", NE: "Noreste", E: "Este", SE: "Sudeste", S: "Sur", SO: "Sudoeste", O: "Oeste", NO: "Noroeste",
  };
  function compassPoint(az) {
    return DIRS[Math.round((((az % 360) + 360) % 360) / 22.5) % 16];
  }

  root.Astro = { moonPosition, sunPosition, moonIllumination, phaseName, compassPoint, DIR_NAMES };
  if (typeof module !== "undefined") module.exports = root.Astro;
})(typeof window !== "undefined" ? window : globalThis);
