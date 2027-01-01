// The two promotional tiles share the extension logo and a responsive, text-free illustration.
export function artwork(width, height, logo) {
  const wide = width / height > 2;
  const outer = wide ? 350 : 220;
  const spread = wide ? 183 : 130;
  const arc = wide ? 143 : 101;
  return `<!doctype html><meta charset="utf-8">
  <style>body{margin:0;background:#020d36}svg{display:block}</style>
  <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"
    viewBox="-${outer} -140 ${outer*2} 280">
    <defs>
      <radialGradient id="sky" cx=".32" cy=".17" r=".88">
        <stop stop-color="#087e90"/><stop offset=".46" stop-color="#044775"/><stop offset="1" stop-color="#030e3d"/>
      </radialGradient>
      <radialGradient id="aura">
        <stop stop-color="#4eeeeb" stop-opacity=".68"/><stop offset="1" stop-color="#22cfeb" stop-opacity="0"/>
      </radialGradient>
      <linearGradient id="page" x2=".5" y2="1">
        <stop stop-color="#fffdf9"/><stop offset=".55" stop-color="#f9f9f4"/><stop offset="1" stop-color="#b5e6e9"/>
      </linearGradient>
      <linearGradient id="bar" x2=".9" y2=".5">
        <stop stop-color="#a6fff2"/><stop offset="1" stop-color="#42ddcd"/>
      </linearGradient>
      <linearGradient id="fold" x2=".26" y2="1">
        <stop stop-color="#003559"/><stop offset=".31" stop-color="#009583"/>
        <stop offset=".67" stop-color="#35f1c9"/><stop offset="1" stop-color="#00d6bf"/>
      </linearGradient>
      <linearGradient id="silk" x2=".86" y2=".5">
        <stop stop-color="#fffbf7"/><stop offset=".5" stop-color="#c9fff4"/><stop offset="1" stop-color="#59ffd4"/>
      </linearGradient>
      <linearGradient id="route" x2="1" y2=".15">
        <stop stop-color="#16eff2" stop-opacity=".62"/><stop offset=".55" stop-color="#63ffdc"/>
        <stop offset="1" stop-color="#fffaf4"/>
      </linearGradient>
      <filter id="lift" x="-.5" y="-.5" width="2" height="2">
        <feGaussianBlur stdDeviation="8"/>
      </filter>
      <pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse">
        <circle cx="8" cy="8" r=".75" fill="#85ffef" opacity=".11"/>
      </pattern>
      <g id="window">
        <rect x="-49" y="-33" width="98" height="72" rx="11" fill="#419eb0"/>
        <rect x="-49" y="-36" width="98" height="72" rx="11" fill="url(#page)"/>
        <path d="M-49 -20v-5q0 -11 11 -11h76q11 0 11 11v5" fill="url(#bar)"/>
        <g fill="#066079">
          <circle cx="-39" cy="-28" r="2.3"/><circle cx="-31" cy="-28" r="2.3"/><circle cx="-23" cy="-28" r="2.3"/>
        </g>
        <path d="M-35 -4h30M-35 7h23M-35 18h33" stroke="#74b3c3" stroke-width="5" stroke-linecap="round"/>
        <path d="M6 -34q0 -5 5 -5h21q5 0 5 5v49l-15.5 -9 -15.5 9z" fill="#024566" opacity=".18" transform="translate(1 3)"/>
        <path d="M6 -34q0 -5 5 -5h21q5 0 5 5v49l-15.5 -9 -15.5 9z" fill="url(#fold)"/>
        <path d="M6 -34q0 -5 5 -5h21q5 0 5 5v12C31 -31 16 -20 6 -18Z" fill="url(#silk)"/>
      </g>
      <g id="sync" stroke-width="4" stroke-linecap="round" fill="none" stroke-linejoin="round">
        <path d="M-${arc} -64C-${arc*.62} -115 ${arc*.62} -115 ${arc} -64" stroke="url(#route)"/>
        <path d="M-17 -1l17 1 -3 -17" transform="translate(${arc} -64)" stroke="#fffaf4"/>
      </g>
      <path id="glint" d="M0 -9Q0 0 8 0Q0 0 0 9Q0 0 -8 0Q0 0 0 -9" fill="#93ffeb"/>
    </defs>
    <rect x="-${outer}" y="-140" width="100%" height="100%" fill="url(#sky)"/>
    <rect x="-${outer}" y="-140" width="100%" height="100%" fill="url(#grid)"/>
    <g fill="none" stroke="#57efee" opacity=".17">
      <ellipse rx="${outer*.9}" ry="131" transform="rotate(-19)"/>
      <ellipse rx="${outer*.96}" ry="138" transform="rotate(-19)"/>
    </g>
    <circle r="132" fill="url(#aura)"/>
    <use href="#sync"/><use href="#sync" transform="rotate(180)"/>
    <g filter="url(#lift)" fill="#030527" opacity=".53" transform="translate(0 11)">
      <rect x="-49" y="-36" width="98" height="72" rx="11" transform="translate(-${spread} 0) rotate(-12)"/>
      <rect x="-49" y="-36" width="98" height="72" rx="11" transform="translate(${spread} 0) rotate(12)"/>
      <rect x="-61" y="-61" width="122" height="122" rx="28"/>
    </g>
    <use href="#window" transform="translate(-${spread} 0) rotate(-12)"/>
    <use href="#window" transform="translate(${spread} 0) rotate(12)"/>
    <image href="data:image/png;base64,${logo}" x="-64" y="-64" width="128" height="128"/>
    <use href="#glint" x="-${spread+41}" y="-81"/>
    <use href="#glint" x="${spread+35}" y="86"/>
    <use href="#glint" transform="translate(-${spread+12} 76) scale(.58)"/>
    <use href="#glint" transform="translate(${spread+56} -52) scale(.6)"/>
  </svg>`;
}
