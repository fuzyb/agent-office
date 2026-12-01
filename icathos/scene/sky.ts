// The night sky behind the citadel: the mockup's radial gradient and its sixty stars, on the same 1440 x 900
// artboard with the same "slice" framing as the scene, plus a faint violet haze.

const SVG = 'http://www.w3.org/2000/svg';

/** The mockup's stars, by its own formula. */
export function stars(): { x: number; y: number; r: number; o: number }[] {
  const out = [];
  for (let k = 0; k < 60; k++) out.push({ x: (k * 233) % 1440, y: (k * 97) % 900, r: (k % 3) * 0.5 + 0.6, o: 0.2 + (k % 5) * 0.12 });
  return out;
}

export function createSky(): SVGSVGElement {
  const svg = document.createElementNS(SVG, 'svg');
  svg.setAttribute('viewBox', '0 0 1440 900');
  svg.setAttribute('preserveAspectRatio', 'xMidYMid slice');
  svg.setAttribute('aria-hidden', 'true');
  svg.classList.add('ic-sky');
  svg.innerHTML = `
    <defs>
      <radialGradient id="ic-sky" cx="50%" cy="40%" r="70%"><stop offset="0" stop-color="#1a1f3d"/><stop offset="1" stop-color="#070912"/></radialGradient>
      <radialGradient id="ic-haze" cx="50%" cy="50%" r="50%"><stop offset="0" stop-color="#a66bff" stop-opacity="0.16"/><stop offset="1" stop-color="#a66bff" stop-opacity="0"/></radialGradient>
    </defs>
    <rect width="1440" height="900" fill="url(#ic-sky)"/>
    <ellipse cx="720" cy="700" rx="520" ry="260" fill="url(#ic-haze)"/>
    ${stars()
      .map((s) => `<circle cx="${s.x}" cy="${s.y}" r="${s.r}" fill="#cfd6ff" opacity="${s.o.toFixed(2)}"/>`)
      .join('')}`;
  return svg;
}
