import { createPortal } from 'react-dom';
import {
  useEffect,
  useRef,
  type ButtonHTMLAttributes,
  type HTMLAttributes,
  type ReactNode,
} from 'react';

import { buttonVariants, cardVariants } from '@heroui/styles';
import { Button as KonstaButton, Preloader as KonstaPreloader } from 'konsta/react';

import { useDesign, type Design } from '../state/design';
import { useDesk } from '../state/layout';

export function cn(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(' ');
}

/* ------------------------------------------------------------------ */
/* Small controls on a dark screen                                     */
/* ------------------------------------------------------------------ */

/**
 * The chrome that makes a small icon control visible.
 *
 * `surface` on `ink` is barely four per cent of lightness apart. That is right
 * for a card — it should sit on the page, not shout — and wrong for something
 * you are meant to press: a 36-pixel circle in it reads as a faint glyph
 * floating on black, and a glyph is not a target. Anything pressable up in a
 * toolbar gets the next surface up and a line around it, so its *shape* is
 * visible before you have worked out what the symbol means.
 *
 * The border is on every state, including the lit ones, so switching a control
 * on does not move it by two pixels.
 */
export const CONTROL_FACE = 'border border-line bg-surface-2 text-body active:bg-surface-3';

/** The same control while it is doing something: lit, and still the same size. */
export const CONTROL_FACE_ON = 'border border-accent bg-accent text-white';

/** And the middle state: a setting is in force, but the control is not "on". */
export const CONTROL_FACE_SET = 'border border-accent/50 bg-accent/20 text-accent';

/* ------------------------------------------------------------------ */
/* Button                                                              */
/* ------------------------------------------------------------------ */

type ButtonVariant = 'primary' | 'secondary' | 'ghost' | 'danger';

interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  /** `lg` is the one primary action at the bottom of a screen. */
  size?: 'xs' | 'sm' | 'md' | 'lg';
  busy?: boolean;
  /**
   * Stretch to the container. Defaults on for `lg`, which is nearly always the
   * full-width action — but not always, and `w-full` in the size class could not
   * be overridden reliably from outside, since which of two width utilities wins
   * depends on stylesheet order rather than on the order they are written in.
   */
  fullWidth?: boolean;
}

/*
 * `active:` is the press; `hover:` is the pointer.
 *
 * The app was written for a device that has no pointer, so every control said
 * what a press looked like and nothing said what *this is a control* looks like
 * before you commit to it. On a phone there is nothing to say it to. At a desk
 * a surface where nothing answers the mouse reads as a picture of an interface
 * rather than an interface, and the answer is not a bigger effect — it is the
 * same one, arriving a step earlier.
 *
 * Tailwind's `hover:` is itself behind `@media (hover: hover)`, so none of this
 * reaches a touch screen, where a hover left behind by a tap sticks to whatever
 * you last pressed.
 */
const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-white hover:bg-accent-hi active:bg-accent-hi disabled:bg-surface-3 disabled:text-muted',
  secondary: 'bg-surface-2 text-body hover:bg-surface-3 active:bg-surface-3 disabled:text-muted',
  ghost: 'bg-transparent text-muted hover:bg-surface-2 hover:text-body active:bg-surface-2',
  danger: 'bg-danger/15 text-danger hover:bg-danger/25 active:bg-danger/25',
};

/*
 * Heights are the tap target, not decoration: 44px is Apple's minimum and 40 is
 * about the floor for a thumb, so `sm` and `md` sit there rather than being
 * padded out further. `lg` is the one full-width primary action per screen and
 * stays generous, since it is what you aim at without looking.
 */
const SIZES = {
  /** A row of three beside a thumbnail, which has to fit a phone's width on one line. */
  xs: 'h-8 px-2 text-[13px] rounded-lg',
  sm: 'h-8 px-2.5 text-sm rounded-lg',
  md: 'h-10 px-3.5 text-[15px] rounded-xl',
  lg: 'h-12 px-5 text-base rounded-xl',
};

