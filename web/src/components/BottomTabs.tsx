import { Fragment, useEffect, useRef, useState } from 'react';
import { NavLink, useLocation, useNavigate } from 'react-router-dom';

import { useKeyboardOpen } from '../state/keyboard';
import { useLiveStore } from '../state/live';
import { useModuleTabs } from '../state/modules';
import { usePrivacyStore } from '../state/privacy';
import { scrollToTop } from '../state/scroll';
import { cn } from './ui';

export interface Tab {
  to: string;
  label: string;
  icon: string;
}

/*
 * Seven destinations, with Chat in the middle.
 *
 * Eight flat tabs was one for every screen, and by the time there were eight
 * the labels were four pixels tall and the two you used most were indis-
 * tinguishable from the two you used twice a month. These six are places you go
 * directly; Blocks, Random and Monitor are places you go to *set something up*
 * and then leave alone, so they sit behind one more tab rather than costing a
 * seventh and eighth of the width forever.
 *
 * Chat is deliberately the middle one and deliberately looks different. It is
 * the screen this app is increasingly built around, and the middle of the bar
 * is the easiest thing on a phone to hit without looking.
 *
 * The icons are all typographic glyphs on purpose: an emoji renders in the
 * platform's own colours and style, which next to five monochrome marks looks
 * like a sticker somebody left on the app.
 */
export const TABS: Tab[] = [
  { to: '/', label: 'Generate', icon: '✦' },
  { to: '/gallery', label: 'Gallery', icon: '▦' },
  { to: '/favorites', label: 'Favourites', icon: '★' },
  { to: '/chat', label: 'Chat', icon: '✧' },
  { to: '/supervisor', label: 'Supervisor', icon: '⎔' },
  { to: '/settings', label: 'Settings', icon: '⚙' },
];

/**
 * Set up once and then left alone, which is why they are behind a tap.
 *
 * Behind a tap on a phone, that is. A tablet's rail lists all ten destinations
 * at once — see `SideRail` — because the reason these four are hidden is that
 * six tabs is all a phone's width can label legibly, and that reason does not
 * survive turning the bar on its side.
 */
export const MORE: Tab[] = [
  { to: '/blocks', label: 'Blocks', icon: '¶' },
  { to: '/models', label: 'Models', icon: '◈' },
  { to: '/variation', label: 'Random', icon: '⁂' },
  { to: '/monitor', label: 'Monitor', icon: '∿' },
  // In here rather than on the bar: what is running is on the live bar already,
  // so this is where you come to edit the line, and to see what failed.
  { to: '/queue', label: 'Queue', icon: '≡' },
  { to: '/study', label: 'Study', icon: '⊞' },
  // ✂ with the text-style selector, so it is a mark like the rest and not
  // the platform's coloured scissors emoji.
  { to: '/cut', label: 'Cut', icon: '✂︎' },
  { to: '/duplicates', label: 'Duplicates', icon: '⧉' },
];

/** Where the "more" tab sits, so Chat keeps the middle. */
const MORE_AFTER = '/supervisor';

/**
 * The chat module's mark: a speech bubble with a spark in it.
 *
 * Drawn rather than typed. No single character says "talk to a model that makes
 * pictures", and the ones that come close — ✧, ✦, 💬 — are either already used
 * by another tab or render as the platform's own coloured emoji, which next to
 * five monochrome glyphs looks like a sticker somebody left on the app.
 *
 * `currentColor` throughout, so the one mark serves both the filled active tile
 * and the outlined resting one.
 */
export function ChatMark({ className = 'size-[1.15rem]' }: { className?: string } = {}) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="none" aria-hidden>
      <path
        d="M4 10.2c0-2.9 2.4-5.2 5.4-5.2h5.2c3 0 5.4 2.3 5.4 5.2s-2.4 5.3-5.4 5.3H11l-3.6 3v-3.3C5.5 14.4 4 12.5 4 10.2Z"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinejoin="round"
      />
      {/* The spark: four-pointed, the same family as Generate's ✦, so the two
          read as one app rather than two. */}
      <path
        d="M12 7.4c.35 1.7.75 2.1 2.45 2.45-1.7.35-2.1.75-2.45 2.45-.35-1.7-.75-2.1-2.45-2.45 1.7-.35 2.1-.75 2.45-2.45Z"
        fill="currentColor"
      />
    </svg>
  );
}

/**
 * Swallow the click that the tap now under way turns into, and only that one.
 *
 * Ended by the click, by the next tap starting (this one was a scroll, not a
 * press, so no click is coming), or after a second at the most — so a quick
 * second tap after it is never eaten too.
 */
