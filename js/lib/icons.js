/* Calibration-chart icon family. 24px grid, 1.7px stroke, square terminals. */

const SVG_NS = "http://www.w3.org/2000/svg";

export const ICON_PATHS = {
  eye: '<path d="M2.2 12S5.6 5.6 12 5.6 21.8 12 21.8 12 18.4 18.4 12 18.4 2.2 12 2.2 12Z"/><circle cx="12" cy="12" r="3.1"/>',
  target: '<circle cx="12" cy="12" r="7.4"/><circle cx="12" cy="12" r="3"/><path d="M12 2.2v3M12 18.8v3M2.2 12h3M18.8 12h3"/>',
  crosshair: '<circle cx="12" cy="12" r="8"/><path d="M12 3v4M12 17v4M3 12h4M17 12h4"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  camera: '<path d="M4 8.4A2.4 2.4 0 0 1 6.4 6h1.1l1.2-2h6.6l1.2 2h1.1A2.4 2.4 0 0 1 20 8.4v8.2a2.4 2.4 0 0 1-2.4 2.4H6.4A2.4 2.4 0 0 1 4 16.6Z"/><circle cx="12" cy="12.4" r="3.4"/>',
  video: '<rect x="3" y="6" width="12.5" height="12" rx="2.4"/><path d="m15.5 10 5-2.6v9.2l-5-2.6"/>',
  desktop: '<rect x="2.6" y="4" width="18.8" height="12.4" rx="2"/><path d="M8.5 20h7M12 16.4V20"/>',
  phone: '<rect x="6.4" y="2.4" width="11.2" height="19.2" rx="2.6"/><path d="M10.4 5.2h3.2"/><circle cx="12" cy="18.4" r="1" fill="currentColor" stroke="none"/>',
  mouse: '<rect x="7.2" y="2.6" width="9.6" height="18.8" rx="4.8"/><path d="M12 7v4"/>',
  keyboard: '<rect x="2.4" y="6" width="19.2" height="12" rx="2.2"/><path d="M6 9.6h.01M9.2 9.6h.01M12.4 9.6h.01M15.6 9.6h.01M18.8 9.6h.01M6 12.6h.01M9.2 12.6h.01M12.4 12.6h.01M15.6 12.6h.01M18.8 12.6h.01M7.5 15.6h9"/>',
  mic: '<rect x="9" y="2.6" width="6" height="11.4" rx="3"/><path d="M5.4 11.4a6.6 6.6 0 0 0 13.2 0M12 18v3.2M8.8 21.2h6.4"/>',
  volume: '<path d="M4 9.4h3.4L12 5.4v13.2L7.4 14.6H4Z"/><path d="M15.6 9.2a4 4 0 0 1 0 5.6M18.3 6.8a7.4 7.4 0 0 1 0 10.4"/>',
  speaker: '<path d="M4 9.4h3.4L12 5.4v13.2L7.4 14.6H4Z"/><path d="M15.4 9.4a3.6 3.6 0 0 1 0 5.2"/>',
  stop: '<rect x="6" y="6" width="12" height="12" rx="2.2" fill="currentColor" stroke="none"/>',
  play: '<path d="M7.4 4.8v14.4L19.2 12Z" fill="currentColor" stroke="none"/>',
  pause: '<rect x="6.4" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/><rect x="13.6" y="5" width="4" height="14" rx="1.2" fill="currentColor" stroke="none"/>',
  shield: '<path d="M12 2.8 20 6v5.6c0 4.6-3.3 8.1-8 9.6-4.7-1.5-8-5-8-9.6V6Z"/><path d="m8.6 11.8 2.3 2.3 4.6-4.6"/>',
  lock: '<rect x="4.4" y="10.6" width="15.2" height="10.4" rx="2.4"/><path d="M8.2 10.6V7.8a3.8 3.8 0 0 1 7.6 0v2.8"/>',
  unlock: '<rect x="4.4" y="10.6" width="15.2" height="10.4" rx="2.4"/><path d="M8.2 10.6V7.8a3.8 3.8 0 0 1 7.1-1.9"/>',
  bolt: '<path d="M13.2 2.4 4.8 13.4h6.1l-.7 8.2 8.6-11.4h-6.2Z"/>',
  speed: '<path d="M4.2 17.4a8.2 8.2 0 1 1 15.6 0"/><path d="M12 12.4 16.6 8"/><circle cx="12" cy="12.4" r="1.2" fill="currentColor" stroke="none"/>',
  activity: '<path d="M2.6 12h4.2l2.4-7.4 4.6 14.8 2.6-7.4h5"/>',
  clock: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5.2l3.4 2.2"/>',
  link: '<path d="M9.4 14.6 14.6 9.4"/><path d="M8.2 10.4 6.4 12.2a3.9 3.9 0 0 0 5.5 5.5l1.8-1.8"/><path d="m15.8 13.6 1.8-1.8a3.9 3.9 0 0 0-5.5-5.5l-1.8 1.8"/>',
  download: '<path d="M12 3.4v11.2M7.8 10.6 12 14.8l4.2-4.2"/><path d="M4.4 16.4v2.6a2 2 0 0 0 2 2h11.2a2 2 0 0 0 2-2v-2.6"/>',
  copy: '<rect x="8.4" y="8.4" width="12" height="12" rx="2"/><path d="M15.6 8.4V5.8a2 2 0 0 0-2-2H5.8a2 2 0 0 0-2 2v7.8a2 2 0 0 0 2 2h2.6"/>',
  refresh: '<path d="M20 11.2A8 8 0 0 0 6.4 5.8L4 8.2"/><path d="M4 3.8v4.4h4.4"/><path d="M4 12.8a8 8 0 0 0 13.6 5.4l2.4-2.4"/><path d="M20 20.2v-4.4h-4.4"/>',
  check: '<path d="m4.4 12.6 5 5 10.2-11.2"/>',
  x: '<path d="m6 6 12 12M18 6 6 18"/>',
  plus: '<path d="M12 4.4v15.2M4.4 12h15.2"/>',
  minus: '<path d="M4.4 12h15.2"/>',
  arrowRight: '<path d="M4.6 12h14.8M13.6 6.2 19.4 12l-5.8 5.8"/>',
  arrowDown: '<path d="M12 4.4v15.2M6.2 13.6 12 19.4l5.8-5.8"/>',
  arrowUp: '<path d="M12 19.6V4.4M6.2 10.4 12 4.6l5.8 5.8"/>',
  arrowLeft: '<path d="M19.4 12H4.6M10.4 6.2 4.6 12l5.8 5.8"/>',
  chevronDown: '<path d="m5.6 8.8 6.4 6.4 6.4-6.4"/>',
  chevronRight: '<path d="m8.8 5.6 6.4 6.4-6.4 6.4"/>',
  star: '<path d="m12 3.4 2.7 5.5 6 .9-4.4 4.3 1 6-5.3-2.8-5.3 2.8 1-6L3.3 9.8l6-.9Z"/>',
  search: '<circle cx="10.8" cy="10.8" r="6.8"/><path d="m15.8 15.8 5 5"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v5.4"/><circle cx="12" cy="7.9" r="1" fill="currentColor" stroke="none"/>',
  warn: '<path d="M12 3.4 21.2 20H2.8Z"/><path d="M12 9.2v4.8"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/>',
  danger: '<circle cx="12" cy="12" r="9"/><path d="M12 7.4v5.6"/><circle cx="12" cy="16.6" r="1" fill="currentColor" stroke="none"/>',
  sun: '<circle cx="12" cy="12" r="4.2"/><path d="M12 2.4v2.4M12 19.2v2.4M2.4 12h2.4M19.2 12h2.4M5.2 5.2l1.7 1.7M17.1 17.1l1.7 1.7M18.8 5.2l-1.7 1.7M6.9 17.1l-1.7 1.7"/>',
  moon: '<path d="M20.6 13.8A8.7 8.7 0 1 1 10.2 3.4a7 7 0 0 0 10.4 10.4Z"/>',
  globe: '<circle cx="12" cy="12" r="9"/><path d="M3.2 12h17.6M12 3.1c2.4 2.3 3.7 5.5 3.7 8.9s-1.3 6.6-3.7 8.9c-2.4-2.3-3.7-5.5-3.7-8.9S9.6 5.4 12 3.1Z"/>',
  menu: '<path d="M3.6 6.8h16.8M3.6 12h16.8M3.6 17.2h16.8"/>',
  hand: '<path d="M8.2 11.2V5.6a1.8 1.8 0 0 1 3.6 0v5.2"/><path d="M11.8 10.6V4.6a1.8 1.8 0 0 1 3.6 0v6"/><path d="M15.4 10.8V6.4a1.8 1.8 0 0 1 3.6 0v7.4a7.4 7.4 0 0 1-7.4 7.4h-.8a6.8 6.8 0 0 1-5.2-2.4l-2.2-2.8a1.9 1.9 0 0 1 2.9-2.4l2.2 2.1"/>',
  heart: '<path d="M20.2 8.6c0 5-8.2 10.4-8.2 10.4S3.8 13.6 3.8 8.6A4.6 4.6 0 0 1 12 5.4a4.6 4.6 0 0 1 8.2 3.2Z"/>',
  cpu: '<rect x="6.4" y="6.4" width="11.2" height="11.2" rx="2"/><rect x="9.4" y="9.4" width="5.2" height="5.2" rx="1"/><path d="M9 2.8v3.6M15 2.8v3.6M9 17.6v3.6M15 17.6v3.6M2.8 9h3.6M2.8 15h3.6M17.6 9h3.6M17.6 15h3.6"/>',
  cloudOff: '<path d="M4.4 8.2A5.2 5.2 0 0 0 5 18.4h10.2M8.4 5.6A5.4 5.4 0 0 1 18.6 10a4 4 0 0 1 1.6 1.4"/><path d="m3 3 18 18"/>',
  wifiOff: '<path d="m3 4.4 17.6 17.6M8.6 13.4a4.8 4.8 0 0 1 4.4-1.1M5.2 10a10.4 10.4 0 0 1 3.2-1.8M2 6.8a15.2 15.2 0 0 1 4.3-2.4M18.8 10a10.4 10.4 0 0 0-2.9-1.7M15.4 15.2l.1.1"/><circle cx="12" cy="18.4" r="1" fill="currentColor" stroke="none"/>',
  undo: '<path d="M8.4 5.6 3.8 10l4.6 4.4"/><path d="M4.2 10h9a6.4 6.4 0 0 1 0 12.8H9.8"/>',
  trash: '<path d="M4.6 6.8h14.8M9.4 3.8h5.2M6.6 6.8l.9 13.4h9l.9-13.4M10.2 10.4v6.4M13.8 10.4v6.4"/>',
  volume2: '<path d="M4 9.4h3.4L12 5.4v13.2L7.4 14.6H4Z"/><path d="M15.6 9.2a4 4 0 0 1 0 5.6M18.3 6.8a7.4 7.4 0 0 1 0 10.4"/>',
  fastForward: '<path d="M4 5.2v13.6L12 12ZM12 5.2v13.6L20 12Z"/>',
  sparkles: '<path d="m12 3 1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8Z"/><path d="M18.6 15.4 19.4 18l2.6.8-2.6.8-.8 2.6-.8-2.6-2.6-.8 2.6-.8Z"/>',
  pin: '<path d="M12 21s6.4-6 6.4-11A6.4 6.4 0 0 0 5.6 10c0 5 6.4 11 6.4 11Z"/><circle cx="12" cy="10" r="2.4"/>',
  expand: '<path d="M8.6 3.6H3.6v5M15.4 3.6h5v5M8.6 20.4H3.6v-5M15.4 20.4h5v-5"/>',
  power: '<path d="M12 3.4v8"/><path d="M6.8 6.6a7.4 7.4 0 1 0 10.4 0"/>',
  rotate: '<path d="M20 11.2A8 8 0 0 0 6.4 5.8L4 8.2"/><path d="M4 3.8v4.4h4.4"/><path d="M4 12.8a8 8 0 0 0 13.6 5.4l2.4-2.4"/><path d="M20 20.2v-4.4h-4.4"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M19.2 14.4a7.8 7.8 0 0 0 0-4.8l2-1.6-2-3.4-2.4 1a7.8 7.8 0 0 0-4.2-2.4L12.2 1h-4l-.4 2.2A7.8 7.8 0 0 0 3.6 5.6l-2.4-1-2 3.4 2 1.6a7.8 7.8 0 0 0 0 4.8l-2 1.6 2 3.4 2.4-1a7.8 7.8 0 0 0 4.2 2.4l.4 2.2h4l.4-2.2a7.8 7.8 0 0 0 4.2-2.4l2.4 1 2-3.4Z" transform="translate(1.6 0) scale(.88)"/>',
  external: '<path d="M14.4 4h5.6v5.6M20 4l-8.8 8.8"/><path d="M18.4 13.2v5.2a2 2 0 0 1-2 2H4.8a2 2 0 0 1-2-2V6.8a2 2 0 0 1 2-2h5.2"/>',
  dwell: '<circle cx="12" cy="12" r="8.2"/><path d="M12 3.8a8.2 8.2 0 0 1 7.1 4.1"/><circle cx="12" cy="12" r="2.2" fill="currentColor" stroke="none"/>',
  gaze: '<path d="M2.6 12S5.8 6.2 12 6.2 21.4 12 21.4 12 18.2 17.8 12 17.8 2.6 12 2.6 12Z"/><circle cx="12" cy="12" r="2.6"/><path d="M12 2.8v2M12 19.2v2"/>',
  calibration: '<circle cx="12" cy="12" r="7.6"/><path d="M12 2.6v3M12 18.4v3M2.6 12h3M18.4 12h3"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  bridge: '<rect x="2.8" y="8.6" width="7.4" height="6.8" rx="1.4"/><rect x="13.8" y="8.6" width="7.4" height="6.8" rx="1.4"/><path d="M10.2 12h3.6"/>',
  confidence: '<path d="M4 19.2h16"/><path d="M6.4 19.2v-5.4M12 19.2V8.4M17.6 19.2v-8.8"/>',
  suggestion: '<path d="m12 3.4 1.7 4.9 4.9 1.7-4.9 1.7L12 16.6l-1.7-4.9-4.9-1.7 4.9-1.7Z"/><path d="M17.8 15.8l.8 2.4 2.4.8-2.4.8-.8 2.4-.8-2.4-2.4-.8 2.4-.8Z"/>',
  guide: '<circle cx="12" cy="12" r="9"/><path d="m15.6 8.4-2.2 5-5 2.2 2.2-5Z"/>',
  command: '<path d="M9 9V6.8A2.8 2.8 0 1 0 6.2 9H9Zm0 0v6m0-6h6m-6 6v2.2A2.8 2.8 0 1 1 6.2 15H9Zm6-6h2.2A2.8 2.8 0 1 0 15 6.2V9Zm0 6v2.2A2.8 2.8 0 1 0 17.8 15H15Zm0-6v6"/>',
};

export function icon(name, size = 20, strokeWidth = 1.7) {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", size);
  svg.setAttribute("height", size);
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", strokeWidth);
  svg.setAttribute("stroke-linecap", "square");
  svg.setAttribute("stroke-linejoin", "miter");
  svg.setAttribute("aria-hidden", "true");
  svg.setAttribute("focusable", "false");
  svg.setAttribute("data-icon", name);
  svg.innerHTML = ICON_PATHS[name] || ICON_PATHS.info;
  return svg;
}