/*
 * The same four kinds of button in each library's own words.
 *
 * Each library is asked for its nearest match rather than made to look like
 * Latent's: iOS's secondary is a tinted button, HeroUI's a soft grey pill,
 * shadcn's a flat secondary block. Sizes carry over as each library's own
 * small/medium/large, with Latent's tap-target heights kept as a floor, since
 * a 32-pixel button is not a better button for having been drawn by someone
 * else.
 */
const SHADCN_VARIANTS: Record<ButtonVariant, string> = {
  primary:
    'bg-accent text-white shadow-xs hover:bg-accent/90 active:bg-accent/90 disabled:bg-surface-3 disabled:text-muted',
  secondary: 'bg-surface-2 text-body shadow-xs hover:bg-surface-2/80 active:bg-surface-3',
  ghost: 'bg-transparent text-muted hover:bg-surface-2 hover:text-body active:bg-surface-2',
  danger: 'bg-danger/20 text-danger hover:bg-danger/30 active:bg-danger/30',
};

const SHADCN_SIZES = {
  xs: 'h-8 px-2 text-[13px] rounded-md gap-1.5',
  sm: 'h-8 px-3 text-sm rounded-md gap-1.5',
  md: 'h-10 px-4 text-sm rounded-md',
  lg: 'h-11 px-6 text-base rounded-md',
};

const HERO_VARIANTS = {
  primary: 'primary',
  secondary: 'tertiary',
  ghost: 'ghost',
  danger: 'danger-soft',
} as const;

const HERO_SIZES = { xs: 'sm', sm: 'sm', md: 'md', lg: 'lg' } as const;

/* Konsta's iOS button colours for the danger kind: its tinted style, in red. */
const KONSTA_DANGER = {
  tonalBgIos: 'bg-danger/15 active:bg-danger/25',
  tonalTextIos: 'text-danger',
};

/* And the ghost kind, which iOS draws as a plain-text button in the muted grey. */
const KONSTA_GHOST = {
  textIos: 'text-muted',
  clearBgIos: 'bg-transparent active:bg-surface-2',
};

export function Button({
  variant = 'secondary',
  size = 'md',
  busy = false,
  fullWidth,
  className,
  children,
  disabled,
  ...rest
}: ButtonProps) {
  const design = useDesign((state) => state.design);
  const stretch = fullWidth ?? size === 'lg';
  const content = (
    <>
      {busy && <Spinner className="size-4" />}
      {children}
    </>
  );

  if (design === 'ios') {
    return (
      <KonstaButton
        {...rest}
        // Konsta makes every button `role="button" tabIndex="0"` — redundant
        // on a <button>, and a stray tab stop on a disabled one.
        role={undefined}
        tabIndex={rest.tabIndex}
        type={rest.type ?? 'button'}
        disabled={disabled || busy}
        tonal={variant === 'secondary' || variant === 'danger'}
        clear={variant === 'ghost'}
        small={size === 'xs' || size === 'sm'}
        large={size === 'lg'}
        rounded={size === 'lg'}
        inline={!stretch}
        colors={
          variant === 'danger' ? KONSTA_DANGER : variant === 'ghost' ? KONSTA_GHOST : undefined
        }
        className={cn(
          'gap-2 select-none',
          size === 'xs' && 'px-2 text-[13px]',
          size === 'md' && 'h-10',
          size === 'lg' && 'h-12',
          stretch ? 'w-full' : 'w-auto',
          className,
        )}
      >
        {content}
      </KonstaButton>
    );
  }

  if (design === 'hero') {
    return (
      <button
        type="button"
        {...rest}
        disabled={disabled || busy}
        data-pending={busy || undefined}
        className={cn(
          buttonVariants({
            variant: HERO_VARIANTS[variant],
            size: HERO_SIZES[size],
            fullWidth: stretch,
          }),
          size === 'md' && 'h-10',
          size === 'lg' && 'h-12',
          className,
        )}
      >
        {content}
      </button>
    );
  }

  if (design === 'shadcn') {
    return (
      <button
        type="button"
        {...rest}
        disabled={disabled || busy}
        className={cn(
          'inline-flex items-center justify-center gap-2 font-medium whitespace-nowrap transition-all outline-none select-none',
          'focus-visible:ring-[3px] focus-visible:ring-accent/50 disabled:pointer-events-none disabled:opacity-50',
          SHADCN_VARIANTS[variant],
          SHADCN_SIZES[size],
          stretch && 'w-full',
          className,
        )}
      >
        {content}
      </button>
    );
  }

  return (
    <button
      {...rest}
      disabled={disabled || busy}
      className={cn(
        'inline-flex items-center justify-center gap-2 font-medium transition-colors select-none',
        'disabled:opacity-60',
        VARIANTS[variant],
        SIZES[size],
        stretch && 'w-full',
        className,
      )}
    >
      {content}
    </button>
  );
}