function swallowNextClick() {
  const swallow = (event: MouseEvent) => {
    event.preventDefault();
    event.stopPropagation();
    stop();
  };
  const stop = () => {
    document.removeEventListener('click', swallow, true);
    document.removeEventListener('pointerdown', stop, true);
    window.clearTimeout(timer);
  };
  document.addEventListener('click', swallow, true);
  // Added while the current tap's pointerdown is being dispatched, so it only
  // hears the next one.
  document.addEventListener('pointerdown', stop, true);
  const timer = window.setTimeout(stop, 1000);
}

/**
 * Bottom navigation, because the bottom of the screen is the only part of a
 * phone you can reach one-handed.
 */
/**
 * `raised` lifts the bar over the privacy cover, which is drawn over the
 * whole screen — the image viewer and an open sheet included — and leaves
 * only the navigation to tap.
 */
export function BottomTabs({ raised = false }: { raised?: boolean } = {}) {
  const queueRemaining = useLiveStore((state) => state.live.queueRemaining);
  const pathname = useLocation().pathname;
  const navigate = useNavigate();
  const [moreOpen, setMoreOpen] = useState(false);
  const keyboard = useKeyboardOpen();

  // Any navigation closes it, including one made from inside the menu.
  useEffect(() => setMoreOpen(false), [pathname]);

  const navRef = useRef<HTMLElement>(null);
  const menuRef = useRef<HTMLUListElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);

  /*
   * A tap anywhere else puts it away, and so does Escape.
   *
   * Listened for on the document rather than with a full-screen layer behind
   * the menu. That layer was `position: fixed`, and the bar's backdrop blur
   * makes the bar the box a fixed child is placed in, so the layer only ever
   * covered the bar: a tap on the page above went straight through and the
   * menu stayed open. The document sees every tap, whatever the bar's styling.
   *
   * A tap on the page that closes the menu does only that, as the layer meant
   * it to: the click it would have become is swallowed, so putting the menu
   * away does not also open a picture or press a button underneath it. A tap
   * on another tab goes through — where to go is plain from what was tapped.
   */
  useEffect(() => {
    if (!moreOpen) return;
    const inside = (target: EventTarget | null) =>
      target instanceof Node &&
      (menuRef.current?.contains(target) || moreButtonRef.current?.contains(target));

    const onPointerDown = (event: PointerEvent) => {
      if (inside(event.target)) return;
      const onTabs = event.target instanceof Node && navRef.current?.contains(event.target);
      if (!onTabs) swallowNextClick();
      setMoreOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setMoreOpen(false);
      moreButtonRef.current?.focus();
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [moreOpen]);

  // Latent's own, then the modules loaded from your module folders.
  const moreTabs = [...MORE, ...useModuleTabs()];
  const inMore = moreTabs.some((tab) => pathname.startsWith(tab.to));

  /*
   * Out of the way while the keyboard is up.
   *
   * The bar is at the bottom of a full-height column, so the keyboard pushed it
   * up and it sat between the text you were writing and the keys you were
   * writing it with — three quarters of an inch of navigation nobody can use
   * mid-sentence. Nothing here is reachable while typing anyway.
   */
  if (keyboard) return null;

  return (
    /*
      No rule above the tabs.
      It was there to separate the blurred bar from the sharp content above it,
      and read as a line drawn across the bottom of every screen — most
      obviously the gallery, where it cuts the last row of pictures off. The
      bar is nearly opaque and sits against the content anyway.

      `touch-action: none` because this is not a scrollable surface: a drag
      that starts here was being handed to the document, which slid the whole
      app up and left a strip of background where it had been.
    */
    <nav
      ref={navRef}
      className={cn(
        'latent-tabbar safe-b relative shrink-0 touch-none bg-surface/95 backdrop-blur',
        raised && 'z-90',
      )}
    >
      {moreOpen && (
        <>
          <ul
            ref={menuRef}
            data-testid="more-menu"
            className="animate-rise absolute right-2 bottom-full z-20 mb-2 w-44 overflow-hidden rounded-xl border border-line bg-surface shadow-lg"
          >
            {moreTabs.map((tab) => (
              <li key={tab.to}>
                <button
                  type="button"
                  onClick={() => {
                    setMoreOpen(false);
                    navigate(tab.to);
                  }}
                  className={cn(
                    'flex w-full items-center gap-3 px-3 py-2.5 text-left text-sm active:bg-surface-2',
                    pathname.startsWith(tab.to) ? 'text-accent' : 'text-body',
                  )}
                >
                  <span aria-hidden className="w-4 text-center text-base leading-none">
                    {tab.icon}
                  </span>
                  {tab.label}
                  {tab.to === '/queue' && queueRemaining > 0 && (
                    <span className="ml-auto grid min-w-4 place-items-center rounded-full bg-accent px-1 text-[10px] font-semibold text-white tabular-nums">
                      {queueRemaining > 9 ? '9+' : queueRemaining}
                    </span>
                  )}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <ul className="flex">
        {TABS.map((tab) => {
          const active = tab.to === '/' ? pathname === '/' : pathname.startsWith(tab.to);
          const chat = tab.to === '/chat';

          return (
            <Fragment key={tab.to}>
              <li className="min-w-0 flex-1">
                <NavLink
                  to={tab.to}
                  end={tab.to === '/'}
                  /*
                   * Tapping the tab you are already on goes back to the top, the
                   * way every other phone app behaves. Without it, a long gallery
                   * scroll is a one-way trip.
                   */
                  onClick={(event) => {
                    /*
                     * While the cover is up, a tab is the way back in.
                     *
                     * It lifts the cover *and* goes where it says, including
                     * when that is the tab you are already on — there, the
                     * scroll-to-top below would answer "take me back to what I
                     * was doing" by throwing away where you were in it.
                     */
                    if (usePrivacyStore.getState().covered) {
                      usePrivacyStore.getState().uncover();
                      return;
                    }
                    if (!active) return;
                    event.preventDefault();
                    scrollToTop();
                  }}
                  className={({ isActive }) =>
                    cn(
                      'relative flex h-14 flex-col items-center justify-center gap-0.5',
                      isActive ? 'text-accent' : 'text-muted',
                    )
                  }
                >
                  {/*
                    Chat gets a tile, not a glyph.

                    The other five are typographic marks sitting on the bar;
                    this one is a filled squircle with a drawn mark inside it,
                    which is a different *kind* of thing rather than a bigger
                    version of the same one — and that is what makes the middle
                    of the bar findable without reading any of the labels. Same
                    footprint as the ring it replaces, so the bar's height is
                    unchanged.
                  */}
                  {chat ? (
                    <span
                      aria-hidden
                      className={cn(
                        'grid size-8 -translate-y-1 place-items-center rounded-[0.7rem] transition-colors',
                        active
                          ? 'bg-gradient-to-br from-accent to-accent/70 text-white shadow-sm shadow-accent/30'
                          : 'bg-surface-2 text-accent ring-1 ring-accent/30 ring-inset',
                      )}
                    >
                      <ChatMark />
                    </span>
                  ) : (
                    <span aria-hidden className="text-base leading-none">
                      {tab.icon}
                    </span>
                  )}
                  <span
                    className={cn(
                      'max-w-full truncate px-px text-[8px] leading-none font-medium',
                      chat && '-mt-1.5',
                    )}
                  >
                    {tab.label}
                  </span>

                  {tab.to === '/queue' && queueRemaining > 0 && (
                    <span className="absolute top-1.5 right-[calc(50%-0.95rem)] grid size-3.5 place-items-center rounded-full bg-accent text-[9px] font-semibold text-white">
                      {queueRemaining > 9 ? '9+' : queueRemaining}
                    </span>
                  )}
                </NavLink>
              </li>

              {tab.to === MORE_AFTER && (
                <li className="min-w-0 flex-1">
                  <button
                    ref={moreButtonRef}
                    type="button"
                    onClick={() => {
                      // The menu is navigation too, so it is also a way back in.
                      usePrivacyStore.getState().uncover();
                      setMoreOpen((open) => !open);
                    }}
                    aria-expanded={moreOpen}
                    aria-label="More modules"
                    className={cn(
                      'relative flex h-14 w-full flex-col items-center justify-center gap-0.5',
                      inMore || moreOpen ? 'text-accent' : 'text-muted',
                    )}
                  >
                    <span className="text-base leading-none" aria-hidden>
                      ⋯
                    </span>
                    <span className="max-w-full truncate px-px text-[8px] leading-none font-medium">
                      More
                    </span>
                    {/* The queue's count, now that the queue is in here. */}
                    {queueRemaining > 0 && (
                      <span className="absolute top-1.5 right-[calc(50%-0.95rem)] grid size-3.5 place-items-center rounded-full bg-accent text-[9px] font-semibold text-white">
                        {queueRemaining > 9 ? '9+' : queueRemaining}
                      </span>
                    )}
                  </button>
                </li>
              )}
            </Fragment>
          );
        })}
      </ul>
    </nav>
  );
}
