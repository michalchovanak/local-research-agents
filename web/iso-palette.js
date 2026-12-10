// The office palette (isometric pixel art). Every material uses three tones (light, mid,
// shadow) plus the shared dark outline `ol`. Light comes from the top-left: tops lightest,
// south-west faces mid, south-east faces in shadow.
export const PAL = {
  // outline and deep shade (dark plum, never pure black)
  ol: '#2b1d27',
  dk: '#4a3442',
  // cream: walls, paper
  cr1: '#f7ecd6', cr2: '#e6d3b1', cr3: '#c7ab85',
  // wood: floor and furniture
  wd1: '#c99260', wd2: '#a46c3f', wd3: '#7b4c2c', wd4: '#583422',
  // light wood (shelving, riser), warm concrete floor (+ its shadow), lamp orange
  lw1: '#e2b47c', cn1: '#cbc3b5', cn2: '#c0b7a8', cn3: '#a99f90', or1: '#f0a24e',
  // walls: warm cream on the lit (right) wall, a shade deeper on the left; the lamp's soft wash
  wl1: '#f6ebd5', wl2: '#ecdec2', wa1: '#f7d9a4', wa2: '#f6e3bd',
  // the room's greens (plants, leaves) and terracotta pots: one family each
  pl1: '#a8c47c', pl2: '#7d9f55', pl3: '#58793d', pl4: '#3f5a2f',
  tc1: '#d99c74', tc2: '#bb7853', tc3: '#91573c',
  // the rug and the plant trolley: a quiet, greyed blue
  rg1: '#a3b4c2', rg2: '#7e94a8', rg3: '#617589',
  // muted blue rug / denim
  rug1: '#8ea4bb', rug2: '#6f87a2', rug3: '#526781',
  // warm greys: metal, hoodie, grey hair
  mt1: '#cbc6bf', mt2: '#9d978e', mt3: '#6f6a65',
  // warm darks for the tall office chairs, the monitors and the floor lamp (not pure black)
  bk1: '#66544c', bk2: '#4f413d', bk3: '#3b302f',
  // an olive jacket over a chair
  jk1: '#8c8a5a', jk2: '#6c6a43', jk3: '#4d4b30',
  // screen and highlight white
  scr: '#1d2836', wht: '#fffbf0',
  // skin ramp (each figure uses three consecutive steps)
  sk1: '#ffdcbd', sk2: '#eeb48c', sk3: '#c98b62', sk4: '#9a6142', sk5: '#6b3e2a',
  // character accents: light, accent, shadow
  blu1: '#a7e3ff', blu2: '#5cc8ff', blu3: '#3386b9',
  grn1: '#b4f0b8', grn2: '#7ee787', grn3: '#46a35a', grn4: '#2f7a45',
  red1: '#ffa59d', red2: '#ff7b72', red3: '#c44d48',
  amb1: '#f4d27a', amb2: '#e3b341', amb3: '#a9772a',
  pnk1: '#ffb0d8', pnk2: '#f778ba', pnk3: '#bf4d8c',
  vio1: '#d2a8ff', vio2: '#8d6bb8', vio3: '#5d457c',
};

export const RGB = {};
for (const k in PAL) {
  const h = PAL[k];
  RGB[k] = [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
}

// material ramps [top/light, south-west/mid, south-east/shadow]
export const M = {
  wood: ['wd1', 'wd2', 'wd3'],
  light: ['lw1', 'wd1', 'wd2'],
  mahog: ['wd2', 'wd3', 'wd4'],
  white: ['wht', 'cr1', 'cr2'],
  woodD: ['wd2', 'wd3', 'wd4'],
  cream: ['cr1', 'cr2', 'cr3'],
  metal: ['mt1', 'mt2', 'mt3'],
  dark: ['mt3', 'dk', 'ol'],
  black: ['bk1', 'bk2', 'bk3'],
  jacket: ['jk1', 'jk2', 'jk3'],
  rug: ['rug1', 'rug2', 'rug3'],
  rugRoom: ['rg1', 'rg2', 'rg3'],
  terra: ['tc1', 'tc2', 'tc3'],
  floor: ['cn1', 'cn2', 'cn3'],
  blu: ['blu1', 'blu2', 'blu3'],
  grn: ['grn1', 'grn2', 'grn3'],
  red: ['red1', 'red2', 'red3'],
  amb: ['amb1', 'amb2', 'amb3'],
  pnk: ['pnk1', 'pnk2', 'pnk3'],
  vio: ['vio1', 'vio2', 'vio3'],
};