export function Spinner({ className }: { className?: string }) {
  const design = useDesign((state) => state.design);
  if (design === 'ios') {
    // iOS's own activity indicator, in whatever colour the text around it is.
    return (
      <span aria-hidden className={cn('inline-grid shrink-0', className)}>
        <KonstaPreloader colors={{ iconIos: 'text-current' }} className="size-full!" />
      </span>
    );
  }
  return (
    <svg className={cn('animate-spin', className)} viewBox="0 0 24 24" fill="none" aria-hidden>
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeOpacity="0.25" strokeWidth="3" />
      <path d="M21 12a9 9 0 0 0-9-9" stroke="currentColor" strokeWidth="3" strokeLinecap="round" />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* Bottom sheet                                                        */
/* ------------------------------------------------------------------ */

interface SheetProps {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  /** Fill the screen instead of hugging its content. */
  full?: boolean;
  /**
   * Let it grow past the reading width on a big screen.
   *
   * The cap on the others is deliberate — a dialog is a column of controls, and
   * a column two feet wide is unreadable however much monitor there is. The
   * exception is a sheet whose content is genuinely side-by-side: the form
   * editor is a list of fields *and* a preview of the phone, and squeezing both
   * into 672px on a desktop wastes the screen and cramps the pair of them. Only
   * for content that has somewhere to put the width.
   */
  wide?: boolean;
  /**
   * Label for the header's dismiss button.
   *
   * "Done" is right when closing the sheet keeps what you changed, which is how
   * nearly every sheet here works. A sheet that only commits on an explicit
   * action must say "Cancel" instead — otherwise the header button looks like
   * the way to accept the edit and silently throws it away.
   */
  closeLabel?: string;
}

/**
 * A bottom sheet, which is how every non-trivial control is edited here.
 *
 * Editing a number in a cramped inline field is the worst part of using a
 * desktop UI on a phone; raising a sheet puts the control under the thumb and
 * gives it room to be a real slider or a real list.
 *
 * On a tablet the same content is a panel in the middle of the screen instead.
 * A sheet is a shape for a phone: it comes up from the bottom edge because that
 * is where the hand is, and it spans the full width because there is no width
 * to spare. Neither applies to a nine-inch screen, where the same sheet is a
 * band of controls a foot wide with two inches of them in the middle, hanging
 * off an edge nobody is holding. The rules inside are untouched — only where
 * the box is, and how wide it is allowed to get.
 */
export function Sheet({
  open,
  onClose,
  title,
  children,
  full = false,
  wide = false,
  closeLabel = 'Done',
}: SheetProps) {
  const panelRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    // Stop the page behind the sheet from scrolling with it.
    const previous = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.removeEventListener('keydown', onKey);
      document.body.style.overflow = previous;
    };
  }, [open, onClose]);

  if (!open) return null;

  /*
   * Rendered into the body, not where it was declared.
   *
   * `position: sticky` establishes a stacking context, so a sheet opened from
   * the Generate screen's pinned footer was trapped inside it — and the tab
   * bar, which comes later in the document, painted straight over the bottom of
   * the panel. Everything down there, including "Dismiss", became untappable. A
   * modal has no business being confined by whichever element happens to own
   * the button that opened it.
   */
  return createPortal(
    /*
     * Above everything, including the image viewer and the terminal, which are
     * full-screen layers of their own. A sheet is only ever open because
     * something asked for it, so it is always the thing on top.
     */
    <div className="fixed inset-0 z-70 flex flex-col justify-end tablet:items-center tablet:justify-center tablet:p-6">
      <div
        className="animate-fade absolute inset-0 bg-black/60"
        onClick={onClose}
        role="presentation"
      />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-label={typeof title === 'string' ? title : 'Options'}
        className={cn(
          'latent-sheet animate-rise sheet-safe-b relative flex flex-col rounded-t-[var(--radius-sheet)]',
          'border-t border-line bg-surface',
          /*
           * `svh`, not `dvh`.
           *
           * The dynamic viewport unit measures the space available with the
           * browser's own UI hidden, which is not the space there is while it
           * is showing — so a sheet sized in `dvh` hangs off the bottom of the
           * screen, and its last row of buttons ends up under the tab bar where
           * nothing can reach it. The small viewport is the one that is always
           * true.
           */
          full ? 'h-[92svh]' : 'max-h-[85svh]',
          /*
           * The same box, in the middle, with a width it cannot exceed. `full`
           * still means "as much as you can have" — it is what Advanced and the
           * notes use, and they are lists that genuinely fill a screen — but
           * even that stops short of the edges here, because a dialog touching
           * all four sides of a tablet is not a dialog any more.
           */
          'tablet:w-full tablet:rounded-[var(--radius-sheet)] tablet:border',
          full ? 'tablet:h-[85svh]' : 'tablet:max-h-[80svh] tablet:max-w-lg',
          full && (wide ? 'tablet:max-w-[min(96vw,80rem)]' : 'tablet:max-w-2xl'),
        )}
      >
        {/*
          The grab handle is a phone thing.

          It says "this came up from the bottom edge and can be pushed back
          down", which is true of a sheet and a small lie in the middle of a
          tablet screen. What replaces it there is the panel's own rounding on
          all four corners and the Done button, which was always the real way
          out. The row itself stays, so the title keeps the same air above it.
        */}
        <div className="flex shrink-0 items-center justify-between px-4 pt-2 pb-1">
          <div className="mx-auto h-1 w-10 rounded-full bg-surface-3 tablet:invisible" />
        </div>
        {title && (
          <div className="flex shrink-0 items-center justify-between gap-3 px-4 pb-2">
            <h2 className="text-base font-semibold">{title}</h2>
            {/*
              No aria-label here: it would override the visible text, so the
              button would read as "Close" to a screen reader while showing
              "Done" on screen — the mismatch WCAG's Label in Name forbids.
            */}
            <Button variant="ghost" size="sm" onClick={onClose}>
              {closeLabel}
            </Button>
          </div>
        )}
        {/*
          Scrolls up and down only. Without the horizontal clamp a single long
          value — a file path, a model's answer — makes the whole panel wider
          than the screen and the sheet can be dragged sideways off it, which
          reads as the app coming apart. `touch-pan-y` says the same thing to
          the browser's gesture handling, so the drag never starts.
        */}
        <div className="min-h-0 flex-1 touch-pan-y overflow-x-hidden overflow-y-auto overscroll-contain px-4 pb-4">
          {children}
        </div>
      </div>
    </div>,
    document.body,
  );
}

