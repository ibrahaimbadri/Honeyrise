export type BuiltInContentModeId = 'nature-essays' | 'historical-vignettes' | 'cognitive-shuffle';
export type ContentModeId = BuiltInContentModeId | 'custom-book';

export interface EInkDocument {
  id: ContentModeId;
  modeLabel: string;
  title: string;
  subtitle: string;
  authorNote: string;
  pages: string[][];
}

export const EINK_LIBRARY: Record<BuiltInContentModeId, EInkDocument> = {
  'nature-essays': {
    id: 'nature-essays',
    modeLabel: 'Mode A: Plotless Nature Essays',
    title: 'Rain on the North Sea Marshes',
    subtitle: 'Observations of tide, silt, and winter reedbeds along the Norfolk coast',
    authorNote: 'Low-Dopamine Edition · Zero Narrative Arc',
    pages: [
      [
        'At four in the afternoon the light above the saltings does not fall so much as thicken. From the old sea-bank north of Burnham Overy, the horizon is a single pencil stroke of wet slate drawn between two quieter grays: the slow swell of the Wash below, and a low ceiling of maritime stratus drifting inland at the pace of a grazing herd.',
        'When the first rain reaches the cordgrass, it makes no sharp sound. Each drop is caught by the fine vertical ribs of Spartina stems and guided downward into the peat silt without a splash. Only in the winding tidal creeks—where the ebb has left shallow mirrors of brackish water—does the surface dimple in thousands of overlapping rings that vanish before they touch the mudbanks.',
      ],
      [
        'Along the lee of the shingle ridge, sea-lavender holds the last muted taupe of autumn inside its papery calyxes. A knot of curlews stands thirty paces out on the glistening mudflat, bills tucked beneath scapular feathers mottled like wet flint. They do not startle at the wind; they simply pivot half a degree into the drizzle so the rain runs cleanly down the grain of their plumage.',
        'Half a mile seaward, the tide turns without announcement. First the floating bladderwrack ceases its outward drift; then, thread by slow thread, the narrow runnels begin to fill from the bottom up, lifting dry oak leaves and hollow reed-stems on a dark, soundless cushion of cold water.',
      ],
      [
        'By dusk the boundary between marsh and sky has softened into a uniform sepia stillness. The rain settles into that steady coastal mist that fishermen call sea-roke—neither falling nor rising, simply suspended in the cool air above the samphire flats while the distant bell-buoy off Scolt Head measures the long, unhurried interval between one swell and the next.',
        'Nothing hurries in an estuary in November. The silt settles grain by microscopic grain; the salt-marsh turf drinks the tide and releases it again; and the long dark hours pass over the reedbeds in unbroken quiet.',
      ],
    ],
  },
  'historical-vignettes': {
    id: 'historical-vignettes',
    modeLabel: 'Mode B: Gentle Historical Vignettes',
    title: 'The Craft of 18th-Century Clockmaking',
    subtitle: 'Bench notes on brass wheel-cutting, oil-sink turning, and pendulum poise',
    authorNote: 'Archival Horology Series · Quiet Workshop Prose',
    pages: [
      [
        'In a north-facing Clerkenwell garret in the autumn of 1764, the bench is always placed directly beneath the tall casement window so the pale, shadowless light of an overcast London sky falls evenly across the brass vise. No candle is lit before dusk if fine pivot-polishing remains to be done; tallow flame wavers too much for the eye to judge a tenth of a line.',
        'A journeyman begins his morning by warming a cast plate of yellow Bristol brass over charcoal and hammering it cold upon a polished anvil. This planishing closes the grain of the metal, making it dense and springy so that when the teeth of the great wheel are later divided and filed, they will wear smoothly for eighty years without burring.',
      ],
      [
        'Each arbor is turned between dead-centers on a small hand-bow lathe. With his left hand drawing the whalebone bow back and forth in a steady, hypnotic rhythm, the clockmaker rests a narrow graver of tempered Sheffield steel on the T-rest, paring away hair-thin curls of steel until the pivot shines like dark pewter.',
        'To burnish the pivot to its final mirror surface, no abrasive stone is permitted. Instead, a flat slip of cast iron charged with a single drop of olive oil and fine red crocus powder is drawn across the spinning journal until the metal offers no friction to the thumbnail.',
      ],
      [
        'At the close of day, the movement is assembled in its tall oak case for trial. The heavy brass bob of the seconds pendulum—hung from a thin ribbon of blued spring steel—is set swinging through an arc of barely three degrees. Tick answers beat in calm, even measure: sixty swings to the minute, three thousand six hundred to the hour, while the workshop cools and the shavings of brass rest undisturbed upon the apron.',
      ],
    ],
  },
  'cognitive-shuffle': {
    id: 'cognitive-shuffle',
    modeLabel: 'Mode C: Cognitive Shuffle Stream',
    title: 'Serial Diverse Imagining (SDI)',
    subtitle: 'Unrelated, non-narrative sensory anchors every 8 seconds to occupy working memory',
    authorNote: 'Luc Beaudoin Protocol · Melatonin-Safe Visual Cueing',
    pages: [
      [
        'Gently picture each calm object or texture in your mind’s eye for a few breaths until the next word softly replaces it. Because these images share no logical storyline, your prefrontal cortex ceases analytical planning and permits natural sleep-onset theta spindles.',
      ],
    ],
  },
};

export interface ShuffleAnchor {
  word: string;
  phonetic: string;
  sensoryCue: string;
  category: string;
}

export const COGNITIVE_SHUFFLE_ANCHORS: ShuffleAnchor[] = [
  {
    word: 'Driftwood',
    phonetic: 'd r i f t · w u d',
    sensoryCue: 'Sun-bleached cedar resting on cool damp sand at dusk',
    category: 'Tactile Timber',
  },
  {
    word: 'Woolen Mitten',
    phonetic: 'w u l · e n   m i t · e n',
    sensoryCue: 'Thick unbleached sheep yarn warmed beside a stone hearth',
    category: 'Soft Textile',
  },
  {
    word: 'Mossy Cobble',
    phonetic: 'm o s · i   k o b · e l',
    sensoryCue: 'Velvet green cushion damp with quiet autumn mist',
    category: 'Forest Floor',
  },
  {
    word: 'Teacup Rim',
    phonetic: 't e · k u p   r i m',
    sensoryCue: 'Glazed stoneware cooling slowly on an oak table',
    category: 'Ceramic Stillness',
  },
  {
    word: 'Pinecone Scale',
    phonetic: 'p a i n · k o u n',
    sensoryCue: 'Dry woody spiral folded tightly against night air',
    category: 'Botanical Form',
  },
  {
    word: 'Rowboat Oar',
    phonetic: 'r o u · b o u t   o r',
    sensoryCue: 'Smooth varnished ash resting across still lake water',
    category: 'Quiet Water',
  },
  {
    word: 'Beeswax Taper',
    phonetic: 'b i z · w a k s',
    sensoryCue: 'Faint honey scent on an unlit amber cylinder',
    category: 'Warm Resin',
  },
  {
    word: 'River Pebble',
    phonetic: 'r i v · e r   p e b · e l',
    sensoryCue: 'Rounded basalt smoothed by decades of slow current',
    category: 'Mineral Calm',
  },
];
