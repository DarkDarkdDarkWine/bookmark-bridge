// A landscape illustration at two aspect ratios. No external assets, text or remote fonts.
export function artwork(width, height) {
  const wide = width / height > 2;
  const outer = wide ? 350 : 220;
  const spread = wide ? 183 : 116;
  const arc = wide ? 122 : 95;
  return `<!doctype html><meta charset="utf-8">
  <style>body{margin:0;background:#064b43}svg{display:block}</style>
  <svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"
    viewBox="-${outer} -140 ${outer*2} 280">
    <defs>
      <radialGradient id="sky" cx=".47" cy=".24" r=".84">
        <stop stop-color="#0ba57e"/><stop offset=".55" stop-color="#057963"/><stop offset="1" stop-color="#074942"/>
      </radialGradient>
      <linearGradient id="page" x2=".4" y2="1">
        <stop stop-color="#feffef"/><stop offset="1" stop-color="#b9e9cf"/>
      </linearGradient>
      <linearGradient id="green" x1=".1" y1="0" x2=".6" y2="1">
        <stop stop-color="#1e9c76"/><stop offset=".65" stop-color="#126e5b"/><stop offset="1" stop-color="#0b594c"/>
      </linearGradient>
      <linearGradient id="ribbon" x2=".5" y2="1">
        <stop stop-color="#ffdc7e"/><stop offset="1" stop-color="#f8a535"/>
      </linearGradient>
      <filter id="lift" x="-.5" y="-.5" width="2" height="2">
        <feGaussianBlur stdDeviation="8"/>
      </filter>
      <pattern id="grid" width="16" height="16" patternUnits="userSpaceOnUse">
        <circle cx="8" cy="8" r=".8" fill="#a6ffce" opacity=".15"/>
      </pattern>
      <g id="window">
        <rect x="-49" y="-33" width="98" height="72" rx="11" fill="#5cb19d"/>
        <rect x="-49" y="-36" width="98" height="72" rx="11" fill="url(#page)"/>
        <path d="M-49 -20v-5q0 -11 11 -11h76q11 0 11 11v5" fill="#90dbb9"/>
        <g fill="#19785f">
          <circle cx="-39" cy="-28" r="2.3"/><circle cx="-31" cy="-28" r="2.3"/><circle cx="-23" cy="-28" r="2.3"/>
        </g>
        <path d="M-35 -4h30M-35 7h23M-35 18h33" stroke="#74bfa4" stroke-width="5" stroke-linecap="round"/>
        <path d="M6 -34q0 -5 5 -5h21q5 0 5 5v49l-15.5 -9 -15.5 9z" fill="#886624" opacity=".18" transform="translate(1 3)"/>
        <path d="M6 -34q0 -5 5 -5h21q5 0 5 5v49l-15.5 -9 -15.5 9z" fill="url(#ribbon)"/>
        <path d="M6 -34q0 -5 5 -5h21q5 0 5 5" fill="#fff1ae"/>
      </g>
      <g id="sync" stroke="#b3f6cf" stroke-width="4" stroke-linecap="round" fill="none" stroke-linejoin="round">
        <path d="M-${arc} -67C-${arc*.62} -108 ${arc*.62} -108 ${arc} -67"/>
        <path d="M-17 -1l17 1 -3 -17" transform="translate(${arc} -67)"/>
      </g>
      <path id="glint" d="M0 -9Q0 0 8 0Q0 0 0 9Q0 0 -8 0Q0 0 0 -9" fill="#fff1ad"/>
    </defs>
    <rect x="-${outer}" y="-140" width="100%" height="100%" fill="url(#sky)"/>
    <rect x="-${outer}" y="-140" width="100%" height="100%" fill="url(#grid)"/>
    <g fill="none" stroke="#99ffcc" opacity=".16">
      <ellipse rx="${outer*.9}" ry="131" transform="rotate(-19)"/>
      <ellipse rx="${outer*.96}" ry="138" transform="rotate(-19)"/>
    </g>
    <use href="#sync"/><use href="#sync" transform="rotate(180)"/>
    <g filter="url(#lift)" fill="#00352e" opacity=".5" transform="translate(0 11)">
      <rect x="-49" y="-36" width="98" height="72" rx="11" transform="translate(-${spread} 0) rotate(-12)"/>
      <rect x="-49" y="-36" width="98" height="72" rx="11" transform="translate(${spread} 0) rotate(12)"/>
      <rect x="-57" y="-57" width="114" height="114" rx="32"/>
    </g>
    <use href="#window" transform="translate(-${spread} 0) rotate(-12)"/>
    <use href="#window" transform="translate(${spread} 0) rotate(12)"/>
    <!-- The same 32-unit bookmark and bridge silhouette as the extension icon. -->
    <g transform="scale(3.55) translate(-16 -16)">
      <rect y="1" width="32" height="32" rx="9" fill="#084937"/>
      <rect width="32" height="32" rx="9" fill="url(#green)" stroke="#78dfb1" stroke-width=".6"/>
      <path d="M9 22V7h14v15l-7-4z" fill="#f4ffee"/>
      <path d="M5 25q11-13 22 0" fill="none" stroke="#95e2bb" stroke-width="2.5" stroke-linecap="round"/>
    </g>
    <use href="#glint" x="-${spread+41}" y="-81"/>
    <use href="#glint" x="${spread+35}" y="86"/>
    <use href="#glint" transform="translate(-${spread+12} 76) scale(.58)"/>
    <use href="#glint" transform="translate(${spread+56} -52) scale(.6)"/>
  </svg>`;
}
