import { create } from 'zustand';

const STORAGE_KEY = 'latent.design';

/**
 * How the app looks: which component library draws its controls.
 *
 * Every design is the same app — the same screens, the same rows, the same
 * names on every control — drawn by a different hand. Two layers make that
 * work. Colours, corners and type are tokens on the root element, so every
 * screen restyles at once without knowing a design exists. The shared controls
 * (button, switch, card, sheet) go one further and render the chosen library's
 * own component, so a switch is an iOS switch rather than our switch in iOS
 * colours.
 *
 * Kept on the device, like the blur: it is how this phone likes to look, not a
 * setting of the server's.
 */
export type Design = 'classic' | 'ios' | 'hero' | 'shadcn';

export interface DesignOption {
  value: Design;
  label: string;
  hint: string;
  /** The browser chrome's colour under this design: its page background. */
  chrome: string;
}

export const DESIGNS: DesignOption[] = [
  {
    value: 'classic',
    label: 'Classic',
    hint: 'Latent’s own: violet on near-black.',
    chrome: '#0a0a0f',
  },
  {
    value: 'ios',
    label: 'iOS',
    hint: 'Konsta UI: Apple’s switches, buttons and grouped lists.',
    chrome: '#000000',
  },
  {
    value: 'hero',
    label: 'HeroUI',
    hint: 'HeroUI v3: soft pills, deep greys, blue.',
    chrome: '#0c0c0f',
  },
  {
    value: 'shadcn',
    label: 'shadcn/ui',
    hint: 'Zinc and violet, square-ish and quiet.',
    chrome: '#09090b',
  },
];

const KNOWN = new Set<string>(DESIGNS.map((design) => design.value));

interface DesignStore {
  design: Design;
  set: (design: Design) => void;
}

export const useDesign = create<DesignStore>((set) => ({
  design: read(),
  set: (design) => set(() => write(design)),
}));

function write(design: Design): { design: Design } {
  try {
    localStorage.setItem(STORAGE_KEY, design);
  } catch {
    /* Private browsing: the choice just will not survive a reload. */
  }
  apply(design);
  return { design };
}

function read(): Design {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored && KNOWN.has(stored) ? (stored as Design) : 'classic';
  } catch {
    return 'classic';
  }
}

/**
 * Reflect the choice onto the document, where the token blocks can see it.
 *
 * Konsta reads two classes rather than an attribute: `dark` for its dark
 * palette and `k-ios` for its iOS variants. They go on the root only while its
 * design is on, so they never reach the others.
 */
export function apply(design: Design): void {
  const root = document.documentElement;
  root.dataset.design = design;
  root.classList.toggle('dark', design === 'ios');
  root.classList.toggle('k-ios', design === 'ios');
  const chrome = DESIGNS.find((option) => option.value === design)?.chrome;
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta && chrome) meta.setAttribute('content', chrome);
}