/**
 * One record, opened: a sheet where there is no room, a pane where there is.
 *
 * The same content either way, and the difference is not decoration. A modal is
 * the right answer on a phone — the screen shows one thing, so showing this
 * thing means covering the other — and it is a bad answer at a desk, where
 * covering a window to show one row of a list is a program hiding the list you
 * were comparing against. Desktop software has panes for exactly this reason,
 * and has since before it had windows.
 *
 * It is a *component* rather than a rule each screen writes for itself because
 * every list screen here has the same shape and would otherwise each invent its
 * own answer to "what happens on a big screen" — which is how an app ends up
 * with three kinds of detail view.
 *
 * The screen that uses one has to lay out for it: below desk width this renders
 * nothing where it stands and a modal over everything, and at desk width it
 * renders a column exactly where it is placed. See `ModelsScreen` for the
 * shape — a flex row whose second child is this.
 */
export function DetailPane({
  open,
  onClose,
  title,
  children,
  closeLabel = 'Done',
}: {
  open: boolean;
  onClose: () => void;
  title?: ReactNode;
  children: ReactNode;
  closeLabel?: string;
}) {
  const desk = useDesk();

  useEffect(() => {
    if (!open || !desk) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [open, desk, onClose]);

  if (!desk) {
    return (
      <Sheet open={open} onClose={onClose} title={title} closeLabel={closeLabel} full>
        {children}
      </Sheet>
    );
  }

  if (!open) return null;

  return (
    <aside
      data-testid="detail-pane"
      aria-label={typeof title === 'string' ? title : 'Details'}
      className="flex min-h-0 w-[26rem] shrink-0 flex-col rounded-2xl border border-line bg-surface"
    >
      <div className="flex shrink-0 items-center justify-between gap-3 border-b border-line px-4 py-2.5">
        <h2 className="min-w-0 flex-1 truncate text-base font-semibold">{title}</h2>
        {/*
          Not modal, so this is a way to put it away rather than a way to accept
          it — and Escape does the same, which is what a pane on a desktop is
          expected to answer to whether or not it is trapping the keyboard.
        */}
        <Button variant="ghost" size="sm" onClick={onClose}>
          {closeLabel}
        </Button>
      </div>
      <div className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-4 py-3">{children}</div>
    </aside>
  );
}

/* ------------------------------------------------------------------ */
/* Misc                                                                */
/* ------------------------------------------------------------------ */

export function Card({
  children,
  className,
  ...rest
}: { children: ReactNode; className?: string } & HTMLAttributes<HTMLDivElement>) {
  const design = useDesign((state) => state.design);
  return (
    <div {...rest} className={cn(CARD_FACE[design], className)}>
      {children}
    </div>
  );
}

/*
 * A card in each design's own shape. iOS groups with no outline at all — the
 * step from black to its grey is the edge. HeroUI's is its own `card`, a soft
 * borderless panel; its built-in gap is taken back out, since every card here
 * spaces its own content and would otherwise get both. shadcn keeps the line,
 * fainter, and a slight shadow.
 */
const CARD_FACE: Record<Design, string> = {
  classic: 'rounded-xl border border-line bg-surface p-3',
  ios: 'rounded-xl bg-surface p-3',
  hero: cn(cardVariants().base(), 'block gap-0 p-3'),
  shadcn: 'rounded-xl border border-line bg-surface p-3 shadow-sm',
};

export function EmptyState({
  icon,
  title,
  hint,
  action,
}: {
  icon?: ReactNode;
  title: string;
  hint?: string;
  action?: ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center gap-2 px-8 py-12 text-center">
      {icon && <div className="text-4xl opacity-40">{icon}</div>}
      <p className="text-base font-medium">{title}</p>
      {hint && <p className="max-w-xs text-sm text-muted">{hint}</p>}
      {action}
    </div>
  );
}

export function ErrorNote({ children }: { children: ReactNode }) {
  if (!children) return null;
  return (
    <p
      role="alert"
      /*
       * Wraps anywhere, and never widens what it sits in.
       *
       * The messages that land here are ComfyUI's, and ComfyUI's are node
       * names, file paths and stack frames — long runs with nothing a normal
       * line break can use. One of those in the pinned footer made the footer
       * wider than the screen, and from there the whole page could be dragged
       * sideways off it.
       */
      className="max-w-full rounded-lg border border-danger/30 bg-danger/10 px-3 py-1.5 text-sm break-words text-danger [overflow-wrap:anywhere]"
    >
      {children}
    </p>
  );
}

/** A labelled row used throughout Settings. */
/**
 * Whether a value is one to read rather than to glance at.
 *
 * Beside its name such a text is a narrow column down one side of the screen;
 * under it, it has the whole width.
 */
export function isLongValue(value: string): boolean {
  return value.length > 60 || value.includes('\n');
}

export function Row({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children?: ReactNode;
}) {
  return (
    <div className="flex items-center justify-between gap-4 py-2">
      <div className="min-w-0">
        <p className="truncate text-[15px]">{label}</p>
        {hint && <p className="truncate text-xs text-muted">{hint}</p>}
      </div>
      {children}
    </div>
  );
}
